import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fixture, booking } from "./mcp/test-fixtures";
import { DEMO_MEMBERS } from "./fixtures";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "bryan" }), set: vi.fn() }) }));
vi.mock("./server/supabase", () => ({ getSupabaseAdminClient: vi.fn(), getSupabaseServerClient: vi.fn(), clearSupabaseSessionCookies: vi.fn() }));
vi.mock("./server/assistant", () => ({ interpretInput: vi.fn(), assistantReservationUsd: vi.fn(), inspectAudioRecording: vi.fn(), transcribeAudio: vi.fn() }));
vi.mock("./server/service", async () => {
  const demo = await import("./server/demo-store");
  return { currentActor: vi.fn(async () => DEMO_MEMBERS[0]), demoEnabled: () => true,
    store: { getState: vi.fn(async (id: string) => demo.getDemoState(demo.demoActor(id))),
      commit: demo.commitDemoProposal, hasCommittedOperation: demo.hasCommittedDemoOperation, committedCommands: demo.committedDemoCommands } };
});
import { POST } from "../app/api/[...path]/route";
import { currentActor, store } from "./server/service";
import { getDemoState } from "./server/demo-store";

const origin = "http://localhost:3000", owner = DEMO_MEMBERS[0];
let directory: string;
const post = (route: string, body: unknown, requestOrigin = origin) => POST(new NextRequest(`${origin}/api/${route}`, {
  method: "POST", headers: { origin: requestOrigin, "content-type": "application/json" }, body: JSON.stringify(body),
}), { params: Promise.resolve({ path: [route] }) });
const send = (body: unknown, requestOrigin?: string) => post("task-note", body, requestOrigin);
const input = (extra: Record<string, unknown> = {}) => ({ workspaceId: "fictional-workspace", workItemId: "website", operationId: randomUUID(), note: "Fictional client confirmed the ranges.", ...extra });
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "ada-note-server-"));
  vi.stubEnv("ADA_DEMO_MODE", "true"); vi.stubEnv("ADA_DATA_DIR", directory); vi.stubEnv("APP_URL", origin);
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-03T03:30:00Z"));
  const state = fixture(); state.mode = "demo"; state.actor = owner;
  state.items[0].description = "Original brief."; state.items[0].references = ["https://example.test/brief"];
  state.sessions = [booking("website", "2026-11-05"), booking("website", "2026-10-30", "completed"), booking("website", "2026-10-29", "cancelled")].map(session => ({ ...session, protected: true }));
  state.events = []; state.notifications = []; state.requests = [];
  await writeFile(path.join(directory, "ada-demo.json"), JSON.stringify(state));
  vi.mocked(currentActor).mockResolvedValue(owner);
});
afterEach(async () => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.clearAllMocks(); await rm(directory, { recursive: true, force: true }); });

describe("quick task-note endpoint", () => {
  it("prepends one note dated in the workspace timezone and changes nothing else, with no mail", async () => {
    const before = await getDemoState(owner), request = input({ heading: "Fictional email, 3:01 PM", addReferences: ["thread-1", "https://example.test/brief"] });
    const response = await send(request); expect(response.status).toBe(200);
    expect((await response.json()).receipt).toEqual({ operationId: request.operationId, workItemId: "website", outcome: "committed", notifications: "none" });
    const after = await getDemoState(owner);
    // 03:30 UTC on November 3 is still November 2 in Indianapolis.
    expect(after.items).toEqual([{ ...before.items[0], updatedAt: after.items[0].updatedAt,
      description: "[Note added 2026-11-02 — Fictional email, 3:01 PM]\nFictional client confirmed the ranges.\n\nOriginal brief.",
      references: ["https://example.test/brief", "thread-1"] }]);
    expect(after.sessions).toEqual(before.sessions); expect(after.settings).toEqual(before.settings);
    expect(after.version).toBe(18); expect(after.events).toHaveLength(1); expect(after.events[0].type).toBe("task_context_updated"); expect(after.notifications).toEqual([]);
    expect(JSON.stringify(after)).not.toContain("operationCommands");
  });
  it("needs no version: a second note lands on top of the first and an exact retry is never added twice", async () => {
    const first = input(), second = input({ note: "Second fictional update." });
    expect((await send(first)).status).toBe(200); expect((await send(second)).status).toBe(200);
    const after = await getDemoState(owner);
    expect(after.items[0].description).toBe("[Note added 2026-11-02]\nSecond fictional update.\n\n[Note added 2026-11-02]\nFictional client confirmed the ranges.\n\nOriginal brief.");
    vi.setSystemTime(new Date("2026-11-09T15:00:00Z"));
    const replay = await send(first); expect(replay.status).toBe(200);
    const body = await replay.json(); expect(body.receipt.outcome).toBe("replayed"); expect(body.state.items[0].description).toBe(after.items[0].description);
    expect(await getDemoState(owner)).toEqual(after); expect(after.events).toHaveLength(2);
  });
  it("refuses an operation ID reused for different text, another task's save or a non-note change", async () => {
    const request = input(); expect((await send(request)).status).toBe(200);
    const after = await getDemoState(owner);
    for (const changed of [{ ...request, note: "Different text" }, { ...request, heading: "Added heading" }, { ...request, note: "Fictional client" }]) {
      const response = await send(changed); expect(response.status).toBe(409); expect((await response.json()).code).toBe("operation_conflict");
    }
    const context = { workspaceId: "fictional-workspace", workItemId: "website", baseVersion: 18, operationId: randomUUID(), patch: { title: "FICTIONAL retitled" } };
    expect((await post("task-context", context)).status).toBe(200);
    expect((await send({ ...input(), operationId: context.operationId })).status).toBe(409);
    expect((await getDemoState(owner)).items[0].description).toBe(after.items[0].description);
  });
  it("adds each note exactly once when two arrive together", async () => {
    const requests = [input({ note: "Fictional A" }), input({ note: "Fictional B" })];
    const results = await Promise.all(requests.map(request => send(request)));
    for (const [index, result] of results.entries()) if (result.status !== 200) {
      expect(result.status).toBe(409); expect((await result.json()).code).toBe("stale_version");
      expect((await send(requests[index])).status).toBe(200);
    }
    const description = (await getDemoState(owner)).items[0].description;
    expect(description.match(/Fictional A/g)).toHaveLength(1); expect(description.match(/Fictional B/g)).toHaveLength(1);
    expect(description.endsWith("Original brief.")).toBe(true);
  });
  it("keeps a reconciliation outage uncertain so the same note can be retried safely", async () => {
    const request = input(); expect((await send(request)).status).toBe(200);
    vi.spyOn(store, "committedCommands").mockRejectedValueOnce(new Error("Database temporarily unavailable"));
    const uncertain = await send(request); expect(uncertain.status).toBe(503); expect((await uncertain.json()).code).toBe("save_uncertain");
    const retry = await send(request); expect(retry.status).toBe(200); expect((await retry.json()).receipt.outcome).toBe("replayed");
    expect((await getDemoState(owner)).events).toHaveLength(1);
  });
  it("reports a full description or reference list instead of dropping older text", async () => {
    expect((await post("task-context", { workspaceId: "fictional-workspace", workItemId: "website", baseVersion: 17, operationId: randomUUID(),
      patch: { description: "x".repeat(29_990), references: Array.from({ length: 20 }, (_, index) => `ref-${index}`) } })).status).toBe(200);
    const before = await getDemoState(owner);
    const full = await send(input()); expect(full.status).toBe(400); expect((await full.json()).code).toBe("note_too_long");
    expect((await post("task-context", { workspaceId: "fictional-workspace", workItemId: "website", baseVersion: 18, operationId: randomUUID(), patch: { description: "Short." } })).status).toBe(200);
    const references = await send(input({ addReferences: ["ref-new"] })); expect(references.status).toBe(400); expect((await references.json()).code).toBe("too_many_references");
    expect((await send(input({ addReferences: ["ref-3"] }))).status).toBe(200);
    const after = await getDemoState(owner);
    expect(after.items[0].references).toEqual(before.items[0].references); expect(after.items[0].description.endsWith("Short.")).toBe(true);
  });
  it.each([1, 3])("rejects nonowner role %s", async index => {
    const before = await getDemoState(owner); vi.mocked(currentActor).mockResolvedValue(DEMO_MEMBERS[index]);
    expect((await send(input())).status).toBe(403); expect(await getDemoState(owner)).toEqual(before);
  });
  it("rejects wrong workspace, unknown task, external origin, extra fields and an unauthenticated caller without writes", async () => {
    const before = await getDemoState(owner);
    expect((await send(input({ workspaceId: "other-workspace" }))).status).toBe(403);
    expect((await send(input({ workItemId: "missing" }))).status).toBe(400);
    expect((await send(input(), "https://untrusted.example")).status).not.toBe(200);
    for (const extra of [{ status: "completed" }, { description: "overwrite" }, { remainingMinutes: 0 }, { note: "" }, { note: "x".repeat(4001) }, { heading: "two\nlines" }])
      expect((await send(input(extra))).status).toBe(400);
    vi.mocked(currentActor).mockRejectedValue(new Error("Sign in required"));
    expect((await send(input())).status).not.toBe(200); expect(await getDemoState(owner)).toEqual(before);
  });
});
