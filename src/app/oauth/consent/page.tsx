import { notFound, redirect } from "next/navigation";
import { AuthShell } from "@/components/auth-shell";
import { SignIn } from "@/components/sign-in";
import { getLiveActor } from "@/lib/server/auth";
import { connectorConfiguration } from "@/lib/server/mcp-connector";
import { getSupabaseServerClient } from "@/lib/server/supabase";
import type { Actor } from "@/lib/types";

export const dynamic = "force-dynamic";
export const metadata = { title: "Connect to ADA Calendar", referrer: "same-origin" as const };

const expired = (
  <AuthShell>
    <h2>This connection request expired</h2>
    <p className="muted">Go back to Claude and connect ADA Calendar again.</p>
  </AuthShell>
);

/** A member approves an app (their own Claude) to use ADA Calendar as them. */
export default async function ConsentPage({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  if (!connectorConfiguration("http://localhost")) notFound();
  const id = (await searchParams).authorization_id;
  if (typeof id !== "string" || !/^[\w-]{1,200}$/.test(id)) return expired;
  let actor: Actor;
  try { actor = await getLiveActor(); }
  catch { return <SignIn notice="Sign in to ADA Calendar to connect your Claude." returnTo={`/oauth/consent?authorization_id=${id}`} />; }
  const db = await getSupabaseServerClient();
  const { data, error } = await db.auth.oauth.getAuthorizationDetails(id);
  if (error || !data) return expired;
  // Already approved earlier: the sign-in service returns the finished redirect.
  if (!("authorization_id" in data)) redirect(data.redirect_url);
  let destination = "";
  try { destination = new URL(data.redirect_uri).host; } catch { return expired; }
  return (
    <AuthShell>
      <h2>Connect {data.client.name || "this app"} to ADA Calendar?</h2>
      <p className="muted">
        Signed in as {actor.name} ({actor.email}). It will be able to do what you can do in ADA Calendar:{" "}
        {actor.role === "owner" ? "read and schedule your work." : "see Bryan’s availability, send new work, and move work you requested."}
      </p>
      <p className="muted">After you approve, you return to {destination}.</p>
      <form className="auth-form" method="post" action="/oauth/consent/decision">
        <input type="hidden" name="authorization_id" value={id} />
        <button className="primary" type="submit" name="decision" value="approve">Approve</button>
        <button type="submit" name="decision" value="deny">Cancel</button>
      </form>
    </AuthShell>
  );
}
