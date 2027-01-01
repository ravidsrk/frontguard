import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { app } from '../src/index.js';
import { approveBaselineOptionsSchema, fieldErrorsOf, runRequestSchema } from '../src/request-schemas.js';
import { casCheckSchema } from '../src/routes/cas.js';
import { createSchema, snoozeSchema, updateSchema } from '../src/routes/monitors.js';
import { acceptSchema, createTeamSchema, inviteSchema, projectSchema, reviewerSchema, reviewSchema, roleSchema } from '../src/routes/teams.js';

const send = (path: string, body: object, method = 'POST') =>
  app.request(path, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer unknown-fields' }, body: JSON.stringify(body) });

describe('a field that the API does not know', () => {
  it('is refused by name, instead of being dropped', async () => {
    const wrongChannel = await send('/v1/monitors', { name: 'Shop', url: 'https://example.com', alerts: { slackWebhook: 'https://example.com/hook' } });
    expect(wrongChannel.status).toBe(400);
    expect(JSON.stringify(await wrongChannel.json())).toContain('slackWebhook');
    const team = await send('/v1/teams', { name: 'Shop', nmae: 'x' });
    expect(team.status).toBe(400);
    expect(await team.json()).toMatchObject({ details: { nmae: ['There is no such field'] } });
  });

  it('does not stop a run, because the integrations send more than the API reads', () => {
    // What the GitHub App and the Vercel integration add.
    const body = { url: 'https://example.com', previewSource: 'vercel', github: { owner: 'o', repo: 'r', branch: 'main' } };
    expect(runRequestSchema.safeParse(body).success).toBe(true);
  });

  it('is refused by every request that the contract closes', () => {
    const schemas: Record<string, z.ZodType> = {
      MonitorCreateRequest: createSchema, MonitorUpdateRequest: updateSchema, SnoozeRequest: snoozeSchema,
      TeamCreateRequest: createTeamSchema, TeamUpdateRequest: createTeamSchema.partial(), AcceptInvitationRequest: acceptSchema,
      TeamInvitationCreateRequest: inviteSchema, MemberRoleUpdateRequest: roleSchema, ReviewerUpdateRequest: reviewerSchema,
      ProjectCreateRequest: projectSchema, BaselineReviewRequest: reviewSchema, 'post /v1/baselines/{runId}/approve': approveBaselineOptionsSchema, CasCheckRequest: casCheckSchema,
    };
    const closed = closedRequests();
    // R-798: found in the contract, so that none can be left out here.
    expect([...new Set(closed.map(({ name }) => name))].sort()).toEqual(Object.keys(schemas).sort());
    for (const { name, at } of closed) {
      const body = at.reduceRight<object>((inner, key) => ({ [key]: inner }), { mistyped: 1 });
      const issues = schemas[name]!.safeParse(body).error?.issues ?? [];
      expect(issues, [name, ...at].join('.')).toContainEqual(expect.objectContaining({ code: 'unrecognized_keys', keys: ['mistyped'], path: at }));
    }
  });

  it('is refused by the check of stored images', async () => {
    const res = await send('/v1/cas/check', { hashes: [], hashs: ['x'] });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ details: { hashs: ['There is no such field'] } });
  });
});

type Schema = { $ref?: string; additionalProperties?: unknown; properties?: Record<string, Schema> };

/** Every object in the body of a request that the contract closes, by the name of the body and where in it the object is. */
function closedRequests(): Array<{ name: string; at: string[] }> {
  const spec = JSON.parse(readFileSync(new URL('../src/openapi.json', import.meta.url), 'utf8'));
  const resolve = (schema: Schema): Schema => (schema.$ref ? spec.components.schemas[schema.$ref.split('/').pop()!] : schema);
  const closedIn = (schema: Schema, at: string[] = []): string[][] => {
    const { additionalProperties, properties = {} } = resolve(schema);
    return [...(additionalProperties === false ? [at] : []), ...Object.entries(properties).flatMap(([key, inner]) => closedIn(inner, [...at, key]))];
  };
  return Object.entries<Record<string, { requestBody?: { content?: Record<string, { schema: Schema }> } }>>(spec.paths).flatMap(([path, methods]) =>
    Object.entries(methods).flatMap(([method, { requestBody }]) =>
      Object.values(requestBody?.content ?? {}).flatMap(({ schema }) =>
        closedIn(schema).map((at) => ({ name: schema.$ref?.split('/').pop() ?? `${method} ${path}`, at })),
      ),
    ),
  );
}
