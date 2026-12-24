/**
 * Frontguard Slack app entry point.
 *
 * @module slack-app
 */

export { createSlackApp, clearEventDedupCache, type SlackAppEnv, type KVNamespace } from './handler.js';
export { verifySlackSignature, timingSafeEqual } from './verify.js';
export {
  parseSlackEnvelope,
  parseSlashCommand,
  buildCommandResponse,
  decideCommand,
  cleanSlackLink,
  HELP_TEXT,
  type SlackEnvelope,
  type SlackCommand,
  type EnvelopeDecision,
  type CommandDecision,
} from './events.js';
export {
  buildSlackAuthorizeUrl,
  exchangeSlackCode,
  type SlackOAuthConfig,
  type SlackInstall,
} from './oauth.js';
export {
  buildVisualResultBlocks,
  escapeSlackMrkdwn,
  escapeSlackCodeSpan,
  postSlackMessage,
  type RunSummary,
  type PostResult,
} from './slack-api.js';
export {
  putTeamInstall,
  getTeamInstall,
  deleteTeamInstall,
  teamKey,
  type StoredSlackInstall,
} from './storage.js';
export {
  submitCloudRun,
  pollRunUntilTerminal,
  summarizeRun,
  postSlackResponse,
  buildFollowUpResponse,
  deliverRunResult,
  canonicalizeRunUrl,
  isAllowedRunUrl,
  isAllowedSlackResponseUrl,
  assertSafeRunUrl,
  type CloudRunResponse,
  type CloudRunStatus,
  type CloudRunResult,
  type SubmitRunOptions,
} from './runs.js';

export { resolveCredential, UNREADABLE, type Credential } from './credentials.js';
export { consumeRunPolls, type RunPollMessage } from './queue.js';

import { createSlackApp } from './handler.js';
import { consumeRunPolls } from './queue.js';

const app = createSlackApp();

// The Worker. Node servers use `createSlackApp()`.
export default {
  fetch: app.fetch,
  queue: (batch: Parameters<typeof consumeRunPolls>[0], env: Parameters<typeof consumeRunPolls>[1]) =>
    consumeRunPolls(batch, env),
};
