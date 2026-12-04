# Team scheduling through Claude — build plan

Written December 3, 2026. Status: **approved by Bryan on December 3. Parts 1–3 are built on branch `claude/team-scheduling` and not yet released. Part 4 (online connector) is not started.** See [MCP_COORDINATION.md](MCP_COORDINATION.md) for what was built.

## The goal

Kyle and Willian schedule work on Bryan's calendar by talking to their own Claude (regular chat, Cowork, or Claude Code). When a new task does not fit, they decide which of their own tasks moves, they see exactly what moved, and everyone gets a short summary. Bryan stops fitting tasks, moving work, and writing "here is what I moved" messages.

## What Bryan decided

| Topic | Decision |
| --- | --- |
| Where it works | Regular Claude chat and Cowork, plus Claude Code as today |
| Moving tasks | Each person can move **their own** tasks only |
| Due dates | They can pick a new due date for a task they move |
| Protected time and lunch | Cannot be touched |
| Work Bryan already started today | Cannot be moved |
| Software and flagged work | Only Bryan moves it |
| Blocked by someone else's work | Their Claude offers other options first. If none work, Bryan gets a request with the fix worked out and approves or declines in one click |
| In chat | Their Claude shows what will move before saving, and what moved after |
| Email | A "what moved" email, only when something moved. Goes to the person who scheduled, anyone whose task moved, and Bryan |
| Other Calendar emails | Stay off for Kyle and Willian |
| Undo | Bryan can undo a change |

## This changes a project rule

`AGENTS.md` currently says requesters may book clean-fit work only, cannot edit existing work, and that any displacement needs owner approval. This plan replaces that with: requesters may move their own future work inside the guardrails above; everything else still needs Bryan. The rule text gets updated as part of the build so the next person working here does not undo it.

## What already exists (on `origin/main`)

- The eight Calendar tools and the Claude Code adapter (MCP v1.3.0, released November 23).
- Requesters can read availability and submit new work. A conflict becomes a pending request for Bryan.
- The shared scheduler already knows how to work out "to fit this, move that," and already produces a ready proposal when a requester's task would move existing work. Today it always sends that proposal to Bryan.
- Bryan's Requests screen with approve and decline.
- Email queue, worker, and a per-person "receive updates" switch.
- Undo for the latest change.

So most of this is changing who is allowed to confirm a move, not inventing new scheduling.

## Build order

I recommend building the move rules and the email first, then the online connector. The first part is what saves Bryan time, it carries less risk, and it works right away for whoever already has Claude Code set up. The connector then makes the same thing available in regular chat and Cowork.

### Part 1 — Let them move their own tasks

1. **Scheduler rule.** When a requester's plan moves existing work, it no longer always needs approval. It is allowed without approval only when every moved task:
   - was requested by that same person,
   - is in the future and not started today,
   - is not protected, not software, and not flagged manual-only,
   - still fits inside 9–5, lunch, and the saved daily hours after the move.

   Anything else keeps today's behavior: a pending request for Bryan.
2. **They choose what moves.** The scheduler never silently picks a task to push. Their Claude asks for options, the person picks, and the save names exactly which tasks may move. A save that would move anything not named is rejected.
3. **Move without a new task.** They can also just move one of their own tasks to another date, with the same guardrails.
4. **New due date.** When a move pushes a task past its due date, they must give a new date as part of the same save. No silent due-date changes.
5. **Enforced on the server.** All of this is checked by the shared scheduler and the database, not by Claude. Claude's suggestion is only a proposal. A database migration updates the requester save path so its checks match the server's.
6. **Preview, then save.** Same two steps as today: prepare shows the exact list of changes; commit saves exactly that list or fails if the calendar changed in between.

### Part 2 — Blocked by someone else's work

1. The preview tells their Claude who the blocking work belongs to (theirs, a teammate's, or Bryan's) and lists other options: next open time, splitting across days, or moving one of their own tasks.
2. If they still want the original date, it is submitted as a pending request with the full move list attached.
3. Bryan sees it in the existing Requests screen: what gets added, what moves, old and new dates. Approve applies all of it; decline changes nothing.
4. I will check that approve really is one click for these and fix it if it is not.

### Part 3 — "What moved" email and chat summary

1. **New email type**, separate from all other Calendar mail. Sent only when an existing booking moved or a due date changed.
2. **Recipients:** the person who made the change, anyone whose task moved, and Bryan. One email per person per change, never duplicates.
3. **Content:** who scheduled what, each task that moved with old and new dates, any new due date, and a link to the calendar.
4. **Preferences:** this type ignores the general "receive updates" switch, so Kyle and Willian get it while every other email stays off. Willian's current pause stays in place for everything else. It gets its own switch so it can be turned off later if someone asks.
5. **Chat:** the save result carries the same list, so their Claude tells them right there what moved.
6. **Approvals and undo:** approving a blocked request sends the same email. If Bryan undoes a change, a short "this was moved back" email goes to the same people.

### Part 4 — Online connector for regular chat and Cowork

1. **One address** on the existing Railway app (for example `/api/mcp`). No new hosted service.
2. **Sign-in.** In Claude they click Connect, land on the ADA Calendar sign-in page, sign in with their own existing account, and approve. No passwords in chat. Each person's access is their own and follows their role.
3. **Same tools, same rules.** The connector calls the same server code as the Claude Code adapter, so there is one set of rules, not two. Requesters only see the tools they can use.
4. **Safety:** every call rechecks membership, so removing someone cuts access right away. Request size and rate limits apply. No private notes, email drafts, or other people's private data are returned.
5. **Claude Code keeps working.** The existing adapter gets a small update (v1.4.0) for the new move options. Bryan's own connections are not touched.

### Part 5 — Testing and release

- Unit and server tests for every guardrail, including attempts to move a teammate's task, protected time, started work, and software work.
- Full local test with made-up accounts: fits cleanly, moves own task, blocked by teammate, Bryan approves, Bryan declines, undo.
- A real end-to-end test from Claude chat using made-up accounts before Kyle or Willian connect.
- No real emails during development. Captured messages only, as the project rules require.
- Lint, type check, production build, browser tests, CI.
- Release in the usual order: database migration first, then the app, then verify production health and that Bryan's existing connection still works.
- Short setup note for Kyle and Willian: "add this connector, sign in, try these three prompts."

## Things I need to confirm while building

These do not block approval, but they could change details:

1. **Sign-in method.** Claude's chat connectors need a specific secure sign-in flow. The calendar's login provider appears to support it. I will confirm against current documentation before building. If it does not fit, the fallback is a small sign-in service inside the app, which is more work.
2. **Their Claude plans.** Custom connectors depend on plan type, and on team plans an admin has to add them. I need to know what Kyle and Willian are on.
3. **Cowork.** It should use the same connector as chat. I will verify with a real test instead of assuming.
4. **Live email.** Kyle and Willian only get the new email if production email is sending for real. I will check the current mode and ask Bryan before switching anything.

## What Bryan will need to do

- Approve this plan.
- Tell me what Claude plans Kyle and Willian are on.
- Approve turning on real email for the "what moved" type when it is ready.
- After release, Kyle and Willian each connect once and sign in themselves.

## How Part 1 was built (differs slightly from the outline above)

Moving a task and adding a new task are two separate saves, not one. The scheduler's safe "move a booked day into open time" operation cannot be combined with creating work, and keeping them separate means a move can never push anyone else's work. In practice the requester's Claude moves their task first, then books the new one. Each move sends its own "what moved" summary.

"One click" approval for a blocked request is two steps in the existing Requests screen: **Review with current schedule**, then **Approve this reviewed plan**. That screen already shows what would move. It was left as is.

## How Part 4 was built

- **Sign-in method confirmed.** The calendar's login provider (Supabase) has a built-in OAuth 2.1 server that Claude's custom connectors can use, so the fallback sign-in service was not needed. It is a beta feature of the provider and must be switched on in its dashboard.
- **Claude plans.** Custom connectors are available on Free (one connector), Pro, Max, Team and Enterprise. On Team, an owner adds the connector and each member then connects.
- **Off until switched on.** The connector answers "not found" until `ADA_MCP_CONNECTOR=enabled` is set on the hosted app.
- **Cowork and Claude chat with a real Claude account are not verified yet.** Claude only connects to public HTTPS addresses, so this can only be tested after release. Local testing used a stand-in app going through the same sign-in, approval and tool calls.
- Technical details are in [MCP_COORDINATION.md](MCP_COORDINATION.md) under "Hosted connector".

