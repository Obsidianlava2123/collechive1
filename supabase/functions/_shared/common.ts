import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const allowedOrigins = new Set([
  "https://obsidianlava2123.github.io",
  "https://nimble-cypress-lavf2tz.tmp.now",
  "https://collechive.onrender.com",
]);

export function responseHeaders(request: Request) {
  const headers = new Headers({
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
    "Vary": "Origin",
  });
  const origin = request.headers.get("origin");
  if (origin && allowedOrigins.has(origin)) headers.set("Access-Control-Allow-Origin", origin);
  return headers;
}

export function json(request: Request, body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: responseHeaders(request) });
}

export function preflight(request: Request) {
  return new Response(null, { headers: responseHeaders(request) });
}

export function adminClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Supabase service configuration is missing.");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

export async function authenticatedUser(request: Request) {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_ANON_KEY");
  const authorization = request.headers.get("Authorization");
  if (!url || !key || !authorization) return null;
  const client = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: authorization } },
  });
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) return null;
  return { user: data.user, client };
}

export function stripeSecret() {
  const key = Deno.env.get("STRIPE_SECRET_KEY");
  if (!key) throw new Error("Stripe is not configured.");
  return key;
}

export async function stripeRequest(path: string, values?: Record<string, string>, method = "POST") {
  const key = stripeSecret();
  const headers = new Headers({ Authorization: `Bearer ${key}` });
  const options: RequestInit = { method, headers };
  if (method !== "GET") {
    headers.set("Content-Type", "application/x-www-form-urlencoded");
    options.body = new URLSearchParams(values || {});
  }
  const response = await fetch(`https://api.stripe.com/v1${path}`, options);
  const result = await response.json();
  if (!response.ok) {
    throw new Error(result?.error?.message || `Stripe request failed (${response.status}).`);
  }
  return result;
}

export function siteUrl(fragment: string) {
  const value = Deno.env.get("SITE_URL");
  if (!value) throw new Error("SITE_URL is not configured.");
  const url = new URL(value);
  if (url.protocol !== "https:") throw new Error("SITE_URL must use HTTPS.");
  url.hash = fragment;
  return url.toString();
}
