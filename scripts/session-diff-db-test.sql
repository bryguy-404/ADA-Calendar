-- Fictional local-only data. Every row and queue change rolls back.
-- Saves rewrite only the sessions that changed; completed history stays in place.
begin;
set local statement_timeout='60s';
do $$
declare
  ws uuid:=gen_random_uuid(); owner_id uuid:=gen_random_uuid();
  d date:=(date_trunc('week',now() at time zone 'UTC')+interval '7 days')::date; d2 date;
  member public.workspace_members; task_items jsonb; sessions jsonb; proposal_sessions jsonb; version bigint:=5;
  history_rows jsonb; rewritten integer;
begin
  d2:=d+1;
  insert into auth.users(id,email) values(owner_id,owner_id||'@example.invalid');
  task_items:=jsonb_build_array(
    jsonb_build_object('id','task-a','title','FICTIONAL a','clientId','c1','priorityId','normal','category','web','status','planned','estimatedMinutes',180,'remainingMinutes',180,'requesterId',null,'requestedBy','Owner','targetDate',null,'deadline',null,'forecastDate',d::text),
    jsonb_build_object('id','task-b','title','FICTIONAL b','clientId','c1','priorityId','normal','category','web','status','planned','estimatedMinutes',60,'remainingMinutes',60,'requesterId',null,'requestedBy','Owner','targetDate',null,'deadline',null,'forecastDate',d::text));
  insert into public.workspaces(id,version,settings,clients,priorities,items) values(ws,version,
    jsonb_build_object('timeZone','UTC','weekdays',jsonb_build_array(1,2,3,4,5),'dayStart','09:00','dayEnd','17:00','lunchStart','12:00','lunchEnd','12:30','reserveStart','16:00','reserveMinutes',0,'slotMinutes',15,'weeklyDay',5,'weeklyTime','15:00'),
    '[{"id":"c1","name":"Fictional client","aliases":[]}]','[{"id":"normal","label":"Normal","rank":2}]',task_items);
  insert into public.workspace_members(workspace_id,user_id,name,email,role,receive_updates) values(ws,owner_id,'Owner',owner_id||'@example.invalid','owner',false);
  select * into member from public.workspace_members where user_id=owner_id;
  -- 200 completed past sessions plus three future bookings.
  sessions:=(select jsonb_agg(jsonb_build_object('id','past-'||n,'workItemId','task-a',
      'start',to_char(timestamptz '2026-01-05 09:00Z'+make_interval(days=>n),'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'end',to_char(timestamptz '2026-01-05 10:00Z'+make_interval(days=>n),'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'status','completed','protected',false,'usesReserve',false)) from generate_series(1,200) n)
    ||jsonb_build_array(
      jsonb_build_object('id','a1','workItemId','task-a','start',to_char(d+time '09:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'end',to_char(d+time '11:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'status','planned','protected',false,'usesReserve',false),
      jsonb_build_object('id','b1','workItemId','task-b','start',to_char(d+time '11:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'end',to_char(d+time '12:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'status','planned','protected',false,'usesReserve',false),
      jsonb_build_object('id','a2','workItemId','task-a','start',to_char(d+time '13:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'end',to_char(d+time '14:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'status','planned','protected',false,'usesReserve',false));
  insert into public.work_sessions(workspace_id,id,work_item_id,starts_at,ends_at,status,body)
    select ws,s->>'id',s->>'workItemId',(s->>'start')::timestamptz,(s->>'end')::timestamptz,s->>'status',s from jsonb_array_elements(sessions) s;
  select jsonb_object_agg(id,ctid::text) into history_rows from public.work_sessions where workspace_id=ws;

  -- 1. Moving one booking rewrites only that row.
  proposal_sessions:=(select jsonb_agg(case when s->>'id'='a2' then s||jsonb_build_object('start',to_char(d2+time '13:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'end',to_char(d2+time '14:00','YYYY-MM-DD"T"HH24:MI:SS"Z"')) else s end) from jsonb_array_elements(sessions) s);
  perform public.commit_schedule_as_actor(member,jsonb_build_object('operationId','op-move-one','baseVersion',version,'actorId',owner_id,'status','ready','requiresApproval',false,'items',task_items,'sessions',proposal_sessions,'blocks','[]'::jsonb,'commands','[]'::jsonb),
    '{"id":"evt-move-one","type":"schedule_changed","summary":["Moved one"],"itemIds":["task-a"]}','[]',null,null);
  version:=version+1;
  select count(*) into rewritten from public.work_sessions where workspace_id=ws and ctid::text<>history_rows->>id;
  if rewritten<>1 then raise exception 'Expected 1 rewritten session, got %',rewritten; end if;
  if (select starts_at from public.work_sessions where workspace_id=ws and id='a2')<>(d2+time '13:00') at time zone 'UTC' then raise exception 'Moved booking not saved'; end if;
  if (select jsonb_agg(body order by id) from public.work_sessions where workspace_id=ws)<>(select jsonb_agg(s order by s->>'id') from jsonb_array_elements(proposal_sessions) s) then raise exception 'Stored sessions differ from the saved schedule'; end if;
  if (select body#>'{after,sessions}' from public.work_events where id='evt-move-one') is null then raise exception 'History lost its after snapshot'; end if;

  -- 2. Two bookings swapping into each other's time still save (changed rows leave before new ones arrive).
  sessions:=proposal_sessions;
  proposal_sessions:=(select jsonb_agg(case s->>'id'
      when 'a1' then s||jsonb_build_object('start',to_char(d+time '10:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'end',to_char(d+time '12:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'))
      when 'b1' then s||jsonb_build_object('start',to_char(d+time '09:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'end',to_char(d+time '10:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'))
      else s end) from jsonb_array_elements(sessions) s);
  perform public.commit_schedule_as_actor(member,jsonb_build_object('operationId','op-swap','baseVersion',version,'actorId',owner_id,'status','ready','requiresApproval',false,'items',task_items,'sessions',proposal_sessions,'blocks','[]'::jsonb,'commands','[]'::jsonb),
    '{"id":"evt-swap","type":"schedule_changed","summary":["Swapped"],"itemIds":["task-a","task-b"]}','[]',null,null);
  version:=version+1;
  if (select jsonb_agg(body order by id) from public.work_sessions where workspace_id=ws)<>(select jsonb_agg(s order by s->>'id') from jsonb_array_elements(proposal_sessions) s) then raise exception 'Swap did not save exactly'; end if;
  select count(*) into rewritten from public.work_sessions where workspace_id=ws and id like 'past-%' and ctid::text<>history_rows->>id;
  if rewritten<>0 then raise exception 'Completed history was rewritten % times',rewritten; end if;

  -- 3. A duplicate session id is still refused, not silently dropped.
  sessions:=proposal_sessions;
  begin
    perform public.commit_schedule_as_actor(member,jsonb_build_object('operationId','op-dup','baseVersion',version,'actorId',owner_id,'status','ready','requiresApproval',false,'items',task_items,
      'sessions',sessions||jsonb_build_array((select s||jsonb_build_object('start',to_char(d2+time '15:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'end',to_char(d2+time '16:00','YYYY-MM-DD"T"HH24:MI:SS"Z"')) from jsonb_array_elements(sessions) s where s->>'id'='b1')),'blocks','[]'::jsonb,'commands','[]'::jsonb),
      '{"id":"evt-dup","type":"schedule_changed","summary":[],"itemIds":[]}','[]',null,null);
    raise exception 'Duplicate session id accepted';
  exception when others then if sqlerrm<>'Duplicate session id' then raise; end if; end;

  -- 4. Overlapping bookings are still rejected by the exclusion constraint.
  begin
    perform public.commit_schedule_as_actor(member,jsonb_build_object('operationId','op-overlap','baseVersion',version,'actorId',owner_id,'status','ready','requiresApproval',false,'items',task_items,
      'sessions',(select jsonb_agg(case when s->>'id'='a2' then s||jsonb_build_object('start',to_char(d+time '09:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'end',to_char(d+time '10:00','YYYY-MM-DD"T"HH24:MI:SS"Z"')) else s end) from jsonb_array_elements(sessions) s),'blocks','[]'::jsonb,'commands','[]'::jsonb),
      '{"id":"evt-overlap","type":"schedule_changed","summary":[],"itemIds":[]}','[]',null,null);
    raise exception 'Overlapping booking accepted';
  exception when exclusion_violation then null; end;

  -- 5. Removing a booking deletes only that row.
  proposal_sessions:=(select jsonb_agg(s) from jsonb_array_elements(sessions) s where s->>'id'<>'a2');
  perform public.commit_schedule_as_actor(member,jsonb_build_object('operationId','op-remove','baseVersion',version,'actorId',owner_id,'status','ready','requiresApproval',false,'items',task_items,'sessions',proposal_sessions,'blocks','[]'::jsonb,'commands','[]'::jsonb),
    '{"id":"evt-remove","type":"schedule_changed","summary":["Removed"],"itemIds":["task-a"]}','[]',null,null);
  if exists(select 1 from public.work_sessions where workspace_id=ws and id='a2') or (select count(*) from public.work_sessions where workspace_id=ws)<>202 then raise exception 'Removal did not save exactly'; end if;
  select count(*) into rewritten from public.work_sessions where workspace_id=ws and id like 'past-%' and ctid::text<>history_rows->>id;
  if rewritten<>0 then raise exception 'Completed history was rewritten'; end if;
  raise notice 'PASS: session diff saves; single-row move, swap, duplicate id, overlap and removal; completed history untouched';
end $$;
rollback;
