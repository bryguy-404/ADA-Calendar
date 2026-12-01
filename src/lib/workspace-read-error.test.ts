import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { DEMO_MEMBERS } from "./fixtures";
import { WorkspaceReadError, workspaceRead } from "./server/workspace-read-error";
vi.mock("server-only", () => ({}));
vi.mock("./server/service", () => ({ currentActor: vi.fn(), demoEnabled: () => true, store: { getState: vi.fn(), commit: vi.fn() } }));
import { currentActor, store } from "./server/service";
import { GET, POST } from "../app/api/[...path]/route";
beforeEach(() => { vi.resetAllMocks(); vi.mocked(currentActor).mockResolvedValue(DEMO_MEMBERS[0]); });
it.each(["state", "commands"])("reports %s database failure as 503 without committing", async route => {
  vi.mocked(store.getState).mockRejectedValue(new WorkspaceReadError("Read activity summaries", new Error("canceling statement due to statement timeout")));
  const request = new NextRequest(`http://localhost:3000/api/${route}`, { method: route === "state" ? "GET" : "POST", headers: { origin: "http://localhost:3000" } });
  const result = await (route === "state" ? GET : POST)(request, { params: Promise.resolve({ path: [route] }) });
  expect(result.status).toBe(503);
  expect(await result.json()).toMatchObject({ code: "calendar_unavailable", error: expect.stringContaining("Read activity summaries") });
  expect(store.commit).not.toHaveBeenCalled();
});
it("keeps genuine missing sign-in denied", async () => {
  vi.mocked(currentActor).mockRejectedValue(new Error("Sign in"));
  const result = await GET(new NextRequest("http://localhost:3000/api/state"), { params: Promise.resolve({ path: ["state"] }) });
  expect(result.status).toBe(401); expect(store.getState).not.toHaveBeenCalled();
});
it("labels database and transport failures with the failing read", async () => {
  await expect(workspaceRead("Read pending requests", Promise.resolve({ error: { message: "timeout" } }))).rejects.toThrow("Read pending requests: timeout");
  await expect(workspaceRead("Read notifications", Promise.reject(new Error("offline")))).rejects.toThrow("Read notifications: offline");
});
