/**
 * Stripe integration (Task 8.2) — SDK-free, Workers-compatible.
 *
 * Uses the Stripe REST API directly (form-encoded) for Checkout Session
 * creation and verifies webhook signatures with Web Crypto HMAC-SHA256. This
 * avoids bundling the Node-only Stripe SDK into a Worker.
 *
 * @module billing/stripe
 */

import type { PlanId } from './plans.js';

const STRIPE_FETCH_TIMEOUT_MS = 15_000;

/** Pinned, so that a change of the account's default version cannot change the answers. */
export const STRIPE_API_VERSION = '2026-12-16.endive';

/** Submitting the same request again within this time returns the first answer. */
const IDEMPOTENCY_WINDOW_MS = 10 * 60_000;

/**
 * Sends a form to Stripe. The idempotency key covers the content, so a double
 * click opens one session, and a different request is never mistaken for it.
 */
async function postForm(
  secretKey: string,
  path: string,
  form: URLSearchParams,
  fetchImpl: typeof fetch,
): Promise<Response> {
  const body = form.toString();
  const window = Math.floor(Date.now() / IDEMPOTENCY_WINDOW_MS);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${window} ${path} ${body}`));
  return fetchImpl(`https://api.stripe.com/v1/${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Stripe-Version': STRIPE_API_VERSION,
      'Idempotency-Key': Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join(''),
    },
    body,
    signal: AbortSignal.timeout(STRIPE_FETCH_TIMEOUT_MS),
  });
}

/** Stripe config from Worker secrets. */
export interface StripeConfig {
  secretKey: string;
  webhookSecret: string;
  /** Map of planId → Stripe Price id. */
  priceIds: Partial<Record<PlanId, string>>;
  /** Where to send people after checkout, and after the billing portal. */
  successUrl: string;
  cancelUrl: string;
  portalReturnUrl: string;
}

/**
 * Creates a Stripe Checkout Session for a subscription. Returns the hosted
 * checkout URL.
 *
 * @throws if the plan has no configured price or the API call fails.
 */
export async function createCheckoutSession(
  config: StripeConfig,
  params: {
    plan: PlanId;
    customerEmail?: string;
    clientReferenceId: string;
    /** The id of this installation, which tells its events from those of another one with the same Stripe account. */
    installation: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<{ url: string; sessionId: string }> {
  const priceId = config.priceIds[params.plan];
  if (!priceId) throw new Error(`No Stripe price configured for plan "${params.plan}"`);

  const form = new URLSearchParams();
  form.set('mode', 'subscription');
  form.set('line_items[0][price]', priceId);
  form.set('line_items[0][quantity]', '1');
  form.set('success_url', config.successUrl);
  form.set('cancel_url', config.cancelUrl);
  form.set('client_reference_id', params.clientReferenceId);
  if (params.customerEmail) form.set('customer_email', params.customerEmail);
  // Carry plan + team through checkout and onto the resulting Subscription.
  form.set('metadata[plan]', params.plan);
  form.set('metadata[team_id]', params.clientReferenceId);
  form.set('metadata[installation]', params.installation);
  form.set('subscription_data[metadata][plan]', params.plan);
  form.set('subscription_data[metadata][team_id]', params.clientReferenceId);
  form.set('subscription_data[metadata][installation]', params.installation);

  const res = await postForm(config.secretKey, 'checkout/sessions', form, fetchImpl);
  if (!res.ok) throw new Error(`Stripe checkout failed: ${res.status}`);
  const data = (await res.json()) as { id: string; url: string };
  return { url: data.url, sessionId: data.id };
}

/**
 * Opens Stripe's billing portal, where a customer changes or cancels the
 * subscription they have. The portal must be set up once in the Stripe dashboard.
 */
export async function createPortalSession(
  config: StripeConfig,
  customerId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ url: string; sessionId: string }> {
  const form = new URLSearchParams({ customer: customerId, return_url: config.portalReturnUrl });
  const res = await postForm(config.secretKey, 'billing_portal/sessions', form, fetchImpl);
  if (!res.ok) throw new Error(`Stripe billing portal failed: ${res.status}`);
  const data = (await res.json()) as { id: string; url: string };
  return { url: data.url, sessionId: data.id };
}

/** Closes the checkouts of a team that are still open. Stripe cannot filter by team, but a session is open for a day at most. */
export async function expireCheckoutSessions(
  secretKey: string,
  teamId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const open: string[] = [];
  let after: string | undefined;
  do {
    const query = new URLSearchParams({ status: 'open', limit: '100', ...(after ? { starting_after: after } : {}) });
    const res = await fetchImpl(`https://api.stripe.com/v1/checkout/sessions?${query}`, {
      headers: { Authorization: `Bearer ${secretKey}`, 'Stripe-Version': STRIPE_API_VERSION },
      signal: AbortSignal.timeout(STRIPE_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Stripe checkout list failed: ${res.status}`);
    const page = (await res.json()) as { data?: Array<{ id: string; client_reference_id?: string | null }>; has_more?: boolean };
    const sessions = page.data ?? [];
    open.push(...sessions.filter((s) => s.client_reference_id === teamId).map((s) => s.id));
    after = page.has_more ? sessions.at(-1)?.id : undefined;
  } while (after);
  const answers = await Promise.all(
    open.map((id) => postForm(secretKey, `checkout/sessions/${encodeURIComponent(id)}/expire`, new URLSearchParams(), fetchImpl)),
  );
  const failed = answers.find((res) => !res.ok);
  if (failed) throw new Error(`Stripe checkout expiry failed: ${failed.status}`);
}

/** A subscription as Stripe describes it (subset). */
export interface StripeSubscription {
  id: string;
  status: string;
  created?: number;
  customer?: string;
  metadata?: Record<string, string>;
  items?: { data: Array<{ price?: { id?: string } }> };
}

/** Reads from Stripe. Undefined when it refuses, for example because the key may not read this. Throws without an answer. */
async function readFromStripe<T>(secretKey: string, path: string, fetchImpl: typeof fetch): Promise<T | undefined> {
  const res = await fetchImpl(`https://api.stripe.com/v1/${path}`, {
    headers: { Authorization: `Bearer ${secretKey}`, 'Stripe-Version': STRIPE_API_VERSION },
    signal: AbortSignal.timeout(STRIPE_FETCH_TIMEOUT_MS),
  });
  if (res.ok) return (await res.json()) as T;
  if (res.status >= 500 || res.status === 429 || res.status === 408) throw new Error(`Stripe did not answer: ${res.status}`);
  console.error(`[billing] Stripe refused to show ${path.split('?')[0]}: ${res.status}. The key needs permission to read subscriptions, and the mode and account of the webhook.`);
  return undefined;
}

/** A subscription as it is now. An ended one is still there, so one that is missing belongs to another key. */
export async function getSubscription(secretKey: string, id: string, fetchImpl: typeof fetch = fetch): Promise<StripeSubscription | undefined> {
  const found = await readFromStripe<StripeSubscription>(secretKey, `subscriptions/${encodeURIComponent(id)}`, fetchImpl);
  return found?.id === id && typeof found.status === 'string' ? found : undefined;
}

/**
 * Whether Stripe has stopped trying to charge a subscription that it leaves `past_due`. False when the key may not read
 * invoices, and for an invoice that the customer pays by hand, which never has a next try.
 */
export async function isGivenUp(secretKey: string, id: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  type WithInvoice = { latest_invoice?: { status?: string; next_payment_attempt?: number | null; collection_method?: string } };
  const invoice = (await readFromStripe<WithInvoice>(secretKey, `subscriptions/${encodeURIComponent(id)}?expand%5B%5D=latest_invoice`, fetchImpl))?.latest_invoice;
  return invoice?.next_payment_attempt === null && invoice.status !== 'paid' && invoice.collection_method !== 'send_invoice';
}

/** The subscriptions of a team that have not ended. The search of Stripe can be a minute behind. Undefined when it refuses. */
export async function findSubscriptions(secretKey: string, teamId: string, fetchImpl: typeof fetch = fetch): Promise<StripeSubscription[] | undefined> {
  const text = teamId.replace(/[\\'"]/g, '\\$&');
  const query = new URLSearchParams({ query: `-status:'canceled' AND metadata['team_id']:'${text}'`, limit: '100' });
  return (await readFromStripe<{ data?: StripeSubscription[] }>(secretKey, `subscriptions/search?${query}`, fetchImpl))?.data;
}

/** The plan that a subscription is for: by its price, or by what the checkout noted. Undefined for a price that is not configured. */
export function planOfSubscription(
  { items, metadata }: Pick<StripeSubscription, 'items' | 'metadata'>,
  priceIds?: Partial<Record<PlanId, string>>,
): PlanId | undefined {
  const priceId = items?.data?.[0]?.price?.id;
  const isUnknown = priceId && (priceIds?.pro || priceIds?.business) && !planFromPriceId(priceId, priceIds);
  return isUnknown ? undefined : (planFromPriceId(priceId, priceIds) ?? parsePlanId(metadata?.plan));
}

/** Whether a subscription has ended for good. Stripe refuses to cancel one that was never paid and has expired. */
export const hasEnded = ({ status }: Pick<StripeSubscription, 'status'>): boolean => status === 'canceled' || status === 'incomplete_expired';

/** Stripe does not know a subscription by this key. It can still be charged, in another mode or account. */
export class SubscriptionNotShownError extends Error {
  constructor(id: string) {
    super(`Stripe does not show ${id} to this key. STRIPE_SECRET_KEY has to be of the mode and account that it was paid in.`);
  }
}

/**
 * Cancels a subscription now. False when it had ended already. Stripe also says 404 for one of another mode or account,
 * which goes on charging, so only an ended one that it shows counts.
 */
export async function cancelSubscription(
  secretKey: string,
  subscriptionId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const res = await fetchImpl(`https://api.stripe.com/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${secretKey}`, 'Stripe-Version': STRIPE_API_VERSION },
    signal: AbortSignal.timeout(STRIPE_FETCH_TIMEOUT_MS),
  });
  if (res.ok) return true;
  if (res.status === 400 || res.status === 404) {
    const found = await getSubscription(secretKey, subscriptionId, fetchImpl);
    if (found && hasEnded(found)) return false;
    if (!found && res.status === 404) throw new SubscriptionNotShownError(subscriptionId);
  }
  throw new Error(`Stripe cancellation failed: ${res.status}`);
}

/**
 * Verifies a Stripe webhook signature (`Stripe-Signature` header).
 *
 * The header is `t=<timestamp>,v1=<hmac>[,v1=<hmac2>...]`; the signed payload
 * is `<timestamp>.<rawBody>` using HMAC-SHA256 with the webhook secret.
 * Supports multiple `v1=` signatures for zero-downtime secret rotation and
 * rejects malformed/non-finite timestamps.
 *
 * @param toleranceSec - Max allowed clock skew (default 5 minutes).
 */
export async function verifyStripeSignature(
  rawBody: string,
  sigHeader: string | null,
  webhookSecret: string,
  nowSec: number = Math.floor(Date.now() / 1000),
  toleranceSec = 300,
  subtle: SubtleCrypto = crypto.subtle,
): Promise<boolean> {
  if (!sigHeader || !webhookSecret) return false;

  let timestamp: string | undefined;
  const signatures: string[] = [];

  for (const part of sigHeader.split(',')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (!v) continue;
    if (k === 't') {
      timestamp = v;
    } else if (k === 'v1') {
      signatures.push(v);
    }
  }

  if (!timestamp || signatures.length === 0) return false;
  if (!/^\d+$/.test(timestamp)) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || !Number.isFinite(nowSec)) return false;
  if (Math.abs(nowSec - ts) > toleranceSec) return false;

  const key = await subtle.importKey(
    'raw',
    new TextEncoder().encode(webhookSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${rawBody}`));
  const computed = Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, '0')).join('');

  // Evaluate every candidate signature without early exit on length/value mismatch.
  let matched = false;
  for (const candidate of signatures) {
    if (timingSafeEqual(computed, candidate)) {
      matched = true;
    }
  }
  return matched;
}

/** Constant-time string comparison. */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** A normalised billing event derived from a Stripe webhook. */
export interface BillingEvent {
  type: string;
  /** Stripe event id (for idempotency deduplication). */
  eventId?: string;
  /** Stripe Unix timestamp in seconds (for out-of-order protection). */
  created?: number;
  /** The team this event applies to (from metadata/client_reference_id). */
  teamId?: string;
  /** New plan (for checkout/subscription updates). */
  plan?: PlanId;
  customerId?: string;
  subscriptionId?: string;
  /** True when the subscription has ended, so that the team can start another one. */
  cancel?: boolean;
  /** True when the event is an invoice.payment_failed notification. */
  paymentFailed?: boolean;
  /** Non-null when payment failed permanently (no further retry scheduled). */
  terminalFailure?: boolean;
  /** The installation whose checkout started the subscription. */
  installation?: string;
  /** When set, the event was intentionally ignored (e.g. unpaid checkout). */
  ignoredReason?: string;
}

/** Raw Stripe event shape (subset). */
export interface StripeEvent {
  id?: string;
  created?: number;
  type: string;
  data: {
    object: {
      client_reference_id?: string;
      customer?: string;
      subscription?: string;
      id?: string;
      status?: string;
      payment_status?: string;
      attempt_count?: number;
      next_payment_attempt?: number | null;
      metadata?: Record<string, string>;
      subscription_details?: { metadata?: Record<string, string> };
      /** Where invoices name their subscription since API version 2025-03-31. */
      parent?: { subscription_details?: { subscription?: string; metadata?: Record<string, string> } | null } | null;
      items?: { data: Array<{ price?: { metadata?: Record<string, string>; id?: string } }> };
      line_items?: { data: Array<{ price?: { id?: string } }> };
    };
  };
}

function parsePlanId(raw: string | undefined): PlanId | undefined {
  if (raw === 'free' || raw === 'pro' || raw === 'business') return raw;
  return undefined;
}

/** Resolves a PlanId from a Stripe Price ID using the server's configured price map. */
function planFromPriceId(
  priceId: string | undefined,
  priceIds?: Partial<Record<PlanId, string>>,
): PlanId | undefined {
  if (!priceId || !priceIds) return undefined;
  if (priceIds.business && priceId === priceIds.business) return 'business';
  if (priceIds.pro && priceId === priceIds.pro) return 'pro';
  return undefined;
}

/**
 * Interprets a parsed Stripe event into a normalised {@link BillingEvent}.
 * Validates payment_status, subscription status, and configured price IDs
 * before authorizing plan upgrades. Returns null for events we don't act on.
 */
export function interpretStripeEvent(
  event: StripeEvent,
  priceIds?: Partial<Record<PlanId, string>>,
): BillingEvent | null {
  const obj = event.data?.object;
  if (!obj) return null;

  const base = {
    eventId: typeof event.id === 'string' && event.id.length > 0 ? event.id : undefined,
    created:
      typeof event.created === 'number' && Number.isFinite(event.created) && event.created > 0
        ? event.created
        : undefined,
    installation: obj.metadata?.installation,
  };

  switch (event.type) {
    // A payment that takes days, such as a bank debit: the checkout completes unpaid, and a second
    // event says how the payment ended.
    case 'checkout.session.async_payment_failed':
      return {
        ...base,
        type: event.type,
        teamId: obj.metadata?.team_id ?? obj.client_reference_id,
        customerId: obj.customer,
        subscriptionId: obj.subscription,
        ignoredReason: 'async_payment_failed',
      };

    case 'checkout.session.async_payment_succeeded':
    case 'checkout.session.completed': {
      if (
        obj.payment_status !== undefined &&
        obj.payment_status !== 'paid' &&
        obj.payment_status !== 'no_payment_required'
      ) {
        return {
          ...base,
          type: event.type,
          teamId: obj.metadata?.team_id ?? obj.client_reference_id,
          customerId: obj.customer,
          subscriptionId: obj.subscription,
          ignoredReason: `payment_status:${obj.payment_status}`,
        };
      }
      if (obj.status !== undefined && obj.status !== 'complete') {
        return {
          ...base,
          type: event.type,
          teamId: obj.metadata?.team_id ?? obj.client_reference_id,
          customerId: obj.customer,
          subscriptionId: obj.subscription,
          ignoredReason: `session_status:${obj.status}`,
        };
      }
      const linePriceId =
        obj.line_items?.data?.[0]?.price?.id ?? obj.items?.data?.[0]?.price?.id;
      const fromPrice = planFromPriceId(linePriceId, priceIds);
      if (linePriceId && priceIds && (priceIds.pro || priceIds.business) && !fromPrice) {
        return {
          ...base,
          type: event.type,
          teamId: obj.metadata?.team_id ?? obj.client_reference_id,
          customerId: obj.customer,
          subscriptionId: obj.subscription,
          ignoredReason: `unknown_price:${linePriceId}`,
        };
      }
      const metaPlan = parsePlanId(obj.metadata?.plan);
      const resolvedPlan = fromPrice ?? (metaPlan && metaPlan !== 'free' ? metaPlan : 'pro');
      return {
        ...base,
        type: event.type,
        teamId: obj.metadata?.team_id ?? obj.client_reference_id,
        plan: resolvedPlan,
        customerId: obj.customer,
        subscriptionId: obj.subscription,
      };
    }

    case 'customer.subscription.created':
    case 'customer.subscription.updated': {
      const subStatus = obj.status;
      // Without payment the plan is free. An unpaid subscription still exists: the customer pays
      // it in the portal, and a second one next to it would charge twice.
      if (
        subStatus === 'canceled' ||
        subStatus === 'unpaid' ||
        subStatus === 'incomplete_expired'
      ) {
        return {
          ...base,
          type: event.type,
          teamId: obj.metadata?.team_id,
          plan: 'free',
          customerId: obj.customer,
          subscriptionId: obj.id,
          ...(subStatus === 'unpaid' ? {} : { cancel: true }),
        };
      }
      // Do not grant or change paid plans while subscription is incomplete, paused, or past_due.
      if (subStatus === 'incomplete' || subStatus === 'paused' || subStatus === 'past_due') {
        return {
          ...base,
          type: event.type,
          teamId: obj.metadata?.team_id,
          customerId: obj.customer,
          subscriptionId: obj.id,
          ignoredReason: `subscription_status:${subStatus}`,
        };
      }
      const itemPriceId = obj.items?.data?.[0]?.price?.id;
      const fromPrice = planFromPriceId(itemPriceId, priceIds);
      if (itemPriceId && priceIds && (priceIds.pro || priceIds.business) && !fromPrice) {
        return {
          ...base,
          type: event.type,
          teamId: obj.metadata?.team_id,
          customerId: obj.customer,
          subscriptionId: obj.id,
          ignoredReason: `unknown_price:${itemPriceId}`,
        };
      }
      return {
        ...base,
        type: event.type,
        teamId: obj.metadata?.team_id,
        plan: fromPrice ?? parsePlanId(obj.metadata?.plan),
        customerId: obj.customer,
        subscriptionId: obj.id,
      };
    }

    case 'customer.subscription.deleted':
      return {
        ...base,
        type: event.type,
        teamId: obj.metadata?.team_id,
        plan: 'free',
        customerId: obj.customer,
        subscriptionId: obj.id,
        cancel: true,
      };

    case 'invoice.payment_failed': {
      const terminalFailure = obj.next_payment_attempt === null;
      const details = obj.parent?.subscription_details ?? obj.subscription_details;
      const subscriptionId = obj.parent?.subscription_details?.subscription ?? obj.subscription;
      if (!subscriptionId) {
        return { ...base, type: event.type, customerId: obj.customer, ignoredReason: 'no_subscription' };
      }
      return {
        ...base,
        type: event.type,
        teamId: obj.metadata?.team_id ?? details?.metadata?.team_id,
        customerId: obj.customer,
        subscriptionId,
        paymentFailed: true,
        terminalFailure,
        // Stripe says in another event whether it also ends the subscription.
        ...(terminalFailure ? { plan: 'free' as PlanId } : {}),
      };
    }

    default:
      return null;
  }
}
