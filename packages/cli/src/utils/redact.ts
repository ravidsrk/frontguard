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
/** At most this many words, or a long text of short words takes a time that grows with the square of its length. */
const SOME = '{1,60}';
const NOT_WORDS = `(?!${WORD}(?:[-_]${WORD})${SOME}(?![a-zA-Z0-9_-]))`;

const key = (prefix: string, rest: string): RegExp => new RegExp(START + prefix + NOT_WORDS + rest, 'g');

/** In any case. The `i` flag would also take random letters for words. */
const NAMES = `(?:${'key|token|secret|password'.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`)})`;

/** Patterns that match common API key, token, and private key formats. */
const SECRET_PATTERNS: RegExp[] = [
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
  // Generic long key/token/secret assignments (40+ chars), but not a path or dotted name of words. The name stays.
  new RegExp(`(${NAMES}["']?\\s*[:=]\\s*["']?)(?!/?${WORD}(?:[-_/.]${WORD})${SOME}(?![a-zA-Z0-9_\\-/.+=]))[a-zA-Z0-9_\\-/.+=]{40,}`, 'g'),
];

const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----/g;
const PEM_END = /-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----/g;

/** `text` with `by` for each PEM private key. One pattern for both ends would look for the last end again from every begin. */
function replacePem(text: string, by: string): string {
  let clean = '';
  let at = 0;
  for (;;) {
    PEM_BEGIN.lastIndex = at;
    const begin = PEM_BEGIN.exec(text);
    if (!begin) break;
    PEM_END.lastIndex = PEM_BEGIN.lastIndex;
    if (!PEM_END.test(text)) break;
    clean += text.slice(at, begin.index) + by;
    at = PEM_END.lastIndex;
  }
  return clean + text.slice(at);
}

/** `text` with `by` for each JSON Web Token: two parts that begin with `eyJ`, and a signature. */
function replaceWebTokens(text: string, by: string): string {
  if (!text.includes('.eyJ')) return text;
  return text.replace(/[\w.-]+/g, (run) => {
    const parts = run.split('.');
    const clean: string[] = [];
    for (let i = 0; i < parts.length; i++) {
      const start = /^eyJ[\w-]{8}/.test(parts[i + 1] ?? '') ? parts[i]!.search(/(?<![a-zA-Z0-9])eyJ[\w-]{8}/) : -1;
      clean.push(start < 0 ? parts[i]! : parts[i]!.slice(0, start) + by);
      if (start >= 0) i += 2;
    }
    return clean.join('.');
  });
}

/** `text` with something else for each secret. `by` gets the name in front of it, such as `token=`. */
function replaceSecrets(text: string, by: (name: string) => string): string {
  let clean = text.includes('-----BEGIN ') ? replacePem(text, by('')) : text;
  for (const pattern of SECRET_PATTERNS) clean = clean.replace(pattern, (_all, name: string | number) => by(typeof name === 'string' ? name : ''));
  return replaceWebTokens(clean, by(''));
}

/** Parameters that carry a secret, or that come with a signature and change with it. */
const SECRET_PARAM =
  /^(?:x-(?:amz|goog|vercel)-.+|_vercel_.+|.*(?:token|secret|password|passwd|signature|credentials?|api[-_]?key|access[-_]?key|private[-_]?key)|(?:.*[-_.])?(?:sig|jwt|bypass|pwd|session[-_]?id|key-pair-id))$/i;
/** These are secret only with a value that looks random: `?key=name` and `?code=404` are pages. */
const MAYBE_SECRET_PARAM = /^(?:key|code|auth|pass|session)$/i;
const RANDOM_VALUE = /^(?=.*\d)(?=.*[a-z])[\w%.~+/=-]{16,}$/i;

/** Text that a person did not write, such as `q9ZkT4…`, and not the next cell of a table. */
const TOKEN = String.raw`(?=[\w+/=-]*\d)(?=[\w+/=-]*[A-Za-z])${NOT_WORDS}[\w+/=-]{16,}`;
const PARAM_VALUE = String.raw`[^\s&#"'\x60|{}<>)\]\\]`;
/**
 * A value ends at a `|` or a brace, because that can be the end of a table cell or of a template. It goes on in tokens such as
 * `12|q9ZkT4…`, with a number before the `|`, in `ab{c}d`, and where a brace has a token after it.
 */
const PARAM_RE = new RegExp(
  String.raw`([?&#]|&amp;)([\w.%-]{1,64})=(?!\[REDACTED)((?:\d+\|(?=${TOKEN}))?(?:${PARAM_VALUE}|\{[^\s&#"'\x60|{}<>\\]*\}|[{}](?=${TOKEN}))+)`,
  'g',
);
/** `12|q9ZkT4…` and `{q9ZkT4…}`: a value that is a token, with signs around it. */
const WRAPPED_TOKEN_RE = new RegExp(String.raw`^(?:\d+\||\{)${TOKEN}`);
const PLAIN_VALUE_RE = new RegExp(`^${PARAM_VALUE}*`);

/** `text` with its `%` codes read, or as it is when they are none. */
export function decoded(text: string): string {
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
  if (address === value ? !/[?#]/.test(value) : !/[/?&#]/.test(address)) return undefined;
  const next = change(address);
  return next === address ? undefined : address === value ? next : encodeURIComponent(next);
}

function isSecretParam(name: string, value: string): boolean {
  name = decoded(name);
  return SECRET_PARAM.test(name) || (MAYBE_SECRET_PARAM.test(name) && (RANDOM_VALUE.test(value) || WRAPPED_TOKEN_RE.test(value))) || containsSecret(value) || containsSecret(decoded(value));
}

/** What a name has in place of a secret in its path. It is no secret itself, and no page is called this. */
const IN_PATH = ':secret';

/** `a=1&token=abc` without the secret ones. */
function cleanParams(text: string, isPlace = false): string {
  const kept = text.split('&').flatMap((param) => {
    const [name = '', ...rest] = param.split('=');
    const value = rest.join('=');
    if (rest.length === 0 && (containsSecret(name) || containsSecret(decoded(name)))) return [];
    // `#token` is a place in a page.
    if (rest.length === 0 && isPlace) return [param];
    const inside = changedInside(value, withoutSecretParams);
    // An address in the value can hold a secret of its own, as in `?next=%2Finvite%3Ftoken%3D…`.
    const clean = inside === undefined ? param : `${name}=${inside}`;
    return isSecretParam(name, inside ?? value) ? [] : [clean];
  });
  return kept.join('&');
}

/** `/reset/<token>/done` as `/reset/:secret/done`. */
function cleanPath(path: string): string {
  const parts = path.split('/').map((part) => {
    const [head = '', ...params] = part.split('&');
    const text = changedInside(head, withoutSecretParams) ?? head;
    const name = containsSecret(text) || containsSecret(decoded(text)) ? IN_PATH : text;
    const kept = params.length > 0 ? cleanParams(params.join('&'), true) : '';
    return kept ? `${name}&${kept}` : name;
  });
  // A secret can have a slash.
  return replaceSecrets(parts.join('/'), () => IN_PATH);
}

/**
 * An address or path as a name that people may see: without a login, without its secret parameters, also those after a `#`, and with
 * `:secret` in place of a secret in the path. The rest stays as it is. Doing it twice changes nothing.
 */
export function withoutSecretParams(address: string): string {
  const [, origin = '', rest = ''] = /^([a-z][a-z0-9+.-]*:\/\/[^/?#]*)?([\s\S]*)$/i.exec(address)!;
  return origin.replace(/\/\/[^]*@/, '//') + rest.replace(/([?#]?)([^?#]*)/g, (all, mark: string, text: string) => {
    if (!text) return all;
    const isPath = mark === '' || (mark === '#' && /^!?\//.test(text));
    const clean = isPath ? cleanPath(text) : cleanParams(text, mark === '#');
    return clean ? mark + clean : '';
  });
}

/** `acme.com`, `localhost:3000`, and text after it. Then no login begins here. */
const HOST = String.raw`(?:(?:[\p{L}\p{N}_-]+\.)+[\p{L}\p{N}_-]+|localhost)(?::\d{1,5})?[,;|&\\?#]|[\w-]+:\d{1,5}[?#]`;

/** Some `signs`, also with an `@` between them when no host follows it. */
const withAt = (signs: string): string => `${signs}(?:@(?!${HOST})${signs})*`;

/**
 * The login of an address, such as `https://user:pass@host`. It is followed by free text in a snapshot, as in
 * `"url":"https://acme.com","email":"hi@acme.com"`. So a name alone ends where a word does, and only a password
 * can have other signs, but never a quote or a bracket. A password can have an `@` too.
 * `src/client/cloud.ts` of the MCP server has a copy.
 */
export const URL_USERINFO_RE = new RegExp(
  String.raw`\b([a-z][a-z0-9+.-]{0,30}:\/\/)(?!${HOST})(?:${withAt(String.raw`[^\s/?#"'\x60<>()[\]{},;|&\\:@]*`)}:` +
    String.raw`${withAt(String.raw`[^\s/"'\x60<>()[\]{}@]*`)}|[\p{L}\p{N}._~%+=!$-]+)@`,
  'giu',
);

/**
 * The logins that `known-logins.ts` found in the settings and options. Parts of the CLI load from bundles of their own, and
 * all share them. Nothing in the cloud adds to it, because one process there works for many people.
 */
const SHARED = Symbol.for('frontguard.logins');
export const knownLogins = ((globalThis as { [SHARED]?: { forms: Set<string>; pattern?: RegExp } })[SHARED] ??= { forms: new Set<string>() });

/**
 * Redacts potential secrets and inline URL credentials from a string.
 *
 * @param text - The text to scan and redact
 * @returns The text with all detected secrets replaced
 */
export function redact(text: string): string {
  return redactAt(text, 0);
}

/** Nobody puts an address into an address more often than this. */
const MAX_DEPTH = 6;

/** `depth` counts the addresses that this text is encoded in. */
function redactAt(text: string, depth: number): string {
  if (!text) return text;
  if (depth > MAX_DEPTH) return '[REDACTED]';

  let result = knownLogins.pattern ? text.replace(knownLogins.pattern, (login) => (login.startsWith('//') ? '//[REDACTED]@' : '[REDACTED]')) : text;
  result = result.replace(URL_USERINFO_RE, '$1[REDACTED]@');
  result = result.replace(PARAM_RE, (_all, before: string, name: string, whole: string) => {
    // Without the name of a secret, what follows the brace or the `|` is another text.
    const value = PLAIN_VALUE_RE.exec(whole)![0];
    return before + redactParams(`${name}=${value}`, whole.slice(value.length), depth);
  });
  return replaceSecrets(result, (name) => `${name}[REDACTED]`);
}

/** `next=/a?token=abc`: a parameter whose value can be an address with more of them. `after` is what follows the last one. */
function redactParams(text: string, after: string, depth: number): string {
  const params = text.split(/\?(?=[\w.%-]{1,64}=)/);
  const clean: string[] = [];
  for (const [i, param] of params.entries()) {
    const name = param.slice(0, param.indexOf('='));
    const value = param.slice(name.length + 1);
    const isLast = i === params.length - 1;
    const end = isLast ? after : '';
    if ((isLast && value + end === '') || value.startsWith('[REDACTED')) {
      clean.push(param + end);
      continue;
    }
    const inside = changedInside(value, (address) => redactAt(address, depth + 1));
    if (isSecretParam(name, inside ?? value) || isSecretParam(name, value + end)) {
      // The secret can go on after a `?`. The last bracket is there already when the end was redacted before.
      clean.push(`${name}=[REDACTED${after === '' && text.endsWith('[REDACTED') ? '' : ']'}`);
      break;
    }
    clean.push((inside === undefined ? param : `${name}=${inside.replaceAll('%5BREDACTED%5D', '[REDACTED]')}`) + end);
  }
  return clean.join('?');
}

/**
 * Checks if a string contains what appears to be a secret or inline URL credential.
 */
export function containsSecret(value: string): boolean {
  if (!value || typeof value !== 'string') return false;

  URL_USERINFO_RE.lastIndex = 0;
  if (URL_USERINFO_RE.test(value)) return true;

  return replaceSecrets(value, () => '') !== value;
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
