import {
  adminClient,
  authenticatedUser,
  json,
  preflight,
  siteUrl,
  stripeRequest,
} from "../_shared/common.ts";

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return preflight(request);
  if (request.method !== "POST") return json(request, { error: "Method not allowed." }, 405);

  const auth = await authenticatedUser(request);
  if (!auth) return json(request, { error: "Sign in before checkout." }, 401);

  let orderId: string | null = null;
  let sessionId: string | null = null;
  const admin = adminClient();
  try {
    const body = await request.json();
    if (typeof body?.item_id !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.item_id) ||
        !Number.isInteger(body.quantity)) {
      return json(request, { error: "Choose a valid item and quantity." }, 400);
    }

    const { data: reservedId, error: reserveError } = await auth.client.rpc(
      "reserve_marketplace_item",
      { p_item_id: body.item_id, p_quantity: body.quantity },
    );
    if (reserveError) return json(request, { error: reserveError.message }, 409);
    orderId = reservedId;

    const { data: order, error: orderError } = await admin.from("marketplace_orders")
      .select("id, item_name, seller_id, quantity, amount_total, currency")
      .eq("id", orderId)
      .single();
    if (orderError) throw orderError;
    const { data: seller, error: sellerError } = await admin.from("profiles")
      .select("stripe_connect_account_id, stripe_charges_enabled, stripe_details_submitted")
      .eq("user_id", order.seller_id)
      .single();
    if (sellerError) throw sellerError;
    if (!seller.stripe_connect_account_id) {
      throw new Error("The seller has not completed Stripe payout setup.");
    }

    const account = await stripeRequest(
      `/accounts/${encodeURIComponent(seller.stripe_connect_account_id)}`,
      undefined,
      "GET",
    );
    if (!account.charges_enabled || !account.payouts_enabled || !account.country) {
      throw new Error("The seller's Stripe account is not ready to accept payments.");
    }

    const unitPrice = Number(order.amount_total) / order.quantity;
    const unitAmount = order.currency === "JPY" ? unitPrice : Math.round(unitPrice * 100);
    if (!Number.isSafeInteger(unitAmount) || unitAmount < 1) {
      throw new Error("This listing has an invalid sale price.");
    }
    const session = await stripeRequest("/checkout/sessions", {
      mode: "payment",
      "payment_method_types[0]": "card",
      "line_items[0][price_data][currency]": order.currency.toLowerCase(),
      "line_items[0][price_data][unit_amount]": String(unitAmount),
      "line_items[0][price_data][product_data][name]": order.item_name,
      "line_items[0][quantity]": String(order.quantity),
      "shipping_address_collection[allowed_countries][0]": account.country,
      "payment_intent_data[transfer_data][destination]": seller.stripe_connect_account_id,
      "payment_intent_data[metadata][marketplace_order_id]": order.id,
      client_reference_id: order.id,
      "metadata[marketplace_order_id]": order.id,
      success_url: siteUrl("/market?checkout=success"),
      cancel_url: siteUrl(`/market?checkout=cancelled&session_id={CHECKOUT_SESSION_ID}`),
      expires_at: String(Math.floor(Date.now() / 1000) + 2100),
    });
    sessionId = session.id;

    const { error: saveSessionError } = await admin.from("marketplace_orders")
      .update({ stripe_session_id: session.id })
      .eq("id", order.id)
      .eq("status", "reserved");
    if (saveSessionError) throw saveSessionError;
    return json(request, { url: session.url });
  } catch (error) {
    let cleanupError: string | null = null;
    if (sessionId) {
      try {
        await stripeRequest(`/checkout/sessions/${encodeURIComponent(sessionId)}/expire`);
      } catch (expireError) {
        cleanupError = expireError instanceof Error ? expireError.message : "Stripe session expiration failed.";
      }
    }
    if (orderId) {
      const { error: releaseError } = await admin.rpc("release_marketplace_order", {
        p_order_id: orderId,
        p_session_id: null,
      });
      if (releaseError) cleanupError = [cleanupError, releaseError.message].filter(Boolean).join("; ");
    }
    const message = error instanceof Error ? error.message : "Could not start checkout.";
    console.error("Marketplace checkout failed:", message, cleanupError || "");
    return json(request, {
      error: cleanupError
        ? `${message} Inventory cleanup also failed: ${cleanupError}`
        : message,
    }, 500);
  }
});
