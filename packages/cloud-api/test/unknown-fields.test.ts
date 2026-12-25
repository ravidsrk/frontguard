import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { app } from '../src/index.js';
import { fieldErrorsOf, runRequestSchema } from '../src/request-schemas.js';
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
    const spec = JSON.parse(readFileSync(new URL('../src/openapi.json', import.meta.url), 'utf8')).components.schemas;
    const schemas = {
      MonitorCreateRequest: createSchema, MonitorUpdateRequest: updateSchema, SnoozeRequest: snoozeSchema,
      TeamCreateRequest: createTeamSchema, TeamUpdateRequest: createTeamSchema.partial(), AcceptInvitationRequest: acceptSchema,
      TeamInvitationCreateRequest: inviteSchema, MemberRoleUpdateRequest: roleSchema, ReviewerUpdateRequest: reviewerSchema,
      ProjectCreateRequest: projectSchema, BaselineReviewRequest: reviewSchema,
    };
    for (const [name, schema] of Object.entries(schemas)) {
      expect(spec[name].additionalProperties, name).toBe(false);
      const parsed = schema.safeParse({ mistyped: 1 });
      expect(parsed.success ? {} : fieldErrorsOf(parsed.error), name).toHaveProperty('mistyped');
    }
  });
});
