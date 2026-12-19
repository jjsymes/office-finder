import { AI_PROVIDERS, type Provider } from '../shared/providers.js';

const VAULT_VERSION = 1;
export const DEFAULT_PBKDF2_ITERATIONS = 600_000;
export const MIN_PBKDF2_ITERATIONS = 1_000;
export const MIN_PASSPHRASE_LENGTH = 8;

const SALT_BYTES = 16;
const IV_BYTES = 12;
const AES_KEY_BITS = 256;

export interface VaultSecrets {
  placesApiKey: string | null;
  providers: Partial<Record<Provider, string>>;
}

export interface EncryptedVaultRecord {
  version: typeof VAULT_VERSION;
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
}

export interface DerivedVaultKey {
  key: CryptoKey;
  salt: string;
  iterations: number;
}

export class VaultUnlockError extends Error {
  constructor(message = 'Incorrect passphrase or corrupted vault.') {
    super(message);
    this.name = 'VaultUnlockError';
  }
}

function emptyVaultSecrets(): VaultSecrets {
  return { placesApiKey: null, providers: {} };
}

export function normaliseVaultSecrets(raw: unknown): VaultSecrets {
  if (!isPlainObject(raw)) return emptyVaultSecrets();
  const placesApiKey = trimOrNull(raw.placesApiKey);
  const providers: Partial<Record<Provider, string>> = {};
  if (isPlainObject(raw.providers)) {
    for (const provider of Object.keys(AI_PROVIDERS) as Provider[]) {
      const value = trimOrNull(raw.providers[provider]);
      if (value) providers[provider] = value;
    }
  }
  return { placesApiKey, providers };
}

export function isEncryptedVaultRecord(value: unknown): value is EncryptedVaultRecord {
  if (!isPlainObject(value)) return false;
  return (
    value.version === VAULT_VERSION &&
    typeof value.iterations === 'number' &&
    Number.isInteger(value.iterations) &&
    value.iterations >= MIN_PBKDF2_ITERATIONS &&
    typeof value.salt === 'string' &&
    value.salt.length > 0 &&
    typeof value.iv === 'string' &&
    value.iv.length > 0 &&
    typeof value.ciphertext === 'string' &&
    value.ciphertext.length > 0
  );
}

async function deriveVaultKey(
  passphrase: string,
  saltBytes: Uint8Array,
  iterations = DEFAULT_PBKDF2_ITERATIONS,
): Promise<DerivedVaultKey> {
  if (!passphrase) throw new VaultUnlockError('Enter a passphrase.');
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: copyBytes(saltBytes), iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: AES_KEY_BITS },
    false,
    ['encrypt', 'decrypt'],
  );
  return { key, salt: bytesToBase64(saltBytes), iterations };
}

export async function encryptVaultWithKey(
  secrets: VaultSecrets,
  derived: DerivedVaultKey,
): Promise<EncryptedVaultRecord> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const encoded = new TextEncoder().encode(JSON.stringify(normaliseVaultSecrets(secrets)));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: copyBytes(iv) }, derived.key, encoded);
  return {
    version: VAULT_VERSION,
    iterations: derived.iterations,
    salt: derived.salt,
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encrypted)),
  };
}

export async function encryptVaultSecrets(
  secrets: VaultSecrets,
  passphrase: string,
  iterations = DEFAULT_PBKDF2_ITERATIONS,
): Promise<{ record: EncryptedVaultRecord; derived: DerivedVaultKey }> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const derived = await deriveVaultKey(passphrase, salt, iterations);
  const record = await encryptVaultWithKey(secrets, derived);
  return { record, derived };
}

export async function decryptVaultSecrets(
  record: EncryptedVaultRecord,
  passphrase: string,
): Promise<{ secrets: VaultSecrets; derived: DerivedVaultKey }> {
  if (!isEncryptedVaultRecord(record)) throw new VaultUnlockError();
  let salt: Uint8Array;
  let iv: Uint8Array;
  let ciphertext: Uint8Array;
  try {
    salt = base64ToBytes(record.salt);
    iv = base64ToBytes(record.iv);
    ciphertext = base64ToBytes(record.ciphertext);
  } catch {
    throw new VaultUnlockError();
  }
  const derived = await deriveVaultKey(passphrase, salt, record.iterations);
  try {
    const plainBuffer = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: copyBytes(iv) },
      derived.key,
      copyBytes(ciphertext),
    );
    const parsed: unknown = JSON.parse(new TextDecoder().decode(plainBuffer));
    return { secrets: normaliseVaultSecrets(parsed), derived };
  } catch {
    throw new VaultUnlockError();
  }
}

function copyBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(bytes.byteLength);
  const copy = new Uint8Array(buffer);
  copy.set(bytes);
  return copy;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(encoded: string): Uint8Array {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function trimOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
