import { adminClient, json } from "../_shared/common.ts";

const encoder = new TextEncoder();

function hex(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(bytes), (value) => value.toString(16).padStart(2, "0")).join("");
}

function sameSignature(left: string, right: string) {
  if (left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return mismatch === 0;
}

async function validSignature(payload: string, header: string, secret: string) {
  const parts = header.split(",").map((part) => part.split("=", 2));
  const timestamp = parts.find(([key]) => key === "t")?.[1];
  const signatures = parts
    .filter(([key]) => key === "v1")
    .map(([, value]) => value)
    .filter((value): value is string => !!value);
  if (!timestamp || !/^\d+$/.test(timestamp) || !signatures.length) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const expected = hex(await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${payload}`)));
  return signatures.some((signature) => sameSignature(expected, signature));
}

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") return json(request, { error: "Method not allowed." }, 405);

  const secret = Deno.env.get("STRIPE_WEBHOOK_SECRET");
  const signature = request.headers.get("Stripe-Signature");
  if (!secret || !signature) return json(request, { error: "Webhook is not configured." }, 400);

  const payload = await request.text();
  try {
    if (!await validSignature(payload, signature, secret)) {
      return json(request, { error: "Invalid Stripe signature." }, 400);
    }

    const event = JSON.parse(payload);
    const admin = adminClient();
    if (event.type === "account.updated") {
      const account = event.data?.object;
      if (typeof account?.id === "string") {
        const { error } = await admin.from("profiles").update({
          stripe_charges_enabled: !!account.charges_enabled && !!account.payouts_enabled,
          stripe_details_submitted: !!account.details_submitted,
        }).eq("stripe_connect_account_id", account.id);
        if (error) throw error;
      }
    } else if (event.type === "checkout.session.completed" ||
               event.type === "checkout.session.async_payment_succeeded") {
      const session = event.data?.object;
      if (session?.payment_status === "paid" && typeof session.id === "string") {
        const { error } = await admin.rpc("complete_marketplace_order", {
          p_session_id: session.id,
          p_payment_intent: typeof session.payment_intent === "string"
            ? session.payment_intent
            : session.payment_intent?.id || null,
          p_buyer_email: session.customer_details?.email || null,
          p_shipping_address: session.shipping_details ||
            session.collected_information?.shipping_details || null,
        });
        if (error) throw error;
      }
    } else if (event.type === "checkout.session.expired" ||
               event.type === "checkout.session.async_payment_failed") {
      const sessionId = event.data?.object?.id;
      if (typeof sessionId === "string") {
        const { data: order, error: orderError } = await admin.from("marketplace_orders")
          .select("id")
          .eq("stripe_session_id", sessionId)
          .maybeSingle();
        if (orderError) throw orderError;
        if (order) {
          const { error } = await admin.rpc("release_marketplace_order", {
            p_order_id: order.id,
            p_session_id: sessionId,
          });
          if (error) throw error;
        }
      }
    }
    return json(request, { received: true });
  } catch (error) {
    console.error("Stripe webhook processing failed:", error);
    return json(request, { error: error instanceof Error ? error.message : "Webhook processing failed." }, 500);
  }
});
