-- Server-to-server bridge dedicated to FOR-e Dorm's next meeting.
-- The token is provisioned separately; no secret is embedded in this migration.
CREATE SCHEMA IF NOT EXISTS for_e_dorm_bridge;
REVOKE ALL ON SCHEMA for_e_dorm_bridge FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA for_e_dorm_bridge TO service_role;

CREATE TABLE IF NOT EXISTS for_e_dorm_bridge.config (
  key text PRIMARY KEY CHECK (key = 'room-booking'),
  token_hash text NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$')
);
CREATE TABLE IF NOT EXISTS for_e_dorm_bridge.booking_links (
  source_id uuid PRIMARY KEY,
  schedule_id uuid UNIQUE REFERENCES public.schedules(schedule_id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE for_e_dorm_bridge.config ENABLE ROW LEVEL SECURITY;
ALTER TABLE for_e_dorm_bridge.booking_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA for_e_dorm_bridge FROM PUBLIC, anon, authenticated;
GRANT SELECT ON for_e_dorm_bridge.config TO service_role;
GRANT SELECT, INSERT, UPDATE ON for_e_dorm_bridge.booking_links TO service_role;

-- Invoked only by the Calendar Edge Function with its own service-role
-- credential. The second, dedicated integration token is verified before
-- reading personnel or touching any meeting. This is not a generic scheduler.
CREATE OR REPLACE FUNCTION public.for_e_dorm_meeting_bridge(p_token_hash text, p_request jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $bridge$
DECLARE
  v_action text;
  v_actor_id uuid;
  v_actor_count integer;
  v_actor public.profiles%ROWTYPE;
  v_staff public.staff%ROWTYPE;
  v_role text;
  v_source uuid;
  v_id uuid;
  v_previous public.schedules%ROWTYPE;
  v_date date;
  v_start time;
  v_end time;
  v_room text;
  v_weekday text;
  v_type text;
  v_attendees uuid[];
  v_active_attendees uuid[];
  v_people jsonb;
  v_names text;
  v_note text;
  v_conflict public.schedules%ROWTYPE;
  v_changed boolean;
  v_created boolean := false;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$'
      OR NOT EXISTS (SELECT 1 FROM for_e_dorm_bridge.config c WHERE c.key='room-booking' AND c.token_hash=p_token_hash) THEN
    RETURN jsonb_build_object('ok',false,'status',401,'message','預約連動驗證未通過。');
  END IF;
  IF jsonb_typeof(p_request) IS DISTINCT FROM 'object' THEN
    RETURN jsonb_build_object('ok',false,'status',400,'message','會議資料格式錯誤。');
  END IF;
  v_action := p_request->>'action';
  IF v_action IS NULL OR v_action NOT IN ('directory','book') THEN
    RETURN jsonb_build_object('ok',false,'status',400,'message','不支援此連動操作。');
  END IF;
  IF length(coalesce(p_request->>'actorEmail','')) > 254 OR length(coalesce(p_request->>'actorName','')) > 120 THEN
    RETURN jsonb_build_object('ok',false,'status',400,'message','預約人員資料格式錯誤。');
  END IF;

  -- The Dorm backend supplies the verified signed-in account, not a
  -- client-selected actor. Prefer the matching Calendar account email;
  -- only use an unambiguous active staff name when the systems use different
  -- login emails.
  SELECT count(*), min(p.profile_id::text)::uuid INTO v_actor_count,v_actor_id
  FROM public.profiles p JOIN public.staff s ON s.staff_id=p.staff_id
  WHERE p.deleted_at IS NULL AND s.deleted_at IS NULL AND p.status='啟用' AND s.status='啟用'
    AND lower(p.email)=lower(p_request->>'actorEmail');
  IF v_actor_count=0 THEN
    SELECT count(*), min(p.profile_id::text)::uuid INTO v_actor_count,v_actor_id
    FROM public.profiles p JOIN public.staff s ON s.staff_id=p.staff_id
    WHERE p.deleted_at IS NULL AND s.deleted_at IS NULL AND p.status='啟用' AND s.status='啟用'
      AND s.name=p_request->>'actorName';
  END IF;
  IF v_actor_count<>1 THEN
    RETURN jsonb_build_object('ok',false,'status',403,'message','找不到對應的共享排程登入人員，請確認帳號設定。');
  END IF;
  SELECT * INTO v_actor FROM public.profiles WHERE profile_id=v_actor_id;
  SELECT * INTO v_staff FROM public.staff WHERE staff_id=v_actor.staff_id;
  v_role := public.for_e_normalize_role(coalesce(nullif(trim(v_staff.role),''),nullif(trim(v_actor.role),''),''));
  IF v_role IS NULL OR v_role NOT IN ('管理員','主管','行政 / 海外','外務 / 宿管人員 / 會計','一般職員') THEN
    RETURN jsonb_build_object('ok',false,'status',403,'message','目前共享排程角色沒有會議室預約權限。');
  END IF;

  IF v_action='directory' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.staff_id,'name',s.name,
      'department',s.department_name,'position',s.position)
      ORDER BY s.department_name,s.display_order,s.name,s.staff_id),'[]'::jsonb)
    INTO v_people FROM public.staff s WHERE s.deleted_at IS NULL AND s.status='啟用';
    RETURN jsonb_build_object('ok',true,'status',200,'rooms',jsonb_build_array('小會議室300','大會議室716'),'participants',v_people);
  END IF;

  IF coalesce(p_request->>'sourceId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR coalesce(p_request->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    OR coalesce(p_request->>'startTime','') !~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'
    OR coalesce(p_request->>'endTime','') !~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'
    OR coalesce(p_request->>'room','') NOT IN ('小會議室300','大會議室716')
    OR jsonb_typeof(p_request->'participantIds') IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object('ok',false,'status',400,'message','請確認會議日期、起迄時間、會議室及與會人員。');
  END IF;
  IF jsonb_array_length(p_request->'participantIds') > 150 OR EXISTS (
    SELECT 1 FROM jsonb_array_elements_text(p_request->'participantIds') AS x(value)
    WHERE value IS NULL OR value !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ) THEN
    RETURN jsonb_build_object('ok',false,'status',400,'message','與會人員資料格式錯誤。');
  END IF;
  BEGIN
    v_source := (p_request->>'sourceId')::uuid;
    v_date := (p_request->>'date')::date;
    v_start := (p_request->>'startTime')::time;
    v_end := (p_request->>'endTime')::time;
  EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format OR invalid_text_representation THEN
    RETURN jsonb_build_object('ok',false,'status',400,'message','請確認會議日期及時間。');
  END;
  v_room := p_request->>'room';
  IF v_date < (now() AT TIME ZONE 'Asia/Taipei')::date OR v_end<=v_start THEN
    RETURN jsonb_build_object('ok',false,'status',400,'message','預約日期不可早於今天，結束時間必須晚於開始時間。');
  END IF;
  SELECT ARRAY(SELECT DISTINCT value::uuid FROM jsonb_array_elements_text(p_request->'participantIds') AS x(value) ORDER BY value::uuid)
    INTO v_attendees;
  IF cardinality(v_attendees)<>jsonb_array_length(p_request->'participantIds') OR
    (SELECT count(*) FROM public.staff s WHERE s.staff_id=ANY(v_attendees) AND s.deleted_at IS NULL AND s.status='啟用')<>cardinality(v_attendees) THEN
    RETURN jsonb_build_object('ok',false,'status',400,'message','與會名單含重複或停用人員，請重新確認。');
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.staff_id,'name',s.name,'department',s.department_name,'position',s.position)
       ORDER BY s.department_name,s.display_order,s.name,s.staff_id),'[]'::jsonb),
       string_agg(s.name,'、' ORDER BY s.department_name,s.display_order,s.name,s.staff_id)
  INTO v_people,v_names FROM public.staff s WHERE s.staff_id=ANY(v_attendees);

  -- Serialize bridge writes and check the current room schedule, including
  -- reservations with weekly recurrence. Never overwrite an unrelated event.
  LOCK TABLE public.schedules IN SHARE ROW EXCLUSIVE MODE;
  SELECT l.schedule_id INTO v_id FROM for_e_dorm_bridge.booking_links l WHERE l.source_id=v_source FOR UPDATE;
  IF v_id IS NOT NULL THEN
    SELECT * INTO v_previous FROM public.schedules WHERE schedule_id=v_id FOR UPDATE;
    IF NOT FOUND OR v_previous.deleted_at IS NOT NULL OR v_previous.is_cancelled OR v_previous.status='取消' THEN
      v_id := NULL;
    ELSIF v_previous.category<>'會議室預約' OR v_previous.schedule_type<>'會議室預約' THEN
      RETURN jsonb_build_object('ok',false,'status',409,'message','原本連動的行程已變更類型，請先在共享排程確認。');
    END IF;
  END IF;
  v_weekday := (ARRAY['週日','週一','週二','週三','週四','週五','週六'])[extract(dow from v_date)::integer+1];
  SELECT * INTO v_conflict FROM public.schedules s
  WHERE (v_id IS NULL OR s.schedule_id<>v_id) AND s.deleted_at IS NULL AND NOT s.is_cancelled AND s.status<>'取消'
    AND s.category='會議室預約' AND (s.location_name=v_room OR s.sub_type=v_room)
    AND s.start_date<=v_date AND s.end_date>=v_date
    AND (split_part(coalesce(s.sub_type_note,''),'｜',1) NOT LIKE '行程模式：每週重複；重複星期：%'
         OR position(v_weekday in split_part(s.sub_type_note,'｜',1))>0)
    AND (s.start_time IS NULL OR s.end_time IS NULL OR s.end_time<=s.start_time OR (s.start_time<v_end AND s.end_time>v_start))
  ORDER BY s.start_time NULLS FIRST,s.schedule_id LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('ok',false,'status',409,'message',v_room||' 此時段已預約：'||v_conflict.title||
      CASE WHEN v_conflict.start_time IS NOT NULL AND v_conflict.end_time IS NOT NULL THEN
        '（'||to_char(v_conflict.start_time,'HH24:MI')||'–'||to_char(v_conflict.end_time,'HH24:MI')||'）' ELSE '' END||
      '。請調整時間或會議室。');
  END IF;

  v_type := CASE WHEN v_end<=time '12:00' THEN '上午' WHEN v_start>=time '12:00' THEN '下午' ELSE '指定時間' END;
  v_note := '行程模式：單日｜部門：營運處｜預約人：'||coalesce(CASE WHEN v_id IS NOT NULL THEN v_previous.creator_name END,v_staff.name)||
     CASE WHEN cardinality(v_attendees)>0 THEN '｜與會設定：已指定｜與會人員：'||v_names ELSE '｜與會設定：未指定' END;
  IF v_id IS NULL THEN
    INSERT INTO public.schedules(source_type,creator_profile_id,creator_staff_id,creator_name,department_id,department_name,
      category,schedule_type,sub_type,sub_type_note,title,description,start_date,end_date,time_type,start_time,end_time,location_name,status,need_service_record)
    VALUES ('schedule',v_actor.profile_id,v_staff.staff_id,v_staff.name,
      (SELECT department_id FROM public.departments WHERE department_name='營運處' AND deleted_at IS NULL LIMIT 1),
      '營運處','會議室預約','會議室預約',v_room,v_note,'宿管會議','由 FOR-e Dorm 下次宿管會議排程預約。',
      v_date,v_date,v_type,v_start,v_end,v_room,'未完成',false)
    RETURNING schedule_id INTO v_id;
    INSERT INTO for_e_dorm_bridge.booking_links(source_id,schedule_id) VALUES(v_source,v_id)
      ON CONFLICT(source_id) DO UPDATE SET schedule_id=excluded.schedule_id,updated_at=now();
    v_created := true;
    v_changed := true;
  ELSE
    SELECT ARRAY(SELECT staff_id FROM public.schedule_assignees WHERE schedule_id=v_id AND assignee_type='executor' AND deleted_at IS NULL ORDER BY staff_id)
      INTO v_active_attendees;
    v_changed := row(v_previous.title,v_previous.start_date,v_previous.end_date,v_previous.start_time,v_previous.end_time,
      v_previous.location_name,v_previous.sub_type,v_previous.sub_type_note,v_previous.time_type)
      IS DISTINCT FROM row('宿管會議',v_date,v_date,v_start,v_end,v_room,v_room,v_note,v_type)
      OR v_active_attendees IS DISTINCT FROM v_attendees;
    IF v_changed THEN
      UPDATE public.schedules SET title='宿管會議',start_date=v_date,end_date=v_date,start_time=v_start,end_time=v_end,
        location_name=v_room,sub_type=v_room,sub_type_note=v_note,time_type=v_type
      WHERE schedule_id=v_id;
      UPDATE for_e_dorm_bridge.booking_links SET updated_at=now() WHERE source_id=v_source;
    END IF;
  END IF;
  IF v_changed THEN
    -- Remove only former attendees from this linked meeting, retaining
    -- historical records and any other assignment types.
    UPDATE public.schedule_assignees SET deleted_at=now()
      WHERE schedule_id=v_id AND assignee_type='executor' AND deleted_at IS NULL AND NOT (staff_id=ANY(v_attendees));
    INSERT INTO public.schedule_assignees(schedule_id,staff_id,staff_name,department_id,department_name,position,assignee_type)
      SELECT v_id,s.staff_id,s.name,s.department_id,s.department_name,s.position,'executor'
      FROM public.staff s WHERE s.staff_id=ANY(v_attendees)
      ON CONFLICT(schedule_id,staff_id,assignee_type) DO UPDATE SET
        staff_name=excluded.staff_name,department_id=excluded.department_id,department_name=excluded.department_name,
        position=excluded.position,deleted_at=NULL;
    INSERT INTO public.audit_logs(operated_by_profile_id,operated_by_staff_id,operated_by_name,action_type,source_type,source_id,note)
      VALUES(v_actor.profile_id,v_staff.staff_id,v_staff.name,CASE WHEN v_created THEN '新增' ELSE '修改' END,'schedule',v_id,
        'FOR-e Dorm 同步宿管會議日期、時間、會議室及與會人員。');
  END IF;
  RETURN jsonb_build_object('ok',true,'status',200,'booking',jsonb_build_object(
    'sourceId',v_source,'scheduleId',v_id,'room',v_room,'startTime',to_char(v_start,'HH24:MI'),'endTime',to_char(v_end,'HH24:MI'),
    'date',to_char(v_date,'YYYY-MM-DD'),'participants',v_people,'syncedAt',now()));
END
$bridge$;
REVOKE ALL ON FUNCTION public.for_e_dorm_meeting_bridge(text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.for_e_dorm_meeting_bridge(text,jsonb) TO service_role;
