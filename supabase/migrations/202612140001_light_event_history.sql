-- Supabase warned that this project was depleting its Disk IO budget (December 14).
-- Every schedule commit stores full before/after workspace snapshots in work_events.body,
-- and every workspace load read the 200 newest bodies. Undo can only use the newest
-- event, so older history is now read from a small derived copy without snapshots.

-- Derived automatically on insert and on the undoneBy update; never written directly.
-- Adding a stored generated column rewrites work_events once during this migration.
alter table public.work_events
  add column history_body jsonb generated always as (body - 'before' - 'after') stored;

-- Newest-first history and notification reads no longer scan and sort whole tables.
create index work_events_workspace_recent on public.work_events(workspace_id, created_at desc);
create index notifications_workspace_recent on public.notifications(workspace_id, created_at desc);

-- Security invoker: the caller's row-level security still applies. Only the newest
-- returned event carries its full body; older ones never touch the snapshot column.
create function public.read_work_event_history(p_workspace_id uuid, p_limit integer default 200)
returns table(body jsonb, operation_payload jsonb)
language sql stable security invoker set search_path='' as $$
  with recent as (
    select e.id, e.history_body, e.operation_payload,
           row_number() over (order by e.created_at desc) as position
    from public.work_events e
    where e.workspace_id = p_workspace_id
    order by e.created_at desc
    limit least(greatest(coalesce(p_limit, 200), 1), 200)
  )
  select case when r.position = 1
              then (select full_event.body from public.work_events full_event where full_event.id = r.id)
              else r.history_body end,
         r.operation_payload
  from recent r
  order by r.position;
$$;
revoke all on function public.read_work_event_history(uuid, integer) from public, anon;
grant execute on function public.read_work_event_history(uuid, integer) to authenticated, service_role;
