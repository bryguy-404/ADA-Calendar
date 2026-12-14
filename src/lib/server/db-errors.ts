/**
 * A database function reported that the data changed since it was read.
 * Functions raise PT409 (HTTP 409, never retried by the REST layer). 40001 is the
 * code they used before December 14, 2026; Supabase's REST layer retried it forever,
 * so it is still recognized only for a database that has not been migrated yet.
 */
export function isStaleWriteError(error: { code?: string } | null | undefined): boolean {
  return error?.code === "PT409" || error?.code === "40001";
}
