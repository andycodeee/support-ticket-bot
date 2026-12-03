import { getEntry } from './openCloud.js';

const DATASTORE = 'ModerationData';

/** Checks a ban_<UserId>-keyed ModerationData entry. An existing entry is an active ban. */
export async function fetchBan(userId) {
  const value = await getEntry({
    datastoreName: DATASTORE,
    scope: 'global',
    entryKey: `ban_${userId}`,
  });
  if (value === null) return { found: false, banned: false };

  if (typeof value === 'object' && value !== null) {
    for (const key of ['banned', 'isBanned', 'Banned', 'IsBanned']) {
      if (typeof value[key] === 'boolean') {
        return { found: true, banned: value[key], record: value };
      }
    }
  }
  if (typeof value === 'boolean') return { found: true, banned: value, record: value };
  return { found: true, banned: true, record: value };
}
