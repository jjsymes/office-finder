import {
  createSettingsStore,
  restrictStorageToTrustedContexts,
  VAULT_AUTO_LOCK_ALARM,
  VAULT_STORAGE_KEY,
  VAULT_UNLOCKED_KEY,
  VaultWriteKeyRequiredError,
} from '../../src/background/storage';
import { syncVaultAutoLockAlarm } from '../../src/background/vault-alarm';
import { MIN_PBKDF2_ITERATIONS, VaultUnlockError } from '../../src/core/vault-crypto';
import { AI_PROVIDERS, type Provider } from '../../src/shared/providers';
import { createFakeStorageArea } from '../helpers/fake-storage-area';

describe('restrictStorageToTrustedContexts', () => {
  it('sets storage access level to TRUSTED_CONTEXTS when setAccessLevel is present', async () => {
    const setAccessLevel = jest.fn(async () => {});

    await restrictStorageToTrustedContexts({ setAccessLevel });

    expect(setAccessLevel).toHaveBeenCalledTimes(1);
    expect(setAccessLevel).toHaveBeenCalledWith({ accessLevel: 'TRUSTED_CONTEXTS' });
  });

  it('resolves cleanly when setAccessLevel is absent', async () => {
    await expect(restrictStorageToTrustedContexts({})).resolves.toBeUndefined();
  });
});

describe('createSettingsStore', () => {
  it('saves and reads a trimmed Places API key', async () => {
    const settings = createSettingsStore(createFakeStorageArea());
    await settings.savePlacesApiKey('  abc123  ');
    expect(await settings.placesApiKey()).toBe('abc123');
  });

  it('removes the Places key when saving a blank value or null', async () => {
    const area = createFakeStorageArea({ 'settings:placesApiKey': 'abc123' });
    const settings = createSettingsStore(area);
    await settings.savePlacesApiKey('   ');

    expect(await settings.placesApiKey()).toBeNull();
    expect(area.items.size).toBe(0);
  });

  it.each<Provider>(['openai', 'anthropic', 'gemini'])('saves, trims, and removes the %s API key', async (provider) => {
    const area = createFakeStorageArea();
    const settings = createSettingsStore(area);

    await settings.saveProviderApiKey(provider, `  ${provider}-key-123  `);
    expect(await settings.providerApiKey(provider)).toBe(`${provider}-key-123`);
    expect(area.items.get(AI_PROVIDERS[provider].storageKey)).toBe(`${provider}-key-123`);

    await settings.saveProviderApiKey(provider, '   ');
    expect(await settings.providerApiKey(provider)).toBeNull();
    expect(area.items.size).toBe(0);

    await settings.saveProviderApiKey(provider, 'another-key');
    await settings.saveProviderApiKey(provider, null);
    expect(await settings.providerApiKey(provider)).toBeNull();
    expect(area.items.size).toBe(0);
  });

  it('stores, migrates, and clears multiple commute origins with per-origin default transport modes', async () => {
    const local = createFakeStorageArea({
      'settings:commuteOrigin': 'SW1A 1AA',
      'settings:commuteMode': 'bikeshare',
    });
    const settings = createSettingsStore(local);

    // Migrates legacy single origin & single mode cleanly onto the origin
    expect(await settings.commuteOrigins()).toEqual([
      { id: 'legacy-origin', label: 'Home', address: 'SW1A 1AA', placeId: null, modes: ['bikeshare'] },
    ]);

    await settings.saveCommuteOrigins([
      { id: 'home', label: 'Home', address: 'Clapham Junction, London', placeId: 'ChIJ-1', modes: ['bike', 'train'] },
      { id: 'gym', label: 'Gym', address: 'E1 6AN', placeId: null, modes: ['walk', 'bus'] },
    ]);

    expect(local.items.has('settings:commuteOrigin')).toBe(false);
    expect(local.items.has('settings:commuteMode')).toBe(false);
    expect(local.items.has('settings:commuteModes')).toBe(false);
    expect(await settings.commuteOrigins()).toEqual([
      { id: 'home', label: 'Home', address: 'Clapham Junction, London', placeId: 'ChIJ-1', modes: ['train', 'bike'] },
      { id: 'gym', label: 'Gym', address: 'E1 6AN', placeId: null, modes: ['bus', 'walk'] },
    ]);

    await settings.saveCommuteOrigins([]);
    expect(await settings.commuteOrigins()).toEqual([]);
  });

  it('encrypts existing keys on enable, removes plaintext from disk, unlocks into RAM session, and auto-locks on expiry', async () => {
    let clock = 1_000_000;
    const local = createFakeStorageArea({
      'settings:placesApiKey': 'AIza-places-1',
      'settings:openaiApiKey': 'sk-openai-1',
      'settings:anthropicApiKey': 'sk-ant-1',
      'settings:geminiApiKey': 'AIza-gemini-1',
    });
    const session = createFakeStorageArea();
    const settings = createSettingsStore(local, session, {
      now: () => clock,
      pbkdf2Iterations: MIN_PBKDF2_ITERATIONS,
    });

    expect(await settings.vaultStatus()).toBe('disabled');
    const derived = await settings.enableVault('strong-passphrase', 15);

    expect(await settings.vaultStatus()).toBe('unlocked');
    expect(local.items.has('settings:placesApiKey')).toBe(false);
    expect(local.items.has('settings:openaiApiKey')).toBe(false);
    expect(local.items.has('settings:anthropicApiKey')).toBe(false);
    expect(local.items.has('settings:geminiApiKey')).toBe(false);
    expect(local.items.has(VAULT_STORAGE_KEY)).toBe(true);
    const diskJson = JSON.stringify(Object.fromEntries(local.items));
    expect(diskJson).not.toContain('AIza-places-1');
    expect(diskJson).not.toContain('sk-openai-1');
    expect(diskJson).not.toContain('sk-ant-1');
    expect(diskJson).not.toContain('AIza-gemini-1');
    expect(await settings.placesApiKey()).toBe('AIza-places-1');
    expect(await settings.providerApiKey('openai')).toBe('sk-openai-1');
    expect(await settings.providerApiKey('anthropic')).toBe('sk-ant-1');
    expect(await settings.providerApiKey('gemini')).toBe('AIza-gemini-1');

    // Requires derived key to mutate encrypted vault
    await expect(settings.saveProviderApiKey('gemini', 'AIza-gem-2')).rejects.toThrow(VaultWriteKeyRequiredError);
    await settings.saveProviderApiKey('gemini', 'AIza-gem-2', derived);
    expect(await settings.providerApiKey('gemini')).toBe('AIza-gem-2');
    expect(JSON.stringify(Object.fromEntries(local.items))).not.toContain('AIza-gem-2');

    // Manual lock clears session RAM for all four keys and refuses stale-key writes without overwriting existing secrets
    await settings.lockVault();
    expect(await settings.vaultStatus()).toBe('locked');
    expect(await settings.isVaultLocked()).toBe(true);
    expect(await settings.placesApiKey()).toBeNull();
    expect(await settings.providerApiKey('openai')).toBeNull();
    expect(await settings.providerApiKey('anthropic')).toBeNull();
    expect(await settings.providerApiKey('gemini')).toBeNull();
    expect(session.items.has(VAULT_UNLOCKED_KEY)).toBe(false);
    await expect(settings.saveProviderApiKey('openai', 'sk-stale', derived)).rejects.toThrow(VaultWriteKeyRequiredError);

    // Wrong passphrase stays locked
    await expect(settings.unlockVault('wrong-passphrase')).rejects.toThrow(VaultUnlockError);
    expect(await settings.vaultStatus()).toBe('locked');

    // Right passphrase unlocks again and preserves all four keys
    await settings.unlockVault('strong-passphrase');
    expect(await settings.vaultStatus()).toBe('unlocked');
    expect(await settings.placesApiKey()).toBe('AIza-places-1');
    expect(await settings.providerApiKey('openai')).toBe('sk-openai-1');
    expect(await settings.providerApiKey('anthropic')).toBe('sk-ant-1');
    expect(await settings.providerApiKey('gemini')).toBe('AIza-gem-2');

    // Advance clock past 15-minute auto-lock window
    clock += 15 * 60_000 + 1;
    expect(await settings.vaultStatus()).toBe('locked');
    expect(await settings.placesApiKey()).toBeNull();
    expect(await settings.providerApiKey('anthropic')).toBeNull();
    expect(session.items.has(VAULT_UNLOCKED_KEY)).toBe(false);

    // Disable vault restores all four plaintext keys and removes vault blob
    await settings.disableVault('strong-passphrase');
    expect(await settings.vaultStatus()).toBe('disabled');
    expect(local.items.has(VAULT_STORAGE_KEY)).toBe(false);
    expect(await settings.placesApiKey()).toBe('AIza-places-1');
    expect(await settings.providerApiKey('openai')).toBe('sk-openai-1');
    expect(await settings.providerApiKey('anthropic')).toBe('sk-ant-1');
    expect(await settings.providerApiKey('gemini')).toBe('AIza-gem-2');
  });

  it('refuses to overwrite an already-locked vault on enableVault and clears everything on resetVault', async () => {
    const local = createFakeStorageArea({ 'settings:placesApiKey': 'secret-key' });
    const session = createFakeStorageArea();
    const settings = createSettingsStore(local, session, { pbkdf2Iterations: MIN_PBKDF2_ITERATIONS });

    await settings.enableVault('first-passphrase', 0);
    await settings.lockVault();
    await expect(settings.enableVault('second-passphrase', 0)).rejects.toThrow(VaultUnlockError);

    await settings.resetVault();
    expect(await settings.vaultStatus()).toBe('disabled');
    expect(await settings.placesApiKey()).toBeNull();
    expect(local.items.has(VAULT_STORAGE_KEY)).toBe(false);
  });
});

describe('syncVaultAutoLockAlarm', () => {
  it('creates an alarm for future expiry, wipes expired session immediately, and clears alarm when unlocked without expiry', async () => {
    const alarms = { create: jest.fn(), clear: jest.fn() };
    const session = createFakeStorageArea({ [VAULT_UNLOCKED_KEY]: { secrets: {}, unlockedAt: 100, expiresAt: 500 } });

    await syncVaultAutoLockAlarm(alarms, session, { expiresAt: 500 }, () => 200);
    expect(alarms.create).toHaveBeenCalledWith(VAULT_AUTO_LOCK_ALARM, { when: 500 });

    await syncVaultAutoLockAlarm(alarms, session, { expiresAt: 500 }, () => 600);
    expect(session.items.has(VAULT_UNLOCKED_KEY)).toBe(false);
    expect(alarms.clear).toHaveBeenCalledWith(VAULT_AUTO_LOCK_ALARM);

    await syncVaultAutoLockAlarm(alarms, session, { expiresAt: null }, () => 200);
    expect(alarms.clear).toHaveBeenCalledTimes(2);
  });
});
