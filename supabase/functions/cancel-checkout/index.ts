import { adminClient, authenticatedUser, json, preflight, stripeRequest } from "../_shared/common.ts";

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return preflight(request);
  if (request.method !== "POST") return json(request, { error: "Method not allowed." }, 405);

  const auth = await authenticatedUser(request);
  if (!auth) return json(request, { error: "Sign in is required." }, 401);

  try {
    const body = await request.json();
    if (typeof body?.session_id !== "string" || !/^cs_(test|live)_[A-Za-z0-9]+$/.test(body.session_id)) {
      return json(request, { error: "Invalid checkout session." }, 400);
    }

    const admin = adminClient();
    const { data: order, error: orderError } = await admin.from("marketplace_orders")
      .select("id, buyer_id, status")
      .eq("stripe_session_id", body.session_id)
      .maybeSingle();
    if (orderError) throw orderError;
    if (!order || order.buyer_id !== auth.user.id) {
      return json(request, { error: "Checkout session was not found." }, 404);
    }
    if (order.status !== "reserved") return json(request, { ok: true });

    const session = await stripeRequest(
      `/checkout/sessions/${encodeURIComponent(body.session_id)}`,
      undefined,
      "GET",
    );
    if (session.status === "open") {
      await stripeRequest(`/checkout/sessions/${encodeURIComponent(body.session_id)}/expire`);
    }
    if (session.status === "complete") {
      return json(request, { error: "This checkout has already completed." }, 409);
    }

    const { error: releaseError } = await admin.rpc("release_marketplace_order", {
      p_order_id: order.id,
      p_session_id: body.session_id,
    });
    if (releaseError) throw releaseError;
    return json(request, { ok: true });
  } catch (error) {
    console.error("Checkout cancellation failed:", error);
    return json(request, { error: error instanceof Error ? error.message : "Could not cancel checkout." }, 500);
  }
});
