-- Requesters may move booked hours of work THEY requested into open time, and
-- pick its new due date. Protected time, work already started today, software or
-- manually flagged work, a teammate's work and Bryan's own work stay owner-only.
-- A separate "what moved" email has its own member preference, so it reaches
-- people who turned other Calendar emails off. No existing schedule, history,
-- membership or saved preference is rewritten by this migration.

alter table public.workspace_members add column receive_move_summaries boolean not null default true;
alter table public.notifications add column kind text not null default 'update' check (kind in ('update','moved'));

create or replace function public.enqueue_notifications(p_workspace uuid, p_event text, p_notifications jsonb, p_audience text, p_actor uuid)
returns void language plpgsql security definer set search_path='' as $$
declare n jsonb; m public.workspace_members; audience text := case when p_audience='updates_moved' then 'updates' else p_audience end;
begin
  for n in select value from jsonb_array_elements(coalesce(p_notifications,'[]')) loop
    select * into m from public.workspace_members where workspace_id=p_workspace and lower(email)=lower(n->>'recipient') and active;
    if m.user_id is null then raise exception 'Invalid notification recipient'; end if;
    if n->>'kind'='moved' then
      -- Honoured only for a commit that really relocated existing booked work.
      if p_audience<>'updates_moved' or m.role not in ('owner','requester') then raise exception 'Invalid move summary'; end if;
      if not m.receive_move_summaries then continue; end if;
      insert into public.notifications(id,workspace_id,event_id,recipient,recipient_name,subject,body,idempotency_key,kind)
        values(n->>'id',p_workspace,p_event,m.email,m.name,left(n->>'subject',500),n->>'body','ada/'||p_event||'/'||m.user_id::text,'moved')
        on conflict(workspace_id,event_id,recipient) do nothing;
      continue;
    end if;
    if audience='owner' and m.role<>'owner' then raise exception 'Invalid request notification recipient'; end if;
    if audience='updates' and not (m.role='requester' or m.role='owner' and m.user_id<>p_actor) then raise exception 'Invalid update notification recipient'; end if;
    if audience='draft' and not (m.role='requester') then raise exception 'Invalid draft recipient'; end if;
    -- Preference changes suppress email; they must never reject a valid schedule commit.
    if m.role='requester' and not m.receive_updates and audience in ('updates','draft') then continue; end if;
    -- One email per person per change: an earlier what-moved row for this event wins.
    insert into public.notifications(id,workspace_id,event_id,recipient,recipient_name,subject,body,idempotency_key)
      select n->>'id',p_workspace,p_event,m.email,m.name,left(n->>'subject',500),n->>'body','ada/'||p_event||'/'||m.user_id::text
      where not exists(select 1 from public.notifications prior where prior.workspace_id=p_workspace and prior.event_id=p_event and prior.recipient=m.email)
      on conflict(workspace_id,event_id,recipient) do nothing;
  end loop;
end;
$$;
revoke all on function public.enqueue_notifications(uuid,text,jsonb,text,uuid) from public, anon, authenticated;

create or replace function public.claim_notifications(p_limit integer default 20) returns setof public.notifications
language plpgsql security definer set search_path='' as $$
declare q record; n public.notifications;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Worker access only'; end if;
  for q in select * from pgmq.read('ada_notifications',120,least(greatest(p_limit,1),50)) loop
    select * into n from public.notifications where id=q.message->>'notificationId' for update;
    if n.id is null or n.status<>'queued' then perform pgmq.archive('ada_notifications',q.msg_id); continue; end if;
    -- Recheck current preferences for messages queued before the member opted out.
    -- Each kind follows its own preference.
    if exists(select 1 from public.workspace_members where workspace_id=n.workspace_id and lower(email)=lower(n.recipient)
      and (n.kind='moved' and not receive_move_summaries or n.kind<>'moved' and role='requester' and not receive_updates)) then
      update public.notifications set status='captured',last_error='Captured: recipient opted out of Calendar updates.',lease_until=null where id=n.id;
      perform pgmq.archive('ada_notifications',q.msg_id); continue;
    end if;
    if n.send_started_at<now()-interval '23 hours' and n.provider_id is null then
      update public.notifications set status='uncertain',last_error='Delivery requires reconciliation; provider idempotency window is expiring.',lease_until=null where id=n.id;
      perform pgmq.archive('ada_notifications',q.msg_id); continue;
    end if;
    if n.next_attempt_at>now() then perform pgmq.set_vt('ada_notifications',q.msg_id,greatest(1,extract(epoch from n.next_attempt_at-now())::integer)); continue; end if;
    update public.notifications set lease_until=now()+interval '2 minutes',attempts=attempts+1,send_started_at=coalesce(send_started_at,now()) where id=n.id returning * into n;
    return next n;
  end loop;
end;
$$;

create or replace function public.commit_schedule_transaction_as_actor(p_actor public.workspace_members,p_proposal jsonb,p_event jsonb,p_notifications jsonb default '[]',p_request_id text default null,p_undo_id text default null)
returns bigint language plpgsql security definer set search_path='' as $$
declare m public.workspace_members; w public.workspaces; s jsonb; i jsonb; b jsonb; found_item jsonb;
  start_local timestamp; end_local timestamp; tz text; evt jsonb; before_state jsonb; after_state jsonb;
  has_override boolean; duplicate_version bigint; prior_event public.work_events; request_row public.pending_requests;
  reserve_start timestamp; reserve_end timestamp; usable_start timestamp; reserve_used numeric;
  own_move boolean := false; has_moves boolean; old_session public.work_sessions; today date;
begin
  m := p_actor;
  if m.user_id is null or m.role='viewer' then raise exception 'Not authorized to schedule work'; end if;
  select * into w from public.workspaces where id=m.workspace_id for update;
  select version into duplicate_version from public.work_events where workspace_id=w.id and operation_id=p_proposal->>'operationId';
  if duplicate_version is not null then
    if not exists(select 1 from public.work_events where workspace_id=w.id and operation_id=p_proposal->>'operationId' and actor_id=m.user_id and operation_payload=p_proposal->'commands') then raise exception 'Operation id was already used for a different actor or command'; end if;
    return duplicate_version;
  end if;
  if coalesce((p_proposal->>'baseVersion')::bigint,-1)<>w.version then raise exception 'Schedule changed. Refresh and re-plan this operation.' using errcode='40001'; end if;
  if p_proposal->>'actorId' is distinct from m.user_id::text then raise exception 'Actor does not match authenticated session'; end if;
  if p_proposal->>'status' is distinct from 'ready' or coalesce((p_proposal->>'requiresApproval')::boolean,true) then raise exception 'Proposal is not ready to commit'; end if;
  if jsonb_typeof(p_proposal->'items') is distinct from 'array' or jsonb_typeof(p_proposal->'sessions') is distinct from 'array' or jsonb_typeof(p_proposal->'blocks') is distinct from 'array' then raise exception 'Invalid schedule shape'; end if;
  if exists(select 1 from jsonb_array_elements(p_proposal->'items') v group by v->>'id' having count(*)>1) then raise exception 'Duplicate item id'; end if;
  if m.role='requester' then
    if p_request_id is not null or p_undo_id is not null then raise exception 'Owner approval required'; end if;
    if p_proposal->'blocks'<>w.blocks then raise exception 'Requesters cannot change blocked time'; end if;
    own_move := jsonb_typeof(p_proposal->'commands')='array' and jsonb_array_length(p_proposal->'commands')>0
      and not exists(select 1 from jsonb_array_elements(p_proposal->'commands') cmd where cmd->>'type' not in ('move_booking','move_bookings'));
    if own_move then
      -- A requester may move booked hours of work they requested into open time.
      -- Nothing else may change. Mirrors requesterMoveBlock in the shared scheduler.
      today := (now() at time zone (w.settings->>'timeZone'))::date;
      if jsonb_array_length(p_proposal->'commands')>10 or exists(select 1 from jsonb_array_elements(p_proposal->'commands') cmd where coalesce((cmd->>'overrideProtected')::boolean,false)) then raise exception 'Requesters cannot override protected time'; end if;
      if jsonb_array_length(p_proposal->'items')<>jsonb_array_length(w.items) then raise exception 'Moving work cannot add or remove tasks'; end if;
      for i in select value from jsonb_array_elements(w.items) loop
        select value into found_item from jsonb_array_elements(p_proposal->'items') where value->>'id'=i->>'id';
        if found_item is null then raise exception 'Moving work cannot add or remove tasks'; end if;
        if found_item<>i then
          if i->>'requesterId' is distinct from m.user_id::text or i->>'category'='software' or coalesce((i#>>'{workContext,manualOnly}')::boolean,false) or i->>'status' not in ('planned','in_progress') then raise exception 'Requesters can move only their own eligible work'; end if;
          if (i-'updatedAt'-'forecastDate'-'dailyPlan'-'timelineMode'-'targetDate'-'deadline')<>(found_item-'updatedAt'-'forecastDate'-'dailyPlan'-'timelineMode'-'targetDate'-'deadline') then raise exception 'Moving work can change only its dates'; end if;
        end if;
      end loop;
      for old_session in select * from public.work_sessions old where old.workspace_id=w.id and not exists(select 1 from jsonb_array_elements(p_proposal->'sessions') fresh where fresh=old.body) loop
        select value into s from jsonb_array_elements(p_proposal->'sessions') where value->>'id'=old_session.id;
        select value into found_item from jsonb_array_elements(w.items) where value->>'id'=old_session.work_item_id;
        if s is null then raise exception 'Moving work cannot remove bookings'; end if;
        if found_item is null or found_item->>'requesterId' is distinct from m.user_id::text or found_item->>'category'='software' or coalesce((found_item#>>'{workContext,manualOnly}')::boolean,false) or found_item->>'status' not in ('planned','in_progress') then raise exception 'Requesters can move only their own eligible work'; end if;
        if old_session.status<>'planned' or coalesce((old_session.body->>'protected')::boolean,false) or coalesce((old_session.body->>'usesReserve')::boolean,false) then raise exception 'Requesters cannot move protected, reserved or recorded bookings'; end if;
        if old_session.starts_at<=now() then raise exception 'This booking has already started'; end if;
        if (old_session.starts_at at time zone (w.settings->>'timeZone'))::date=today and (found_item->>'status'='in_progress' or exists(select 1 from public.work_sessions other where other.workspace_id=w.id and other.work_item_id=old_session.work_item_id
          and (other.starts_at at time zone (w.settings->>'timeZone'))::date=today and (other.status='completed' or other.status='planned' and other.starts_at<=now()))) then raise exception 'Work already started today stays where it is'; end if;
        if (s-'start'-'end')<>(old_session.body-'start'-'end') then raise exception 'Moving a booking can change only its time'; end if;
      end loop;
      if exists(select 1 from jsonb_array_elements(p_proposal->'sessions') fresh where not exists(select 1 from public.work_sessions old where old.workspace_id=w.id and old.id=fresh->>'id')
        and (fresh->>'status' is distinct from 'planned' or coalesce((fresh->>'protected')::boolean,false) or coalesce((fresh->>'usesReserve')::boolean,false)
          or not exists(select 1 from jsonb_array_elements(w.items) own where own->>'id'=fresh->>'workItemId' and own->>'requesterId'=m.user_id::text and own->>'category'<>'software' and not coalesce((own#>>'{workContext,manualOnly}')::boolean,false))))
        then raise exception 'A move may split only the requester''s own booking'; end if;
      -- Booked hours are conserved for every task: a move never adds or drops time.
      if exists(select 1 from jsonb_array_elements(w.items) task where
        (select coalesce(sum(extract(epoch from (old.ends_at-old.starts_at))),0) from public.work_sessions old where old.workspace_id=w.id and old.work_item_id=task->>'id' and old.status='planned')
        <>(select coalesce(sum(extract(epoch from ((fresh->>'end')::timestamptz-(fresh->>'start')::timestamptz))),0) from jsonb_array_elements(p_proposal->'sessions') fresh where fresh->>'workItemId'=task->>'id' and fresh->>'status'='planned'))
        then raise exception 'Moving work must keep each task''s booked hours'; end if;
    else
      if exists(select 1 from jsonb_array_elements(w.items) old where not exists(select 1 from jsonb_array_elements(p_proposal->'items') fresh where fresh=old)) then raise exception 'Requesters cannot edit or delete existing work'; end if;
      if exists(select 1 from public.work_sessions old where old.workspace_id=w.id and not exists(select 1 from jsonb_array_elements(p_proposal->'sessions') fresh where fresh=old.body)) then raise exception 'Requesters cannot move existing sessions'; end if;
      if exists(select 1 from jsonb_array_elements(p_proposal->'commands') cmd where cmd->>'type'<>'create' or coalesce((cmd->>'overrideProtected')::boolean,false) or coalesce((cmd->>'overrideDeadline')::boolean,false) or coalesce((cmd->>'urgent')::boolean,false)) then raise exception 'Requesters may only create clean-fit work'; end if;
      for i in select value from jsonb_array_elements(p_proposal->'items') loop
        if not exists(select 1 from jsonb_array_elements(w.items) old where old->>'id'=i->>'id') then
          if i->>'requesterId' is distinct from m.user_id::text or i->>'requestedBy' is distinct from m.name or i->>'status' is distinct from 'planned' or coalesce((i->>'estimatedMinutes')::integer,0)<=0 or coalesce((i->>'remainingMinutes')::integer,0)<=0 then raise exception 'New requests need your identity and a positive effort estimate'; end if;
          if i->>'priorityId' is distinct from 'normal' then raise exception 'Requested priority is advisory; new bookings start at Normal'; end if;
        end if;
      end loop;
      if exists(select 1 from jsonb_array_elements(p_proposal->'sessions') fresh where not exists(select 1 from public.work_sessions old where old.workspace_id=w.id and old.body=fresh) and (coalesce((fresh->>'usesReserve')::boolean,false) or exists(select 1 from jsonb_array_elements(w.items) old where old->>'id'=fresh->>'workItemId'))) then raise exception 'Requesters cannot reserve interruption time or add sessions to existing work'; end if;
    end if;
  end if;
  has_override := m.role='owner' and exists(select 1 from jsonb_array_elements(coalesce(p_proposal->'commands','[]')) cmd where coalesce((cmd->>'overrideProtected')::boolean,false));
  if not has_override and p_undo_id is null and exists(
    select 1 from public.work_sessions old where old.workspace_id=w.id and old.status='planned' and coalesce((old.body->>'protected')::boolean,false)
      and not exists(select 1 from jsonb_array_elements(p_proposal->'sessions') fresh where fresh=old.body)
      and not (m.role='owner' and exists(select 1 from jsonb_array_elements(p_proposal->'commands') cmd
        where cmd->>'type'='status' and cmd->>'itemId'=old.work_item_id and cmd->>'status' in ('completed','cancelled')
        or cmd->>'type'='complete_day' and cmd->>'itemId'=old.work_item_id
          and (old.starts_at at time zone (w.settings->>'timeZone'))::date::text=cmd->>'date'
          and exists(select 1 from jsonb_array_elements(p_proposal->'sessions') fresh where fresh=old.body||jsonb_build_object('status','completed'))
        or cmd->>'type'='complete_session' and cmd->>'sessionId'=old.id and exists(select 1 from jsonb_array_elements(p_proposal->'sessions') fresh where fresh->>'id'=old.id and fresh->>'status'='completed' and fresh->>'start'=old.body->>'start' and (fresh->>'end')::timestamptz<=old.ends_at)))
  ) then raise exception 'Protected work needs an explicit owner override'; end if;
  if p_request_id is not null then
    if m.role<>'owner' then raise exception 'Only owner can approve requests'; end if;
    select * into request_row from public.pending_requests where id=p_request_id and workspace_id=w.id for update;
    if request_row.id is null or request_row.body->>'status' not in ('pending','needs_information') then raise exception 'Request is no longer pending'; end if;
  end if;
  if p_undo_id is not null then
    if m.role<>'owner' then raise exception 'Only owner can undo'; end if;
    select * into prior_event from public.work_events where id=p_undo_id and workspace_id=w.id for update;
    if prior_event.id is null or prior_event.version<>w.version or prior_event.body->>'undoneBy' is not null then raise exception 'Only the latest unchanged schedule event can be undone'; end if;
    if jsonb_build_object('items',p_proposal->'items','sessions',p_proposal->'sessions','blocks',p_proposal->'blocks')<>prior_event.body->'before' then raise exception 'Undo does not match original state'; end if;
  end if;
  tz := w.settings->>'timeZone';
  for i in select value from jsonb_array_elements(p_proposal->'items') loop

    if i ? 'timelineMode' and coalesce(i->>'timelineMode','') not in ('bookings','span') then raise exception 'Invalid timeline mode'; end if;
    if i ? 'dateConstraints' then
      if jsonb_typeof(i->'dateConstraints') is distinct from 'object'
        or ((i->'dateConstraints')-'earliestStart'-'allowedDates')<>'{}'::jsonb
        or not (i->'dateConstraints' ? 'earliestStart')
        or jsonb_typeof(i#>'{dateConstraints,allowedDates}') is distinct from 'array'
        then raise exception 'Invalid scheduling limits'; end if;
      if i#>>'{dateConstraints,earliestStart}' is not null and
        (coalesce(i#>>'{dateConstraints,earliestStart}','') !~ '^\d{4}-\d{2}-\d{2}$'
        or (i#>>'{dateConstraints,earliestStart}')::date::text<>i#>>'{dateConstraints,earliestStart}')
        then raise exception 'Invalid earliest start'; end if;
      if jsonb_array_length(i#>'{dateConstraints,allowedDates}')>366 or exists(
        select 1 from jsonb_array_elements_text(i#>'{dateConstraints,allowedDates}') d
        where d is null or d !~ '^\d{4}-\d{2}-\d{2}$' or d::date::text<>d
      ) then raise exception 'Invalid allowed work dates'; end if;
    end if;
    if coalesce(i->>'id','')='' or coalesce(i->>'title','')='' then raise exception 'Work needs id and title'; end if;
    if not exists(select 1 from jsonb_array_elements(w.clients) c where c->>'id'=i->>'clientId') then raise exception 'Unknown client'; end if;
    if not exists(select 1 from jsonb_array_elements(w.priorities) p where p->>'id'=i->>'priorityId') then raise exception 'Unknown priority'; end if;
    if coalesce(i->>'category','') not in ('web','it','landings','software') or coalesce(i->>'status','') not in ('planned','in_progress','waiting','completed','cancelled') then raise exception 'Invalid work category or status'; end if;
    if coalesce((i->>'estimatedMinutes')::integer,0)<0 or coalesce((i->>'remainingMinutes')::integer,0)<0 then raise exception 'Negative effort is invalid'; end if;
  end loop;
  for b in select value from jsonb_array_elements(p_proposal->'blocks') loop
    if (b->>'end')::timestamptz<=(b->>'start')::timestamptz then raise exception 'Invalid unavailable block'; end if;
  end loop;
  for s in select value from jsonb_array_elements(p_proposal->'sessions') loop
    select value into found_item from jsonb_array_elements(p_proposal->'items') where value->>'id'=s->>'workItemId';
    if found_item is null then raise exception 'Session refers to missing work'; end if;
    if s->>'status'='planned' then
      start_local := (s->>'start')::timestamptz at time zone tz;
      end_local := (s->>'end')::timestamptz at time zone tz;
      if end_local<=start_local or start_local::date<>end_local::date then raise exception 'Invalid session duration'; end if;
      if (s->>'start')::timestamptz<now() and p_undo_id is null and not exists(select 1 from public.work_sessions old where old.workspace_id=w.id and (old.body=s or m.role='owner' and old.status='planned' and old.id=s->>'id' and old.body-'end'=s-'end' and (s->>'end')::timestamptz<=old.ends_at)) then raise exception 'New or changed work cannot be scheduled in the past'; end if;
      if (found_item#>>'{dateConstraints,earliestStart}' is not null and start_local::date<(found_item#>>'{dateConstraints,earliestStart}')::date) or (jsonb_array_length(coalesce(found_item#>'{dateConstraints,allowedDates}','[]'))>0 and not exists(select 1 from jsonb_array_elements_text(found_item#>'{dateConstraints,allowedDates}') allowed where allowed=start_local::date::text)) then raise exception 'Session is outside allowed work dates'; end if;
      if found_item->>'deadline' is not null and start_local::date>(found_item->>'deadline')::date then raise exception 'Session exceeds its firm deadline'; end if;
      if not exists(select 1 from jsonb_array_elements_text(w.settings->'weekdays') d where d::integer=extract(dow from start_local)::integer) or start_local::time<(w.settings->>'dayStart')::time or end_local::time>(w.settings->>'dayEnd')::time then raise exception 'Session exceeds working hours'; end if;
      if start_local::time<(w.settings->>'lunchEnd')::time and end_local::time>(w.settings->>'lunchStart')::time then raise exception 'Session overlaps lunch'; end if;
      reserve_start:=start_local::date+(w.settings->>'reserveStart')::time;
      reserve_end:=least(start_local::date+(w.settings->>'dayEnd')::time,reserve_start+make_interval(mins=>(w.settings->>'reserveMinutes')::integer));
      usable_start:=greatest(reserve_start,now() at time zone tz);
      select coalesce(sum(extract(epoch from ((r->>'end')::timestamptz-(r->>'start')::timestamptz))/60),0) into reserve_used from jsonb_array_elements(p_proposal->'sessions') r where r->>'status'<>'cancelled' and coalesce((r->>'usesReserve')::boolean,false) and ((r->>'start')::timestamptz at time zone tz)::date=start_local::date;
      reserve_start:=usable_start+make_interval(secs=>(least((w.settings->>'reserveMinutes')::numeric,reserve_used,greatest(0,extract(epoch from reserve_end-usable_start)/60))*60)::double precision);
      if reserve_start<reserve_end and start_local<reserve_end and end_local>reserve_start and not coalesce((s->>'usesReserve')::boolean,false) then raise exception 'Session consumes reserved interruption capacity'; end if;
      if found_item->>'status' in ('completed','cancelled','waiting') and (s->>'end')::timestamptz>now() then raise exception 'Inactive work cannot have future planned sessions'; end if;
      if exists(select 1 from jsonb_array_elements(p_proposal->'blocks') block where tstzrange((block->>'start')::timestamptz,(block->>'end')::timestamptz,'[)') && tstzrange((s->>'start')::timestamptz,(s->>'end')::timestamptz,'[)')) then raise exception 'Session overlaps unavailable time'; end if;
    end if;
  end loop;
  -- Only a change that relocates existing planned work may queue a what-moved summary.
  has_moves := exists(select 1 from public.work_sessions old where old.workspace_id=w.id and old.status='planned'
    and not exists(select 1 from jsonb_array_elements(p_proposal->'sessions') fresh where fresh=old.body));
  before_state := jsonb_build_object('items',w.items,'blocks',w.blocks,'sessions',coalesce((select jsonb_agg(body order by starts_at,id) from public.work_sessions where workspace_id=w.id),'[]'));
  after_state := jsonb_build_object('items',p_proposal->'items','sessions',p_proposal->'sessions','blocks',p_proposal->'blocks');
  -- A replace inside the locked transaction permits legitimate multi-session moves; the
  -- exclusion constraint catches overlap before the transaction becomes visible.
  delete from public.work_sessions where workspace_id=w.id;
  insert into public.work_sessions(workspace_id,id,work_item_id,starts_at,ends_at,status,body)
    select w.id,entry.value->>'id',entry.value->>'workItemId',(entry.value->>'start')::timestamptz,(entry.value->>'end')::timestamptz,entry.value->>'status',entry.value from jsonb_array_elements(p_proposal->'sessions') entry;
  update public.workspaces set items=p_proposal->'items',blocks=p_proposal->'blocks',version=version+1 where id=w.id;
  evt := p_event || jsonb_build_object('operationId',p_proposal->>'operationId','actorId',m.user_id,'actorName',m.name,'version',w.version+1,'before',before_state,'after',after_state,'createdAt',now(),'undoneBy',null);
  insert into public.work_events(id,workspace_id,operation_id,actor_id,version,body,operation_payload) values(evt->>'id',w.id,p_proposal->>'operationId',m.user_id,w.version+1,evt,p_proposal->'commands');
  if p_request_id is not null then update public.pending_requests set body=body||jsonb_build_object('status','approved','resolvedAt',now()) where id=p_request_id; end if;
  if p_undo_id is not null then update public.work_events set body=jsonb_set(body,'{undoneBy}',to_jsonb(evt->>'id')) where id=p_undo_id; end if;
  perform public.enqueue_notifications(w.id,evt->>'id',p_notifications,case when has_moves then 'updates_moved' else 'updates' end,m.user_id);
  return w.version+1;
end;
$$;

revoke all on function public.commit_schedule_transaction_as_actor(public.workspace_members,jsonb,jsonb,jsonb,text,text) from public,anon,authenticated,service_role;

-- Requester previews: new work, or a move of their own booked work. Still private,
-- immutable and never calendar mutation authority.
create or replace function public.prepare_mcp_schedule(p_workspace_id uuid, p_operation_id uuid, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare member public.workspace_members%rowtype; saved jsonb;
begin
  select * into member from public.workspace_members
    where user_id = auth.uid() and active and role in ('owner', 'requester') for share;
  if not found or member.workspace_id is distinct from p_workspace_id then
    raise exception 'Active scheduling membership required.' using errcode = '42501';
  end if;
  if p_operation_id is null or p_payload is null or jsonb_typeof(p_payload) <> 'object'
    or octet_length(p_payload::text) > 200000
    or p_payload #>> '{input,workspaceId}' is distinct from p_workspace_id::text
    or p_payload #>> '{input,operationId}' is distinct from p_operation_id::text then
    raise exception 'Invalid prepared operation.' using errcode = '22023';
  end if;
  if member.role = 'requester' and p_payload #>> '{input,change,kind}' = 'move_own' then
    if jsonb_typeof(p_payload->'commands') is distinct from 'array' or jsonb_array_length(p_payload->'commands') not between 1 and 10
      or exists(select 1 from jsonb_array_elements(p_payload->'commands') cmd
        where cmd->>'type' is distinct from 'move_bookings' or coalesce((cmd->>'overrideProtected')::boolean, false))
    then raise exception 'Requester own-work move preview required.' using errcode = '42501'; end if;
  elsif member.role = 'requester' and (
    p_payload #>> '{input,change,kind}' is distinct from 'create'
    or (p_payload #> '{input,change,task}') ? 'requesterId'
    or coalesce((p_payload #>> '{input,change,task,estimatedMinutes}')::numeric, 0) <= 0
    or jsonb_typeof(p_payload #> '{input,change,booking}') is distinct from 'object'
    or jsonb_array_length(p_payload->'commands') is distinct from 1
    or p_payload #>> '{commands,0,type}' is distinct from 'create'
    or p_payload #>> '{commands,0,item,id}' is distinct from p_operation_id::text
    or p_payload #>> '{commands,0,item,requesterId}' is distinct from member.user_id::text
    or coalesce((p_payload #>> '{commands,0,overrideProtected}')::boolean, false)
    or coalesce((p_payload #>> '{commands,0,overrideDeadline}')::boolean, false)
  ) then raise exception 'Requester new-work preview required.' using errcode = '42501'; end if;
  insert into public.mcp_schedule_operations(workspace_id, actor_id, operation_id, payload)
    values(member.workspace_id, member.user_id, p_operation_id, p_payload) on conflict do nothing;
  select payload into saved from public.mcp_schedule_operations
    where workspace_id = member.workspace_id and actor_id = member.user_id and operation_id = p_operation_id;
  return saved;
end $$;
revoke all on function public.prepare_mcp_schedule(uuid, uuid, jsonb) from public, anon, service_role;
grant execute on function public.prepare_mcp_schedule(uuid, uuid, jsonb) to authenticated;
