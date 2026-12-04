import { describe, expect, it } from "vitest";
import { at, booking, fixture, now } from "./test-fixtures";
import { preparePlan } from "./scheduling-plan";
import { prepareScheduleSchema } from "./scheduling-contract";
import { planCommands } from "../scheduler";
import { randomUUID } from "node:crypto";

const input = (change: unknown) => prepareScheduleSchema.parse({ workspaceId: "fictional-workspace", baseVersion: 17, operationId: randomUUID(), change });
function fullyBooked() {
  const state = fixture();
  state.sessions = [{ ...booking("website", "2026-11-03"), end: at("2026-11-03", "11:00") }, booking("website", "2026-10-30", "completed")];
  state.items[0].status = "planned";
  return state;
}
describe("add_effort scheduling intent", () => {
  it("refuses more booking on a fully reserved task until effort is added", () => {
    const state = fullyBooked();
    expect(() => preparePlan(state, state.actor, input({ kind: "book", workItemId: "website", booking: { startDate: "2026-11-04", endDate: "2026-11-04", minutes: 60, distribution: "total" } }), now))
      .toThrow(/unreserved remaining/);
  });
  it("raises total and remaining together and books nothing by itself", () => {
    const state = fullyBooked();
    const { diff, proposal } = preparePlan(state, state.actor, input({ kind: "add_effort", workItemId: "website", addMinutes: 90 }), now);
    expect(proposal.sessions).toEqual(state.sessions);
    expect(diff.sessions).toEqual([]);
    expect(diff.items).toHaveLength(1);
    expect(diff.items[0].fields).toMatchObject({ estimatedMinutes: { before: 120, after: 210 }, remainingMinutes: { before: 120, after: 210 } });
    expect(Object.keys(diff.items[0].fields).every(key => ["estimatedMinutes", "remainingMinutes", "forecastDate"].includes(key))).toBe(true);
  });
  it("adds effort and books exactly the requested new time in one operation, leaving existing bookings and history alone", () => {
    const state = fullyBooked();
    const { diff, proposal } = preparePlan(state, state.actor, input({ kind: "add_effort", workItemId: "website", addMinutes: 60,
      booking: { startDate: "2026-11-04", endDate: "2026-11-04", minutes: 60, distribution: "total" } }), now);
    for (const session of state.sessions) expect(proposal.sessions).toContainEqual(session);
    const added = proposal.sessions.filter(s => !state.sessions.some(o => o.id === s.id));
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ workItemId: "website", status: "planned", start: at("2026-11-04", "09:00"), end: at("2026-11-04", "10:00") });
    expect(diff.sessions).toHaveLength(1);
    expect(proposal.items[0]).toMatchObject({ estimatedMinutes: 180, remainingMinutes: 180, status: "planned" });
    // The frozen commands replay to the same plan through the shared scheduler.
    const replay = planCommands(state, proposal.commands, state.actor, { operationId: proposal.operationId, now, approveDisplacement: false });
    expect(replay.status).toBe("ready"); expect(replay.sessions).toEqual(proposal.sessions);
  });
  it("keeps a waiting task waiting when only effort is added", () => {
    const state = fixture(); state.items[0].status = "waiting"; state.items[0].blockedReason = "Awaiting copy";
    const { proposal } = preparePlan(state, state.actor, input({ kind: "add_effort", workItemId: "website", addMinutes: 30 }), now);
    expect(proposal.items[0]).toMatchObject({ status: "waiting", blockedReason: "Awaiting copy", remainingMinutes: 150, estimatedMinutes: 150 });
    expect(proposal.sessions).toEqual([]);
  });
  it("does not overbook: a booking beyond the new remaining effort is refused", () => {
    const state = fullyBooked();
    expect(() => preparePlan(state, state.actor, input({ kind: "add_effort", workItemId: "website", addMinutes: 30,
      booking: { startDate: "2026-11-04", endDate: "2026-11-04", minutes: 120, distribution: "total" } }), now)).toThrow(/unreserved remaining/);
  });
  it("rejects unknown-effort, finished and requester use, and malformed amounts", () => {
    const state = fullyBooked();
    const unknown = structuredClone(state); unknown.items[0].estimatedMinutes = unknown.items[0].remainingMinutes = null;
    expect(() => preparePlan(unknown, unknown.actor, input({ kind: "add_effort", workItemId: "website", addMinutes: 60 }), now)).toThrow(/no effort estimate/);
    const done = structuredClone(state); done.items[0].status = "completed";
    expect(() => preparePlan(done, done.actor, input({ kind: "add_effort", workItemId: "website", addMinutes: 60 }), now)).toThrow(/existing active task/);
    const requester = state.members.find(m => m.role === "requester")!;
    expect(() => preparePlan(state, requester, input({ kind: "add_effort", workItemId: "website", addMinutes: 60 }), now)).toThrow(/Requesters can create new work only/);
    for (const addMinutes of [0, -30, 20, 6015]) expect(() => input({ kind: "add_effort", workItemId: "website", addMinutes })).toThrow();
    expect(() => input({ kind: "add_effort", workItemId: "website", addMinutes: 60, remainingMinutes: 0 })).toThrow();
  });
});
