import dotenv from 'dotenv';
import { z } from 'zod';
import { isLoopbackBindHost } from '../security/network.js';

dotenv.config();

const optionalNonEmptyString = z.preprocess(
  (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
  z.string().min(1).optional()
);

function booleanEnvSchema(defaultValue: boolean) {
  return z.preprocess((val) => {
    if (val === undefined || val === null) return defaultValue;
    if (typeof val === 'boolean') return val;
    if (typeof val !== 'string') return val;

    const trimmed = val.trim().toLowerCase();
    if (trimmed === '') return defaultValue;
    if (trimmed === 'true' || trimmed === '1') return true;
    if (trimmed === 'false' || trimmed === '0') return false;
    return val;
  }, z.boolean());
}

const trustProxySchema = z.preprocess(
  (val) => {
    if (val === undefined || val === null) return false;
    if (typeof val === 'boolean' || typeof val === 'number') return val;
    if (typeof val !== 'string') return val;

    const trimmed = val.trim();
    if (trimmed === '' || trimmed.toLowerCase() === 'false') return false;
    if (trimmed.toLowerCase() === 'true') return true;
    if (/^\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
    if (trimmed.includes(',')) {
      return trimmed
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
    }
    return trimmed;
  },
  z
    .union([
      z.boolean(),
      z.number().int().min(0).max(10),
      z.string().min(1),
      z.array(z.string().min(1)).min(1),
    ])
    .default(false)
);

export const envSchema = z
  .object({
    HOST: z.string().trim().min(1).default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    DATABASE_PATH: z.string().min(1).default('./data/deep-work.db'),
    AUDIO_DIR: z.string().min(1).default('./assets/audio'),
    CORS_ORIGIN: z.string().trim().min(1).default('http://localhost:5173'),
    TRUST_PROXY: trustProxySchema,
    HTTPS_ENABLED: booleanEnvSchema(false),
    HTTPS_HOST: z.string().trim().min(1).default('0.0.0.0'),
    HTTPS_PORT: z.coerce.number().int().min(1).max(65535).default(3443),
    TLS_CERT_PATH: optionalNonEmptyString,
    TLS_KEY_PATH: optionalNonEmptyString,
    TLS_CA_PATH: optionalNonEmptyString,
    TLS_PASSPHRASE: optionalNonEmptyString,
    ENFORCE_EXTERNAL_HTTPS: booleanEnvSchema(true),
    ALLOW_PRIVATE_NETWORK_HTTP: booleanEnvSchema(false),
    HSTS_MAX_AGE_SEC: z.coerce.number().int().min(0).max(63_072_000).default(31_536_000),
    GOOGLE_CSE_API_KEY: optionalNonEmptyString,
    GOOGLE_CSE_CX: optionalNonEmptyString,
    STACKEXCHANGE_API_KEY: optionalNonEmptyString,
    SEARCH_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(8000),
    GOOGLE_CLIENT_ID: optionalNonEmptyString,
    GOOGLE_CLIENT_SECRET: optionalNonEmptyString,
    AUTH_SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(24),
    AUTH_REMEMBER_ME_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  })
  .superRefine((data, ctx) => {
    if (data.HTTPS_ENABLED) {
      if (!data.TLS_CERT_PATH) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['TLS_CERT_PATH'],
          message: 'TLS_CERT_PATH is required when HTTPS_ENABLED=true',
        });
      }
      if (!data.TLS_KEY_PATH) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['TLS_KEY_PATH'],
          message: 'TLS_KEY_PATH is required when HTTPS_ENABLED=true',
        });
      }
      if (!isLoopbackBindHost(data.HOST)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['HOST'],
          message:
            'Local HTTP listener HOST must be a loopback address (e.g. 127.0.0.1 or ::1) when HTTPS_ENABLED=true',
        });
      }
    }

    if (
      data.NODE_ENV === 'production' &&
      !data.HTTPS_ENABLED &&
      data.TRUST_PROXY === false &&
      !isLoopbackBindHost(data.HOST)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['HOST'],
        message:
          'In production without HTTPS_ENABLED=true or TRUST_PROXY, HTTP listener HOST must be loopback-only (e.g. 127.0.0.1)',
      });
    }
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment variables:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
