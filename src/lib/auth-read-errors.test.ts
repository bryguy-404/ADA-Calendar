import { beforeEach, expect, it, vi } from "vitest";
import { WorkspaceReadError } from "./server/workspace-read-error";
vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({ getUser: vi.fn(), membership: vi.fn() }));
vi.mock("./server/supabase", () => ({ getSupabaseServerClient: async () => ({
  auth: { getUser: mocks.getUser },
  from: () => { const query = { select: () => query, eq: () => query, maybeSingle: mocks.membership }; return query; },
}) }));
import { getLiveActor } from "./server/auth";
beforeEach(() => vi.resetAllMocks());
it.each([0, 429, 500, 503])("treats auth infrastructure status %s as unavailable", async status => {
  mocks.getUser.mockResolvedValue({ data: { user: null }, error: { status, message: "Unavailable" } });
  await expect(getLiveActor()).rejects.toBeInstanceOf(WorkspaceReadError);
});
it("keeps invalid sign-in and revoked membership denied", async () => {
  mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: { status: 401 } });
  await expect(getLiveActor()).rejects.toThrow("Sign in");
  mocks.getUser.mockResolvedValue({ data: { user: { id: "fictional" } }, error: null });
  mocks.membership.mockResolvedValue({ data: null, error: null });
  await expect(getLiveActor()).rejects.toThrow("not been invited");
});
it("labels membership timeouts and transport errors without claiming expired login", async () => {
  mocks.getUser.mockRejectedValueOnce(new Error("Network down"));
  await expect(getLiveActor()).rejects.toThrow("Verify sign-in service: Network down");
  mocks.getUser.mockResolvedValue({ data: { user: { id: "fictional" } }, error: null });
  mocks.membership.mockResolvedValue({ data: null, error: { message: "statement timeout" } });
  await expect(getLiveActor()).rejects.toThrow("Read workspace membership: statement timeout");
});
