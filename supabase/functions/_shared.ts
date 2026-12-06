import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

export const admin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

export async function identity(req: Request) {
  const header = req.headers.get("Authorization");
  if (!header) throw new Error("Authentication required");
  const token = header.replace(/^Bearer\\s+/i, "").trim();
  if (!token) throw new Error("Authentication required");

  const { data, error } = await admin.auth.getClaims(token);
  const claims = data?.claims;
  if (error || !claims?.sub || claims.role !== "authenticated" || claims.aud !== "authenticated") {
    throw new Error("Invalid or expired session");
  }

  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("id, display_name, role")
    .eq("id", claims.sub)
    .single();

  if (profileError || !profile) throw new Error("Profile not provisioned");
  return { user: { id: claims.sub }, profile };
}

export const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export function reply(body: any, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}
