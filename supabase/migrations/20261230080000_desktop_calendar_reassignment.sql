alter table public.push_schedule_events add column if not exists reassignment jsonb;

CREATE OR REPLACE FUNCTION public.update_schedule_assignees(target_schedule_id uuid, staff_ids_value uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  my_staff_id uuid;
  my_role text;
  can_update boolean;
  first_staff public.staff%rowtype;
begin
  my_staff_id := public.current_staff_id();
  my_role := public.current_user_role();

  if staff_ids_value is null or array_length(staff_ids_value, 1) is null then
    raise exception '請至少選擇一位執行者';
  end if;

  select exists (
    select 1
    from public.schedules s
    where s.schedule_id = target_schedule_id
      and s.deleted_at is null
      and (
        my_role in ('管理員', '主管', '行政 / 海外')
        or s.creator_staff_id = my_staff_id
      )
  )
  into can_update;

  if not can_update then
    raise exception '沒有權限修改此行程的執行者';
  end if;

  select *
  into first_staff
  from public.staff
  where staff_id = staff_ids_value[1]
    and status = '啟用'
  limit 1;

  if first_staff.staff_id is null then
    raise exception '找不到第一位執行者';
  end if;

  -- 1. 沒有被選到的人，標記為刪除
  update public.schedule_assignees
  set deleted_at = now()
  where schedule_id = target_schedule_id
    and deleted_at is null
    and assignee_type = 'executor'
    and not (staff_id = any(staff_ids_value));

  -- 2. 已存在的人，恢復為有效，避免 duplicate key
  update public.schedule_assignees sa
  set
    deleted_at = null,
    staff_name = s.name,
    department_id = s.department_id,
    department_name = s.department_name,
    position = s.position,
    assignee_type = 'executor'
  from public.staff s
  where sa.schedule_id = target_schedule_id
    and sa.assignee_type = 'executor'
    and sa.staff_id = s.staff_id
    and s.staff_id = any(staff_ids_value)
    and s.status = '啟用';

  -- 3. 真正不存在的人，才新增
  insert into public.schedule_assignees (
    schedule_id,
    staff_id,
    staff_name,
    department_id,
    department_name,
    position,
    assignee_type
  )
  select
    target_schedule_id,
    s.staff_id,
    s.name,
    s.department_id,
    s.department_name,
    s.position,
    'executor'
  from public.staff s
  where s.staff_id = any(staff_ids_value)
    and s.status = '啟用'
    and not exists (
      select 1
      from public.schedule_assignees sa
      where sa.schedule_id = target_schedule_id
        and sa.assignee_type = 'executor'
        and sa.staff_id = s.staff_id
    );

  -- 4. 行程主表部門跟第一位執行者同步
  update public.schedules
  set
    department_id = first_staff.department_id,
    department_name = first_staff.department_name,
    updated_at = now()
  where schedule_id = target_schedule_id;

  insert into public.audit_logs (
    operated_by_profile_id,
    operated_by_staff_id,
    operated_by_name,
    action_type,
    source_type,
    source_id,
    note
  )
  select
    p.profile_id,
    p.staff_id,
    coalesce(p.name, p.email),
    '修改執行者',
    'schedule',
    target_schedule_id,
    'V002-1F-3 修正後：修改行程執行者'
  from public.profiles p
  where p.profile_id = auth.uid();
end;
$function$;

create or replace function public.for_e_reassign_calendar_schedule(
  schedule_id_in uuid, occurrence_in date, from_staff_in uuid, to_staff_in uuid,
  mode_in text, expected_updated_at_in timestamptz default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  source_row public.schedules%rowtype;
  copy_row public.schedules%rowtype;
  target_staff public.staff%rowtype;
  original public.schedule_assignees%rowtype;
  target_id uuid;
  after_id uuid;
  prior_date date;
  next_date date;
  matches_date boolean;
  recurrence text;
  week_note text;
  month_day integer;
  weekdays text[] := array['週日','週一','週二','週三','週四','週五','週六'];
  actor uuid := auth.uid();
begin
  if actor is null or not public.for_e_is_active_profile() or not public.for_e_can_write_schedule_by_id(schedule_id_in::text) then
    raise exception '沒有權限轉派此行程' using errcode='42501';
  end if;
  if mode_in is null or mode_in not in ('transfer','track','shared') or from_staff_in is null or to_staff_in is null or from_staff_in=to_staff_in or occurrence_in is null then
    raise exception '請選擇不同的接手人員';
  end if;

  select * into source_row from public.schedules where schedule_id=schedule_id_in for update;
  if not found or source_row.deleted_at is not null or source_row.is_cancelled or source_row.is_completed
     or source_row.status in ('已完成','完成','已取消','取消','已結案','已刪除','刪除') then
    raise exception '此行程已取消或完成，請重新整理';
  end if;
  if expected_updated_at_in is not null and expected_updated_at_in is distinct from source_row.updated_at then
    raise exception '行程已有異動，請重新整理後再轉派';
  end if;
  if source_row.category='會議室預約'
    or source_row.schedule_type in ('會議室預約','外務日','請假','返鄉')
    or coalesce(source_row.sub_type,'') in ('外務日','請假','返鄉')
    or exists(select 1 from visit_private.items where sid=schedule_id_in)
    or exists(select 1 from public.flight_return_links where schedule_id=schedule_id_in)
    or exists(select 1 from for_e_dorm_bridge.booking_links where schedule_id=schedule_id_in) then
    raise exception '此行程請從原功能頁面異動';
  end if;

  select * into original from public.schedule_assignees
    where schedule_id=schedule_id_in and staff_id=from_staff_in and assignee_type='executor' and deleted_at is null;
  if not found then raise exception '原執行者已有異動，請重新整理'; end if;
  select * into target_staff from public.staff where staff_id=to_staff_in and status='啟用' and deleted_at is null;
  if not found then raise exception '接手人員目前未啟用'; end if;
  if mode_in='shared' and exists(select 1 from public.schedule_assignees where schedule_id=schedule_id_in and staff_id=to_staff_in and assignee_type='executor' and deleted_at is null) then
    raise exception '這位同仁已是共同執行者';
  end if;

  recurrence := coalesce(nullif(trim(substring(source_row.sub_type_note from '行程模式：([^｜；]+)')),''),'單日');
  week_note := substring(source_row.sub_type_note from '重複星期：([^｜]+)');
  month_day := coalesce(substring(source_row.sub_type_note from '每月[[:space:]]*([0-9]{1,2})[[:space:]]*號')::integer,extract(day from source_row.start_date)::integer);
  if occurrence_in < source_row.start_date or occurrence_in > coalesce(source_row.end_date,source_row.start_date)
     or coalesce(source_row.end_date,source_row.start_date)-source_row.start_date > 3660 then
    raise exception '找不到這一日的行程';
  end if;

  select max(d) filter(where d<occurrence_in), min(d) filter(where d>occurrence_in), coalesce(bool_or(d=occurrence_in),false)
  into prior_date,next_date,matches_date
  from (
    select source_row.start_date+n as d from generate_series(0,coalesce(source_row.end_date,source_row.start_date)-source_row.start_date) n
  ) dates
  where case recurrence
    when '連續日期' then true
    when '每週重複' then case
      when coalesce(week_note,'') ~ '週[一二三四五六日]' then position(weekdays[extract(dow from d)::integer+1] in week_note)>0
      else extract(dow from d)=extract(dow from source_row.start_date) end
    when '每月重複' then extract(day from d)=month_day
    else d=source_row.start_date end;

  if not matches_date then raise exception '找不到這一日的行程'; end if;
  target_id := schedule_id_in;
  if prior_date is not null or next_date is not null then
    copy_row := source_row;
    target_id := gen_random_uuid();
    copy_row.schedule_id := target_id;
    copy_row.start_date := occurrence_in;
    copy_row.end_date := occurrence_in;
    copy_row.sub_type_note := '行程模式：單日' || coalesce('｜' || nullif(array_to_string(array(
      select trim(part) from unnest(string_to_array(coalesce(source_row.sub_type_note,''),'｜')) with ordinality u(part,ord)
      where trim(part)<>'' and trim(part) not like '行程模式：%' order by ord
    ),'｜'),''),'');
    copy_row.created_at := now();
    copy_row.updated_at := now();
    insert into public.schedules select (copy_row).*;

    if prior_date is not null and next_date is not null then
      copy_row := source_row;
      after_id := gen_random_uuid();
      copy_row.schedule_id := after_id;
      copy_row.start_date := next_date;
      copy_row.created_at := now();
      copy_row.updated_at := now();
      insert into public.schedules select (copy_row).*;
    end if;

    insert into public.schedule_assignees (schedule_id,staff_id,staff_name,department_id,department_name,position,assignee_type)
    select new_id,a.staff_id,a.staff_name,a.department_id,a.department_name,a.position,a.assignee_type
    from public.schedule_assignees a
    cross join unnest(array[target_id,after_id]) new_id
    where a.schedule_id=schedule_id_in and a.deleted_at is null and new_id is not null;

    update public.service_records set schedule_id=target_id, updated_at=now()
    where schedule_id=schedule_id_in and schedule_date=occurrence_in;
    if after_id is not null then
      update public.service_records set schedule_id=after_id, updated_at=now()
      where schedule_id=schedule_id_in and schedule_date>=next_date;
    end if;

    update public.schedules set
      start_date=case when prior_date is null then next_date else start_date end,
      end_date=case when prior_date is not null then prior_date else end_date end,
      updated_at=now()
    where schedule_id=schedule_id_in;
  end if;

  insert into public.schedule_assignees (schedule_id,staff_id,staff_name,department_id,department_name,position,assignee_type)
  values(target_id,target_staff.staff_id,target_staff.name,target_staff.department_id,target_staff.department_name,target_staff.position,'executor')
  on conflict(schedule_id,staff_id,assignee_type) do update set
    deleted_at=null,updated_at=now(),staff_name=excluded.staff_name,department_id=excluded.department_id,
    department_name=excluded.department_name,position=excluded.position;
  update public.schedule_assignees set deleted_at=now(),updated_at=now()
  where schedule_id=target_id and staff_id=to_staff_in and assignee_type='follow_up' and deleted_at is null;

  if mode_in<>'shared' then
    update public.schedule_assignees set deleted_at=now(),updated_at=now()
    where schedule_id=target_id and staff_id=from_staff_in and assignee_type='executor' and deleted_at is null;
    if mode_in='track' then
      insert into public.schedule_assignees (schedule_id,staff_id,staff_name,department_id,department_name,position,assignee_type)
      values(target_id,original.staff_id,original.staff_name,original.department_id,original.department_name,original.position,'follow_up')
      on conflict(schedule_id,staff_id,assignee_type) do update set deleted_at=null,updated_at=now();
    end if;
  end if;

  if source_row.need_service_record then
    insert into public.service_records
      (schedule_id,staff_id,staff_name,department_id,department_name,schedule_date,schedule_type,title,location_name)
    values(target_id,target_staff.staff_id,target_staff.name,target_staff.department_id,target_staff.department_name,
      occurrence_in,source_row.schedule_type,source_row.title,coalesce(source_row.location_name,source_row.customer_name))
    on conflict(schedule_id,staff_id) do nothing;
  end if;

  update public.schedules set updated_at=now() where schedule_id=target_id;

  insert into public.push_schedule_events(schedule_id,actor_profile_id,event_type,changed_fields,reassignment)
  values(target_id,actor,'updated',array['執行／通知人員'],
    jsonb_build_object('from_staff',from_staff_in,'to_staff',to_staff_in,'mode',mode_in));

  insert into public.audit_logs (operated_by_profile_id,operated_by_staff_id,operated_by_name,action_type,source_type,source_id,note)
  select p.profile_id,p.staff_id,coalesce(p.name,p.email),'修改執行者','schedule',target_id,
    case mode_in when 'shared' then '共同執行' when 'track' then '轉派並保留追蹤' else '轉派' end
      || '｜' || occurrence_in || '｜' || coalesce(original.staff_name,'') || ' → ' || target_staff.name
  from public.profiles p where p.profile_id=actor;
  return target_id;
end;
$$;
revoke all on function public.for_e_reassign_calendar_schedule(uuid,date,uuid,uuid,text,timestamptz) from public,anon,authenticated;
grant execute on function public.for_e_reassign_calendar_schedule(uuid,date,uuid,uuid,text,timestamptz) to authenticated;

CREATE OR REPLACE FUNCTION public.for_e_service_record_pending_items(p_staff_id uuid)
 RETURNS TABLE(schedule_id uuid, schedule_date date, schedule_type text, title text, overdue boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with today as (select (now() at time zone 'Asia/Taipei')::date as d)
  select s.schedule_id,s.start_date,coalesce(s.schedule_type,s.category,''),coalesce(s.title,''),s.start_date<=today.d-14
  from public.schedules s cross join today
  where p_staff_id is not null and s.need_service_record is true
    and s.deleted_at is null and not coalesce(s.is_cancelled,false) and s.cancelled_at is null
    and coalesce(s.status,'') not in ('取消','已取消','取消行程','已刪除','刪除','deleted')
    and s.start_date<=today.d
    and btrim(coalesce(s.category,'')) not in ('會議室預約','公務車保養','一般記事','待辦事項','辦件提醒','請假 / 會議 / 活動 / 外訓','證件交付')
    and btrim(coalesce(s.schedule_type,'')) not in ('逃跑通知','轉出追蹤','住變資訊','住變資訊提供','住變資訊通知','轉出通知','驗證提醒','返台提醒','電表提醒','駐廠')
    and (
      exists(select 1 from public.schedule_assignees a where a.schedule_id=s.schedule_id and a.staff_id=p_staff_id and a.deleted_at is null and a.assignee_type='executor')
      or (s.creator_staff_id=p_staff_id and not exists(select 1 from public.schedule_assignees a where a.schedule_id=s.schedule_id and a.staff_id is not null and a.deleted_at is null and a.assignee_type='executor'))
    )
    and not exists(select 1 from public.service_records r where r.schedule_id=s.schedule_id and r.staff_id=p_staff_id and (r.need_submit is false or r.submitted is true or r.submitted_date is not null))
    and (
      exists(select 1 from public.service_records r where r.schedule_id=s.schedule_id and r.staff_id=p_staff_id and coalesce(r.need_submit,true))
      or (
        not coalesce(s.service_record_submitted,false) and s.service_record_submitted_date is null
        and not exists(select 1 from public.service_records r where r.schedule_id=s.schedule_id and r.staff_id is null and (r.need_submit is false or r.submitted is true or r.submitted_date is not null))
      )
    )
  order by s.start_date,s.schedule_id;
$function$;
