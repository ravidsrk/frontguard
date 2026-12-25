/** A test that forgets to stub `fetch` must not reach a real service. Only servers on this computer answer. */
const realFetch = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const { hostname, origin, searchParams } = new URL(input instanceof Request ? input.url : input);
  // Every name has a public address, so that a test may use example.com.
  if (hostname === 'cloudflare-dns.com') {
    return Response.json({ Status: 0, Answer: ['1', 'A'].includes(searchParams.get('type') ?? '') ? [{ type: 1, data: '93.184.216.34' }] : [] });
  }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
    throw new Error(`A test asked ${origin}. Stub fetch in it.`);
  }
  return realFetch(input, init);
};
