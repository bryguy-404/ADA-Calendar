-- Run after compact_event_activity migration, before deploying its reader.
-- Each invocation is one <=100-row transaction. Repeat until updated=0.
-- Only derived metadata changes; no body/payload, schedule, version or sends.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '8s';
with batch as materialized (
  select id from public.work_events where activity is null order by id limit 100
  for update skip locked
), filled as (
  update public.work_events e set activity=public.work_event_activity(e.body)
  from batch where e.id=batch.id returning e.id
)
select count(*) as updated from filled;
commit;
-- Before app deployment also verify: select count(*) from public.work_events
-- where activity is null; It must be zero (SKIP LOCKED can skip busy rows).
