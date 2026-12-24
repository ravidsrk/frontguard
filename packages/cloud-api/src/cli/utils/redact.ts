/**
 * Secret redaction utility.
 * Scans text for patterns matching API keys, tokens, credentials, and private
 * keys, replacing them with [REDACTED]. Used in error messages, logs, and all
 * report outputs to prevent secret leakage.
 */

/** A key starts a word. Without this, `/risk-assessment…` contains an `sk-` key. */
const START = '(?<![a-zA-Z0-9])';

/**
 * Not plain lower-case words such as `sk-learn-tutorial-for-teams`. Those are page
 * addresses and class names. A real key is random, so it does not look like this.
 */
const WORD = '(?:[a-z]{1,20}\\d{0,2}|\\d{1,4})';
const NOT_WORDS = `(?!${WORD}(?:[-_]${WORD})+(?![a-zA-Z0-9_-]))`;

const key = (prefix: string, rest: string): RegExp => new RegExp(START + prefix + NOT_WORDS + rest, 'g');

/** Patterns that match common API key, token, and private key formats. */
const SECRET_PATTERNS: RegExp[] = [
  // PEM private keys
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  // OpenAI (also sk-proj-), Anthropic (sk-ant-) and others
  key('sk-', '[a-zA-Z0-9_-]{20,}'),
  key('anthropic-', '[a-zA-Z0-9_-]{20,}'),
  // Gemini / Google API keys
  key('AIza', '[0-9A-Za-z_-]{35}'),
  // Figma personal access tokens
  key('figd_', '[a-zA-Z0-9_-]{20,}'),
  // Frontguard API keys
  key('fg_', '[a-zA-Z0-9_-]{20,}'),
  // GitHub: fine-grained, personal, OAuth, user-to-server, server-to-server, refresh
  key('github_pat_', '[a-zA-Z0-9_]{22,}'),
  key('gh[pousr]_', '[a-zA-Z0-9]{36,}'),
  // GitLab
  key('glpat-', '[a-zA-Z0-9_-]{20,}'),
  // xAI
  key('xai-', '[a-zA-Z0-9]{20,}'),
  // AWS access keys
  key('(?:AKIA|ASIA)', '[0-9A-Z]{16}'),
  // Bearer / Basic auth headers, but not "basic internationalization"
  /\b(?:[Bb]earer|[Bb]asic|BEARER|BASIC)\s+(?![A-Za-z]?[a-z-]+(?![a-zA-Z0-9_\-/.+=]))[a-zA-Z0-9_\-/.+=]{16,}/g,
  // Slack tokens
  key('xox[bpors]-', '[a-zA-Z0-9-]{10,}'),
  // Stripe
  key('sk_(?:live|test)_', '[a-zA-Z0-9]{24,}'),
  // Vercel
  key('vercel_', '[a-zA-Z0-9_-]{24,}'),
  // JSON Web Tokens
  key('eyJ', '[a-zA-Z0-9_-]{8,}\\.eyJ[a-zA-Z0-9_-]{8,}(?:\\.[a-zA-Z0-9_-]*)?'),
  // Generic long key/token/secret assignments (40+ chars)
  /(?:key|token|secret|password|apikey|api_key)["']?\s*[:=]\s*["']?([a-zA-Z0-9_\-/.+=]{40,})["']?/gi,
];

/** Parameters that carry a secret, or that come with a signature and change with it. */
const SECRET_PARAM =
  /^(?:x-(?:amz|goog|vercel)-.+|_vercel_.+|.*(?:token|secret|password|passwd|signature|credentials?|api[-_]?key|access[-_]?key|private[-_]?key)|(?:.*[-_.])?(?:sig|jwt|bypass|pwd|session[-_]?id|key-pair-id))$/i;
/** These are secret only with a value that looks random: `?key=name` and `?code=404` are pages. */
const MAYBE_SECRET_PARAM = /^(?:key|code|auth|pass|session)$/i;
const RANDOM_VALUE = /^(?=.*\d)(?=.*[a-z])[\w%.~+/=-]{16,}$/i;

const PARAM_RE = /([?&#]|&amp;)([\w.%-]{1,64})=((?!\[REDACTED)[^\s&#"'<>)\]\\]+)/g;

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    // Not encoded, then.
    return text;
  }
}

/** The address in a value such as `%2Finvite%3Ftoken%3Dabc`, changed by `change`. Nothing when there is nothing to change. */
function changedInside(value: string, change: (address: string) => string): string | undefined {
  if (!/%/.test(value) && !/[?&#]/.test(value)) return undefined;
  const address = decoded(value);
  if (address === value && !/[?#]/.test(value)) return undefined;
  const next = change(address);
  return next === address ? undefined : address === value ? next : encodeURIComponent(next);
}

function isSecretParam(name: string, value: string): boolean {
  name = decoded(name);
  return SECRET_PARAM.test(name) || (MAYBE_SECRET_PARAM.test(name) && RANDOM_VALUE.test(value)) || containsSecret(value) || containsSecret(decoded(value));
}

/** An address or path without its secret parameters, also the ones behind a `#/`. The others stay as they are. */
export function withoutSecretParams(address: string): string {
  return address.replace(/\?([^?#]*)/g, (all, query: string) => {
    const params = query.split('&');
    const kept = params.flatMap((param) => {
      const [name = '', ...rest] = param.split('=');
      const value = rest.join('=');
      const inside = changedInside(value, withoutSecretParams);
      // An address in the value can hold a secret of its own, as in `?next=%2Finvite%3Ftoken%3D…`.
      const clean = inside === undefined ? param : `${name}=${inside}`;
      return isSecretParam(name, inside ?? value) ? [] : [clean];
    });
    if (kept.join('&') === query) return all;
    return kept.length > 0 ? `?${kept.join('&')}` : '';
  });
}

/** Matches URLs carrying inline userinfo credentials (e.g. `https://user:pass@host`). */
const URL_USERINFO_RE = /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi;

/**
 * Redacts potential secrets and inline URL credentials from a string.
 *
 * @param text - The text to scan and redact
 * @returns The text with all detected secrets replaced
 */
export function redact(text: string): string {
  if (!text) return text;

  let result = text.replace(URL_USERINFO_RE, '$1[REDACTED]@');
  result = result.replace(PARAM_RE, (all, before: string, name: string, value: string) => {
    const inside = changedInside(value, redact);
    if (isSecretParam(name, inside ?? value)) return `${before}${name}=[REDACTED]`;
    return inside === undefined ? all : `${before}${name}=${inside.replaceAll('%5BREDACTED%5D', '[REDACTED]')}`;
  });
  for (const pattern of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    result = result.replace(pattern, '[REDACTED]');
  }
  return result;
}

/**
 * Checks if a string contains what appears to be a secret or inline URL credential.
 */
export function containsSecret(value: string): boolean {
  if (!value || typeof value !== 'string') return false;

  URL_USERINFO_RE.lastIndex = 0;
  if (URL_USERINFO_RE.test(value)) return true;

  for (const pattern of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(value)) return true;
  }
  return false;
}

/**
 * Deeply redacts all string values inside an object or array, guarding against
 * circular references. Used to sanitize serialized JSON reports and webhook payloads.
 */
export function redactDeep<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value === 'string') return redact(value) as unknown as T;
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value as object)) return '[Circular]' as unknown as T;
  seen.add(value as object);
  const clean = Array.isArray(value)
    ? value.map((item) => redactDeep(item, seen))
    : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v, seen)]));
  // Only what is around a value can be circular. The next one may use the same object.
  seen.delete(value as object);
  return clean as T;
}
