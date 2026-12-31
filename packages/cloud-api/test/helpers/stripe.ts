/** Stripe as far as the webhook reads it: subscriptions by id, and the search for those of a team. */
export type FakeSubscription = { id: string; status: string; created?: number; customer?: string; metadata?: Record<string, string>; items?: object; latest_invoice?: object };

/** Answers a GET for subscriptions from `subscriptions`, as they are at that moment. Undefined for every other request. */
export function answerFromStripe(url: string, init: RequestInit | undefined, subscriptions: Iterable<FakeSubscription>): Response | undefined {
  const { hostname, pathname, searchParams } = new URL(url);
  if (hostname !== 'api.stripe.com' || (init?.method ?? 'GET') !== 'GET' || !pathname.startsWith('/v1/subscriptions/')) return undefined;
  const all = [...subscriptions];
  const id = pathname.split('/').at(-1);
  if (id === 'search') {
    const query = searchParams.get('query')!;
    const team = /metadata\['team_id'\]:'([^']*)'/.exec(query)![1];
    const [, not, wanted] = /(-?)status:'(\w+)'/.exec(query) ?? [];
    return Response.json({ data: all.filter(({ status, metadata }) => (status === wanted) === !not && metadata?.team_id === team) });
  }
  const found = all.find((subscription) => subscription.id === id);
  return found ? Response.json(found) : Response.json({ error: { type: 'invalid_request_error' } }, { status: 404 });
}
