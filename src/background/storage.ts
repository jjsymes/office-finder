import {
  DEFAULT_ORIGIN_LABEL,
  normaliseCommuteModes,
  normaliseCommuteOrigins,
  type CommuteOrigin,
} from '../core/commute.js';
import {
  DEFAULT_PBKDF2_ITERATIONS,
  decryptVaultSecrets,
  encryptVaultSecrets,
  encryptVaultWithKey,
  isEncryptedVaultRecord,
  MIN_PASSPHRASE_LENGTH,
  normaliseVaultSecrets,
  VaultUnlockError,
  type DerivedVaultKey,
  type VaultSecrets,
} from '../core/vault-crypto.js';
import { AI_PROVIDERS, type Provider } from '../shared/providers.js';
import { isRecord } from '../sources/json.js';

/** The subset of chrome.storage.StorageArea this extension uses. */
export interface StorageAreaLike {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

export interface StorageAccessControlLike {
  setAccessLevel?(options: { accessLevel: 'TRUSTED_CONTEXTS' | 'TRUSTED_AND_UNTRUSTED_CONTEXTS' }): Promise<void>;
}

export async function restrictStorageToTrustedContexts(area: StorageAccessControlLike): Promise<void> {
  if (typeof area.setAccessLevel !== 'function') return;
  await area.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
}

export type VaultStatus = 'disabled' | 'locked' | 'unlocked';

interface UnlockedVaultSession {
  secrets: VaultSecrets;
  unlockedAt: number;
  expiresAt: number | null;
}

export const VAULT_STORAGE_KEY = 'settings:vault';
export const VAULT_UNLOCKED_KEY = 'vault:unlocked';
export const VAULT_AUTO_LOCK_ALARM = 'vault:autoLock';
export const VAULT_AUTO_LOCK_OPTIONS = [0, 15, 30, 60, 240] as const;

const VAULT_AUTO_LOCK_MINUTES_KEY = 'settings:vaultAutoLockMinutes';

const PLACES_API_KEY = 'settings:placesApiKey';
const LEGACY_COMMUTE_ORIGIN_KEY = 'settings:commuteOrigin';
const COMMUTE_ORIGINS_KEY = 'settings:commuteOrigins';
const LEGACY_COMMUTE_MODE_KEY = 'settings:commuteMode';
const COMMUTE_MODES_KEY = 'settings:commuteModes';
const DEFAULT_AUTO_LOCK_MINUTES = 60;
const MS_PER_MINUTE = 60_000;

export class VaultWriteKeyRequiredError extends Error {
  constructor() {
    super('Enter your vault passphrase to save changes to encrypted API keys.');
    this.name = 'VaultWriteKeyRequiredError';
  }
}

export interface SettingsStoreOptions {
  now?: () => number;
  pbkdf2Iterations?: number;
}

export interface SettingsStore {
  placesApiKey(): Promise<string | null>;
  savePlacesApiKey(key: string | null, derived?: DerivedVaultKey): Promise<void>;
  providerApiKey(provider: Provider): Promise<string | null>;
  saveProviderApiKey(provider: Provider, key: string | null, derived?: DerivedVaultKey): Promise<void>;
  commuteOrigins(): Promise<CommuteOrigin[]>;
  saveCommuteOrigins(origins: readonly CommuteOrigin[]): Promise<void>;
  vaultStatus(): Promise<VaultStatus>;
  isVaultLocked(): Promise<boolean>;
  vaultAutoLockMinutes(): Promise<number>;
  saveVaultAutoLockMinutes(minutes: number): Promise<void>;
  enableVault(passphrase: string, autoLockMinutes?: number): Promise<DerivedVaultKey>;
  unlockVault(passphrase: string): Promise<DerivedVaultKey>;
  lockVault(): Promise<void>;
  disableVault(passphrase: string): Promise<void>;
  resetVault(): Promise<void>;
}

const PROVIDER_KEYS = Object.keys(AI_PROVIDERS) as Provider[];

export function createSettingsStore(
  localArea: StorageAreaLike,
  sessionArea?: StorageAreaLike,
  options: SettingsStoreOptions = {},
): SettingsStore {
  const now = options.now ?? (() => Date.now());
  const pbkdf2Iterations = options.pbkdf2Iterations ?? DEFAULT_PBKDF2_ITERATIONS;

  async function readPlainString(storageKey: string): Promise<string | null> {
    const value = (await localArea.get(storageKey))[storageKey];
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
  }

  async function writePlainString(storageKey: string, value: string | null): Promise<void> {
    const trimmed = value?.trim();
    if (trimmed) await localArea.set({ [storageKey]: trimmed });
    else await localArea.remove(storageKey);
  }

  async function readEncryptedVault() {
    const raw = (await localArea.get(VAULT_STORAGE_KEY))[VAULT_STORAGE_KEY];
    return isEncryptedVaultRecord(raw) ? raw : null;
  }

  async function readUnlockedSession(): Promise<UnlockedVaultSession | null> {
    if (!sessionArea) return null;
    const raw = (await sessionArea.get(VAULT_UNLOCKED_KEY))[VAULT_UNLOCKED_KEY];
    if (!isRecord(raw) || typeof raw.unlockedAt !== 'number') return null;
    const expiresAt = typeof raw.expiresAt === 'number' ? raw.expiresAt : null;
    if (expiresAt !== null && now() >= expiresAt) {
      await sessionArea.remove(VAULT_UNLOCKED_KEY);
      return null;
    }
    return {
      secrets: normaliseVaultSecrets(raw.secrets),
      unlockedAt: raw.unlockedAt,
      expiresAt,
    };
  }

  async function readAutoLockMinutes(): Promise<number> {
    const raw = (await localArea.get(VAULT_AUTO_LOCK_MINUTES_KEY))[VAULT_AUTO_LOCK_MINUTES_KEY];
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return Math.floor(raw);
    return DEFAULT_AUTO_LOCK_MINUTES;
  }

  async function writeUnlockedSession(secrets: VaultSecrets, minutes: number): Promise<void> {
    if (!sessionArea) return;
    const unlockedAt = now();
    const expiresAt = minutes > 0 ? unlockedAt + minutes * MS_PER_MINUTE : null;
    const session: UnlockedVaultSession = {
      secrets: normaliseVaultSecrets(secrets),
      unlockedAt,
      expiresAt,
    };
    await sessionArea.set({ [VAULT_UNLOCKED_KEY]: session });
  }

  async function readAllPlainSecrets(): Promise<VaultSecrets> {
    const placesApiKey = await readPlainString(PLACES_API_KEY);
    const providers: Partial<Record<Provider, string>> = {};
    for (const provider of PROVIDER_KEYS) {
      const key = await readPlainString(AI_PROVIDERS[provider].storageKey);
      if (key) providers[provider] = key;
    }
    return { placesApiKey, providers };
  }

  async function removeAllPlainSecretKeys(): Promise<void> {
    const keys = [PLACES_API_KEY, ...PROVIDER_KEYS.map((provider) => AI_PROVIDERS[provider].storageKey)];
    await localArea.remove(keys);
  }

  async function updateEncryptedSecret(
    mutate: (secrets: VaultSecrets) => VaultSecrets,
    derived?: DerivedVaultKey,
  ): Promise<void> {
    if (!derived) throw new VaultWriteKeyRequiredError();
    const unlocked = await readUnlockedSession();
    if (!unlocked) throw new VaultWriteKeyRequiredError();
    const updated = normaliseVaultSecrets(mutate(unlocked.secrets));
    const record = await encryptVaultWithKey(updated, derived);
    await localArea.set({ [VAULT_STORAGE_KEY]: record });
    const minutes = await readAutoLockMinutes();
    await writeUnlockedSession(updated, minutes);
  }

  async function vaultStatus(): Promise<VaultStatus> {
    const record = await readEncryptedVault();
    if (!record) return 'disabled';
    const unlocked = await readUnlockedSession();
    return unlocked ? 'unlocked' : 'locked';
  }

  return {
    async placesApiKey() {
      const record = await readEncryptedVault();
      if (!record) return readPlainString(PLACES_API_KEY);
      const unlocked = await readUnlockedSession();
      return unlocked?.secrets.placesApiKey ?? null;
    },

    async savePlacesApiKey(key, derived) {
      const record = await readEncryptedVault();
      if (!record) {
        await writePlainString(PLACES_API_KEY, key);
        return;
      }
      const trimmed = key?.trim() || null;
      await updateEncryptedSecret(
        (current) => ({ placesApiKey: trimmed, providers: { ...current.providers } }),
        derived,
      );
    },

    async providerApiKey(provider) {
      const record = await readEncryptedVault();
      if (!record) return readPlainString(AI_PROVIDERS[provider].storageKey);
      const unlocked = await readUnlockedSession();
      return unlocked?.secrets.providers[provider] ?? null;
    },

    async saveProviderApiKey(provider, key, derived) {
      const record = await readEncryptedVault();
      if (!record) {
        await writePlainString(AI_PROVIDERS[provider].storageKey, key);
        return;
      }
      const trimmed = key?.trim() || null;
      await updateEncryptedSecret((current) => {
        const nextProviders = { ...current.providers };
        if (trimmed) nextProviders[provider] = trimmed;
        else delete nextProviders[provider];
        return { placesApiKey: current.placesApiKey, providers: nextProviders };
      }, derived);
    },

    async commuteOrigins() {
      const stored = await localArea.get([
        COMMUTE_ORIGINS_KEY,
        LEGACY_COMMUTE_ORIGIN_KEY,
        COMMUTE_MODES_KEY,
        LEGACY_COMMUTE_MODE_KEY,
      ]);
      const fallbackModes =
        Array.isArray(stored[COMMUTE_MODES_KEY]) && stored[COMMUTE_MODES_KEY].length > 0
          ? normaliseCommuteModes(stored[COMMUTE_MODES_KEY])
          : normaliseCommuteModes(stored[LEGACY_COMMUTE_MODE_KEY]);
      const parsed = normaliseCommuteOrigins(stored[COMMUTE_ORIGINS_KEY], fallbackModes);
      if (parsed.length > 0) return parsed;
      const legacy = stored[LEGACY_COMMUTE_ORIGIN_KEY];
      if (typeof legacy === 'string' && legacy.trim() !== '') {
        return [{ id: 'legacy-origin', label: DEFAULT_ORIGIN_LABEL, address: legacy.trim(), placeId: null, modes: fallbackModes }];
      }
      return [];
    },

    async saveCommuteOrigins(origins) {
      const cleaned = normaliseCommuteOrigins(origins);
      if (cleaned.length > 0) {
        await localArea.set({ [COMMUTE_ORIGINS_KEY]: cleaned });
        await localArea.remove([LEGACY_COMMUTE_ORIGIN_KEY, COMMUTE_MODES_KEY, LEGACY_COMMUTE_MODE_KEY]);
      } else {
        await localArea.remove([COMMUTE_ORIGINS_KEY, LEGACY_COMMUTE_ORIGIN_KEY]);
      }
    },

    vaultStatus,
    isVaultLocked: async () => (await vaultStatus()) === 'locked',
    vaultAutoLockMinutes: readAutoLockMinutes,

    async saveVaultAutoLockMinutes(minutes) {
      const safeMinutes = Math.max(0, Math.floor(minutes));
      await localArea.set({ [VAULT_AUTO_LOCK_MINUTES_KEY]: safeMinutes });
      const unlocked = await readUnlockedSession();
      if (unlocked) await writeUnlockedSession(unlocked.secrets, safeMinutes);
    },

    async enableVault(passphrase, autoLockMinutes) {
      if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
        throw new VaultUnlockError(`Use a passphrase of at least ${MIN_PASSPHRASE_LENGTH} characters.`);
      }
      const existingRecord = await readEncryptedVault();
      let secrets: VaultSecrets;
      if (existingRecord) {
        const unlocked = await readUnlockedSession();
        if (!unlocked) throw new VaultUnlockError('Unlock the existing vault before changing its passphrase.');
        secrets = unlocked.secrets;
      } else {
        secrets = await readAllPlainSecrets();
      }
      const minutes =
        autoLockMinutes !== undefined ? Math.max(0, Math.floor(autoLockMinutes)) : await readAutoLockMinutes();
      const { record, derived } = await encryptVaultSecrets(secrets, passphrase, pbkdf2Iterations);
      await localArea.set({
        [VAULT_STORAGE_KEY]: record,
        [VAULT_AUTO_LOCK_MINUTES_KEY]: minutes,
      });
      await removeAllPlainSecretKeys();
      await writeUnlockedSession(secrets, minutes);
      return derived;
    },

    async unlockVault(passphrase) {
      const record = await readEncryptedVault();
      if (!record) throw new VaultUnlockError('Passphrase vault is not enabled.');
      const { secrets, derived } = await decryptVaultSecrets(record, passphrase);
      const minutes = await readAutoLockMinutes();
      await writeUnlockedSession(secrets, minutes);
      return derived;
    },

    async lockVault() {
      if (sessionArea) await sessionArea.remove(VAULT_UNLOCKED_KEY);
    },

    async disableVault(passphrase) {
      const record = await readEncryptedVault();
      if (!record) return;
      const { secrets } = await decryptVaultSecrets(record, passphrase);
      const plainItems: Record<string, string> = {};
      if (secrets.placesApiKey) plainItems[PLACES_API_KEY] = secrets.placesApiKey;
      for (const provider of PROVIDER_KEYS) {
        const value = secrets.providers[provider];
        if (value) plainItems[AI_PROVIDERS[provider].storageKey] = value;
      }
      if (Object.keys(plainItems).length > 0) await localArea.set(plainItems);
      await localArea.remove(VAULT_STORAGE_KEY);
      if (sessionArea) await sessionArea.remove(VAULT_UNLOCKED_KEY);
    },

    async resetVault() {
      await localArea.remove(VAULT_STORAGE_KEY);
      await removeAllPlainSecretKeys();
      if (sessionArea) await sessionArea.remove(VAULT_UNLOCKED_KEY);
    },
  };
}
