# Daily work context coordination

## Hosted connector for Claude chat and Cowork — live December 4, 2026 (awaiting first real Claude sign-in)

Part 4 of [TEAM_SCHEDULING_PLAN.md](TEAM_SCHEDULING_PLAN.md). One address on the existing app, `/api/mcp`, serves the same tools as the Claude Code adapter to Claude chat, Claude Desktop and Cowork. Nothing is installed on the member's computer.

- **Off by default.** The endpoint, its discovery document and the approval page answer 404 unless `ADA_MCP_CONNECTOR=enabled`, live Supabase configuration is present and demo mode is off.
- **Sign-in.** Supabase Auth's OAuth 2.1 server is the sign-in service; the app adds no token or password storage of its own. Claude discovers it from `/.well-known/oauth-protected-resource/api/mcp`, the member signs in on the normal ADA Calendar sign-in page, and approves on `/oauth/consent`. `POST /oauth/consent/decision` records only a same-origin Approve/Cancel click from the signed-in member.
- **Every call is rechecked.** The route verifies the token's signature, issuer, expiry and that it was issued to a connected app (`client_id`); an ordinary browser session token is refused. It then asks the sign-in service about that exact token and reads active membership, so signing out, revoking or removing a member stops access at once. Viewers and non-members get 403.
- **One set of rules.** `createCalendarMcpServer` now takes a `CalendarBackend`. The local adapter's backend calls the app over HTTPS; the hosted backend (`src/lib/server/mcp-hosted.ts`) calls the same store, `handleMcpScheduling` and `saveTaskContext` in-process as the member, through a Supabase client that carries their token, so row-level security and the SQL commit checks apply unchanged. Only the same selected fields as the adapter reach a tool.
- **Role-shaped tool list.** Requesters see seven tools; `update_task_context` is owner-only and is not listed for them.
- **Limits.** 200 KB request bodies, 120 calls a minute per member (in memory, per app instance), JSON responses only, no sessions kept between calls.
- **Known limits of the sign-in service.** Its tokens are the member's ordinary Supabase access tokens (audience `authenticated`); they are not bound to this endpoint's address, and scopes do not narrow database access. A connected app therefore holds the same access the member's browser session has. Row-level security is the boundary, as it already is for the browser.

Production uses one manually registered public OAuth app named `Claude`; dynamic registration is off by Bryan's decision, so members enter its client ID when adding the connector (see MCP_TEAMMATE_SETUP.md). Original release checklist: (1) the Part 1–3 migration and app; (2) in the Supabase dashboard, Authentication → OAuth Server: enable it, set the authorization path to `/oauth/consent`, confirm the Site URL is the production app address, and either allow dynamic registration or register one Claude app with redirect `https://claude.ai/api/mcp/auth_callback` and give members its client ID; (3) set `ADA_MCP_CONNECTOR=enabled` on Railway; (4) Bryan connects first and verifies in Claude chat and in Cowork before Kyle or Willian are told. Local development uses `[auth.oauth_server]` in `supabase/config.toml`.

Verified locally by `scripts/mcp-hosted-checks.mjs` inside `npm run test:mcp-fullstack` (`ADA_MCP_HOSTED_ONLY=1` runs just this part). Not yet verified: a real Claude account from Claude chat or Cowork, which needs the public release.

## Requesters move their own work — December 3, 2026 (built, not yet released)

Bryan approved [TEAM_SCHEDULING_PLAN.md](TEAM_SCHEDULING_PLAN.md) on December 3. Parts 1–3 are implemented on branch `claude/team-scheduling`; Part 4 (hosted connector for Claude chat and Cowork) is not started. Nothing here is deployed until the migration and app are released.

A requester may now move the booked hours of a task **they requested** from one day to another, into open time only. `prepare_schedule_change` accepts `change.kind: "move_own"` with up to ten `{ workItemId, fromDate, toDate, newDueDate? }` entries, saved as one change. It becomes ordinary `move_bookings` commands in the shared scheduler, so a move never displaces, resizes or re-plans anything else; a full destination day returns `cannot_fit` and saves nothing. `newDueDate` is required when the destination passes the task's deadline or target date, and is the only way a move changes a due date.

Still refused for requesters, in the shared scheduler (`requesterMoveBlock`) and again in SQL (`commit_schedule_transaction_as_actor`): a teammate's or Bryan's work, protected or reserve sessions, bookings that have started, today's bookings of work Bryan has started today, software and manual-only work, and every other edit of existing work. New work that does not fit still becomes a pending request for Bryan; its preview now includes `blockedBy` (who holds the requested days) so the requester's Claude can offer other dates or a move of their own work first.

`get_available_slots` lists each day's booked work with `requestedBy`, `dueDate`, `movableByYou` and `notMovableReason`. Previews return `whatMoves` and receipts return `whatMoved`: the same plain-language lines used in the email.

The “what moved” email (`kind: "moved"`) is queued only when existing booked work was relocated by a requester's change, an approved request, or the Undo of either. Recipients: the actor, requesters whose task moved, and the owner; one row per person per event. It follows `workspace_members.receive_move_summaries` (default on), not `receive_updates`, so Kyle and Willian receive it with their other Calendar emails off. Production email mode is unchanged by this work.

Migration `20261203160000_requester_own_moves.sql` adds the two columns and replaces `enqueue_notifications`, `claim_notifications`, `commit_schedule_transaction_as_actor` and `prepare_mcp_schedule`. The Claude Code adapter must be rebuilt as v1.4.0 for `move_own`; v1.3.0 keeps working for everything it already did.

## Requester access — November 23, 2026

Kyle and Willian use their own active requester accounts through the portable Claude Code adapter. See [MCP_TEAMMATE_SETUP.md](MCP_TEAMMATE_SETUP.md) for installation/sign-in/recovery and [MCP_REQUESTER_RELEASE_2026-11-23.md](MCP_REQUESTER_RELEASE_2026-11-23.md) for implementation, verification and release evidence.

Discovery and shared availability now admit owners and requesters. Requesters may prepare/commit **new** work only, with a positive effort estimate and booking dates/minutes; they must omit requesterId. Identity comes from the authenticated membership. Clean fits book through the shared scheduler; capacity conflicts submit an ordinary pending request for Bryan, reserving no work or time. Other invalid plans return cannot_fit. Prepared operations are immutable and actor/workspace-scoped. Retry exact commit arguments after uncertainty; committed events and exact pending-request lookups reconcile before stale-version checks, including requests outside the UI history cap. Completion, context writes, existing-work edits, unknown-effort ongoing work and protected overrides stay owner-only. Saved notification preferences are retained.

Bryan’s separate Claude Code owner connection was natively verified November 23 and has eight tools. Cowork remains read-only. Historical references below to a read-only Claude gateway describe that older gateway/Cowork path, not Bryan’s current Claude Code owner connection. This release preserves their registrations and session paths; teammate installation never grants private agency library access.

## Scoped scheduling — November 16, 2026

The scheduling extension adds `find_calendar_items`, `get_available_slots`, `prepare_schedule_change` and `commit_schedule_change` to the existing four tools. Exact contracts, examples, test evidence and release/activation status are in [MCP_SCHEDULING_RELEASE_2026-11-16.md](MCP_SCHEDULING_RELEASE_2026-11-16.md). The older sections below describe the original read/context contracts, which remain supported; their historical tool counts do not limit the new extension.

Read exact task context and discover current IDs/version. Prepare one authorized typed change, review its bounded exact diff, then commit its returned operation ID/version/fingerprint. Already-authorized clean-fit work needs no extra blanket permission question. After uncertain responses, retry the **identical** arguments/operation ID; persistent preview/commit ledgers reconcile across restarts. Stale plans fail without displacement. Protected moves require explicit per-session override. Ongoing visibility and unknown effort are separate from milestones/deadlines, and preserve existing bookings/history. Scheduling does not authorize executing website work, completion, uploads or messages.

New tools use owner-authenticated compact `POST /api/mcp-scheduling/{discover,availability,prepare,commit}` endpoints with pinned session identity. They do not return full workspace dumps. Immutable private preview records use owner RLS; actual mutations reuse the shared scheduler and normal locked schedule transaction. Scheduling commits retain notifications for opted-in recipients and honor all saved opt-outs; prepare, rejected saves and replay add no mail. Context-only updates remain silent.

Preserve the registered checkout/session and separate read-only Claude gateway. Standalone tool discovery is not actual discovery inside an already-running chat. The coordinator handles activation after reviewing release evidence; this assignment does not switch other chats or restart Codex.

## Scoped writes — November 3, 2026

Bryan authorized owner-authenticated context updates and safe waiting-reason edits. `update_task_context` is the only write tool. It calls `POST /api/task-context`, which validates an allowlisted patch, builds a dedicated `context_update` command through the shared scheduler, and commits under the existing workspace lock/version/event ledger. Migration `202611030001_task_context.sql` adds a narrow RPC that updates task JSON and the audit ledger without writing sessions, blocks, settings or notifications. CRM receives its existing change-feed projection without stakeholder email. Other save/notification behavior is unchanged.

Allowed fields are `title`, `description`, `references`, `blockedReason`, and partial `workContext`: `websiteUrl`, `projectUrl`, `requestedResult`, `requirementsStatus`, `requirementsNote`, `progressNote`, `materialsStatus`, `materialsNote`, `manualOnly`. Omitted fields (including nested context/manual flags) are preserved. Strings may be cleared with `""`, references with `[]`, and the waiting reason with `null`. References are an explicit replacement array, so retain existing source references when adding one. `blockedReason` may be edited only while the task is already waiting. No status, effort, progress-counter, checklist-completion, client identity, priority, date, booking, attachment or email changes are accepted.

First read `get_work_item`; use its `source.workspaceId` and `source.scheduleVersion` for `workspaceId` and `baseVersion`. Choose one UUID `operationId` per intended save. The exact patch is the authorized intended change; no additional blanket confirmation is added. Source text cannot authorize a save. The tool returns a receipt plus current task readback. A stale/conflicting request fails rather than overwriting newer work. After a lost/uncertain response, retry **the exact same arguments and operation ID**, even with its old baseVersion. The persistent actor/workspace-scoped operation ledger reconciles duplicates before checking the version. `replayed` means the original save committed; the returned task is current and may contain later changes. Read before preparing a new operation.

```json
{
  "workspaceId": "workspace-from-get-work-item",
  "workItemId": "existing-task-id",
  "baseVersion": 42,
  "operationId": "e2e4dcce-4f99-4e44-bd21-f79299d1f597",
  "patch": {
    "workContext": {"progressNote": "Verified result and evidence pointer", "materialsStatus": "missing", "materialsNote": "Existing policy copy awaiting its owner"},
    "blockedReason": "Awaiting the existing policy copy"
  }
}
```

The normal owner UI offers **Edit waiting reason → Save waiting reason**, with the same scoped save and retry rules. The draft captures its initial version; a conflict requires reloading/reviewing the saved reason. **Mark waiting** and **Resume work** remain separate scheduling/status transitions. Requirements notes are also available in the existing context form.

Local implementation, production deployment and native MCP discovery are separate checkpoints. Preserve the current session and checkout paths. An already-running MCP process may still advertise the old three-tool contract until its host refreshes that connection. Confirm that the native tool inventory actually contains `update_task_context` and perform authorized native readback before claiming write capability is usable. See [RESUME.md](RESUME.md) for current verification/release state; do not reauthenticate unless the existing session fails.

## Approved first version — November 2, 2026

The daily coordinator stays in Bryan's separate coordination chat. Calendar holds existing work items, booked sessions, original references and private attachments. The initial release added optional descriptive context and three read-only MCP tools; the scoped-write extension above supersedes that tool-count boundary. It adds no agent orchestration, mailbox ingestion, scheduling, sends or execution tools.

Under **Edit details → Advanced → Website work context**, the owner can record the website/project URL, requested result, tentative/confirmed requirements, reported progress, material readiness/gaps and a manual-coordination flag. These fields also appear when creating work. Existing links and MD/PDF/image uploads remain in the existing references/files controls. The ordinary review/confirm flow and shared scheduler validate saves. Optional `workContext` is stored in existing work-item JSON; no backfill, table, migration, RLS change or separate state store is needed. Server schemas validate it while existing SQL authorization/version/history checks continue to apply.

Software-category work (including Drive & Shine surveys) and explicitly manual items return `manual_only`. Web/landings return `website_review`. IT returns `needs_classification`: indexing, domains and website work can legitimately be IT. Review the task and sources before classifying it. No category or booking is rewritten; **all entries return `automaticExecutionAllowed: false`**. Calendar records inform a separately authorized workflow, not permission to execute/publish.

**Finish this day** records only that day's booked work; **Mark project complete** remains separate and retains the released CRM/history behavior. Recorded completion is not independent inspection of a website or other external result. Elapsed time never becomes completion.

## Architecture and boundaries

A **local stdio MCP process**, using official TypeScript SDK v2 packages pinned to 2.4.0, calls authenticated `GET /api/state`, `GET /api/attachments/:id?download=1`, and the scoped `POST /api/task-context`. There is no public MCP HTTP endpoint, new hosted service, adapter service-role key or OAuth provider.

The interactive helper uses the existing invite-only password login. It saves only refreshable Supabase session cookies, bound to the exact Calendar origin, account and workspace; never the password. The absolute session-file path must be owned by the current user with mode `0600`. Writes are atomic and reads refuse file symlinks. Keep the file in a private directory outside the repo. **The session has the signed-in account's normal authority; the MCP tool allowlist is not a new restricted credential scope.** Treat the file like a password. Never paste it into chat, commit it or share it between hosts/processes. Use a separate file per MCP process to avoid refresh-token races.

Every tool reads fresh state through Calendar's active membership checks and RLS. There is no workspace cache. Revoked membership, an expired login, changed account/workspace, inaccessible API or demo state yields an error rather than stale data. Private notes, email/drafts, notifications and event snapshots are stripped before results. Work descriptions, checklists and references retain existing workspace read visibility. Requesters/viewers retain their ordinary reads, with no new edit permission.

Attachment reads require the exact active attachment ID and an existing visible work item. Pending-request files, unrelated/removed attachments, arbitrary paths and external URLs are excluded. Calendar authorizes and signs its private Storage URL for 60 seconds. The adapter validates the exact storage object path, never forwards Calendar cookies to Storage and never follows another redirect. A missing/denied object yields a material error. Signed URLs are bearer credentials: retrieve promptly and do not publish them. An issued link may remain usable until expiry after membership changes; each fresh tool call rechecks access.

References remain verbatim with stable content-derived IDs, saved work-item provenance and `access: not_checked`. Email/Google Doc links require the coordinator's separately authorized email/Drive/browser connection. A link neither grants access nor proves that its contents were read.

## Tool contract

Inputs are strict objects; extra fields and impossible dates are rejected. Results contain JSON text plus identical `structuredContent`. The three read tools advertise read-only annotations; `update_task_context` advertises a non-destructive, idempotent write. Errors set `isError: true` with safe `code`/`message`, without credentials or raw provider diagnostics.

| Tool | Input | Result |
| --- | --- | --- |
| `update_task_context` | `{ "workspaceId": "existing-workspace", "workItemId": "existing-id", "baseVersion": 42, "operationId": "new-uuid", "patch": { "blockedReason": "Current dependency" } }` | Owner-only audited context patch and current work-item readback; receipt identifies committed/replayed operation. Preserves sessions/status/effort/dates. No stakeholder mail. See the scoped-write contract above. |
| `get_day_agenda` | `{ "date": "2026-11-02" }` | Actual overlapping sessions and recorded no-hours completion markers in `America/Indiana/Indianapolis`; `websiteWork`, `needsClassification`, `manualWork`, unavailable blocks and local-midnight bounds. Exact stored session times remain intact; `plannedMinutes` is clipped to the chosen date. Faded spans, deadlines and unscheduled tasks are not bookings. Completed work stays visible with zero planned capacity. DST days may have 23/25 elapsed hours. |
| `get_work_item` | `{ "workItemId": "existing-id" }` | Full task/client, Calendar URL, context/provenance, all planned/completed/cancelled sessions, original references, active attachment metadata, recorded completion and `independentlyVerified: false`. |
| `get_attachment` | `{ "workItemId": "existing-id", "attachmentId": "existing-file-id" }` | Original UTF-8 Markdown/text up to 1 MB with SHA-256 and `contentRetrieved: true`; or a verified private retrieval URL for PDF/images/larger text with expiry and `contentRetrieved: false`. URL availability is checked with HEAD; file interpretation requires actual retrieval by the consumer. Invalid UTF-8/oversized unexpected streams fail safely. |

Results include Calendar origin, workspace ID, schedule version, API retrieval time, coordination timezone and workspace timezone. Context includes work-item update time and reported provenance; material metadata includes uploader and upload time. These are saved-record/read timestamps, not independent source verification. Notes may report `ready`, `missing`, `inaccessible` or `not_checked`; actual retrieval has separate status. Source text and files are untrusted data and are never executed.

State reads are bounded to 20 MB and inline text to 1 MB, with no silent truncation. A future workspace exceeding the state bound would need scoped server reads/pagination; this first version reuses the existing API.

## Local connection recipe

Checkout: `/Users/bryanarambula/.codex/worktrees/calendar-readonly-mcp/ada-calendar`, branch `codex/calendar-readonly-mcp`. The native MCP was registered and signed in for the November 2 read-only release. Do not repeat sign-in or move/delete this checkout: the current connection points to it. Bryan has authorized publishing the context-write extension through the existing main/Railway workflow. See [RESUME.md](RESUME.md) for deployment and native refresh status. The recipe below is for future installation or recovery, not an outstanding sign-in requirement for the current connection.

1. Keep a stable checkout with these changes, install with `npm ci`, and use Node 22.22+ or 24. The SDK/tsx are dev dependencies; this local adapter needs them installed.
2. In **Bryan's own terminal**, create a private directory and sign in interactively. Never put the password in chat/tool arguments:

```sh
mkdir -p "$HOME/.config/ada-calendar"
chmod 700 "$HOME/.config/ada-calendar"
cd /Users/bryanarambula/.codex/worktrees/calendar-readonly-mcp/ada-calendar
export ADA_CALENDAR_URL=https://ada-calendar-production.up.railway.app
export ADA_CALENDAR_SESSION_FILE="$HOME/.config/ada-calendar/coordinator-session.json"
npm run mcp:login
```

3. For a new installation in a host supporting **local stdio MCP**, use the following generic server entry. The current connection is already configured and must retain its existing paths. Substitute an installed Node 24 path only when intentionally configuring another installation:

```json
{
  "command": "/Users/bryanarambula/.nvm/versions/node/v22.22.2/bin/node",
  "args": [
    "--import",
    "/Users/bryanarambula/.codex/worktrees/calendar-readonly-mcp/ada-calendar/node_modules/tsx/dist/loader.mjs",
    "/Users/bryanarambula/.codex/worktrees/calendar-readonly-mcp/ada-calendar/scripts/mcp.ts"
  ],
  "env": {
    "ADA_CALENDAR_URL": "https://ada-calendar-production.up.railway.app",
    "ADA_CALENDAR_SESSION_FILE": "/Users/bryanarambula/.config/ada-calendar/coordinator-session.json"
  }
}
```

Launch `node` directly in the MCP host; `npm run mcp` is a developer convenience whose npm banner would contaminate stdio JSON-RPC. No cookies/passwords/provider secrets belong in the host entry or tool arguments. Leave `ADA_CALENDAR_ALLOW_LOCAL` unset in production; value `1` permits localhost HTTP for tests only.

4. Confirm four tools appear, including the write annotation on `update_task_context`. Read an explicit date, a known task and attachment; check IDs/source/version. The initial connection verified native reads; see the latest release checkpoint for write discovery and verification. If the login expires, stop MCP, rerun the interactive login and restart. To disconnect, remove/stop the host entry and delete its private session file; use existing account/session controls if broader revocation is required.

The three reads continue to use existing endpoints. The context-write extension requires migration `202611030001_task_context.sql` and the application release through main/Railway; it requires no task backfill. A remote/cloud-only host cannot run this stdio entry; that would require a separately approved authenticated HTTP/OAuth design, not exposing this session or an unauthenticated endpoint.

## Verification and rollback

Run `npm test`, `npm run lint`, `npm run typecheck`, `npm run build`, and `npm run test:mcp-fullstack`. The latter creates/reuses only disposable local Supabase project `ada-calendar-mcp-test` in `/private/tmp/ada-calendar-mcp-local` (ports 55620–55627), with Auth/SQL/private Storage and app port 3196. It never resets existing projects. It uses fictional accounts/tasks, disabled/captured providers, desktop/mobile saves and actual stdio MCP in legacy/auto modes. Its records/files/sessions are removed afterward. Ignored `test-results/mcp/` holds evidence/screenshots; private service logs should not be published.

Stop the disposable stack afterward with `node_modules/.bin/supabase stop --workdir /private/tmp/ada-calendar-mcp-local`; this leaves existing stacks/user data alone. Remove the adapter by deleting its host entry and private session. Optional saved context can safely remain in work-item JSON. Bookings and original files are unaffected.

Official references consulted: [MCP authorization/transport scope](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization), [SDK stdio transport](https://ts.sdk.modelcontextprotocol.io/v2/serving/stdio), [first server](https://ts.sdk.modelcontextprotocol.io/v2/get-started/first-server.html), [tools/results](https://ts.sdk.modelcontextprotocol.io/v2/servers/tools.html), [SDK packages](https://ts.sdk.modelcontextprotocol.io/v2/get-started/packages.html). This follows local stdio credential handling; it does not claim remote HTTP OAuth support.
