-- Add verified notification metadata; no existing schedules or subscriptions modified.
alter table public.push_schedule_events add column if not exists changed_fields text[] not null default '{}', add column if not exists previous_timing jsonb, add column if not exists previous_assignees jsonb;
create or replace function for_e_push_private.capture_schedule_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  kind text;
  changes text[] := '{}';
  old_timing jsonb;
begin
  if actor is null then return new; end if;
  if tg_op = 'INSERT' then
    if new.deleted_at is not null or coalesce(new.is_cancelled,false) then return new; end if;
    kind := 'created';
  elsif not coalesce(old.is_cancelled,false) and coalesce(new.is_cancelled,false) then
    kind := 'cancelled';
  elsif new.deleted_at is null and not coalesce(new.is_cancelled,false)
    and row(old.category,old.schedule_type,old.sub_type,old.sub_type_note,old.title,old.content,old.description,old.start_date,old.end_date,old.time_type,old.start_time,old.end_time,old.customer_name,old.location_name,old.address,old.car_no,old.is_follow_up,old.follow_up_date,old.follow_up_time,old.need_service_record)
    is distinct from
    row(new.category,new.schedule_type,new.sub_type,new.sub_type_note,new.title,new.content,new.description,new.start_date,new.end_date,new.time_type,new.start_time,new.end_time,new.customer_name,new.location_name,new.address,new.car_no,new.is_follow_up,new.follow_up_date,new.follow_up_time,new.need_service_record) then
    kind := 'updated';
  else return new;
  end if;
  if kind='updated' then
    if row(old.start_date,old.end_date,old.time_type,old.start_time,old.end_time) is distinct from row(new.start_date,new.end_date,new.time_type,new.start_time,new.end_time) then
      changes := array_append(changes,'日期／時間');
      old_timing := jsonb_build_object('start_date',old.start_date,'end_date',old.end_date,'start_time',old.start_time,'end_time',old.end_time,'time_type',old.time_type);
    end if;
    if old.title is distinct from new.title then changes:=array_append(changes,'標題'); end if;
    if row(old.location_name,old.address) is distinct from row(new.location_name,new.address) then changes:=array_append(changes,'地點'); end if;
    if cardinality(changes)=0 or row(old.category,old.schedule_type,old.sub_type,old.sub_type_note,old.content,old.description,old.customer_name,old.car_no,old.is_follow_up,old.follow_up_date,old.follow_up_time,old.need_service_record) is distinct from row(new.category,new.schedule_type,new.sub_type,new.sub_type_note,new.content,new.description,new.customer_name,new.car_no,new.is_follow_up,new.follow_up_date,new.follow_up_time,new.need_service_record) then changes:=array_append(changes,'行程內容'); end if;
  end if;
  insert into public.push_schedule_events(schedule_id,actor_profile_id,event_type,changed_fields,previous_timing)
    values(new.schedule_id,actor,kind,changes,old_timing);
  return new;
exception when others then
  -- Notification bookkeeping must not interfere with the original schedule save.
  raise warning 'FOR-e push event capture failed: %', sqlstate;
  return new;
end;
$$;
revoke all on function for_e_push_private.capture_schedule_change() from public, anon, authenticated;

create or replace function for_e_push_private.capture_assignee_change()
returns trigger language plpgsql security definer set search_path='' as $$
declare actor uuid := auth.uid(); sid uuid; prior uuid; snapshot jsonb;
begin
  if actor is null then if tg_op='DELETE' then return old; else return new; end if; end if;
  if tg_op='UPDATE' and row(old.staff_id,old.assignee_type,old.deleted_at) is not distinct from row(new.staff_id,new.assignee_type,new.deleted_at) then if tg_op='DELETE' then return old; else return new; end if; end if;
  if tg_op='DELETE' then sid:=old.schedule_id; if old.deleted_at is not null then if tg_op='DELETE' then return old; else return new; end if; end if;
  else sid:=new.schedule_id; if tg_op='INSERT' and new.deleted_at is not null then if tg_op='DELETE' then return old; else return new; end if; end if; end if;
  if not exists(select 1 from public.schedules s where s.schedule_id=sid and s.deleted_at is null and not coalesce(s.is_cancelled,false)) then if tg_op='DELETE' then return old; else return new; end if; end if;
  select coalesce(jsonb_agg(v order by v), '[]'::jsonb) into snapshot from (
    select distinct staff_id::text || ':' || coalesce(assignee_type,'executor') as v
    from public.schedule_assignees where schedule_id=sid and deleted_at is null
      and coalesce(assignee_type,'executor') in ('executor','follow_up','admin_notice') and staff_id is not null
  ) a;
  select event_id into prior from public.push_schedule_events where schedule_id=sid and actor_profile_id=actor and claimed_at is null and occurred_at>clock_timestamp()-interval '5 minutes' and event_type in ('created','updated') order by occurred_at desc,event_id desc limit 1;
  if prior is not null then
    update public.push_schedule_events set previous_assignees=coalesce(previous_assignees,snapshot) where event_id=prior;
  else
    insert into public.push_schedule_events(schedule_id,actor_profile_id,event_type,changed_fields,previous_assignees) values(sid,actor,'updated','{}',snapshot);
  end if;
  if tg_op='DELETE' then return old; else return new; end if;
exception when others then raise warning 'FOR-e push assignee event capture failed: %',sqlstate; if tg_op='DELETE' then return old; else return new; end if;
end;
$$;
revoke all on function for_e_push_private.capture_assignee_change() from public,anon,authenticated;
create trigger for_e_push_capture_assignee before insert or update or delete on public.schedule_assignees for each row execute function for_e_push_private.capture_assignee_change();
