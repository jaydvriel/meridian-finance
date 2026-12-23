import type { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/src/app.js';
import { openDatabase } from '../server/src/db/connection.js';
import { hashPin } from '../server/src/security/vault.js';
import type {
  LogoutResponse,
  PinActionResponse,
  SystemStatusResponse,
} from '../shared/src/types/api.js';

const AUTH_ENV_KEYS = [
  'MERIDIAN_AUTH_MODE',
  'MERIDIAN_PASSWORD',
  'MERIDIAN_PASSWORD_HASH',
  'MERIDIAN_ALLOWED_ORIGINS',
  'MERIDIAN_TRUST_PROXY',
] as const;

describe('Cloud Auth, Bootstrap, Rate Limiting, and Security Headers', () => {
  let db: DatabaseSync;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of AUTH_ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    db = openDatabase(':memory:');
  });

  afterEach(() => {
    for (const key of AUTH_ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
    try {
      db.close();
    } catch {
      // Ignore already closed DB
    }
  });

  describe('Local mode defaults', () => {
    it('exposes local mode status metadata and allows disabling lock', async () => {
      const app = createApp(db);
      const res = await request(app).get('/api/system/status').expect(200);
      const status = res.body as SystemStatusResponse;

      expect(status.authMode).toBe('local');
      expect(status.authBootstrapRequired).toBe(false);
      expect(status.passwordManagedByEnv).toBe(false);
      expect(status.canDisableLock).toBe(true);
      expect(status.pinEnabled).toBe(false);
      expect(status.pinLocked).toBe(false);
    });
  });

  describe('Cloud bootstrap flow (MERIDIAN_AUTH_MODE=cloud, no initial password)', () => {
    it('blocks protected APIs until a >=10 char password is set, prevents overwrite when locked, and blocks disable', async () => {
      process.env.MERIDIAN_AUTH_MODE = 'cloud';
      const app = createApp(db);

      // Status indicates bootstrap required and locked
      const initStatus = (await request(app).get('/api/system/status').expect(200))
        .body as SystemStatusResponse;
      expect(initStatus.authMode).toBe('cloud');
      expect(initStatus.authBootstrapRequired).toBe(true);
      expect(initStatus.passwordManagedByEnv).toBe(false);
      expect(initStatus.canDisableLock).toBe(false);
      expect(initStatus.pinEnabled).toBe(false);
      expect(initStatus.pinLocked).toBe(true);

      // Health remains accessible, protected endpoints return 401 PIN_LOCKED
      await request(app).get('/api/health').expect(200);
      const dashLocked = await request(app).get('/api/dashboard').expect(401);
      expect(dashLocked.body.error).toBe('PIN_LOCKED');

      // Unlock before bootstrap fails cleanly
      const preUnlock = await request(app)
        .post('/api/system/pin/unlock')
        .send({ pin: 'anything-long' })
        .expect(400);
      expect(preUnlock.body.error).toBe('AUTH_BOOTSTRAP_REQUIRED');

      // Rejects passwords shorter than 10 chars in cloud mode
      const weakRes = await request(app)
        .post('/api/system/pin/set')
        .send({ pin: 'short123' })
        .expect(400);
      expect(weakRes.body.error).toBe('WEAK_PASSWORD');

      // Accepts >= 10 char password, sets session cookie, and unlocks immediately
      const strongPass = 'Meridian-Maple-2026!';
      const setRes = await request(app)
        .post('/api/system/pin/set')
        .send({ pin: strongPass })
        .expect(200);
      const setBody = setRes.body as PinActionResponse;
      expect(setBody.ok).toBe(true);
      expect(setBody.status.authMode).toBe('cloud');
      expect(setBody.status.authBootstrapRequired).toBe(false);
      expect(setBody.status.pinEnabled).toBe(true);
      expect(setBody.status.pinLocked).toBe(false);
      expect(setBody.status.canDisableLock).toBe(false);

      const cookies = setRes.headers['set-cookie'];
      expect(Array.isArray(cookies)).toBe(true);
      const sessionCookie = (cookies as string[])[0];
      expect(sessionCookie).toContain('meridian_session=');
      expect(sessionCookie).toContain('HttpOnly');

      // Authenticated access works
      await request(app).get('/api/dashboard').set('Cookie', sessionCookie).expect(200);

      // Unauthenticated request to /pin/set is now blocked with 401 PIN_LOCKED
      const unauthOverwrite = await request(app)
        .post('/api/system/pin/set')
        .send({ pin: 'Another-Strong-Pass!' })
        .expect(401);
      expect(unauthOverwrite.body.error).toBe('PIN_LOCKED');

      // Disabling lock is rejected in cloud mode
      const disableRes = await request(app)
        .post('/api/system/pin/disable')
        .set('Cookie', sessionCookie)
        .send({ pin: strongPass })
        .expect(400);
      expect(disableRes.body.error).toBe('CLOUD_AUTH_REQUIRED');
    });
  });

  describe('Cloud env-managed password (MERIDIAN_PASSWORD & MERIDIAN_PASSWORD_HASH)', () => {
    it('enforces MERIDIAN_PASSWORD, blocks /pin/set & /pin/disable, and supports logout', async () => {
      const envPassword = 'Northern-Lights-Vault-99';
      process.env.MERIDIAN_PASSWORD = envPassword;
      const app = createApp(db);

      const statusRes = (await request(app).get('/api/system/status').expect(200))
        .body as SystemStatusResponse;
      expect(statusRes.authMode).toBe('cloud');
      expect(statusRes.authBootstrapRequired).toBe(false);
      expect(statusRes.passwordManagedByEnv).toBe(true);
      expect(statusRes.canDisableLock).toBe(false);
      expect(statusRes.pinEnabled).toBe(true);
      expect(statusRes.pinLocked).toBe(true);

      // Protected API locked
      await request(app).get('/api/dashboard').expect(401);

      // Wrong password rejected
      await request(app)
        .post('/api/system/pin/unlock')
        .send({ pin: 'wrong-password' })
        .expect(401);

      // Right password unlocks
      const unlockRes = await request(app)
        .post('/api/system/pin/unlock')
        .send({ pin: envPassword })
        .expect(200);
      const unlockBody = unlockRes.body as PinActionResponse;
      expect(unlockBody.ok).toBe(true);
      expect(unlockBody.status.pinLocked).toBe(false);
      const sessionCookie = (unlockRes.headers['set-cookie'] as string[])[0];

      // Protected API works with cookie
      await request(app).get('/api/dashboard').set('Cookie', sessionCookie).expect(200);

      // /pin/set and /pin/disable both rejected when env-managed
      const setBlocked = await request(app)
        .post('/api/system/pin/set')
        .set('Cookie', sessionCookie)
        .send({ pin: 'New-Password-Attempt-123', currentPin: envPassword })
        .expect(400);
      expect(setBlocked.body.error).toBe('ENV_PASSWORD_LOCKED');

      const disableBlocked = await request(app)
        .post('/api/system/pin/disable')
        .set('Cookie', sessionCookie)
        .send({ pin: envPassword })
        .expect(400);
      expect(disableBlocked.body.error).toBe('CLOUD_AUTH_REQUIRED');

      // Logout clears cookie and reports locked status
      const logoutRes = await request(app)
        .post('/api/system/auth/logout')
        .set('Cookie', sessionCookie)
        .expect(200);
      const logoutBody = logoutRes.body as LogoutResponse;
      expect(logoutBody.ok).toBe(true);
      expect(logoutBody.status.pinLocked).toBe(true);
      expect(logoutBody.status.authMode).toBe('cloud');

      const clearedCookies = logoutRes.headers['set-cookie'] as string[];
      expect(Array.isArray(clearedCookies)).toBe(true);
      expect(clearedCookies[0]).toContain('meridian_session=;');
    });

    it('supports pre-hashed MERIDIAN_PASSWORD_HASH', async () => {
      const secret = 'PreHashed-Cloud-Passphrase-2026';
      process.env.MERIDIAN_PASSWORD_HASH = hashPin(secret);
      const app = createApp(db);

      await request(app).get('/api/accounts').expect(401);
      const unlockRes = await request(app)
        .post('/api/system/pin/unlock')
        .send({ pin: secret })
        .expect(200);
      const cookie = (unlockRes.headers['set-cookie'] as string[])[0];
      await request(app).get('/api/accounts').set('Cookie', cookie).expect(200);
    });
  });

  describe('Auth rate limiting', () => {
    it('blocks the 6th unlock attempt with 429 RATE_LIMITED and Retry-After header after 5 failures', async () => {
      const password = 'Rate-Limit-Test-Password-2026';
      process.env.MERIDIAN_PASSWORD = password;
      const app = createApp(db);

      for (let i = 0; i < 5; i += 1) {
        await request(app)
          .post('/api/system/pin/unlock')
          .send({ pin: `wrong-attempt-${i}` })
          .expect(401);
      }

      // 6th attempt (even with right password) is rate-limited
      const blockedRes = await request(app)
        .post('/api/system/pin/unlock')
        .send({ pin: password })
        .expect(429);

      expect(blockedRes.body.error).toBe('RATE_LIMITED');
      expect(typeof blockedRes.body.retryAfterSeconds).toBe('number');
      expect(blockedRes.body.retryAfterSeconds).toBeGreaterThan(0);
      expect(Number(blockedRes.headers['retry-after'])).toBeGreaterThan(0);
    });

    it('resets failure count after a successful unlock', async () => {
      const password = 'Reset-Rate-Limit-Password-2026';
      process.env.MERIDIAN_PASSWORD = password;
      const app = createApp(db);

      for (let i = 0; i < 4; i += 1) {
        await request(app)
          .post('/api/system/pin/unlock')
          .send({ pin: `wrong-${i}` })
          .expect(401);
      }

      // 5th attempt succeeds and resets counter
      await request(app)
        .post('/api/system/pin/unlock')
        .send({ pin: password })
        .expect(200);

      // Should allow up to 5 new wrong attempts before triggering 429
      for (let i = 0; i < 4; i += 1) {
        await request(app)
          .post('/api/system/pin/unlock')
          .send({ pin: `wrong-again-${i}` })
          .expect(401);
      }
    });
  });

  describe('Security headers, HTTPS proxy cookies, and CORS origins', () => {
    it('sets security headers, no-store on /api/*, HSTS, and Secure cookie flag over X-Forwarded-Proto: https', async () => {
      const password = 'Https-Security-Test-Password';
      process.env.MERIDIAN_PASSWORD = password;
      const app = createApp(db);

      const apiRes = await request(app)
        .get('/api/system/status')
        .set('X-Forwarded-Proto', 'https')
        .expect(200);

      expect(apiRes.headers['x-content-type-options']).toBe('nosniff');
      expect(apiRes.headers['x-frame-options']).toBe('DENY');
      expect(apiRes.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
      expect(apiRes.headers['permissions-policy']).toBe('camera=(), microphone=(self), geolocation=()');
      expect(apiRes.headers['strict-transport-security']).toBe(
        'max-age=31536000; includeSubDomains',
      );
      expect(apiRes.headers['cache-control']).toBe('no-store');

      // Plain HTTP request does not emit HSTS or Secure cookie
      const httpUnlock = await request(app)
        .post('/api/system/pin/unlock')
        .send({ pin: password })
        .expect(200);
      expect(httpUnlock.headers['strict-transport-security']).toBeUndefined();
      const httpCookie = (httpUnlock.headers['set-cookie'] as string[])[0];
      expect(httpCookie).not.toContain('Secure');

      // HTTPS proxied request emits Secure cookie on unlock and logout
      const httpsUnlock = await request(app)
        .post('/api/system/pin/unlock')
        .set('X-Forwarded-Proto', 'https')
        .send({ pin: password })
        .expect(200);
      const httpsCookie = (httpsUnlock.headers['set-cookie'] as string[])[0];
      expect(httpsCookie).toContain('Secure');
      expect(httpsCookie).toContain('HttpOnly');

      const httpsLogout = await request(app)
        .post('/api/system/auth/logout')
        .set('X-Forwarded-Proto', 'https')
        .set('Cookie', httpsCookie)
        .expect(200);
      const clearedHttpsCookie = (httpsLogout.headers['set-cookie'] as string[])[0];
      expect(clearedHttpsCookie).toContain('Secure');
    });

    it('restricts cross-origin CORS when MERIDIAN_ALLOWED_ORIGINS is configured', async () => {
      process.env.MERIDIAN_ALLOWED_ORIGINS = 'https://meridian.example.com, https://mobile.example.com/';
      const app = createApp(db);

      const allowedRes = await request(app)
        .get('/api/health')
        .set('Origin', 'https://mobile.example.com')
        .expect(200);
      expect(allowedRes.headers['access-control-allow-origin']).toBe('https://mobile.example.com');

      const blockedRes = await request(app)
        .get('/api/health')
        .set('Origin', 'https://untrusted.example.com')
        .expect(200);
      expect(blockedRes.headers['access-control-allow-origin']).toBeUndefined();
    });
  });
});
