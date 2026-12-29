-- Taiwan dates from src/holiday-calendar.js (TW only). Keep original evaluation due dates.
create table visit_private.tw_days_off(day_off date primary key);
insert into visit_private.tw_days_off values ('2026-01-01'),('2026-02-15'),('2026-02-16'),('2026-02-17'),('2026-02-18'),('2026-02-19'),('2026-02-20'),('2026-02-27'),('2026-02-28'),('2026-04-03'),('2026-04-04'),('2026-04-05'),('2026-04-06'),('2026-05-01'),('2026-06-19'),('2026-09-25'),('2026-09-28'),('2026-10-09'),('2026-10-10'),('2026-10-25'),('2026-10-26'),('2026-12-25'),('2027-01-01'),('2027-02-04'),('2027-02-05'),('2027-02-06'),('2027-02-07'),('2027-02-08'),('2027-02-09'),('2027-02-10'),('2027-02-28'),('2027-03-01'),('2027-04-04'),('2027-04-05'),('2027-04-06'),('2027-04-30'),('2027-05-01'),('2027-06-09'),('2027-09-15'),('2027-09-28'),('2027-10-10'),('2027-10-11'),('2027-10-25'),('2027-12-24'),('2027-12-25'),('2027-12-31');
create function visit_private.previous_workday(d date) returns date
language plpgsql stable strict set search_path=pg_catalog as $$
begin
 while extract(isodow from d)>5 or exists(select 1 from visit_private.tw_days_off where day_off=d) loop
  d:=d-1;
 end loop;
 return d;
end $$;
create function visit_private.first_workday(d date) returns date
language plpgsql stable strict set search_path=pg_catalog as $$
begin
 while visit_private.previous_workday(d)<>d loop d:=d+1;end loop;
 return d;
end $$;

create or replace function public.sync_evaluation_visits(p jsonb) returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
 y int:=(p->>'year')::int; t text:=p->>'target'; act text:=p->>'action'; day date:=(now() at time zone 'Asia/Taipei')::date;
 creator public.profiles%rowtype; r record; b record; k uuid; errors jsonb:='[]'; plans jsonb:='[]'; added int:=0; old int:=0;
 staff_names text; total int; caption text; memo text; first_day date; last_day date; reminder date; boss public.staff%rowtype;
begin
 if act not in ('book','preview','list') or t not in ('worker','employer') then raise exception 'invalid';end if;
 if act<>'list' then
  perform pg_advisory_xact_lock(860221041);
  select * into creator from public.profiles where status='啟用' and deleted_at is null and staff_id is not null and
   (lower(email)=lower(p->>'email') or name=case when p->>'actor'='若儀' then '蘇若儀' else p->>'actor' end)
   order by (lower(email)=lower(p->>'email')) desc nulls last limit 1;
  if creator.profile_id is null then return jsonb_build_object('error','找不到您的啟用中行事曆帳號');end if;
  perform 1 from public.schedules s where exists(select from visit_private.items i where i.yr=y and i.audience=t and i.sid=s.schedule_id) order by s.schedule_id for update;
  create temp table candidates_work on commit drop as
   select i.*,s.customer_name company,s.start_date original,false fresh, false changed
   from visit_private.items i join public.schedules s on s.schedule_id=i.sid
   where i.yr=y and i.audience=t and s.deleted_at is null and not coalesce(s.is_cancelled,false) and s.status<>'取消'
   and not coalesce(s.is_completed,false) and s.status='未完成' and s.start_time is null and s.time_type='不指定';
  create index on candidates_work(company_key,manager);
  create index on candidates_work(sid);
  for r in
   select x.*,a.staff_id tr,m.staff_id mgr from jsonb_to_recordset(p->'items') as x(id text,num int,due date,"from" date,key text,company text,team text,staff text,name text,visit bool)
   left join lateral (select (array_agg(staff_id))[1] staff_id from public.staff where deleted_at is null and status='啟用' and role='翻譯' and trim(name)=x.staff having count(*)=1) a on true
   left join public.staff m on m.name=case x.team when '營一' then '劉月琪' when '營二' then '陳可軒' end and m.department_name=case x.team when '營一' then '營運一部' else '營運二部' end and m.role='主管' and m.status='啟用' and m.deleted_at is null
   where x.due>day and x."from"<=x.due order by x.due,x.id,x.num
  loop
   if exists(select from visit_private.items i join public.schedules s on s.schedule_id=i.sid where i.yr=y and i.audience=t and i.case_id=r.id and i.slot=r.num and s.deleted_at is null and not coalesce(s.is_cancelled,false) and s.status<>'取消') then old:=old+1;continue;end if;
   if r.tr is null or r.mgr is null or coalesce(r.key,'')='' or coalesce(r.company,'')='' then
    errors:=errors||jsonb_build_array(r.company||' · '||r.name||' · '||case when r.tr is null then '翻譯待核對 '||coalesce(r.staff,'') when r.mgr is null then '主管待核對' else '雇主待核對' end);continue;
   end if;
   if visit_private.previous_workday(r.due)<r."from" then
    errors:=errors||jsonb_build_array(r.company||' · '||r.name||' · 期限內沒有可約工作日');continue;
   end if;
   select sid into k from candidates_work where company_key=r.key and manager=r.mgr
    group by sid having greatest(max(earliest),r."from")<=visit_private.previous_workday(least(min(due),r.due)) and not bool_or(case_id=r.id)
    order by min(due),sid limit 1;
   k:=coalesce(k,gen_random_uuid());
   insert into candidates_work values(k,y,t,r.id,r.num,r.due,r."from",r.key,r.name,r.tr,r.mgr,r.visit,r.company,null,true,true);
   added:=added+1;
  end loop;
  for b in select sid,manager,min(company) company,min(original) original,min(due) d,max(earliest) f,count(*) n,bool_or(visit) personal,count(*) filter(where fresh) new_count
    from candidates_work group by sid,manager having bool_or(changed) order by min(due),min(company) loop
   select * into boss from public.staff where staff_id=b.manager;
   select string_agg(distinct st.name,'、') into staff_names from candidates_work w join public.staff st on st.staff_id=w.translator where w.sid=b.sid;
   first_day:=visit_private.first_workday(b.f);
   last_day:=visit_private.previous_workday(b.d);
   reminder:=least(b.original,visit_private.previous_workday(greatest(day,b.d-14)));
   if reminder<day and b.original is null then
    errors:=errors||jsonb_build_array(b.company||' · 提醒日已過，今日是假日，請於工作日安排');added:=added-b.new_count;continue;
   end if;
   caption:=b.company||'｜'||case when t='employer' then '雇主' else '' end||case when b.personal then '定期親訪' else '定期服務' end||' · '||b.n||'人';
   memo:='共同可約期間 '||first_day||' ～ '||last_day||E'\n翻譯 '||staff_names||'　主管 '||boss.name;
   plans:=plans||jsonb_build_array(jsonb_build_object('title',caption,'date',reminder,'from',first_day,'due',last_day,'staff',staff_names,'boss',boss.name,'append',b.original is not null,'count',b.new_count));
   if act='book' then
    if b.original is null then
     insert into public.schedules(schedule_id,creator_profile_id,creator_staff_id,creator_name,department_id,department_name,category,schedule_type,title,content,description,start_date,end_date,time_type,customer_name,card_color,need_service_record)
     values(b.sid,creator.profile_id,creator.staff_id,creator.name,boss.department_id,boss.department_name,'服務行程','服務行程','(待約) '||caption,memo,'評鑑定期服務',reminder,reminder,'不指定',b.company,'#FFAB38',false);
    else
     update public.schedules set title='(待約) '||caption,content=memo,start_date=reminder,end_date=reminder where schedule_id=b.sid;
    end if;
    insert into public.schedule_assignees(schedule_id,staff_id,staff_name,department_id,department_name,position,assignee_type)
    select b.sid,st.staff_id,st.name,st.department_id,st.department_name,st.position,'executor' from public.staff st
    where (st.staff_id=b.manager or st.staff_id in (select w.translator from candidates_work w where w.sid=b.sid))
    and not exists(select from public.schedule_assignees a where a.schedule_id=b.sid and a.staff_id=st.staff_id and a.deleted_at is null) on conflict (schedule_id,staff_id,assignee_type) do update set deleted_at=null;
    insert into visit_private.items select sid,yr,audience,case_id,slot,due,earliest,company_key,worker,translator,manager,visit from candidates_work where sid=b.sid and fresh
    on conflict (yr,audience,case_id,slot) do update set sid=excluded.sid,due=excluded.due,earliest=excluded.earliest,company_key=excluded.company_key,worker=excluded.worker,translator=excluded.translator,manager=excluded.manager,visit=excluded.visit;
   end if;
  end loop;
 end if;
 return jsonb_build_object('plans',plans,'errors',errors,'added',added,'skipped',old,'links',coalesce((
 select jsonb_agg(jsonb_build_object('id',i.case_id,'num',i.slot,'due',i.due,'date',s.start_date,'time',to_char(s.start_time,'HH24:MI'),'sid',s.schedule_id))
 from visit_private.items i join public.schedules s on s.schedule_id=i.sid where i.yr=y and i.audience=t and s.deleted_at is null and not coalesce(s.is_cancelled,false) and s.status<>'取消'),'[]'));
end $$;
revoke all on function public.sync_evaluation_visits(jsonb) from public,anon,authenticated;
grant execute on function public.sync_evaluation_visits(jsonb) to service_role;

create or replace function public.visit_appointment(sid_in uuid, at_day date default null, at_time time default null, expected_stamp timestamptz default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare s public.schedules%rowtype; f date; d date; people jsonb;
begin
 select * into s from public.schedules where schedule_id=sid_in and deleted_at is null and status<>'取消' and not coalesce(is_cancelled,false) for update;
 if not found or not exists(select from public.profiles p where p.profile_id=auth.uid() and p.status='啟用' and p.deleted_at is null and
 (p.role='管理員' or p.profile_id=s.creator_profile_id or exists(select from public.schedule_assignees a where a.schedule_id=sid_in and a.staff_id=p.staff_id and a.deleted_at is null))) then raise exception 'forbidden';end if;
 select max(i.earliest),min(i.due),jsonb_agg(jsonb_build_object('name',i.worker,'slot',i.slot,'due',i.due,'staff',st.name,'visit',i.visit) order by i.due,i.worker)
 into f,d,people from visit_private.items i join public.staff st on st.staff_id=i.translator where i.sid=sid_in;
 if d is null then raise exception 'not linked';end if;
 if at_day is not null then
  at_day:=visit_private.previous_workday(at_day);
  if at_time is null or at_day not between f and d or at_day<(now() at time zone 'Asia/Taipei')::date or s.status<>'未完成' or s.is_completed or s.updated_at is distinct from expected_stamp then raise exception '請更新行程並核對日期';end if;
  update public.schedules set start_date=at_day,end_date=at_day,time_type='指定時間',start_time=at_time,end_time=null,title=replace(title,'(待約) ','(已確認) '),card_color='#4677DA',updated_at=now() where schedule_id=sid_in;
 end if;
 return jsonb_build_object('from',f,'due',d,'workEnd',visit_private.previous_workday(d),'workStart',visit_private.first_workday(f),'offDays',(select coalesce(jsonb_agg(day_off),'[]') from visit_private.tw_days_off where day_off between f and d),'people',people,'stamp',s.updated_at,'date',s.start_date,'time',to_char(s.start_time,'HH24:MI'));
end $$;
revoke all on function public.visit_appointment(uuid,date,time,timestamptz) from public,anon;
grant execute on function public.visit_appointment(uuid,date,time,timestamptz) to authenticated;

-- Bring future pending reminders into line without moving any confirmed visit.
with batches as (
 select sid,visit_private.first_workday(max(earliest)) f,visit_private.previous_workday(min(due)) d from visit_private.items group by sid
)
update public.schedules s set start_date=visit_private.previous_workday(s.start_date),
 end_date=visit_private.previous_workday(s.start_date),
 content=regexp_replace(s.content,'^共同可約期間 [0-9-]+ ～ [0-9-]+','共同可約期間 '||b.f||' ～ '||b.d)
from batches b where s.schedule_id=b.sid and s.deleted_at is null and not coalesce(s.is_cancelled,false)
 and not coalesce(s.is_completed,false) and s.status='未完成' and s.start_time is null and s.time_type='不指定'
 and s.title like '(待約)%' and b.f<=b.d and s.description='評鑑定期服務'
 and visit_private.previous_workday(s.start_date)>=(now() at time zone 'Asia/Taipei')::date
 and (s.start_date<>visit_private.previous_workday(s.start_date) or s.content not like '共同可約期間 '||b.f||' ～ '||b.d||'%');

