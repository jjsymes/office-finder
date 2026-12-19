import { isRecord } from '../sources/json.js';
import { VAULT_AUTO_LOCK_ALARM, VAULT_UNLOCKED_KEY, type StorageAreaLike } from './storage.js';

export interface AlarmsLike {
  create(name: string, alarmInfo: { when: number }): Promise<void> | void;
  clear(name: string): Promise<boolean> | void;
}

function extractVaultExpiry(raw: unknown): number | null {
  if (!isRecord(raw)) return null;
  return typeof raw.expiresAt === 'number' && Number.isFinite(raw.expiresAt) ? raw.expiresAt : null;
}

export async function syncVaultAutoLockAlarm(
  alarms: AlarmsLike,
  sessionArea: StorageAreaLike,
  rawUnlocked: unknown,
  now: () => number = () => Date.now(),
): Promise<void> {
  const expiresAt = extractVaultExpiry(rawUnlocked);
  if (expiresAt === null) {
    await alarms.clear(VAULT_AUTO_LOCK_ALARM);
    return;
  }
  if (expiresAt <= now()) {
    await sessionArea.remove(VAULT_UNLOCKED_KEY);
    await alarms.clear(VAULT_AUTO_LOCK_ALARM);
    return;
  }
  await alarms.create(VAULT_AUTO_LOCK_ALARM, { when: expiresAt });
}
