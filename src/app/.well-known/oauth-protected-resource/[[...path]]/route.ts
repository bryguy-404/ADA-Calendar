import { connectorConfiguration } from "@/lib/server/mcp-connector";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Tells a connecting app where members sign in (RFC 9728). Contains no secrets. */
export async function GET(request: Request, context: { params: Promise<{ path?: string[] }> }) {
  const connector = connectorConfiguration(request.url), path = ((await context.params).path ?? []).join("/");
  if (!connector || (path && path !== "api/mcp")) return Response.json({ error: "Not found." }, { status: 404 });
  return Response.json({ resource: connector.resource, authorization_servers: [connector.issuer], bearer_methods_supported: ["header"],
    scopes_supported: ["email"], resource_name: "ADA Calendar" },
    { headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=300" } });
}
