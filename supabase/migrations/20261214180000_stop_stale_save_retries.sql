-- December 14, 2026: a stale task-context save raised SQLSTATE 40001
-- (serialization_failure). Supabase's REST layer (PostgREST) treats 40001 as a
-- transient failure and retries the transaction itself, indefinitely:
-- https://supabase.com/kb/troubleshooting/high-cpu-and-infinite-transaction-retries-when-using-custom-error-codes-in-rpc-functions
-- One stale save was retried about once a second for a day (~78,000 errors),
-- exhausting the project's Disk IO budget until the database stopped answering.
--
-- Every "this changed, read again" error in our functions is a real conflict, not a
-- transient one. Re-raise them as PT409: PostgREST answers HTTP 409 once, with
-- error code "PT409", and never retries. Messages are unchanged.
--
-- The live function definitions are rewritten in place so that no function body is
-- copied by hand; owners, grants, security definer and search_path are preserved
-- by CREATE OR REPLACE. Future functions must not raise 40001 either
-- (scripts/stale-error-code-db-test.sql checks this).

do $$
declare
  f record;
  rewritten text;
begin
  for f in
    select p.oid, p.oid::regprocedure as signature
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prokind = 'f'
      and p.prosrc ~* 'errcode\s*=\s*''40001'''
  loop
    rewritten := regexp_replace(pg_get_functiondef(f.oid), 'errcode\s*=\s*''40001''', 'errcode=''PT409''', 'gi');
    execute rewritten;
    raise notice 'Stale-save error code changed in %', f.signature;
  end loop;

  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and (p.prosrc ~* '''40001''' or p.prosrc ~* 'serialization_failure')
  ) then
    raise exception 'A public function still raises or handles SQLSTATE 40001';
  end if;
end;
$$;
