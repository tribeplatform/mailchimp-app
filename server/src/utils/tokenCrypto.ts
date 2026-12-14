// The key and the rollback switch are read at call time, not import time, so they follow the
// environment the process runs with (and tests can change them).
import * as crypto from 'crypto';

/**
 * Encryption at rest for stored credentials, with AES-256-GCM. The format matches Salesforce 360,
 * Zoom and Jira: `iv:authTag:ciphertext`, each part base64url.
 *
 * The key comes from ENCRYPTION_KEY: a 64-character hex string, base64 for 32 bytes, or any other
 * string, which is stretched to 32 bytes with scrypt. The key must never change once values are
 * encrypted with it.
 *
 * Without ENCRYPTION_KEY nothing is encrypted and the app behaves as before, so this can ship
 * before the key is configured. Reads accept plain text and encrypted values alike, so values
 * stored before encryption keep working with no reconnect.
 */

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const KEY_LENGTH = 32;
const SCRYPT_SALT = 'mailchimp-app-secret-encryption';

let cachedKey: { raw: string; key: Buffer } | null = null;

function resolveKey(): Buffer | null {
  const raw = process.env.ENCRYPTION_KEY;
  if (!raw) return null;
  if (cachedKey?.raw === raw) return cachedKey.key;

  let key: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    key = Buffer.from(raw, 'hex');
  } else {
    const decoded = Buffer.from(raw, 'base64');
    key = decoded.length === KEY_LENGTH ? decoded : crypto.scryptSync(raw, SCRYPT_SALT, KEY_LENGTH);
  }
  cachedKey = { raw, key };
  return key;
}

/**
 * @tag RELEASE_COMPAT
 * TOKEN_ENCRYPTION_ROLLBACK=true turns stored credentials back into plain text at startup and
 * stops encrypting new ones, so the app can be rolled back to a version from before encryption.
 * Remove once encryption has been live in production for a release and no rollback past it is
 * planned.
 */
export function isTokenEncryptionRollback(): boolean {
  return process.env.TOKEN_ENCRYPTION_ROLLBACK === 'true';
}

/** New values are encrypted only when a key is set and no rollback is in progress. */
export function isTokenEncryptionEnabled(): boolean {
  return Boolean(resolveKey()) && !isTokenEncryptionRollback();
}

export function encryptSecret(plain: string): string {
  const key = resolveKey();
  if (!key) throw new Error('ENCRYPTION_KEY environment variable is not set');
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map(part => part.toString('base64url')).join(':');
}

export function decryptSecret(payload: string): string {
  const key = resolveKey();
  if (!key) throw new Error('ENCRYPTION_KEY environment variable is not set');
  const parts = payload.split(':');
  if (parts.length !== 3) throw new Error('Invalid encrypted payload format');
  const [iv, authTag, encrypted] = parts.map(part => Buffer.from(part, 'base64url'));
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

/** True only when the value decrypts under the current key. Plain text returns false. */
export function isEncryptedSecret(value: string): boolean {
  try {
    decryptSecret(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * True when the value has the exact shape this file writes (a 12-byte IV and a 16-byte tag),
 * whether or not the current key can open it.
 */
export function hasEncryptedShape(value: string): boolean {
  const parts = value.split(':');
  if (parts.length !== 3 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) return false;
  return Buffer.from(parts[0], 'base64url').length === IV_LENGTH && Buffer.from(parts[1], 'base64url').length === AUTH_TAG_LENGTH;
}

/**
 * Prepares a value for storage. Encrypts it when encryption is on, leaves a value that is already
 * encrypted as it is, and passes empty values through so partial updates still work.
 */
export function encryptTokenAtRest<T extends string | null | undefined>(value: T): T {
  if (!value || !isTokenEncryptionEnabled() || isEncryptedSecret(value)) return value;
  return encryptSecret(value) as T;
}

/** Reads a stored value. Plain text from before encryption is returned unchanged. */
export function decryptTokenAtRest<T extends string | null | undefined>(value: T): T {
  if (!value || !resolveKey()) return value;
  try {
    return decryptSecret(value) as T;
  } catch {
    return value;
  }
}

/**
 * The value a stored credential should have under the current settings: encrypted when
 * encryption is on, plain text during a rollback. Returns undefined when it is already right.
 * Throws for a value that looks encrypted but does not open with the current key (a changed
 * key), so it is reported instead of being encrypted a second time.
 */
export function migrateTokenValue(value: string | null | undefined): string | undefined {
  if (!value || !resolveKey()) return undefined;
  const encrypted = isEncryptedSecret(value);
  if (!encrypted && hasEncryptedShape(value)) {
    throw new Error('Stored value looks encrypted but does not decrypt with ENCRYPTION_KEY');
  }
  if (isTokenEncryptionRollback()) return encrypted ? decryptSecret(value) : undefined;
  return encrypted ? undefined : encryptSecret(value);
}

type StoredValue = string | null | undefined;

/**
 * Encrypts the named fields a write carries. Fields it leaves out stay untouched, so partial
 * updates keep working.
 */
export function encryptFields<T>(data: T, fields: readonly string[]): T {
  if (!data || typeof data !== 'object') return data;
  const out: any = { ...data };
  for (const field of fields) {
    const value = out[field];
    if (value === undefined) continue;
    out[field] = encryptTokenAtRest(value as StoredValue);
  }
  return out;
}

/** Decrypts the named fields of a stored record. Plain text values come back unchanged. */
export function decryptFields<T>(record: T, fields: readonly string[]): T {
  if (!record || typeof record !== 'object') return record;
  const out: any = { ...record };
  for (const field of fields) {
    if (typeof out[field] === 'string') out[field] = decryptTokenAtRest(out[field]);
  }
  return out;
}
