-- Fictional local-only data. No provider calls; every row and queue change rolls back.
-- Exercises the SQL side of "requesters may move their own booked work".
begin;
set local statement_timeout='60s';
do $$
declare
  ws uuid:=gen_random_uuid(); owner_id uuid:=gen_random_uuid(); kyle uuid:=gen_random_uuid(); will uuid:=gen_random_uuid();
  d date:=(date_trunc('week',now() at time zone 'UTC')+interval '7 days')::date; d2 date;
  member public.workspace_members; task_items jsonb; sessions jsonb; moved_sessions jsonb; note jsonb; claimed public.notifications; version bigint; batch integer; own_proposal jsonb;
  -- Local helpers are plain expressions so the test needs no extra functions.
  kyle_mail text; owner_mail text; will_mail text;
begin
  d2:=d+1; kyle_mail:=kyle||'@example.invalid'; owner_mail:=owner_id||'@example.invalid'; will_mail:=will||'@example.invalid';
  insert into auth.users(id,email) values(owner_id,owner_mail),(kyle,kyle_mail),(will,will_mail);
  task_items:=jsonb_build_array(
    jsonb_build_object('id','kyle-task','title','FICTIONAL kyle','clientId','c1','priorityId','normal','category','web','status','planned','estimatedMinutes',120,'remainingMinutes',120,'requesterId',kyle,'requestedBy','Kyle','targetDate',null,'deadline',null,'forecastDate',d::text,'updatedAt','2026-01-01T00:00:00Z'),
    jsonb_build_object('id','will-task','title','FICTIONAL will','clientId','c1','priorityId','normal','category','web','status','planned','estimatedMinutes',60,'remainingMinutes',60,'requesterId',will,'requestedBy','Will','targetDate',null,'deadline',null,'forecastDate',d::text,'updatedAt','2026-01-01T00:00:00Z'),
    jsonb_build_object('id','owner-task','title','FICTIONAL owner','clientId','c1','priorityId','normal','category','web','status','planned','estimatedMinutes',120,'remainingMinutes',120,'requesterId',null,'requestedBy','Owner','targetDate',null,'deadline',null,'forecastDate',d::text,'updatedAt','2026-01-01T00:00:00Z'));
  insert into public.workspaces(id,version,settings,clients,priorities,items) values(ws,5,
    jsonb_build_object('timeZone','UTC','weekdays',jsonb_build_array(1,2,3,4,5),'dayStart','09:00','dayEnd','17:00','lunchStart','12:00','lunchEnd','12:30','reserveStart','16:00','reserveMinutes',0,'slotMinutes',15,'weeklyDay',5,'weeklyTime','15:00'),
    '[{"id":"c1","name":"Fictional client","aliases":[]}]','[{"id":"normal","label":"Normal","rank":2}]',task_items);
  insert into public.workspace_members(workspace_id,user_id,name,email,role,receive_updates) values
    (ws,owner_id,'Owner',owner_mail,'owner',true),(ws,kyle,'Kyle',kyle_mail,'requester',false),(ws,will,'Will',will_mail,'requester',false);
  sessions:=jsonb_build_array(
    jsonb_build_object('id','k1','workItemId','kyle-task','start',to_char(d+time '09:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'end',to_char(d+time '11:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'status','planned','protected',false,'usesReserve',false),
    jsonb_build_object('id','w1','workItemId','will-task','start',to_char(d+time '11:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'end',to_char(d+time '12:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'status','planned','protected',false,'usesReserve',false),
    jsonb_build_object('id','o1','workItemId','owner-task','start',to_char(d+time '13:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'end',to_char(d+time '15:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'status','planned','protected',false,'usesReserve',false));
  insert into public.work_sessions(workspace_id,id,work_item_id,starts_at,ends_at,status,body)
    select ws,s->>'id',s->>'workItemId',(s->>'start')::timestamptz,(s->>'end')::timestamptz,s->>'status',s from jsonb_array_elements(sessions) s;
  select * into member from public.workspace_members where user_id=kyle;
  note:=jsonb_build_array(
    jsonb_build_object('id','moved-kyle','recipient',kyle_mail,'subject','Work moved','body','Fixture','kind','moved'),
    jsonb_build_object('id','moved-owner','recipient',owner_mail,'subject','Work moved','body','Fixture','kind','moved'),
    jsonb_build_object('id','update-kyle','recipient',kyle_mail,'subject','Updated','body','Fixture'),
    jsonb_build_object('id','update-will','recipient',will_mail,'subject','Updated','body','Fixture'),
    jsonb_build_object('id','update-owner','recipient',owner_mail,'subject','Updated','body','Fixture'));

  -- 1. A teammate's work cannot be moved.
  moved_sessions:=(select jsonb_agg(case when s->>'id'='w1' then s||jsonb_build_object('start',to_char(d2+time '09:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'end',to_char(d2+time '10:00','YYYY-MM-DD"T"HH24:MI:SS"Z"')) else s end) from jsonb_array_elements(sessions) s);
  begin
    perform public.commit_schedule_as_actor(member,jsonb_build_object('operationId','op-teammate','baseVersion',5,'actorId',kyle,'status','ready','requiresApproval',false,'items',task_items,'sessions',moved_sessions,'blocks','[]'::jsonb,
      'commands',jsonb_build_array(jsonb_build_object('type','move_bookings','sessionIds',jsonb_build_array('w1'),'date',d2::text))),'{"id":"evt-teammate","type":"schedule_changed","summary":[],"itemIds":[]}','[]',null,null);
    raise exception 'Teammate move accepted';
  exception when others then if sqlerrm<>'Requesters can move only their own eligible work' then raise; end if; end;

  -- 2. A move cannot edit anything except dates, add hours, or touch protected time.
  moved_sessions:=(select jsonb_agg(case when s->>'id'='k1' then s||jsonb_build_object('start',to_char(d2+time '09:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'end',to_char(d2+time '11:00','YYYY-MM-DD"T"HH24:MI:SS"Z"')) else s end) from jsonb_array_elements(sessions) s);
  begin
    perform public.commit_schedule_as_actor(member,jsonb_build_object('operationId','op-title','baseVersion',5,'actorId',kyle,'status','ready','requiresApproval',false,
      'items',(select jsonb_agg(case when i->>'id'='kyle-task' then i||'{"title":"Changed"}' else i end) from jsonb_array_elements(task_items) i),'sessions',moved_sessions,'blocks','[]'::jsonb,
      'commands',jsonb_build_array(jsonb_build_object('type','move_bookings','sessionIds',jsonb_build_array('k1'),'date',d2::text))),'{"id":"evt-title","type":"schedule_changed","summary":[],"itemIds":[]}','[]',null,null);
    raise exception 'Title edit accepted';
  exception when others then if sqlerrm<>'Moving work can change only its dates' then raise; end if; end;
  begin
    perform public.commit_schedule_as_actor(member,jsonb_build_object('operationId','op-extra','baseVersion',5,'actorId',kyle,'status','ready','requiresApproval',false,'items',task_items,
      'sessions',moved_sessions||jsonb_build_array(jsonb_build_object('id','extra','workItemId','kyle-task','start',to_char(d2+time '13:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'end',to_char(d2+time '14:00','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'status','planned','protected',false,'usesReserve',false)),'blocks','[]'::jsonb,
      'commands',jsonb_build_array(jsonb_build_object('type','move_bookings','sessionIds',jsonb_build_array('k1'),'date',d2::text))),'{"id":"evt-extra","type":"schedule_changed","summary":[],"itemIds":[]}','[]',null,null);
    raise exception 'Extra hours accepted';
  exception when others then if sqlerrm<>'Moving work must keep each task''s booked hours' then raise; end if; end;
  begin
    update public.work_sessions set body=body||'{"protected":true}' where workspace_id=ws and id='k1';
    perform public.commit_schedule_as_actor(member,jsonb_build_object('operationId','op-protected','baseVersion',5,'actorId',kyle,'status','ready','requiresApproval',false,'items',task_items,
      'sessions',moved_sessions,'blocks','[]'::jsonb,
      'commands',jsonb_build_array(jsonb_build_object('type','move_bookings','sessionIds',jsonb_build_array('k1'),'date',d2::text))),'{"id":"evt-protected","type":"schedule_changed","summary":[],"itemIds":[]}','[]',null,null);
    raise exception 'Protected move accepted';
  exception when others then if sqlerrm<>'Requesters cannot move protected, reserved or recorded bookings' then raise; end if; end;
  begin
    update public.workspaces set items=(select jsonb_agg(case when i->>'id'='kyle-task' then i||'{"category":"software"}' else i end) from jsonb_array_elements(task_items) i) where id=ws;
    perform public.commit_schedule_as_actor(member,jsonb_build_object('operationId','op-software','baseVersion',5,'actorId',kyle,'status','ready','requiresApproval',false,
      'items',(select jsonb_agg(case when i->>'id'='kyle-task' then i||'{"category":"software"}' else i end) from jsonb_array_elements(task_items) i),'sessions',moved_sessions,'blocks','[]'::jsonb,
      'commands',jsonb_build_array(jsonb_build_object('type','move_bookings','sessionIds',jsonb_build_array('k1'),'date',d2::text))),'{"id":"evt-software","type":"schedule_changed","summary":[],"itemIds":[]}','[]',null,null);
    raise exception 'Software move accepted';
  exception when others then if sqlerrm<>'Requesters can move only their own eligible work' then raise; end if; end;
  -- Mixing a move with any other command keeps the original new-work-only rule.
  begin
    perform public.commit_schedule_as_actor(member,jsonb_build_object('operationId','op-mixed','baseVersion',5,'actorId',kyle,'status','ready','requiresApproval',false,'items',task_items,'sessions',moved_sessions,'blocks','[]'::jsonb,
      'commands',jsonb_build_array(jsonb_build_object('type','move_bookings','sessionIds',jsonb_build_array('k1'),'date',d2::text),jsonb_build_object('type','status','itemId','kyle-task','status','completed'))),'{"id":"evt-mixed","type":"schedule_changed","summary":[],"itemIds":[]}','[]',null,null);
    raise exception 'Mixed command accepted';
  exception when others then if sqlerrm<>'Requesters cannot move existing sessions' then raise; end if; end;
  if (select w.version from public.workspaces w where id=ws)<>5 or exists(select 1 from public.work_events where workspace_id=ws) then raise exception 'A refused move changed the calendar'; end if;

  -- 3. The requester's own move saves, with a new due date, and queues only the what-moved email.
  own_proposal:=jsonb_build_object('operationId','op-own','baseVersion',5,'actorId',kyle,'status','ready','requiresApproval',false,
    'items',(select jsonb_agg(case when i->>'id'='kyle-task' then i||jsonb_build_object('targetDate',d2::text,'forecastDate',d2::text,'updatedAt','2026-01-02T00:00:00Z') else i end) from jsonb_array_elements(task_items) i),
    'sessions',moved_sessions,'blocks','[]'::jsonb,
    'commands',jsonb_build_array(jsonb_build_object('type','move_bookings','sessionIds',jsonb_build_array('k1'),'date',d2::text,'dueDate',d2::text)));
  version:=public.commit_schedule_as_actor(member,own_proposal,'{"id":"evt-own","type":"schedule_changed","summary":[],"itemIds":["kyle-task"]}',note,null,null);
  if version<>6 or (select starts_at from public.work_sessions where workspace_id=ws and id='k1')<>(d2+time '09:00') at time zone 'UTC' then raise exception 'Own move not saved'; end if;
  if (select body from public.work_sessions where workspace_id=ws and id='w1')<>sessions->1 or (select body from public.work_sessions where workspace_id=ws and id='o1')<>sessions->2 then raise exception 'Other bookings changed'; end if;
  if (select kind from public.notifications where workspace_id=ws and recipient=kyle_mail)<>'moved' or (select count(*) from public.notifications where workspace_id=ws and recipient=kyle_mail)<>1 then raise exception 'Requester with updates off did not get exactly one move summary'; end if;
  if (select kind from public.notifications where workspace_id=ws and recipient=owner_mail)<>'moved' or (select count(*) from public.notifications where workspace_id=ws and recipient=owner_mail)<>1 then raise exception 'Owner did not get exactly one move summary'; end if;
  if exists(select 1 from public.notifications where workspace_id=ws and recipient=will_mail) then raise exception 'Unaffected opted-out teammate was emailed'; end if;
  -- Exact retry returns the saved version and adds nothing.
  if public.commit_schedule_as_actor(member,own_proposal,'{"id":"evt-own-2"}',note,null,null)<>6
    or (select count(*) from public.notifications where workspace_id=ws)<>2 then raise exception 'Retry repeated the save or its mail'; end if;

  -- 4. A what-moved row is refused when nothing was relocated, and honours its own preference.
  begin
    perform public.enqueue_notifications(ws,'no-move',jsonb_build_array(note->0),'updates',kyle);
    raise exception 'Move summary accepted without a move';
  exception when others then if sqlerrm<>'Invalid move summary' then raise; end if; end;
  update public.workspace_members set receive_move_summaries=false,receive_updates=true where user_id=kyle;
  perform public.enqueue_notifications(ws,'pref',replace(replace(note::text,'"moved-','"pref-moved-'),'"update-','"pref-update-')::jsonb,'updates_moved',kyle);
  if (select kind from public.notifications where workspace_id=ws and event_id='pref' and recipient=kyle_mail)<>'update' then raise exception 'Move-summary opt-out did not fall back to the ordinary update'; end if;
  update public.workspace_members set receive_move_summaries=true,receive_updates=false where user_id=kyle;

  -- 5. Delivery keeps a queued what-moved email for a member whose other updates are off.
  perform set_config('request.jwt.claim.role','service_role',true);
  for batch in 1..100 loop
    for claimed in select * from public.claim_notifications(50) loop null; end loop;
    exit when (select attempts from public.notifications where id='moved-kyle')>0;
  end loop;
  if (select status from public.notifications where id='moved-kyle')<>'queued' or (select attempts from public.notifications where id='moved-kyle')<1 then raise exception 'What-moved email was not claimed for delivery'; end if;
  raise notice 'Own moves: teammate/protected/software/edit/extra-hours/mixed refusals, own move with due date, single move summary, retry, preference and delivery passed';
end;
$$;
rollback;
