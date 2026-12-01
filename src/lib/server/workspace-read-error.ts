/** Infrastructure read failures must never be presented as expired sign-in. */
export class WorkspaceReadError extends Error {
  readonly code = "calendar_unavailable";
  constructor(readonly operation: string, cause: unknown) {
    super(`${operation}: ${cause instanceof Error ? cause.message : typeof cause === "object" && cause && "message" in cause ? String(cause.message) : "Database unavailable"}`, { cause });
    this.name = "WorkspaceReadError";
  }
}

export async function workspaceRead<T extends { error: { message: string } | null }>(operation: string, query: PromiseLike<T>): Promise<T> {
  try {
    const result = await query;
    if (result.error) throw result.error;
    return result;
  } catch (error) { throw new WorkspaceReadError(operation, error); }
}
