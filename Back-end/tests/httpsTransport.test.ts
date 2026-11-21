import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { envSchema } from '../src/config/env.js';
import { createDatabase, type AppDatabase } from '../src/db/database.js';
import {
  isLocalClientIp,
  isLocalHostname,
  isLoopbackBindHost,
  isLoopbackIp,
  loadTlsServerOptions,
} from '../src/security/network.js';

function httpsJsonRequest(options: {
  port: number;
  path: string;
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
}): Promise<{ statusCode: number; headers: https.ServerResponse['req']['headers']; body: string }> {
  return new Promise((resolve, reject) => {
    const payload = options.body !== undefined ? JSON.stringify(options.body) : undefined;
    const req = https.request(
      {
        hostname: '127.0.0.1',
        port: options.port,
        path: options.path,
        method: options.method ?? 'GET',
        rejectUnauthorized: false,
        headers: {
          ...(payload
            ? {
                'Content-Type': 'application/json',
                'Content-Length': String(Buffer.byteLength(payload)),
              }
            : {}),
          ...options.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers as Record<string, string>,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );

    req.on('error', reject);
    if (payload) {
      req.write(payload);
    }
    req.end();
  });
}

describe('HTTPS & Local-HTTP Transport Security', () => {
  let db: AppDatabase;

  beforeEach(() => {
    db = createDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  it('classifies loopback, private LAN, and external IPs/hostnames accurately', () => {
    expect(isLoopbackIp('127.0.0.1')).toBe(true);
    expect(isLoopbackIp('127.0.42.9')).toBe(true);
    expect(isLoopbackIp('::1')).toBe(true);
    expect(isLoopbackIp('0:0:0:0:0:0:0:1')).toBe(true);
    expect(isLoopbackIp('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackIp('203.0.113.10')).toBe(false);
    expect(isLoopbackIp('10.15.47.54')).toBe(false);
    expect(isLoopbackIp('192.168.1.25')).toBe(false);

    // Private LAN IPs are NOT local HTTP clients unless explicitly opted in
    expect(isLocalClientIp('10.15.47.54', false)).toBe(false);
    expect(isLocalClientIp('192.168.1.25', false)).toBe(false);
    expect(isLocalClientIp('10.15.47.54', true)).toBe(true);
    expect(isLocalClientIp('::ffff:192.168.1.25', true)).toBe(true);
    expect(isLocalClientIp('203.0.113.10', true)).toBe(false);

    expect(isLocalHostname('localhost')).toBe(true);
    expect(isLocalHostname('app.localhost')).toBe(true);
    expect(isLocalHostname('127.0.0.1')).toBe(true);
    expect(isLocalHostname('[::1]')).toBe(true);
    expect(isLocalHostname('api.example.com')).toBe(false);

    expect(isLoopbackBindHost('127.0.0.1')).toBe(true);
    expect(isLoopbackBindHost('::1')).toBe(true);
    expect(isLoopbackBindHost('localhost')).toBe(true);
    expect(isLoopbackBindHost('0.0.0.0')).toBe(false);
  });

  it('allows local loopback HTTP without HSTS or Secure cookie, even in production mode', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const app = createApp({ db, corsOrigin: 'http://localhost:5173' });

      const health = await request(app).get('/api/v1/health');
      expect(health.status).toBe(200);
      expect(health.headers['strict-transport-security']).toBeUndefined();

      const reg = await request(app).post('/api/v1/auth/register').send({
        username: 'local_http_user',
        password: 'StrongPassword123!',
      });
      expect(reg.status).toBe(201);
      const cookie = reg.headers['set-cookie']?.[0] ?? '';
      expect(cookie).toContain('dw_session=');
      expect(cookie).toContain('HttpOnly');
      expect(cookie).not.toContain('Secure');
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });

  it('rejects external plain HTTP requests (403 HTTPS_REQUIRED) and accepts external HTTPS with HSTS + Secure cookies', async () => {
    const app = createApp({
      db,
      trustProxy: 'loopback',
      corsOrigin: 'https://app.example.com',
    });

    // External client hitting plain HTTP behind reverse proxy -> blocked before CORS/routes
    const externalHttp = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'https://app.example.com')
      .set('X-Forwarded-For', '203.0.113.50')
      .set('X-Forwarded-Proto', 'http');
    expect(externalHttp.status).toBe(403);
    expect(externalHttp.body.error.code).toBe('HTTPS_REQUIRED');
    expect(externalHttp.headers['strict-transport-security']).toBeUndefined();
    expect(externalHttp.headers['access-control-allow-origin']).toBeUndefined();

    // External client without X-Forwarded-Proto (defaults to http) -> blocked
    const externalNoProto = await request(app)
      .post('/api/v1/auth/device')
      .set('X-Forwarded-For', '198.51.100.77')
      .send({});
    expect(externalNoProto.status).toBe(403);
    expect(externalNoProto.body.error.code).toBe('HTTPS_REQUIRED');

    // External client over HTTPS -> allowed, sends HSTS and Secure cookie
    const externalHttps = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'https://app.example.com')
      .set('X-Forwarded-For', '203.0.113.50')
      .set('X-Forwarded-Proto', 'https');
    expect(externalHttps.status).toBe(200);
    expect(externalHttps.headers['strict-transport-security']).toBe(
      'max-age=31536000; includeSubDomains'
    );
    expect(externalHttps.headers['access-control-allow-origin']).toBe('https://app.example.com');

    const regHttps = await request(app)
      .post('/api/v1/auth/register')
      .set('Origin', 'https://app.example.com')
      .set('X-Forwarded-For', '203.0.113.50')
      .set('X-Forwarded-Proto', 'https')
      .send({
        username: 'https_ext_user',
        password: 'StrongPassword123!',
      });
    expect(regHttps.status).toBe(201);
    const setCookie = regHttps.headers['set-cookie']?.[0] ?? '';
    expect(setCookie).toContain('dw_session=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');

    const logoutHttps = await request(app)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${regHttps.body.token}`)
      .set('X-Forwarded-For', '203.0.113.50')
      .set('X-Forwarded-Proto', 'https');
    expect(logoutHttps.status).toBe(200);
    expect(logoutHttps.headers['set-cookie']?.[0]).toContain('Secure');
  });

  it('treats private LAN IPs as external by default and allows them only when allowPrivateNetworkHttp=true', async () => {
    const strictApp = createApp({ db, trustProxy: 'loopback' });
    const blockedLan = await request(strictApp)
      .get('/api/v1/health')
      .set('X-Forwarded-For', '10.15.47.54')
      .set('X-Forwarded-Proto', 'http');
    expect(blockedLan.status).toBe(403);
    expect(blockedLan.body.error.code).toBe('HTTPS_REQUIRED');

    const lanDevApp = createApp({
      db,
      trustProxy: 'loopback',
      allowPrivateNetworkHttp: true,
    });
    const allowedLan = await request(lanDevApp)
      .get('/api/v1/health')
      .set('X-Forwarded-For', '10.15.47.54')
      .set('X-Forwarded-Proto', 'http');
    expect(allowedLan.status).toBe(200);
    expect(allowedLan.headers['strict-transport-security']).toBeUndefined();
  });

  it('ignores spoofed X-Forwarded-Proto when trustProxy is disabled', async () => {
    const app = createApp({ db, trustProxy: false });
    const res = await request(app)
      .post('/api/v1/auth/register')
      .set('X-Forwarded-Proto', 'https')
      .send({
        username: 'spoof_proto_user',
        password: 'StrongPassword123!',
      });

    expect(res.status).toBe(201);
    expect(res.headers['strict-transport-security']).toBeUndefined();
    expect(res.headers['set-cookie']?.[0]).not.toContain('Secure');
  });

  it('disallows insecure external http:// CORS origins in production and external http:// OAuth redirectUris', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(() =>
        createApp({ db, corsOrigin: 'http://app.example.com' })
      ).toThrow(/must use https:\/\//i);

      // Local http:// + external https:// remain valid
      expect(() =>
        createApp({ db, corsOrigin: 'http://localhost:5173,https://app.example.com' })
      ).not.toThrow();
    } finally {
      process.env.NODE_ENV = prevEnv;
    }

    const app = createApp({ db, corsOrigin: '*' });
    const badOauthRedirect = await request(app).post('/api/v1/auth/google').send({
      code: 'oauth-code-12345',
      redirectUri: 'http://app.example.com/auth/callback',
      codeVerifier: 'verifier_1234567890abcdef',
    });
    expect(badOauthRedirect.status).toBe(400);
    expect(badOauthRedirect.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('validates envSchema transport rules for HTTPS_ENABLED and production bind host', () => {
    // Missing TLS paths when HTTPS_ENABLED=true
    const missingTls = envSchema.safeParse({
      HTTPS_ENABLED: 'true',
      HOST: '127.0.0.1',
    });
    expect(missingTls.success).toBe(false);

    // Non-loopback HTTP HOST when HTTPS_ENABLED=true
    const nonLoopbackWithHttps = envSchema.safeParse({
      HTTPS_ENABLED: 'true',
      HOST: '0.0.0.0',
      TLS_CERT_PATH: '/tmp/cert.pem',
      TLS_KEY_PATH: '/tmp/key.pem',
    });
    expect(nonLoopbackWithHttps.success).toBe(false);

    // Production with public HTTP HOST=0.0.0.0, no HTTPS, no TRUST_PROXY
    const unsafeProd = envSchema.safeParse({
      NODE_ENV: 'production',
      HOST: '0.0.0.0',
      HTTPS_ENABLED: 'false',
      TRUST_PROXY: 'false',
    });
    expect(unsafeProd.success).toBe(false);

    // Valid production behind reverse proxy
    const validProxyProd = envSchema.safeParse({
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      HTTPS_ENABLED: 'false',
      TRUST_PROXY: 'loopback',
    });
    expect(validProxyProd.success).toBe(true);

    // Valid production with native Node.js HTTPS + loopback HTTP
    const validNativeHttpsProd = envSchema.safeParse({
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      HTTPS_ENABLED: 'true',
      HTTPS_HOST: '0.0.0.0',
      HTTPS_PORT: '3443',
      TLS_CERT_PATH: '/etc/ssl/cert.pem',
      TLS_KEY_PATH: '/etc/ssl/key.pem',
    });
    expect(validNativeHttpsProd.success).toBe(true);
  });

  it('serves real native Node.js HTTPS with TLSv1.2+, HSTS, and Secure cookies via loadTlsServerOptions', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deepwork-tls-test-'));
    const certPath = path.join(tmpDir, 'cert.pem');
    const keyPath = path.join(tmpDir, 'key.pem');

    let server: https.Server | null = null;
    try {
      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-keyout',
          keyPath,
          '-out',
          certPath,
          '-days',
          '1',
          '-nodes',
          '-subj',
          '/CN=localhost',
        ],
        { stdio: 'pipe' }
      );

      expect(() => loadTlsServerOptions({ certPath: '', keyPath })).toThrow(/required/i);
      expect(() =>
        loadTlsServerOptions({ certPath: path.join(tmpDir, 'missing.pem'), keyPath })
      ).toThrow(/failed to access/i);

      const tlsOptions = loadTlsServerOptions({ certPath, keyPath });
      expect(tlsOptions.minVersion).toBe('TLSv1.2');

      const app = createApp({ db, trustProxy: false });
      server = https.createServer(tlsOptions, app);
      await new Promise<void>((resolve) => {
        server!.listen(0, '127.0.0.1', resolve);
      });

      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('Unexpected HTTPS test server address');
      }

      const healthRes = await httpsJsonRequest({
        port: address.port,
        path: '/api/v1/health',
      });
      expect(healthRes.statusCode).toBe(200);
      expect(JSON.parse(healthRes.body)).toMatchObject({ status: 'ok' });
      expect(healthRes.headers['strict-transport-security']).toBe(
        'max-age=31536000; includeSubDomains'
      );

      const regRes = await httpsJsonRequest({
        port: address.port,
        path: '/api/v1/auth/register',
        method: 'POST',
        body: {
          username: 'native_tls_user',
          password: 'StrongPassword123!',
        },
      });
      expect(regRes.statusCode).toBe(201);
      const cookies = regRes.headers['set-cookie'];
      const cookieHeader = Array.isArray(cookies) ? cookies[0] : (cookies ?? '');
      expect(cookieHeader).toContain('dw_session=');
      expect(cookieHeader).toContain('Secure');
    } finally {
      if (server) {
        await new Promise<void>((resolve) => server!.close(() => resolve()));
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
