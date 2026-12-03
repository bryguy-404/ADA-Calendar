import { NextResponse } from "next/server";
import { getLiveActor } from "@/lib/server/auth";
import { connectorConfiguration } from "@/lib/server/mcp-connector";
import { getSupabaseServerClient } from "@/lib/server/supabase";

export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "same-origin" };

/** Records the signed-in member's own Approve/Cancel click. Same-origin form posts only. */
export async function POST(request: Request) {
  const connector = connectorConfiguration(request.url);
  if (!connector) return NextResponse.json({ error: "Not found." }, { status: 404, headers });
  const back = (query = "") => NextResponse.redirect(new URL(`/oauth/consent${query}`, connector.origin), { status: 303, headers });
  if (request.headers.get("origin") !== connector.origin) return NextResponse.json({ error: "Request origin could not be verified." }, { status: 403, headers });
  const form = await request.formData().catch(() => null);
  const id = form?.get("authorization_id"), decision = form?.get("decision");
  if (typeof id !== "string" || !/^[\w-]{1,200}$/.test(id) || (decision !== "approve" && decision !== "deny")) return back();
  try { await getLiveActor(); } catch { return back(`?authorization_id=${id}`); }
  const db = await getSupabaseServerClient();
  const { data, error } = decision === "approve"
    ? await db.auth.oauth.approveAuthorization(id, { skipBrowserRedirect: true })
    : await db.auth.oauth.denyAuthorization(id, { skipBrowserRedirect: true });
  if (error || !data?.redirect_url) return back();
  return NextResponse.redirect(data.redirect_url, { status: 303, headers });
}
