# Marketplace Stripe setup

## Database

For an existing Collechive database, run the **Marketplace listings and Stripe Connect sales** section at the bottom of `supabase-schema.sql` in the Supabase SQL editor. For a new database, run the full schema.

## Stripe

1. Enable Stripe Connect for the platform and configure Express connected accounts. The platform must be able to request card payments and transfers for the seller countries you offer.
2. Set Supabase function secrets; never put the Stripe secret or webhook signing secret in browser code:

   ```sh
   supabase secrets set STRIPE_SECRET_KEY=sk_test_... STRIPE_WEBHOOK_SECRET=whsec_... SITE_URL=https://collechive.onrender.com/log.html
   ```

   `SITE_URL` must be the full deployed `log.html` URL. The Render origin `https://collechive.onrender.com` must be present in the `allowedOrigins` sets in `supabase/functions/_shared/common.ts` and `supabase/functions/login-with-username/index.ts`. Open the deployed Render URL rather than a local `file://` copy; browser requests from `file://` are blocked.
3. Deploy the functions:

   ```sh
   supabase functions deploy connect-account
   supabase functions deploy create-checkout-session
   supabase functions deploy cancel-checkout
   supabase functions deploy stripe-webhook
   supabase functions deploy login-with-username
   ```

4. Add a Stripe webhook endpoint at `https://<project-ref>.supabase.co/functions/v1/stripe-webhook`. Subscribe to `account.updated`, `checkout.session.completed`, `checkout.session.expired`, `checkout.session.async_payment_succeeded`, and `checkout.session.async_payment_failed`. Enable events from connected accounts so seller onboarding updates reach the site. Save the endpoint's signing secret as `STRIPE_WEBHOOK_SECRET`.
5. Test seller onboarding, card checkout, canceled/expired checkout, and a paid order using Stripe test mode before switching to live keys.

## Render site

Deploy this as a Render **Static Site**. The repository root contains `render.yaml` with the static-site settings. If using the Render dashboard instead of the Blueprint, set the Root Directory to `front end` only if that is a subfolder in the connected repository; otherwise leave Root Directory blank. Leave the Build Command empty and set Publish Directory to `.` so the deployed root contains `index.html`, `log.html`, `log.js`, `log.css`, `supabase-config.js`, and `assets/`. Verify `https://collechive.onrender.com/log.html` loads before testing sign-in.

## Marketplace behavior

Sellers must connect Stripe and explicitly opt items into the marketplace. Checkout collects a shipping address in the seller's country, reserves the listed quantity, and transfers the sale to that seller's connected account. The platform currently charges no marketplace commission; Stripe processing fees are charged to the platform. Shipping charges and tax calculation are not configured, so sellers should include shipping costs in the listing price and confirm their tax obligations before accepting live payments.
