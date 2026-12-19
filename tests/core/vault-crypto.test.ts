import {
  decryptVaultSecrets,
  encryptVaultSecrets,
  encryptVaultWithKey,
  isEncryptedVaultRecord,
  MIN_PBKDF2_ITERATIONS,
  VaultUnlockError,
} from '../../src/core/vault-crypto';

const TEST_ITERATIONS = MIN_PBKDF2_ITERATIONS;

describe('vault-crypto (WebCrypto PBKDF2 + AES-256-GCM)', () => {
  it('encrypts and decrypts Places and AI provider keys with a fresh random salt and IV', async () => {
    const secrets = {
      placesApiKey: 'AIza-places-secret',
      providers: { openai: 'sk-openai-secret', gemini: 'AIza-gemini-secret' },
    };

    const first = await encryptVaultSecrets(secrets, 'correct horse battery staple', TEST_ITERATIONS);
    const second = await encryptVaultSecrets(secrets, 'correct horse battery staple', TEST_ITERATIONS);

    expect(isEncryptedVaultRecord(first.record)).toBe(true);
    expect(first.record.salt).not.toBe(second.record.salt);
    expect(first.record.iv).not.toBe(second.record.iv);
    expect(first.record.ciphertext).not.toBe(second.record.ciphertext);
    expect(JSON.stringify(first.record)).not.toContain('AIza-places-secret');
    expect(JSON.stringify(first.record)).not.toContain('sk-openai-secret');

    const decrypted = await decryptVaultSecrets(first.record, 'correct horse battery staple');
    expect(decrypted.secrets).toEqual(secrets);
  });

  it('re-encrypts updated secrets with an existing derived key and a new IV', async () => {
    const initial = await encryptVaultSecrets(
      { placesApiKey: 'first-key', providers: {} },
      'my-strong-passphrase',
      TEST_ITERATIONS,
    );
    const updatedRecord = await encryptVaultWithKey(
      { placesApiKey: 'second-key', providers: { anthropic: 'sk-ant-123' } },
      initial.derived,
    );

    expect(updatedRecord.salt).toBe(initial.record.salt);
    expect(updatedRecord.iv).not.toBe(initial.record.iv);
    const decrypted = await decryptVaultSecrets(updatedRecord, 'my-strong-passphrase');
    expect(decrypted.secrets).toEqual({ placesApiKey: 'second-key', providers: { anthropic: 'sk-ant-123' } });
  });

  it('rejects a wrong passphrase or tampered ciphertext with VaultUnlockError', async () => {
    const { record } = await encryptVaultSecrets(
      { placesApiKey: 'secret-value', providers: {} },
      'right-passphrase',
      TEST_ITERATIONS,
    );

    await expect(decryptVaultSecrets(record, 'wrong-passphrase')).rejects.toThrow(VaultUnlockError);

    const tampered = { ...record, ciphertext: 'AAAA' + record.ciphertext.slice(4) };
    await expect(decryptVaultSecrets(tampered, 'right-passphrase')).rejects.toThrow(VaultUnlockError);
  });

  it('validates encrypted vault record structure', () => {
    expect(isEncryptedVaultRecord(null)).toBe(false);
    expect(isEncryptedVaultRecord({ version: 2, iterations: 600_000, salt: 'a', iv: 'b', ciphertext: 'c' })).toBe(false);
    expect(isEncryptedVaultRecord({ version: 1, iterations: 10, salt: 'a', iv: 'b', ciphertext: 'c' })).toBe(false);
    expect(isEncryptedVaultRecord({ version: 1, iterations: 1_000, salt: 'a', iv: 'b', ciphertext: 'c' })).toBe(true);
  });
});
