import "server-only";
import type { Actor, AppState, WorkCommand } from "../types";
import { isSavedTaskNote, taskNotePatch, taskNoteRequestSchema, TaskNoteLimitError } from "../task-note";
import { planCommands } from "../scheduler";
import { localDate } from "../time";
import { store } from "./service";
import { withReviewFingerprint } from "./preview";
import { TaskContextError } from "./task-context";

/**
 * Adds one dated note without the caller resending the description. It is saved as the
 * same owner-only descriptive context update, so schedule, effort and status cannot change.
 * No version is supplied: a note adds to whatever the task says now and overwrites nothing.
 */
export async function saveTaskNote(actor: Actor, raw: unknown, state: AppState) {
  const input = taskNoteRequestSchema.parse(raw);
  if (actor.role !== "owner" || state.actor.id !== actor.id)
    throw new TaskContextError("access_denied", "Only the workspace owner can add task notes.", 403);
  if (state.workspaceId !== input.workspaceId)
    throw new TaskContextError("workspace_mismatch", "The requested workspace does not match this session.", 403);
  let saved: WorkCommand[] | null;
  try { saved = await store.committedCommands(actor, input.operationId); }
  catch (error) {
    if (error instanceof Error && /does not match|different.*account/i.test(error.message))
      throw new TaskContextError("operation_conflict", "This operation ID belongs to a different change or account. Reuse the exact original arguments to reconcile that save.", 409);
    throw new TaskContextError("save_uncertain", "Could not reconcile this operation yet. Retry the exact same note and operation ID.", 503);
  }
  if (saved) {
    if (!isSavedTaskNote(saved, input))
      throw new TaskContextError("operation_conflict", "This operation ID belongs to a different change. Reuse the exact original arguments to reconcile that save.", 409);
    state = await store.getState(actor.id);
  } else {
    const item = state.items.find(item => item.id === input.workItemId);
    if (!item) throw new TaskContextError("invalid_context", "Work item unavailable in this workspace.", 400);
    let commands: WorkCommand[];
    try { commands = [{ type: "context_update", itemId: item.id, patch: taskNotePatch(item, input, localDate(new Date().toISOString(), state.settings.timeZone)) }]; }
    catch (error) {
      if (error instanceof TaskNoteLimitError) throw new TaskContextError(error.code, error.message, 400);
      throw error;
    }
    const proposal = withReviewFingerprint(planCommands(state, commands, actor, { operationId: input.operationId }));
    if (proposal.status !== "ready")
      throw new TaskContextError("invalid_context", proposal.conflicts.map(conflict => conflict.message).join(" "), 400);
    try { state = await store.commit(actor, proposal, state); }
    catch (error) {
      // Nothing was saved: the same note and operation ID can simply be sent again.
      if (error instanceof Error && /schedule changed|calendar changed|reviewed plan changed/i.test(error.message))
        throw new TaskContextError("stale_version", "Calendar changed while saving and the note was not added. Send the same note and operation ID again.", 409);
      throw new TaskContextError("save_uncertain", "The save result could not be confirmed. Retry the exact same note and operation ID to reconcile it safely.", 503);
    }
  }
  return { state, receipt: { operationId: input.operationId, workItemId: input.workItemId,
    outcome: saved ? "replayed" : "committed", notifications: "none" } };
}
