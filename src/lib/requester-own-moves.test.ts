/** Fictional data only. Requesters may move bookings of their own tasks into open time. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fixture, at } from "./mcp/test-fixtures";
import { DEMO_MEMBERS } from "./fixtures";
import { newWorkItem } from "./work";
import type { AppState, WorkItem, WorkSession } from "./types";

vi.mock("server-only", () => ({}));
vi.mock("./server/supabase", () => ({ getSupabaseAdminClient: vi.fn(), getSupabaseServerClient: vi.fn(), clearSupabaseSessionCookies: vi.fn() }));
vi.mock("./server/service", async () => {
  const demo = await import("./server/demo-store");
  return { demoEnabled: () => true,
    store: { getState: vi.fn(async (id: string) => demo.getDemoState(demo.demoActor(id))),
      commit: demo.commitDemoProposal, request: demo.submitDemoRequest, hasCommittedOperation: demo.hasCommittedDemoOperation } };
});
import { prepareSchedule, commitSchedule } from "./server/mcp-scheduling";
import { getDemoState, undoDemoEvent } from "./server/demo-store";
import { availableSlots } from "./mcp/scheduling-plan";
import { planCommands } from "./scheduler";
import type { PrepareScheduleInput } from "./mcp/scheduling-contract";

const owner = DEMO_MEMBERS[0], kyle = DEMO_MEMBERS.find(m => m.id === "kyle")!, william = DEMO_MEMBERS.find(m => m.id === "william")!;
const mon = "2026-11-02", tue = "2026-11-03", wed = "2026-11-04", thu = "2026-11-05";
let directory: string;
const task = (id: string, requester: typeof kyle | null, extra: Partial<WorkItem> = {}): WorkItem => ({
  ...newWorkItem(owner, mon, { id, clientId: "becht", title: `FICTIONAL ${id}`, estimatedMinutes: 120, remainingMinutes: 120, createdAt: "2026-11-01T13:00:00Z", updatedAt: "2026-11-01T13:00:00Z" }),
  requesterId: requester?.id ?? null, requestedBy: requester?.name ?? owner.name, ...extra });
const session = (itemId: string, day: string, from: string, to: string, extra: Partial<WorkSession> = {}): WorkSession => ({
  id: `${itemId}-${day}-${from.replace(":", "")}`, workItemId: itemId, start: at(day, from), end: at(day, to), status: "planned", protected: false, usesReserve: false, ...extra });
async function seed(change: (state: AppState) => void = () => {}) {
  const state = fixture(); state.mode = "demo"; state.actor = owner;
  state.items = [task("kyle-task", kyle), task("william-task", william), task("bryan-task", null)];
  state.sessions = [session("kyle-task", tue, "09:00", "11:00"), session("william-task", tue, "11:00", "12:00"), session("bryan-task", tue, "13:00", "15:00")];
  state.events = []; state.notifications = []; state.requests = [];
  change(state);
  await writeFile(path.join(directory, "ada-demo.json"), JSON.stringify(state));
}
const move = (moves: { workItemId: string; fromDate: string; toDate: string; newDueDate?: string }[]): PrepareScheduleInput =>
  ({ workspaceId: "fictional-workspace", baseVersion: 17, operationId: randomUUID(), change: { kind: "move_own", moves } });
const commitInput = (preview: Awaited<ReturnType<typeof prepareSchedule>>) => ({ workspaceId: preview.source.workspaceId,
  operationId: preview.operationId, baseVersion: preview.baseVersion, reviewFingerprint: preview.reviewFingerprint });
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "ada-own-moves-"));
  vi.stubEnv("ADA_DEMO_MODE", "true"); vi.stubEnv("ADA_DATA_DIR", directory); vi.stubEnv("APP_URL", "http://localhost:3000");
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-02T13:00:00Z"));
  await seed();
});
afterEach(async () => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.clearAllMocks(); await rm(directory, { recursive: true, force: true }); });

describe("requesters moving their own booked work", () => {
  it("moves the requester's own task into open time, leaves everything else identical, and reports what moved", async () => {
    const before = await getDemoState(kyle);
    const prepared = await prepareSchedule(kyle, move([{ workItemId: "kyle-task", fromDate: tue, toDate: wed }]), before);
    expect(prepared.whatMoves).toHaveLength(1);
    expect(prepared.whatMoves[0]).toContain("FICTIONAL kyle-task");
    expect(prepared.whatMoves[0]).toMatch(/Was: Tue, Nov 3.*\n.*Now: Wed, Nov 4/s);
    expect(await getDemoState(kyle)).toEqual(before);
    const result = await commitSchedule(kyle, commitInput(prepared), before);
    expect(result.receipt.outcome).toBe("committed");
    expect(result.receipt.whatMoved).toEqual(prepared.whatMoves);
    const after = await getDemoState(owner);
    expect(after.version).toBe(18);
    expect(after.sessions.find(s => s.workItemId === "kyle-task")).toMatchObject({ start: at(wed, "09:00"), end: at(wed, "11:00") });
    for (const id of ["william-task", "bryan-task"]) {
      expect(after.sessions.filter(s => s.workItemId === id)).toEqual(before.sessions.filter(s => s.workItemId === id));
      expect(after.items.find(i => i.id === id)).toEqual(before.items.find(i => i.id === id));
    }
    const moved = after.notifications.filter(n => n.kind === "moved");
    expect(moved.map(n => n.recipient).sort()).toEqual([owner.email, kyle.email].sort());
    expect(moved[0].subject).toBe("ADA Calendar · Work moved");
    expect(moved[0].body).toContain("Kyle changed Bryan's calendar and existing work moved.");
    expect(after.notifications.filter(n => n.recipient === kyle.email)).toHaveLength(1);
    // An exact retry reconciles without a second save or email.
    const replay = await commitSchedule(kyle, commitInput(prepared), await getDemoState(kyle));
    expect(replay.receipt.outcome).toBe("replayed");
    expect((await getDemoState(owner)).notifications).toHaveLength(after.notifications.length);
  });

  it("refuses a teammate's, Bryan's, protected, software, manual-only and already-started work", async () => {
    const state = await getDemoState(kyle);
    const denied = async (workItemId: string, current = state, actor = kyle) =>
      prepareSchedule(actor, move([{ workItemId, fromDate: tue, toDate: wed }]), current).then(() => "allowed", error => `${error.code}: ${error.message}`);
    expect(await denied("william-task")).toMatch(/cannot_fit: You can move only work that you requested/);
    expect(await denied("bryan-task")).toMatch(/You can move only work that you requested/);
    await seed(s => { s.sessions[0].protected = true; });
    expect(await denied("kyle-task", await getDemoState(kyle))).toMatch(/protected time/);
    await seed(s => { s.items[0].category = "software"; });
    expect(await denied("kyle-task", await getDemoState(kyle))).toMatch(/Software and manually flagged/);
    await seed(s => { s.items[0].workContext = { websiteUrl: "", projectUrl: "", requestedResult: "", requirementsStatus: "tentative", progressNote: "", materialsStatus: "not_checked", materialsNote: "", manualOnly: true }; });
    expect(await denied("kyle-task", await getDemoState(kyle))).toMatch(/Software and manually flagged/);
    // Bryan started this task earlier today: today's remaining bookings stay put.
    await seed(s => { s.sessions = [session("kyle-task", mon, "09:00", "10:00", { status: "completed" }), session("kyle-task", mon, "14:00", "15:00")]; });
    vi.setSystemTime(new Date("2026-11-02T16:00:00Z"));
    const started = await getDemoState(kyle);
    expect(await prepareSchedule(kyle, move([{ workItemId: "kyle-task", fromDate: mon, toDate: wed }]), started).then(() => "allowed", e => e.message)).toMatch(/already started this work today/);
    expect((await getDemoState(owner)).version).toBe(17);
  });

  it("never displaces other work: a full destination day is refused and nothing changes", async () => {
    await seed(s => { s.sessions.push(session("bryan-task", wed, "09:00", "12:00"), session("william-task", wed, "12:30", "17:00")); s.items[2].remainingMinutes = 300; s.items[2].estimatedMinutes = 300; s.items[1].remainingMinutes = 330; s.items[1].estimatedMinutes = 330; });
    const before = await getDemoState(kyle);
    await expect(prepareSchedule(kyle, move([{ workItemId: "kyle-task", fromDate: tue, toDate: wed }]), before)).rejects.toMatchObject({ code: "cannot_fit" });
    expect(await getDemoState(kyle)).toEqual(before);
  });

  it("requires an explicit new due date when a move passes the due date, then saves exactly that date", async () => {
    await seed(s => { s.items[0].targetDate = tue; s.items[0].deadline = tue; });
    const before = await getDemoState(kyle);
    await expect(prepareSchedule(kyle, move([{ workItemId: "kyle-task", fromDate: tue, toDate: wed }]), before)).rejects.toThrow(/passes its due date 2026-11-03/);
    await expect(prepareSchedule(kyle, move([{ workItemId: "kyle-task", fromDate: tue, toDate: thu, newDueDate: wed }]), before)).rejects.toThrow(/cannot be earlier than the day/);
    const prepared = await prepareSchedule(kyle, move([{ workItemId: "kyle-task", fromDate: tue, toDate: wed, newDueDate: thu }]), before);
    expect(prepared.whatMoves[0]).toContain("Due date: 2026-11-03 → 2026-11-05");
    await commitSchedule(kyle, commitInput(prepared), before);
    const item = (await getDemoState(owner)).items.find(i => i.id === "kyle-task")!;
    expect(item).toMatchObject({ deadline: thu, targetDate: thu, estimatedMinutes: 120, remainingMinutes: 120, title: "FICTIONAL kyle-task", requesterId: "kyle" });
  });

  it("saves several of the requester's moves as one change with one email each", async () => {
    await seed(s => { s.items.push(task("kyle-second", kyle)); s.sessions.push(session("kyle-second", tue, "15:00", "17:00")); });
    const before = await getDemoState(kyle);
    const prepared = await prepareSchedule(kyle, move([{ workItemId: "kyle-task", fromDate: tue, toDate: wed }, { workItemId: "kyle-second", fromDate: tue, toDate: wed }]), before);
    expect(prepared.whatMoves).toHaveLength(2);
    await commitSchedule(kyle, commitInput(prepared), before);
    const after = await getDemoState(owner);
    expect(after.version).toBe(18); expect(after.events).toHaveLength(1);
    // The second task keeps its two hours and splits around lunch; nothing else moves.
    expect(after.sessions.filter(s => s.workItemId.startsWith("kyle")).map(s => [s.start, s.end]).sort()).toEqual([[at(wed, "09:00"), at(wed, "11:00")], [at(wed, "11:00"), at(wed, "12:00")], [at(wed, "12:30"), at(wed, "13:30")]]);
    expect(after.sessions.filter(s => !s.workItemId.startsWith("kyle"))).toEqual(before.sessions.filter(s => !s.workItemId.startsWith("kyle")));
    expect(after.notifications.filter(n => n.kind === "moved")).toHaveLength(2);
  });

  it("sends a moved-back email when Bryan undoes a requester's move, and no move email for ordinary changes", async () => {
    const before = await getDemoState(kyle);
    await commitSchedule(kyle, commitInput(await prepareSchedule(kyle, move([{ workItemId: "kyle-task", fromDate: tue, toDate: wed }]), before)), before);
    const saved = await getDemoState(owner);
    const undone = await undoDemoEvent(owner, saved.events[0].id);
    expect(undone.sessions).toEqual(before.sessions);
    const back = undone.notifications.filter(n => n.subject === "ADA Calendar · Work moved back");
    expect(back.map(n => n.recipient).sort()).toEqual([owner.email, kyle.email].sort());
    // A clean new booking moves nothing, so it produces no move summary.
    const state = await getDemoState(kyle);
    const create: PrepareScheduleInput = { workspaceId: "fictional-workspace", baseVersion: state.version, operationId: randomUUID(), change: { kind: "create", task: {
      clientId: "becht", title: "FICTIONAL clean fit", description: "", category: "web", webKind: "edit", estimatedMinutes: 60, windowStart: thu, windowEnd: null,
      targetDate: null, deadline: null, minimumSessionMinutes: 15, references: [] }, booking: { startDate: thu, endDate: thu, minutes: 60, distribution: "total" } } };
    const prepared = await prepareSchedule(kyle, create, state);
    expect(prepared.whatMoves).toEqual([]);
    await commitSchedule(kyle, commitInput(prepared), state);
    expect((await getDemoState(owner)).notifications.filter(n => n.kind === "moved")).toHaveLength(4);
  });

  it("shows each day's booked work and which of it the signed-in person may move", async () => {
    const day = (state: AppState) => availableSlots(state, { startDate: tue, endDate: tue }).days[0].booked;
    expect(day(await getDemoState(kyle)).map(b => [b.workItemId, b.movableByYou])).toEqual([["bryan-task", false], ["kyle-task", true], ["william-task", false]]);
    expect(day(await getDemoState(owner)).every(b => b.movableByYou)).toBe(true);
  });

  it("still forbids every other requester edit in the shared scheduler", async () => {
    const state = await getDemoState(kyle);
    const plan = (commands: Parameters<typeof planCommands>[1]) => planCommands(state, commands, kyle);
    expect(plan([{ type: "status", itemId: "kyle-task", status: "completed" }]).conflicts[0].code).toBe("forbidden");
    expect(plan([{ type: "resize_booking", sessionId: state.sessions[0].id, minutes: 60 }]).conflicts[0].code).toBe("forbidden");
    expect(plan([{ type: "move", sessionId: state.sessions[0].id, start: at(wed, "09:00"), end: at(wed, "11:00") }]).conflicts[0].code).toBe("forbidden");
    expect(plan([{ type: "move_booking", sessionId: state.sessions[0].id, date: wed, overrideProtected: true }]).conflicts[0].code).toBe("forbidden");
    expect(plan([{ type: "move_bookings", sessionIds: [state.sessions[1].id], date: wed }]).conflicts[0].code).toBe("not_movable");
  });
});
