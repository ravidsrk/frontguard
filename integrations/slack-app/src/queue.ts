/**
 * Waits for runs without keeping a Worker busy: a message comes back every few
 * seconds until its run is finished.
 *
 * @module queue
 */

import { resolveCredential, UNREADABLE } from './credentials.js';
import { resolveBotToken, type SlackAppEnv } from './handler.js';
import { deliverIfFinished } from './runs.js';

/** What the slash command leaves for the consumer. */
export interface RunPollMessage {
  runId: string;
  url: string;
  responseUrl: string;
  channelId: string;
  teamId: string;
  /** Milliseconds since the epoch. */
  since: number;
}

const POLL_DELAY_SECONDS = 15;
/** Slack accepts answers for 30 minutes. `max_retries` in wrangler.toml has to last as long. */
const GIVE_UP_AFTER_MS = 24 * 60_000;

interface QueueMessage {
  body: RunPollMessage;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

export async function consumeRunPolls(
  batch: { messages: readonly QueueMessage[] },
  env: SlackAppEnv,
  now = Date.now(),
): Promise<void> {
  await Promise.all(
    batch.messages.map(async (message) => {
      try {
        if (await answerPoll(message.body, env, now)) return message.ack();
      } catch (err) {
        console.error(`[slack-app] Run ${message.body.runId} could not be looked at`, err);
      }
      message.retry({ delaySeconds: POLL_DELAY_SECONDS });
    }),
  );
}

/** Returns false when the run has to be asked again later. */
async function answerPoll(poll: RunPollMessage, env: SlackAppEnv, now: number): Promise<boolean> {
  const { runId, url, responseUrl, channelId, teamId, since } = poll;
  const credential = await resolveCredential(env, teamId);
  if (!credential || credential === UNREADABLE || !env.FRONTGUARD_API_URL) {
    const why = credential === UNREADABLE ? 'has a stored API key that cannot be read' : 'has no API credentials any more';
    console.error(`[slack-app] Run ${runId} ${why}`);
    return true;
  }
  return deliverIfFinished({
    apiBaseUrl: env.FRONTGUARD_API_URL,
    apiKey: credential.apiKey,
    runId,
    url,
    responseUrl,
    channelId,
    botToken: await resolveBotToken(env, teamId),
    giveUp: now - since >= GIVE_UP_AFTER_MS,
  });
}
