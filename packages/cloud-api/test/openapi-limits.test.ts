/** The contract has the limits that the API checks: a client written from it is never refused for one it was not told. */
import { expect, it } from 'vitest';
import { z } from 'zod';
import { OPENAPI_SPEC } from '../src/openapi-spec.js';
import { approveBaselineOptionsSchema, runRequestSchema } from '../src/request-schemas.js';
import { createSchema, snoozeSchema, updateSchema } from '../src/routes/monitors.js';
import { acceptSchema, createTeamSchema, inviteSchema, projectSchema, reviewerSchema, reviewSchema, roleSchema } from '../src/routes/teams.js';

type Schema = { [key: string]: unknown; properties?: Record<string, Schema>; items?: Schema; anyOf?: Schema[]; required?: string[]; $ref?: string };
const { paths, components } = OPENAPI_SPEC as unknown as {
  paths: Record<string, Record<string, { requestBody: { content: Record<string, { schema: Schema }> } }>>;
  components: { schemas: Record<string, Schema> };
};
const LIMITS = ['minLength', 'maxLength', 'minItems', 'maxItems', 'minimum', 'maximum', 'enum', 'default'];

/** One line for each limit in a schema, such as `routes[].path minLength 1`. */
function limits(given: Schema, at = ''): string[] {
  const schema = given.$ref ? { ...components.schemas[given.$ref.split('/').at(-1)!], ...given, $ref: undefined } : given;
  // `null` is one more value, and the `anyOf` of required fields has no limit.
  const other = schema.anyOf?.find((part) => part.type !== 'null' && (part.properties || !part.required));
  if (other) return limits(other, at);
  return [
    ...LIMITS.filter((key) => schema[key] !== undefined && Math.abs(Number(schema[key])) !== Number.MAX_SAFE_INTEGER).map((key) => `${at} ${key} ${JSON.stringify(schema[key])}`),
    ...(schema.required ?? []).map((name) => `${at}.${name} is required`),
    ...Object.entries(schema.properties ?? {}).flatMap(([name, property]) => limits(property, `${at}.${name}`)),
    ...(schema.items ? limits(schema.items, `${at}[]`) : []),
  ];
}

it.each([
  ['post', '/v1/run', runRequestSchema],
  ['post', '/v1/baselines/{runId}/approve', approveBaselineOptionsSchema],
  ['post', '/v1/monitors', createSchema],
  ['patch', '/v1/monitors/{id}', updateSchema],
  ['post', '/v1/monitors/{id}/snooze', snoozeSchema],
  ['post', '/v1/teams', createTeamSchema],
  ['patch', '/v1/teams/{id}', createTeamSchema.partial()],
  ['post', '/v1/teams/invitations/accept', acceptSchema],
  ['post', '/v1/teams/{id}/invitations', inviteSchema],
  ['patch', '/v1/teams/{id}/members/{userId}', roleSchema],
  ['patch', '/v1/teams/{id}/members/{userId}/reviewer', reviewerSchema],
  ['post', '/v1/teams/{id}/projects', projectSchema],
  ['post', '/v1/teams/{teamId}/projects/{projectId}/runs/{runId}/review', reviewSchema],
])('%s %s', (method, path, schema) => {
  const code = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Schema;
  const said = limits(paths[path]![method]!.requestBody.content['application/json']!.schema);
  // The contract may say more: a default that the code sets later, and a name in lower case.
  expect(limits(code).filter((line) => !said.includes(line))).toEqual([]);
  expect(said.filter((line) => !/ default | is required$|\.provider enum /.test(line) && !limits(code).includes(line))).toEqual([]);
});

it.each([['/v1/runs/{id}', { deleted: false, error: '' }], ['/v1/account', { erased: false, userId: '', runs: 0, baselines: 0, reports: 0, reason: '', error: '' }]])('says what a 503 of DELETE %s has', (path, answer) => {
  const { responses } = paths[path]!.delete as unknown as { responses: Record<string, { content: Record<string, { schema: Schema }> }> };
  const { schema } = responses['503']!.content['application/json']!;
  const { properties } = schema.$ref ? components.schemas[schema.$ref.split('/').at(-1)!]! : schema;
  expect(Object.keys(properties!).sort()).toEqual(Object.keys(answer).sort());
});
