import type { Client, WorkItem, WorkSession } from "./types";

type Side = { items: WorkItem[]; sessions: WorkSession[] };
type Slot = { start: string; end: string };
export interface MovedWork {
  workItemId: string; title: string; clientName: string; requesterId: string | null; requestedBy: string;
  from: Slot[]; to: Slot[]; dueBefore: string | null; dueAfter: string | null;
}
export interface AddedWork { workItemId: string; title: string; clientName: string; requesterId: string | null; requestedBy: string; sessions: Slot[] }

const due = (item: WorkItem) => item.deadline ?? item.targetDate ?? null;
const key = (slot: Slot) => `${slot.start}|${slot.end}`;
const slots = (sessions: WorkSession[], itemId: string, planned: boolean) => sessions
  .filter(session => session.workItemId === itemId && (planned ? session.status === "planned" : session.status !== "cancelled"))
  .map(({ start, end }) => ({ start, end })).sort((a, b) => a.start.localeCompare(b.start));
const clientName = (clients: Client[], item: WorkItem) => clients.find(client => client.id === item.clientId)?.name ?? "Client";

/** Existing work whose booked time was relocated. Completing, cancelling or simply
 * adding hours is not a move: a planned time must disappear AND a new one appear.
 * Derived from saved snapshots only, never from a summary sentence. */
export function movedWork(before: Side, after: Side, clients: Client[]): MovedWork[] {
  return before.items.flatMap(old => {
    const item = after.items.find(candidate => candidate.id === old.id);
    if (!item) return [];
    const kept = new Set(slots(after.sessions, old.id, false).map(key)), had = new Set(slots(before.sessions, old.id, false).map(key));
    const from = slots(before.sessions, old.id, true).filter(slot => !kept.has(key(slot)));
    const to = slots(after.sessions, old.id, true).filter(slot => !had.has(key(slot)));
    if (!from.length || !to.length) return [];
    return [{ workItemId: old.id, title: item.title, clientName: clientName(clients, item), requesterId: item.requesterId,
      requestedBy: item.requestedBy, from, to, dueBefore: due(old), dueAfter: due(item) }];
  });
}

export function addedWork(before: Side, after: Side, clients: Client[]): AddedWork[] {
  const known = new Set(before.items.map(item => item.id));
  return after.items.filter(item => !known.has(item.id)).map(item => ({ workItemId: item.id, title: item.title,
    clientName: clientName(clients, item), requesterId: item.requesterId, requestedBy: item.requestedBy, sessions: slots(after.sessions, item.id, true) }));
}

export function slotLabel(slot: Slot, timeZone: string): string {
  const start = new Date(slot.start), end = new Date(slot.end);
  if (Number.isNaN(start.valueOf()) || Number.isNaN(end.valueOf())) return `${slot.start} – ${slot.end}`;
  const day = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric" }).format(start);
  const time = (value: Date) => new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(value);
  return `${day}, ${time(start)} – ${time(end)}`;
}

/** Plain-language lines shared by the email and the chat receipt. */
export function describeMoved(moved: MovedWork[], timeZone: string): string[] {
  return moved.map(work => [`${work.clientName} — ${work.title}${work.requestedBy ? ` (requested by ${work.requestedBy})` : ""}`,
    `Was: ${work.from.map(slot => slotLabel(slot, timeZone)).join("; ")}`,
    `Now: ${work.to.map(slot => slotLabel(slot, timeZone)).join("; ")}`,
    ...(work.dueBefore !== work.dueAfter ? [`Due date: ${work.dueBefore ?? "not set"} → ${work.dueAfter ?? "not set"}`] : [])].join("\n"));
}
