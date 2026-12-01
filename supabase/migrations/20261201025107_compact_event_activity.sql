-- Additive, metadata-only rollout. Backfill in separate <=100-row transactions
-- before deploying the reader. Original bodies and operation payloads stay intact.
set local lock_timeout = '3s';
alter table public.work_events add column activity jsonb;
create index work_events_workspace_version on public.work_events (workspace_id, version desc);

-- Decode the large body once, not once per extracted field.
create function public.work_event_activity(p_body jsonb) returns jsonb
language sql immutable strict set search_path = '' as $$
  select jsonb_build_object('actorName', x."actorName", 'type', x.type,
    'summary', x.summary, 'itemIds', x."itemIds", 'createdAt', x."createdAt", 'undoneBy', x."undoneBy")
  from jsonb_to_record(p_body) as x("actorName" text, type text, summary jsonb,
    "itemIds" jsonb, "createdAt" text, "undoneBy" text);
$$;
revoke all on function public.work_event_activity(jsonb) from public, anon, authenticated;
grant execute on function public.work_event_activity(jsonb) to service_role;

create function public.set_work_event_activity() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.activity := public.work_event_activity(new.body);
  return new;
end;
$$;
revoke all on function public.set_work_event_activity() from public, anon, authenticated;
-- Body updates include Undo's undoneBy marker. Existing commit functions write as
-- their trusted definer; this trigger adds no user write permission or sends.
create trigger set_work_event_activity before insert or update of body
on public.work_events for each row execute function public.set_work_event_activity();
