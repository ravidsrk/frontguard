/**
 * Billing routes (Task 8.2).
 *
 * - `POST /v1/billing/webhook` — Stripe webhook (no auth; signature-verified).
 * - `POST /v1/billing/checkout` — create a Checkout Session, or open the billing
 *   portal for a team that already subscribed (auth required).
 * - `GET  /v1/billing/usage` — current usage vs plan limits (auth required).
 *
 * The webhook is mounted before the `/v1/*` auth guard. Checkout + usage run
 * their own lightweight auth (resolving userId) since they're mounted early too.
 *
 * @module routes/billing
 */

import { Hono } from 'hono';
import { z } from 'zod';
import type { Bindings } from '../db/factory.js';
import { getStore, isProduction } from '../db/factory.js';
import { allocateDemoUserId } from '../auth/demo-user.js';
import { hashKey } from '../auth/keys.js';
import { syncUserPlanFromTeams } from '../billing/spend-cap.js';
import {
  createCheckoutSession,
  createPortalSession,
  verifyStripeSignature,
  interpretStripeEvent,
  type BillingEvent,
  type StripeConfig,
} from '../billing/stripe.js';
import { cancelSubscriptionsOf } from '../billing/cancel.js';
import { settleSubscription, type SettledEvent } from '../billing/subscription.js';
import { readJson } from '../json-body.js';
import { usageOfPlan } from '../billing/usage.js';
import type { Store } from '../db/store.js';
import { clientIpFromHeaders, enforceRateLimit } from '../rate-limit.js';

/** Billing-specific env. */
export interface BillingEnv extends Bindings {
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PRICE_PRO?: string;
  STRIPE_PRICE_BUSINESS?: string;
  /** Where Stripe sends people after they paid, and after they went back. Default: the dashboard. */
  BILLING_SUCCESS_URL?: string;
  BILLING_CANCEL_URL?: string;
}

const checkoutSchema = z.object(
  {
    plan: z.enum(['pro', 'business'], { error: 'plan must be "pro" or "business"' }),
    teamId: z.string({ error: 'teamId is required' }).min(1, 'teamId is required'),
    email: z.email({ error: 'email must be a valid address' }).optional(),
  },
  { error: 'plan must be "pro" or "business"' },
);

export const billingRoutes = new Hono<{ Bindings: BillingEnv }>();

/** Builds StripeConfig from env, or null if not configured. */
function stripeConfig(env: BillingEnv | undefined, requestUrl: string): StripeConfig | null {
  if (!env?.STRIPE_SECRET_KEY || !env?.STRIPE_WEBHOOK_SECRET) return null;
  const base = (env.PUBLIC_BASE_URL || new URL(requestUrl).origin).replace(/\/+$/, '');
  return {
    secretKey: env.STRIPE_SECRET_KEY,
    webhookSecret: env.STRIPE_WEBHOOK_SECRET,
    priceIds: { pro: env.STRIPE_PRICE_PRO, business: env.STRIPE_PRICE_BUSINESS },
    successUrl: env.BILLING_SUCCESS_URL || `${base}/dashboard?billing=paid`,
    cancelUrl: env.BILLING_CANCEL_URL || `${base}/dashboard?billing=cancelled`,
    portalReturnUrl: `${base}/dashboard`,
  };
}

/**
 * Resolves the team a Stripe billing event applies to.
 * Prefers metadata team_id when it points at an existing team; otherwise
 * falls back to stripe_subscription_id and stripe_customer_id linkage.
 */
async function resolveBillingTeamId(store: Store, billing: BillingEvent): Promise<string | undefined> {
  if (billing.teamId) {
    const team = await store.getTeam(billing.teamId);
    if (team) return billing.teamId;
  }
  if (billing.subscriptionId) {
    const team = await store.getTeamByStripeSubscriptionId(billing.subscriptionId);
    if (team) return team.id;
  }
  if (billing.customerId) {
    const team = await store.getTeamByStripeCustomerId(billing.customerId);
    if (team) return team.id;
  }
  return undefined;
}

/**
 * Somebody paid, or will, while the team was being deleted: ends what is charged for it. Undefined when there is nothing
 * to end. A subscription of another installation is not ours.
 */
async function cancelForDeletedTeam(
  env: BillingEnv | undefined,
  store: Store,
  { teamId, subscriptionId, installation, cancel, type }: BillingEvent,
): Promise<{ status: 200 | 503; body: Record<string, unknown> } | undefined> {
  if (!teamId || !subscriptionId || !env?.STRIPE_SECRET_KEY || installation !== (await store.getInstallationId())) return undefined;
  let cancelled: string[];
  try {
    // Also others: the search did not have to know them yet when the team was deleted.
    cancelled = await cancelSubscriptionsOf(env.STRIPE_SECRET_KEY, store, teamId, { known: cancel ? undefined : subscriptionId });
  } catch (err) {
    console.error(`[billing/webhook] the subscriptions of team ${teamId}, which is deleted, were not all cancelled`, err);
    // Stripe sends the event again.
    return { status: 503, body: { error: 'The subscription of a deleted team could not be cancelled' } };
  }
  if (cancelled.length === 0) return undefined;
  console.error(`[billing/webhook] cancelled ${cancelled.join(', ')}: team ${teamId} is deleted. Refund a payment at Stripe by hand.`);
  return { status: 200, body: { handled: true, cancelled: true, reason: 'team_deleted', type } };
}

/** Resolves the caller's userId (mirrors the main guard, dev + prod). */
async function resolveUser(env: BillingEnv | undefined, apiKey: string | undefined): Promise<string | null> {
  if (!apiKey) return null;
  const store = getStore(env);
  if (isProduction(env)) {
    const hash = await hashKey(apiKey);
    const rec = await store.getApiKey(hash);
    if (rec) await store.touchApiKey(hash, new Date().toISOString());
    return rec?.userId ?? null;
  }
  const userId = await allocateDemoUserId(store, apiKey);
  if (!(await store.getUser(userId))) {
    await store.createUser({ id: userId, plan: 'free', createdAt: new Date().toISOString() });
  }
  return userId;
}

// POST /v1/billing/webhook — Stripe → plan changes. No bearer auth.
//
// P0-7: unsigned events are NEVER accepted. When the webhook secret is unset
// the endpoint returns 503 "billing unconfigured" — previously any
// unauthenticated POST flipped a team to `business`. When the secret is set,
// the signature is verified with HMAC-SHA256 (see `verifyStripeSignature`).
billingRoutes.post('/webhook', async (c) => {
  const clientIp = clientIpFromHeaders((name) => c.req.header(name));
  const blocked = enforceRateLimit(c, `webhook:${clientIp}`);
  if (blocked) return blocked;

  const webhookSecret = c.env?.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    return c.json({ error: 'Billing webhook is not configured' }, 503);
  }

  const raw = await c.req.text();
  const valid = await verifyStripeSignature(
    raw,
    c.req.header('stripe-signature') ?? null,
    webhookSecret,
  );
  if (!valid) return c.json({ error: 'Invalid signature' }, 401);

  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return c.json({ error: 'Invalid JSON' }, 400);
  }

  const priceIds = { pro: c.env?.STRIPE_PRICE_PRO, business: c.env?.STRIPE_PRICE_BUSINESS };
  const billing = interpretStripeEvent(event, priceIds);
  if (!billing) return c.json({ handled: false });
  const store = getStore(c.env);
  if (billing.ignoredReason) {
    const cancelled = (await resolveBillingTeamId(store, billing)) ? undefined : await cancelForDeletedTeam(c.env, store, billing);
    if (cancelled) return c.json(cancelled.body, cancelled.status);
    return c.json({ handled: false, reason: billing.ignoredReason, type: billing.type });
  }

  const teamId = await resolveBillingTeamId(store, billing);

  if (!teamId) {
    console.warn('[billing/webhook] could not resolve team for Stripe event', {
      type: billing.type,
      metadataTeamId: billing.teamId,
      subscriptionId: billing.subscriptionId,
    });
    const cancelled = await cancelForDeletedTeam(c.env, store, billing);
    if (cancelled) return c.json(cancelled.body, cancelled.status);
    return c.json({ handled: false, reason: 'team_not_resolved', type: billing.type });
  }

  const activity = billing.paymentFailed
    ? {
        id: crypto.randomUUID(),
        teamId,
        action: 'billing.payment_failed',
        target: billing.subscriptionId ?? billing.customerId,
        metadata: JSON.stringify({
          eventId: billing.eventId ?? null,
          terminalFailure: Boolean(billing.terminalFailure),
        }),
        createdAt: new Date().toISOString(),
      }
    : undefined;

  // Stripe does not promise any order, so the plan comes from the subscription as it is now.
  let settled: SettledEvent = { outcome: 'unknown' };
  const { subscriptionId } = billing;
  if (c.env?.STRIPE_SECRET_KEY && subscriptionId) {
    try {
      settled = await settleSubscription(store, c.env.STRIPE_SECRET_KEY, priceIds, teamId, { ...billing, subscriptionId }, activity);
    } catch (err) {
      console.error(`[billing/webhook] subscription ${subscriptionId} of team ${teamId} was not read`, err);
      // Stripe sends the event again.
      return c.json({ error: 'The subscription could not be read at Stripe' }, 503);
    }
  }

  // A team has one subscription. Another one must not change its plan: it is an older one
  // that ended, or a second checkout that was open while the first was paid.
  const current = settled.outcome === 'applied' ? undefined : (await store.getTeam(teamId))?.stripeSubscriptionId;
  const isOther = settled.outcome === 'other' || (settled.outcome === 'unknown' && current && subscriptionId && subscriptionId !== current);
  const alsoCharged = settled.outcome === 'unknown' ? (isOther && !billing.cancel ? subscriptionId : undefined) : settled.alsoCharged;
  if (alsoCharged) {
    const { stripeSubscriptionId } = (await store.getTeam(teamId)) ?? {};
    console.error(
      `[billing/webhook] team ${teamId} has subscription ${stripeSubscriptionId}, but Stripe also reports ${alsoCharged}. Check for a double charge.`,
    );
  }
  if (isOther) {
    return c.json({ handled: false, reason: 'other_subscription', type: billing.type, teamId });
  }

  // Without an answer from Stripe the order of the events has to do. Stripe sends one again if it gets no answer.
  const outcome = settled.outcome === 'applied' || settled.outcome === 'duplicate' ? settled.outcome : await store.applyStripeEvent(teamId, billing, activity);
  const plan = settled.outcome === 'applied' ? settled.plan : billing.plan;

  if (plan) {
    // Derive each owner's effective plan from ALL their active teams so
    // downgrading one team never wipes out a paid subscription on another.
    // Also for a duplicate: this step can be the one that failed the first time.
    const members = await store.listMembers(teamId);
    await syncUserPlanFromTeams(store, ...members.flatMap((m) => (m.role === 'owner' ? [m.userId] : [])));
  }

  if (outcome === 'duplicate') {
    return c.json({ handled: true, duplicate: true, eventId: billing.eventId, type: billing.type, teamId });
  }
  const stale = outcome === 'stale';
  if (stale && !billing.paymentFailed) {
    return c.json({ handled: false, reason: 'stale_event', type: billing.type, teamId });
  }
  return c.json({
    handled: true,
    ...(stale ? { stale: true } : { plan }),
    type: billing.type,
    teamId,
    ...(billing.paymentFailed ? { paymentFailed: true, terminalFailure: Boolean(billing.terminalFailure) } : {}),
  });
});

// POST /v1/billing/checkout — create a Stripe Checkout Session.
billingRoutes.post('/checkout', async (c) => {
  const clientIp = clientIpFromHeaders((name) => c.req.header(name));
  const userId = await resolveUser(c.env, c.req.header('Authorization')?.replace('Bearer ', ''));
  if (!userId) {
    const blocked = enforceRateLimit(c, `unauth:${clientIp}`);
    if (blocked) return blocked;
    return c.json({ error: 'Missing API key' }, 401);
  }
  const blocked = enforceRateLimit(c, `user:${userId}`);
  if (blocked) return blocked;

  const config = stripeConfig(c.env, c.req.url);
  if (!config) return c.json({ error: 'Billing is not configured' }, 501);

  const parsed = checkoutSchema.safeParse(await readJson(c.req));
  if (!parsed.success) return c.json({ error: parsed.error.issues[0]!.message }, 400);
  const body = parsed.data;

  const store = getStore(c.env);
  const member = await store.getMember(body.teamId, userId);
  if (!member || (member.role !== 'owner' && member.role !== 'admin')) {
    return c.json({ error: 'Only team owners/admins can manage billing' }, 403);
  }

  const team = await store.getTeam(body.teamId);
  try {
    // A second checkout would add a second subscription. Changes go through the portal.
    if (team?.stripeSubscriptionId) {
      if (!team.stripeCustomerId) {
        return c.json({ error: 'This team already has a subscription. Contact support to change it.' }, 409);
      }
      return c.json({ ...(await createPortalSession(config, team.stripeCustomerId)), portal: true });
    }
    const session = await createCheckoutSession(config, {
      plan: body.plan,
      customerEmail: body.email,
      clientReferenceId: body.teamId,
      installation: await store.getInstallationId(),
    });
    return c.json(session);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 502);
  }
});

// GET /v1/billing/usage — usage vs plan limits.
billingRoutes.get('/usage', async (c) => {
  const clientIp = clientIpFromHeaders((name) => c.req.header(name));
  const userId = await resolveUser(c.env, c.req.header('Authorization')?.replace('Bearer ', ''));
  if (!userId) {
    const blocked = enforceRateLimit(c, `unauth:${clientIp}`);
    if (blocked) return blocked;
    return c.json({ error: 'Missing API key' }, 401);
  }
  const blocked = enforceRateLimit(c, `user:${userId}`);
  if (blocked) return blocked;

  const store = getStore(c.env);
  const teamId = c.req.query('teamId');
  if (teamId && !(await store.getMember(teamId, userId))) {
    return c.json({ error: 'Not a member of the requested team' }, 403);
  }
  const { plan, runs, screenshots } = await usageOfPlan(store, userId, teamId ? await store.getTeam(teamId) : undefined);

  return c.json({
    plan: plan.id,
    usage: { runs, screenshots },
    limits: {
      runs: plan.limits.runsPerMonth,
      screenshots: plan.limits.screenshotsPerMonth,
      teamMembers: plan.limits.teamMembers,
      monitors: plan.limits.monitors,
    },
  });
});
