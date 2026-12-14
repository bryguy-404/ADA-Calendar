-- Fictional local-only workspaces. Every row rolls back.
-- Checks the light history read: only the newest event carries full snapshots,
-- row-level security still applies, and undo markers stay visible in history.
begin;
set local statement_timeout='30s';
insert into auth.users(id,email) values
  ('00000000-0000-4000-8000-00000000e001','history-owner@example.invalid'),
  ('00000000-0000-4000-8000-00000000e002','history-other@example.invalid');
insert into public.workspaces(id,settings) values
  ('00000000-0000-4000-8000-00000000a001','{"timeZone":"UTC"}'),
  ('00000000-0000-4000-8000-00000000a002','{"timeZone":"UTC"}');
insert into public.workspace_members(workspace_id,user_id,name,email,role) values
  ('00000000-0000-4000-8000-00000000a001','00000000-0000-4000-8000-00000000e001','Owner','history-owner@example.invalid','owner'),
  ('00000000-0000-4000-8000-00000000a002','00000000-0000-4000-8000-00000000e002','Other','history-other@example.invalid','owner');
insert into public.work_events(id,workspace_id,operation_id,actor_id,version,created_at,body)
select 'history-'||n,'00000000-0000-4000-8000-00000000a001','history-op-'||n,'00000000-0000-4000-8000-00000000e001',n,
  now()-make_interval(mins=>10-n),
  jsonb_build_object('id','history-'||n,'summary',jsonb_build_array('Fixture '||n),'version',n,'undoneBy',null,
    'before',jsonb_build_object('items',jsonb_build_array(repeat('x',5000)),'sessions','[]'::jsonb,'blocks','[]'::jsonb),
    'after',jsonb_build_object('items',jsonb_build_array(repeat('y',5000)),'sessions','[]'::jsonb,'blocks','[]'::jsonb))
from generate_series(1,3) n;
insert into public.work_events(id,workspace_id,operation_id,actor_id,version,body) values
  ('history-other','00000000-0000-4000-8000-00000000a002','history-other-op','00000000-0000-4000-8000-00000000e002',1,
   '{"id":"history-other","summary":["Other"],"before":{},"after":{}}');
-- The derived copy follows later body updates such as the undo marker.
update public.work_events set body=jsonb_set(body,'{undoneBy}','"history-3"') where id='history-2';

select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-00000000e001","role":"authenticated"}',true);
set local role authenticated;
do $$
declare rows jsonb[];
begin
  select array_agg(body) into rows from public.read_work_event_history('00000000-0000-4000-8000-00000000a001');
  if coalesce(array_length(rows,1),0)<>3 then raise exception 'Expected 3 own events, got %',coalesce(array_length(rows,1),0); end if;
  if rows[1]->>'id'<>'history-3' or rows[2]->>'id'<>'history-2' or rows[3]->>'id'<>'history-1' then raise exception 'History is not newest first'; end if;
  if not (rows[1] ? 'before' and rows[1] ? 'after') then raise exception 'Newest event lost its undo snapshots'; end if;
  if rows[2] ? 'before' or rows[2] ? 'after' or rows[3] ? 'before' then raise exception 'Older event still carries snapshots'; end if;
  if rows[2]->>'undoneBy'<>'history-3' or rows[3]->'summary'->>0<>'Fixture 1' then raise exception 'Light history lost event details'; end if;
  if exists(select 1 from public.read_work_event_history('00000000-0000-4000-8000-00000000a002')) then raise exception 'Read another workspace history'; end if;
  if (select count(*) from public.read_work_event_history('00000000-0000-4000-8000-00000000a001',1))<>1 then raise exception 'Limit ignored'; end if;
  raise notice 'Event history: newest-only snapshots, light older entries, undo markers and workspace isolation passed';
end $$;
reset role;
do $$
begin
  begin
    insert into public.work_events(id,workspace_id,operation_id,actor_id,version,body,history_body)
      values('history-forged','00000000-0000-4000-8000-00000000a001','history-forged','00000000-0000-4000-8000-00000000e001',9,'{}','{}');
    raise exception 'Derived history accepted a direct write';
  exception when generated_always then null;
  end;
end $$;
rollback;
