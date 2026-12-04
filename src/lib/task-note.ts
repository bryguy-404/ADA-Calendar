import { z } from "zod";
import { idSchema } from "./schemas";
import type { TaskContextPatch, WorkCommand, WorkItem } from "./types";

/** A dated note is prepended to the description: newest first, earlier text untouched. */
export const taskNoteRequestSchema = z.object({
  workspaceId: idSchema,
  workItemId: idSchema,
  operationId: z.uuid(),
  note: z.string().trim().min(1).max(4000),
  heading: z.string().trim().min(1).max(120).regex(/^[^\r\n\]]+$/, "Use one line without a closing bracket.").optional(),
  addReferences: z.array(z.string().trim().min(1).max(2000)).min(1).max(10).optional(),
}).strict();
export type TaskNoteRequest = z.infer<typeof taskNoteRequestSchema>;

export class TaskNoteLimitError extends Error {
  constructor(readonly code: "note_too_long" | "too_many_references", message: string) { super(message); }
}
const header = (date: string, heading?: string) => `[Note added ${date}${heading ? ` — ${heading}` : ""}]`;
const datedHeader = /^\[Note added \d{4}-\d{2}-\d{2}/;

/** The descriptive patch that adds this note to the task as it is right now. */
export function taskNotePatch(item: WorkItem, input: TaskNoteRequest, date: string): TaskContextPatch {
  const block = `${header(date, input.heading)}\n${input.note}`;
  const description = item.description.trim() ? `${block}\n\n${item.description}` : block;
  if (description.length > 30_000)
    throw new TaskNoteLimitError("note_too_long", "The description has no room for this note. Shorten older history with update_task_context first.");
  const added = [...new Set(input.addReferences ?? [])].filter(reference => !item.references.includes(reference));
  if (item.references.length + added.length > 20)
    throw new TaskNoteLimitError("too_many_references", "A task keeps at most 20 references. Replace the list with update_task_context first.");
  return { description, ...(added.length ? { references: [...item.references, ...added] } : {}) };
}

/** True when saved commands are this exact note for this task, whatever day or text it was added to. */
export function isSavedTaskNote(commands: WorkCommand[], input: TaskNoteRequest): boolean {
  const [command] = commands;
  if (commands.length !== 1 || command.type !== "context_update" || command.itemId !== input.workItemId) return false;
  const { description, references, ...other } = command.patch;
  if (Object.keys(other).length || typeof description !== "string" || !datedHeader.test(description)) return false;
  const rest = description.slice("[Note added 0000-00-00".length), expected = `${input.heading ? ` — ${input.heading}` : ""}]\n${input.note}`;
  if (!rest.startsWith(expected) || !["", "\n\n"].includes(rest.slice(expected.length, expected.length + 2))) return false;
  return !references || (input.addReferences ?? []).every(reference => references.includes(reference));
}
