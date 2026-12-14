-- Supabase's REST layer retries SQLSTATE 40001 forever, so no public function may
-- raise it. Stale "read again" conflicts use PT409 (one HTTP 409, no retry).
do $$
declare offenders text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into offenders
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and (p.prosrc ~* '''40001''' or p.prosrc ~* 'serialization_failure');
  if offenders is not null then raise exception 'Functions raise SQLSTATE 40001, which PostgREST retries forever: %', offenders; end if;

  if not exists (select 1 from pg_proc where proname = 'commit_task_context' and prosrc ~ 'errcode=''PT409''')
    or not exists (select 1 from pg_proc where proname = 'commit_schedule_transaction_as_actor' and prosrc ~ 'errcode=''PT409''')
    or not exists (select 1 from pg_proc where proname = 'save_personal_note' and prosrc ~ 'errcode=''PT409''')
  then raise exception 'Stale-save conflicts must raise PT409'; end if;
end;
$$;
