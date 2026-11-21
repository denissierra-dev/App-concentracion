import http from 'node:http';
import https from 'node:https';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { createDatabase } from './db/database.js';
import { loadTlsServerOptions } from './security/network.js';

function applyServerTimeouts(server: http.Server | https.Server): void {
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
}

function closeServer(server: http.Server | https.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => {
      if (err) {
        reject(err);
        return;
      }
      resolve();
    });
  });
}

const db = createDatabase(env.DATABASE_PATH);
const app = createApp({
  db,
  audioDir: env.AUDIO_DIR,
  corsOrigin: env.CORS_ORIGIN,
  trustProxy: env.TRUST_PROXY,
  enforceExternalHttps: env.ENFORCE_EXTERNAL_HTTPS,
  allowPrivateNetworkHttp: env.ALLOW_PRIVATE_NETWORK_HTTP,
  hstsMaxAgeSec: env.HSTS_MAX_AGE_SEC,
  authConfig: {
    sessionTtlHours: env.AUTH_SESSION_TTL_HOURS,
    rememberMeDays: env.AUTH_REMEMBER_ME_DAYS,
  },
  googleAuthConfig: {
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
  },
  searchConfig: {
    googleApiKey: env.GOOGLE_CSE_API_KEY,
    googleCx: env.GOOGLE_CSE_CX,
    stackExchangeApiKey: env.STACKEXCHANGE_API_KEY,
    timeoutMs: env.SEARCH_TIMEOUT_MS,
  },
});

const servers: Array<http.Server | https.Server> = [];

const httpServer = http.createServer(app);
applyServerTimeouts(httpServer);
httpServer.listen(env.PORT, env.HOST, () => {
  console.log(
    `[deep-work-backend] local HTTP listening on http://${env.HOST}:${env.PORT} (${env.NODE_ENV})`
  );
});
servers.push(httpServer);

if (env.HTTPS_ENABLED) {
  const tlsOptions = loadTlsServerOptions({
    certPath: env.TLS_CERT_PATH,
    keyPath: env.TLS_KEY_PATH,
    caPath: env.TLS_CA_PATH,
    passphrase: env.TLS_PASSPHRASE,
  });

  const httpsServer = https.createServer(tlsOptions, app);
  applyServerTimeouts(httpsServer);
  httpsServer.listen(env.HTTPS_PORT, env.HTTPS_HOST, () => {
    console.log(
      `[deep-work-backend] external HTTPS listening on https://${env.HTTPS_HOST}:${env.HTTPS_PORT} (${env.NODE_ENV})`
    );
  });
  servers.push(httpsServer);
}

let isShuttingDown = false;

function shutdown(signal: string): void {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  console.log(`[deep-work-backend] received ${signal}, shutting down...`);

  Promise.all(servers.map((srv) => closeServer(srv)))
    .then(() => {
      db.close();
      process.exit(0);
    })
    .catch((err) => {
      console.error('[deep-work-backend] error during shutdown:', err);
      db.close();
      process.exit(1);
    });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
