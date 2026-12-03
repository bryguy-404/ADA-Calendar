import "server-only";
import { createClient } from "@supabase/supabase-js";
import { demoEnabled } from "./service";

/** Public facts about the hosted connector. Production without Supabase fails closed. */
export function connectorConfiguration(requestUrl: string) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (demoEnabled() || !url || !key || process.env.ADA_MCP_CONNECTOR !== "enabled") return null;
  const origin = new URL(process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || requestUrl).origin;
  return { origin, resource: `${origin}/api/mcp`, metadataUrl: `${origin}/.well-known/oauth-protected-resource/api/mcp`,
    issuer: `${url.replace(/\/$/, "")}/auth/v1`,
    auth: () => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }).auth };
}
