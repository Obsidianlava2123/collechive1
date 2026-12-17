import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const allowedOrigins = new Set([
  "https://obsidianlava2123.github.io",
  "https://nimble-cypress-lavf2tz.tmp.now",
  "https://collechive.onrender.com",
]);
const usernamePattern = /^[a-z0-9_]{3,24}$/;

function headersFor(request: Request) {
  const headers = new Headers({
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
    "Vary": "Origin",
  });
  const origin = request.headers.get("origin");
  if (origin && allowedOrigins.has(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
  }
  return headers;
}

function json(request: Request, body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: headersFor(request),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") {
    return new Response(null, { headers: headersFor(request) });
  }
  if (request.method !== "POST") {
    return json(request, { error: "Method not allowed." }, 405);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(request, { error: "Invalid request." }, 400);
  }

  if (!isRecord(body) || typeof body.username !== "string" || typeof body.password !== "string") {
    return json(request, { error: "Invalid request." }, 400);
  }

  const identifier = body.username.trim();
  const password = body.password;
  if (!identifier || !password) {
    return json(request, { error: "Username and password are required." }, 400);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error("Username login is missing required Supabase environment variables.");
    return json(request, { error: "Login service is not configured." }, 500);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const auth = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  let email: string | null = null;
  if (identifier.includes("@")) {
    email = identifier.toLowerCase();
  } else {
    const username = identifier.toLowerCase();
    if (!usernamePattern.test(username)) {
      return json(request, { error: "Invalid username or password." }, 401);
    }

    const { data: profile, error: profileError } = await admin
      .from("profiles")
      .select("user_id")
      .eq("username", username)
      .maybeSingle();
    if (profileError) {
      console.error("Username lookup failed:", profileError.message);
      return json(request, { error: "Login service could not look up the account." }, 500);
    }
    if (!profile) {
      return json(request, { error: "Invalid username or password." }, 401);
    }

    const { data: userResult, error: userError } = await admin.auth.admin.getUserById(profile.user_id);
    if (userError) {
      console.error("Username account lookup failed:", userError.message);
      return json(request, { error: "Login service could not look up the account." }, 500);
    }
    email = userResult.user.email ?? null;
  }

  if (!email) {
    return json(request, { error: "Invalid username or password." }, 401);
  }

  const { data, error } = await auth.auth.signInWithPassword({ email, password });
  if (error || !data.session) {
    return json(request, { error: "Invalid username or password." }, 401);
  }

  return json(request, { session: data.session });
});
