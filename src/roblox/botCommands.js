import crypto from 'node:crypto';
import { getEntry, OpenCloudError, openCloudConfigured, publishMessage } from './openCloud.js';

const TOPIC = 'BotPointsCommand';
const RESULT_DATASTORE = 'BotCommands';
const RESULT_SCOPE = 'global';
const RESULT_TIMEOUT_MS = 30_000;
const RESULT_POLL_MS = 2_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function requestPointAdjustment({ type, userId, amount, reason, requestId, botName = 'Discord Support Bot' }) {
  if (!openCloudConfigured()) {
    throw new OpenCloudError('not_configured', 'Roblox Open Cloud is not configured');
  }
  if (!['addpoints', 'removepoints'].includes(type)) {
    throw new OpenCloudError('invalid_command', 'Unsupported point adjustment command');
  }
  if (!Number.isSafeInteger(userId) || userId <= 0 || !Number.isSafeInteger(amount) || amount < 1 || amount > 1_000_000_000) {
    throw new OpenCloudError('invalid_command', 'Invalid target or amount');
  }
  if (typeof reason !== 'string' || reason.trim().length < 3 || reason.trim().length > 200) {
    throw new OpenCloudError('invalid_command', 'Reason must be between 3 and 200 characters');
  }
  if (requestId !== undefined && (typeof requestId !== 'string' || requestId.length < 1 || requestId.length > 100)) {
    throw new OpenCloudError('invalid_command', 'Request ID must be between 1 and 100 characters');
  }

  const id = requestId ?? crypto.randomUUID();
  const message = JSON.stringify({
    id,
    type,
    userId,
    amount,
    reason: reason.trim(),
    botName: botName.slice(0, 80),
  });
  if (Buffer.byteLength(message, 'utf8') > 1024) {
    throw new OpenCloudError('invalid_command', 'The point adjustment request exceeds Roblox messaging limits');
  }

  let publishError = null;
  try {
    await publishMessage({ topic: TOPIC, message });
  } catch (err) {
    if (
      err instanceof OpenCloudError &&
      (['auth', 'rate_limited', 'not_configured'].includes(err.code) || (err.code === 'api' && err.status > 0 && err.status < 500))
    ) {
      throw err;
    }
    // Publish can time out after Roblox accepted it; check the same request ID before reporting uncertainty.
    publishError = err;
  }

  const deadline = Date.now() + RESULT_TIMEOUT_MS;
  let lastReadError = null;
  while (Date.now() < deadline) {
    try {
      const result = await getEntry({
        datastoreName: RESULT_DATASTORE,
        scope: RESULT_SCOPE,
        entryKey: id,
      });
      if (result && result.status === 'done' && typeof result.ok === 'boolean') {
        return {
          id,
          ok: result.ok,
          mode: typeof result.mode === 'string' ? result.mode : 'unknown',
          message: typeof result.message === 'string' ? result.message : '',
        };
      }
    } catch (err) {
      lastReadError = err;
      if (err instanceof OpenCloudError && ['auth', 'rate_limited'].includes(err.code)) {
        return {
          id,
          ok: false,
          pending: true,
          mode: 'unknown',
          message: `The game may have received this request, but the bot cannot check its result. Verify BotCommands DataStore permissions. Request ID: ${id}. Do not submit a new request until you check whether this one completed.`,
        };
      }
    }
    await sleep(RESULT_POLL_MS);
  }

  const reasonText = publishError
    ? 'Roblox did not confirm whether it accepted this request.'
    : 'No live game server reported a result in time.';
  const suffix = lastReadError instanceof OpenCloudError && lastReadError.code === 'auth'
    ? ' The API key also needs read access to the BotCommands DataStore.'
    : '';
  return {
    id,
    ok: false,
    pending: true,
    mode: 'unknown',
    message: `${reasonText}${suffix} Request ID: ${id}. Do not submit a new request until you check whether this one completed.`,
  };
}
