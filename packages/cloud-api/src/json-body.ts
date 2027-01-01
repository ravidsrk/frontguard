/**
 * Reads the JSON body of a request.
 *
 * @module json-body
 */
import { HTTPException } from 'hono/http-exception';

type JsonRequest = { text(): Promise<string> };

export const NOT_JSON = 'The body is not valid JSON';

/**
 * What the body of a request says. An empty one says nothing, like `{}`. Anything else that is not JSON is answered with
 * 400, because a request with a typing mistake would otherwise count as one without options.
 */
export async function readJson(req: JsonRequest, more: object = {}): Promise<unknown> {
  const text = (await req.text()).trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HTTPException(400, { res: Response.json({ error: NOT_JSON, ...more }, { status: 400 }) });
  }
}

/** The fields of a JSON body. None when it is no object, for example `null`. */
export async function jsonFields(req: JsonRequest): Promise<Record<string, unknown>> {
  const body = await readJson(req);
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
}
