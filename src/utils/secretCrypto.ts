import crypto from 'crypto';
import { env } from '../config/env';

/**
 * Authenticated (AEAD) encryption for secrets that must be stored in the
 * database but still recovered at runtime — currently the payout PIN.
 *
 * AES-256-GCM gives confidentiality *and* tamper detection: a swapped or
 * truncated ciphertext fails to decrypt instead of silently yielding garbage.
 * The key is derived from a dedicated secret when provided, falling back to the
 * app's JWT secret so an existing deployment keeps working without new config.
 */
const ALGORITHM = 'aes-256-gcm';

function getKey(): Buffer {
  const secret = env.payoutPinEncKey || env.jwtSecret;
  // sha256 collapses any secret length into the 32 bytes AES-256 needs.
  return crypto.createHash('sha256').update(secret).digest();
}

/** Encrypt a UTF-8 string into a self-describing `iv:tag:ciphertext` payload. */
export function encryptSecret(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, getKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

/** Decrypt a payload from {@link encryptSecret}. Returns null when invalid. */
export function decryptSecret(payload: unknown): string | null {
  if (typeof payload !== 'string') return null;
  try {
    const [ivHex, tagHex, dataHex] = payload.split(':');
    if (!ivHex || !tagHex || !dataHex) return null;
    const decipher = crypto.createDecipheriv(ALGORITHM, getKey(), Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}
