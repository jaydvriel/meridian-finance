import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface VaultOptions {
  keyFilePath?: string;
  ephemeral?: boolean;
}

export interface SessionTokenPayload {
  ttlSeconds?: number;
  scope?: string;
  userId?: string;
}

export interface SessionVerifyResult {
  valid: boolean;
  exp?: number;
  scope?: string;
  userId?: string;
}

const VAULT_VERSION = 'v1';
const VAULT_AAD = Buffer.from('meridian-vault-v1', 'utf8');
const SESSION_PREFIX = 'm1';
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

let ephemeralKey: Buffer | null = null;

function parseVaultKey(raw: string): Buffer {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const b64 = Buffer.from(trimmed, 'base64');
  if (b64.length === 32 && b64.toString('base64').replace(/=+$/, '') === trimmed.replace(/=+$/, '')) {
    return b64;
  }
  return crypto.scryptSync(trimmed, 'meridian-vault-key-v1', 32);
}

function defaultKeyFilePath(): string {
  if (process.env.MERIDIAN_KEY_PATH && process.env.MERIDIAN_KEY_PATH.trim() !== '') {
    return path.resolve(process.env.MERIDIAN_KEY_PATH);
  }
  return path.resolve(process.cwd(), 'data/.meridian-key');
}

function shouldUseEphemeralKey(options?: VaultOptions): boolean {
  if (options?.ephemeral) {
    return true;
  }
  if (options?.keyFilePath === ':memory:') {
    return true;
  }
  if (process.env.MERIDIAN_DB_PATH === ':memory:' && !options?.keyFilePath) {
    return true;
  }
  return false;
}

export function getVaultKey(options?: VaultOptions): Buffer {
  const envKey = process.env.MERIDIAN_VAULT_KEY;
  if (envKey && envKey.trim() !== '') {
    return parseVaultKey(envKey);
  }

  if (shouldUseEphemeralKey(options)) {
    if (!ephemeralKey) {
      ephemeralKey = crypto.randomBytes(32);
    }
    return ephemeralKey;
  }

  const keyPath = path.resolve(options?.keyFilePath ?? defaultKeyFilePath());
  if (fs.existsSync(keyPath)) {
    const content = fs.readFileSync(keyPath, 'utf8').trim();
    if (content.length > 0) {
      return parseVaultKey(content);
    }
  }

  fs.mkdirSync(path.dirname(keyPath), { recursive: true });
  const generated = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, `${generated.toString('hex')}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(keyPath, 0o600);
  return generated;
}

export function isVaultKeyPresent(options?: VaultOptions): boolean {
  if (process.env.MERIDIAN_VAULT_KEY && process.env.MERIDIAN_VAULT_KEY.trim() !== '') {
    return true;
  }
  if (shouldUseEphemeralKey(options)) {
    return true;
  }
  const keyPath = path.resolve(options?.keyFilePath ?? defaultKeyFilePath());
  return fs.existsSync(keyPath);
}

export function encryptSecret(
  value: string | Record<string, unknown> | unknown[],
  options?: VaultOptions,
): string {
  const key = getVaultKey(options);
  const iv = crypto.randomBytes(12);
  const envelope =
    typeof value === 'string'
      ? JSON.stringify({ t: 's', v: value })
      : JSON.stringify({ t: 'j', v: value });

  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(VAULT_AAD);
  const encrypted = Buffer.concat([cipher.update(envelope, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [
    VAULT_VERSION,
    iv.toString('base64'),
    tag.toString('base64'),
    encrypted.toString('base64'),
  ].join(':');
}

export function decryptSecret<T = string>(ciphertext: string, options?: VaultOptions): T {
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== VAULT_VERSION) {
    throw new Error('Invalid encrypted vault payload format');
  }

  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const data = Buffer.from(parts[3], 'base64');

  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error('Invalid encrypted vault payload metadata');
  }

  const key = getVaultKey(options);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(VAULT_AAD);
  decipher.setAuthTag(tag);

  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  const parsed = JSON.parse(decrypted) as { t: 's' | 'j'; v: unknown };
  return parsed.v as T;
}

export function hashPin(pin: string): string {
  if (!pin || pin.trim().length < 4) {
    throw new Error('PIN must be at least 4 characters');
  }
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(pin, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export function verifyPin(pin: string, storedHash: string): boolean {
  try {
    const parts = storedHash.split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') {
      return false;
    }
    const n = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    const salt = Buffer.from(parts[4], 'hex');
    const expected = Buffer.from(parts[5], 'hex');
    if (!Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p) || salt.length === 0 || expected.length === 0) {
      return false;
    }

    const actual = crypto.scryptSync(pin, salt, expected.length, { N: n, r, p });
    if (actual.length !== expected.length) {
      return false;
    }
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function getSessionSigningKey(options?: VaultOptions): Buffer {
  return crypto
    .createHmac('sha256', getVaultKey(options))
    .update('meridian-session-signing-key-v1')
    .digest();
}

export function createSessionToken(
  payloadOrTtl?: SessionTokenPayload | number,
  options?: VaultOptions,
): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const ttlSeconds =
    typeof payloadOrTtl === 'number'
      ? payloadOrTtl
      : (payloadOrTtl?.ttlSeconds ?? 12 * 60 * 60);
  const scope = typeof payloadOrTtl === 'object' ? (payloadOrTtl.scope ?? 'pin-unlock') : 'pin-unlock';
  const userId =
    typeof payloadOrTtl === 'object' && typeof payloadOrTtl.userId === 'string' && payloadOrTtl.userId.length > 0
      ? payloadOrTtl.userId
      : undefined;

  const body: Record<string, unknown> = {
    iat: nowSec,
    exp: nowSec + Math.max(1, ttlSeconds),
    scope,
    nonce: crypto.randomBytes(8).toString('hex'),
  };
  if (userId) {
    body.uid = userId;
  }

  const encoded = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
  const signingInput = `${SESSION_PREFIX}.${encoded}`;
  const sig = crypto
    .createHmac('sha256', getSessionSigningKey(options))
    .update(signingInput)
    .digest('base64url');

  return `${signingInput}.${sig}`;
}

export function verifySessionToken(token: string, options?: VaultOptions): SessionVerifyResult {
  try {
    if (!token || typeof token !== 'string') {
      return { valid: false };
    }
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== SESSION_PREFIX) {
      return { valid: false };
    }
    const signingInput = `${parts[0]}.${parts[1]}`;
    const actualSig = Buffer.from(parts[2], 'base64url');
    const expectedSig = crypto
      .createHmac('sha256', getSessionSigningKey(options))
      .update(signingInput)
      .digest();

    if (actualSig.length !== expectedSig.length || !crypto.timingSafeEqual(actualSig, expectedSig)) {
      return { valid: false };
    }

    const body = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      exp?: unknown;
      scope?: unknown;
      uid?: unknown;
    };
    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof body.exp !== 'number' || body.exp <= nowSec) {
      return { valid: false };
    }

    return {
      valid: true,
      exp: body.exp,
      scope: typeof body.scope === 'string' ? body.scope : undefined,
      userId: typeof body.uid === 'string' && body.uid.length > 0 ? body.uid : undefined,
    };
  } catch {
    return { valid: false };
  }
}
