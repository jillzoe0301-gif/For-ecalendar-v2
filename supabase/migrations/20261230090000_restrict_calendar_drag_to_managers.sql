-- Limit long-press calendar reassignment to supervisors and administrators.
CREATE OR REPLACE FUNCTION public.for_e_reassign_calendar_schedule(schedule_id_in uuid, occurrence_in date, from_staff_in uuid, to_staff_in uuid, mode_in text, expected_updated_at_in timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  if actor is null
    or coalesce(public.for_e_current_role(), '') not in ('主管', '管理員')
    or not public.for_e_is_active_profile()
    or not public.for_e_can_write_schedule_by_id(schedule_id_in::text) then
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
$function$;
