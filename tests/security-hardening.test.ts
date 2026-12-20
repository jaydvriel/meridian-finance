import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/src/app.js';
import { openDatabase } from '../server/src/db/connection.js';

describe('Security hardening: CSP, CORS, and CSRF Origin guard', () => {
  let db: ReturnType<typeof openDatabase> | null = null;

  afterEach(() => {
    db?.close();
    db = null;
  });

  it('sets strict Content-Security-Policy without unsafe-inline script-src', async () => {
    db = openDatabase(':memory:');
    const app = createApp(db);

    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);

    const csp = res.headers['content-security-policy'];
    expect(csp).toBeDefined();
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it('blocks untrusted public origins on mutating /api requests while allowing Tailscale & localhost', async () => {
    db = openDatabase(':memory:');
    const app = createApp(db);

    const evilPost = await request(app)
      .post('/api/system/auth/logout')
      .set('Origin', 'https://evil.example')
      .send({});
    expect(evilPost.status).toBe(403);
    expect(evilPost.body?.error?.code).toBe('FORBIDDEN_ORIGIN');
    expect(evilPost.headers['access-control-allow-origin']).toBeUndefined();

    const tailscalePreflight = await request(app)
      .get('/api/health')
      .set('Origin', 'http://100.92.175.64:3001');
    expect(tailscalePreflight.status).toBe(200);
    expect(tailscalePreflight.headers['access-control-allow-origin']).toBe('http://100.92.175.64:3001');

    const localPost = await request(app)
      .post('/api/system/auth/logout')
      .set('Origin', 'http://localhost:5173')
      .send({});
    expect(localPost.status).not.toBe(403);
  });
});
