create table visit_private.roster(case_id text primary key,staff_name text,revision bigint not null,changed_at timestamptz default clock_timestamp());
create table visit_private.transfers(id uuid primary key default gen_random_uuid(),sid uuid,case_id text,slot int,previous uuid,replacement uuid,roster_name text,actor uuid,moved_at timestamptz default clock_timestamp());
create index on visit_private.transfers(sid,case_id,slot,moved_at desc);
create view visit_private.available as
select st.* from public.staff st where st.status='啟用' and st.deleted_at is null and st.role='翻譯'
and exists(select from public.profiles pf where pf.staff_id=st.staff_id and pf.deleted_at is null and pf.status='啟用' and pf.role='翻譯');
create view visit_private.review as
select i.*,coalesce(st.name,a.staff_name,'原翻譯') old_name,r.staff_name roster_name,s.title,s.start_date,s.start_time,s.updated_at,
case when st.staff_id is null or st.deleted_at is not null or st.status is distinct from '啟用' then '原翻譯已離職或停用'
 when st.role is distinct from '翻譯' then '原翻譯已調職'
 when av.staff_id is null then '翻譯帳號已停用或異動'
 when a.staff_id is null then '原行程指派已異動'
 when a.department_id is distinct from st.department_id then '原翻譯已調部門'
 when r.revision is not null and r.staff_name is distinct from case when h.moved_at is null or r.changed_at>h.moved_at then trim(st.name) else h.roster_name end and r.staff_name is distinct from trim(st.name)
 then case when r.staff_name is null then '評鑑名單已異動' when r.staff_name='' then '評鑑名單未指定翻譯' else '名單改派 '||r.staff_name end
 end reason
from visit_private.items i join public.schedules s on s.schedule_id=i.sid
left join public.staff st on st.staff_id=i.translator
left join visit_private.available av on av.staff_id=i.translator
left join public.schedule_assignees a on a.schedule_id=i.sid and a.staff_id=i.translator and a.assignee_type='executor' and a.deleted_at is null
left join visit_private.roster r on r.case_id=i.case_id
left join lateral (select roster_name,moved_at from visit_private.transfers x where x.sid=i.sid and x.case_id=i.case_id and x.slot=i.slot and x.replacement=i.translator order by moved_at desc limit 1) h on true
where s.deleted_at is null and not coalesce(s.is_completed,false) and not coalesce(s.is_cancelled,false) and s.status not in ('已完成','取消');

create function public.visit_watch_sync(p jsonb,roster_data jsonb) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare result jsonb; reports jsonb;
begin
 if p->>'action'='roster' then result:='{"links":[]}'::jsonb;
 else result:=public.sync_evaluation_visits(p);end if;
 if roster_data->>'revision' is not null then
  insert into visit_private.roster(case_id,staff_name,revision)
  select distinct i.case_id,roster_data->'staff'->>i.case_id,(roster_data->>'revision')::bigint
  from visit_private.items i join public.schedules s on s.schedule_id=i.sid where s.deleted_at is null and s.status not in ('已完成','取消')
  order by 1 on conflict(case_id) do update set staff_name=excluded.staff_name,revision=excluded.revision,changed_at=case when visit_private.roster.staff_name is distinct from excluded.staff_name then clock_timestamp() else visit_private.roster.changed_at end
  where visit_private.roster.revision<excluded.revision;
 end if;
 select jsonb_agg(jsonb_build_object('id',v.case_id,'num',v.slot,'reason',v.reason,'staff',v.old_name,'next',v.roster_name)) into reports
 from visit_private.review v where v.yr=(p->>'year')::int and v.audience=p->>'target' and v.reason is not null;
 return result||jsonb_build_object('alerts',coalesce(reports,'[]'));
end $$;
revoke all on function public.visit_watch_sync(jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.visit_watch_sync(jsonb,jsonb) to service_role;

create function public.visit_transfer_alerts() returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare me public.profiles%rowtype; pending jsonb;
begin
 select * into me from public.profiles where profile_id=auth.uid() and deleted_at is null and status='啟用' and role in ('主管','管理員');
 if not found then return '{"rows":[]}'::jsonb;end if;
 select jsonb_agg(jsonb_build_object('sid',sid,'caseId',case_id,'slot',slot,'title',title,'date',start_date,'time',to_char(start_time,'HH24:MI'),'worker',worker,'old',old_name,'reason',reason,'next',roster_name,'original',translator,'stamp',updated_at) order by start_date,sid,worker)
 into pending from visit_private.review where reason is not null and (me.role='管理員' or manager=me.staff_id);
 if pending is null then return '{"rows":[]}'::jsonb;end if;
 return jsonb_build_object('rows',pending,'choices',(select coalesce(jsonb_agg(jsonb_build_object('id',staff_id,'name',name,'dept',department_name) order by department_name,name),'[]') from visit_private.available));
end $$;
revoke all on function public.visit_transfer_alerts() from public,anon;
grant execute on function public.visit_transfer_alerts() to authenticated;

create function public.visit_transfer(sid_in uuid,moves jsonb) returns int language plpgsql security definer set search_path=pg_catalog as $$
declare me public.profiles%rowtype;s public.schedules%rowtype;v visit_private.review%rowtype;n visit_private.available%rowtype; m jsonb; cnt int:=0; names text;old_ids uuid[]:='{}';
begin
 select * into me from public.profiles where profile_id=auth.uid() and deleted_at is null and status='啟用' and role in ('管理員','主管');
 if not found or jsonb_typeof(moves) is distinct from 'array' or jsonb_array_length(moves)=0 then raise exception 'forbidden';end if;
 perform pg_advisory_xact_lock(860221041);
 select * into strict s from public.schedules where schedule_id=sid_in for update;
 for m in select value from jsonb_array_elements(moves) loop
  select * into strict v from visit_private.review where sid=sid_in and case_id=m->>'caseId' and slot=(m->>'slot')::int and reason is not null and (me.role='管理員' or manager=me.staff_id);
  if v.translator::text is distinct from m->>'original' or v.updated_at is distinct from (m->>'stamp')::timestamptz or v.reason is distinct from m->>'reason' or v.roster_name is distinct from m->>'next' then raise exception '行程已更新';end if;
  select * into strict n from visit_private.available where staff_id=(m->>'to')::uuid and staff_id<>v.translator;
  old_ids:=array_append(old_ids,v.translator);
  perform 1 from visit_private.roster where case_id=v.case_id and staff_name is not distinct from v.roster_name for update;
  if not found and exists(select from visit_private.roster where case_id=v.case_id) then raise exception '名單已更新';end if;
  insert into visit_private.transfers(sid,case_id,slot,previous,replacement,roster_name,actor) values(sid_in,v.case_id,v.slot,v.translator,n.staff_id,v.roster_name,auth.uid());
  update visit_private.items set translator=n.staff_id where sid=sid_in and case_id=v.case_id and slot=v.slot;
  insert into public.schedule_assignees(schedule_id,staff_id,staff_name,department_id,department_name,position,assignee_type)
   values(sid_in,n.staff_id,n.name,n.department_id,n.department_name,n.position,'executor')
   on conflict(schedule_id,staff_id,assignee_type) do update set deleted_at=null,staff_name=excluded.staff_name,department_id=excluded.department_id,department_name=excluded.department_name,position=excluded.position;
  cnt:=cnt+1;
 end loop;
 update public.schedule_assignees a set deleted_at=now() where a.schedule_id=sid_in and a.staff_id=any(old_ids) and a.deleted_at is null and a.assignee_type='executor'
 and not exists(select from visit_private.items i where i.sid=sid_in and a.staff_id in (i.translator,i.manager));
 select string_agg(distinct st.name,'、') into names from visit_private.items i join public.staff st on st.staff_id=i.translator where i.sid=sid_in;
 update public.schedules set content=regexp_replace(content,'翻譯 [^　]*　主管 ','翻譯 '||names||'　主管 '),updated_at=clock_timestamp() where schedule_id=sid_in;
 return cnt;
end $$;
revoke all on function public.visit_transfer(uuid,jsonb) from public,anon;
grant execute on function public.visit_transfer(uuid,jsonb) to authenticated;
