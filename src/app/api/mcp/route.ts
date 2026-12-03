import { createMcpHandler, OAuthError, OAuthErrorCode, requireBearerAuth, bearerAuthChallengeResponse } from "@modelcontextprotocol/server";
import { createCalendarMcpServer } from "@/lib/mcp/server";
import { getLiveActor } from "@/lib/server/auth";
import { connectorConfiguration } from "@/lib/server/mcp-connector";
import { hostedCalendarBackend } from "@/lib/server/mcp-hosted";
import { withBearerToken } from "@/lib/server/request-auth";
import { WorkspaceReadError } from "@/lib/server/workspace-read-error";
import type { Actor } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
const refuse = (status: number, error: string) => Response.json({ error }, { status, headers });
const invalid = () => new OAuthError(OAuthErrorCode.InvalidToken, "Sign in to ADA Calendar to use this connector.");

/** A runaway assistant loop cannot flood the calendar: 120 calls a minute per member, per app instance. */
const windows = new Map<string, { count: number; reset: number }>();
function limited(memberId: string, now = Date.now()) {
  if (windows.size > 1000) for (const [key, value] of windows) if (value.reset <= now) windows.delete(key);
  const current = windows.get(memberId);
  if (!current || current.reset <= now) { windows.set(memberId, { count: 1, reset: now + 60_000 }); return false; }
  return ++current.count > 120;
}

/** One stateless server per request, built for the verified member and their role. */
const handler = createMcpHandler(context => {
  const { actor, origin } = context.authInfo?.extra as { actor: Actor; origin: string };
  return createCalendarMcpServer(hostedCalendarBackend(actor, origin), { role: actor.role });
}, { responseMode: "json", maxRequestBodySize: 200_000 });

async function serve(request: Request): Promise<Response> {
  const connector = connectorConfiguration(request.url);
  if (!connector) return refuse(404, "Not found.");
  // Only tokens this project's sign-in issued to a connected app are accepted; a browser session token is not.
  const gate = requireBearerAuth({ resourceMetadataUrl: connector.metadataUrl, verifier: { async verifyAccessToken(token) {
    const { data, error } = await connector.auth().getClaims(token).catch(() => ({ data: null, error: true }));
    const claims = data?.claims as { sub?: unknown; exp?: unknown; role?: unknown; client_id?: unknown; iss?: unknown } | undefined;
    if (error || !claims || typeof claims.sub !== "string" || typeof claims.exp !== "number" || claims.role !== "authenticated" ||
      typeof claims.client_id !== "string" || !claims.client_id || claims.iss !== connector.issuer) throw invalid();
    return { token, clientId: claims.client_id, scopes: [], expiresAt: claims.exp };
  } } });
  const auth = await gate(request);
  if (auth instanceof Response) return auth;
  return withBearerToken(auth.token, async () => {
    let actor: Actor;
    // Asks the sign-in service about this exact token (revoked sessions fail) and requires active membership.
    try { actor = await getLiveActor(); }
    catch (error) {
      if (error instanceof WorkspaceReadError) return refuse(503, "ADA Calendar is temporarily unavailable.");
      if (error instanceof Error && /not been invited/.test(error.message)) return refuse(403, "This account is not an active ADA Calendar member.");
      return bearerAuthChallengeResponse(invalid(), { resourceMetadataUrl: connector.metadataUrl });
    }
    if (actor.role !== "owner" && actor.role !== "requester") return refuse(403, "This connector needs an owner or requester membership.");
    if (limited(actor.id)) return Response.json({ error: "Too many requests. Wait a minute and try again." }, { status: 429, headers: { ...headers, "Retry-After": "60" } });
    const response = await handler.fetch(request, { authInfo: { ...auth, extra: { actor, origin: connector.origin } } });
    for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
    return response;
  });
}
export { serve as GET, serve as POST, serve as DELETE };
