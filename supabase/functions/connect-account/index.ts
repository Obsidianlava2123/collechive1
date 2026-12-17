import { adminClient, authenticatedUser, json, preflight, stripeRequest } from "../_shared/common.ts";

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return preflight(request);
  if (request.method !== "POST") return json(request, { error: "Method not allowed." }, 405);

  const auth = await authenticatedUser(request);
  if (!auth) return json(request, { error: "Sign in is required." }, 401);

  try {
    const body = await request.json();
    const admin = adminClient();
    const { data: profile, error: profileError } = await admin
      .from("profiles")
      .select("stripe_connect_account_id")
      .eq("user_id", auth.user.id)
      .single();
    if (profileError) throw profileError;

    let accountId = profile.stripe_connect_account_id;
    if (body?.action === "status") {
      if (!accountId) return json(request, { charges_enabled: false, details_submitted: false });
      const account = await stripeRequest(`/accounts/${encodeURIComponent(accountId)}`, undefined, "GET");
      const chargesEnabled = !!account.charges_enabled && !!account.payouts_enabled;
      const detailsSubmitted = !!account.details_submitted;
      const { error } = await admin.from("profiles").update({
        stripe_charges_enabled: chargesEnabled,
        stripe_details_submitted: detailsSubmitted,
      }).eq("user_id", auth.user.id);
      if (error) throw error;
      return json(request, { charges_enabled: chargesEnabled, details_submitted: detailsSubmitted });
    }

    if (body?.action !== "onboard" || typeof body.country !== "string" ||
        !/^[A-Z]{2}$/.test(body.country)) {
      return json(request, { error: "Choose a valid seller country." }, 400);
    }

    if (!accountId) {
      const account = await stripeRequest("/accounts", {
        type: "express",
        country: body.country,
        "capabilities[card_payments][requested]": "true",
        "capabilities[transfers][requested]": "true",
        [`metadata[supabase_user_id]`]: auth.user.id,
      }, "POST", `collechive-connect-${auth.user.id}`);
      accountId = account.id;
      const { error } = await admin.from("profiles").update({
        stripe_connect_account_id: accountId,
        stripe_charges_enabled: false,
        stripe_details_submitted: false,
      }).eq("user_id", auth.user.id);
      if (error) throw error;
    }

    const link = await stripeRequest("/account_links", {
      account: accountId,
      type: "account_onboarding",
      refresh_url: siteUrl("/profile?connect=refresh"),
      return_url: siteUrl("/profile?connect=return"),
    });
    return json(request, { url: link.url });
  } catch (error) {
    console.error("Stripe Connect setup failed:", error);
    return json(request, { error: error instanceof Error ? error.message : "Could not set up Stripe." }, 500);
  }
});
