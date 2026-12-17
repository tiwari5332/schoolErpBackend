import { z } from 'zod';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';

// Load .env.local (e.g. from `vercel env pull`) first, then fallback to .env
const envLocalPath = path.resolve(process.cwd(), '.env.local');
const envPath = path.resolve(process.cwd(), '.env');

if (fs.existsSync(envLocalPath)) {
  dotenv.config({ path: envLocalPath });
}
if (fs.existsSync(envPath)) {
  dotenv.config({ path: envPath });
}

// Vercel CLI `vercel env pull` writes "[SENSITIVE]" for variables marked Sensitive in Vercel Dashboard.
// Strip any "[SENSITIVE]" placeholders so they don't break numeric/enum validation or fallback defaults.
const sensitiveKeys: string[] = [];
for (const [key, val] of Object.entries(process.env)) {
  if (val === '[SENSITIVE]') {
    sensitiveKeys.push(key);
    delete process.env[key];
  }
}
if (sensitiveKeys.length > 0 && process.env.NODE_ENV !== 'test') {
  console.warn(
    `⚠️  Detected Vercel "[SENSITIVE]" placeholders in .env.local for: ${sensitiveKeys.join(', ')}. ` +
      `Vercel CLI cannot decrypt Sensitive env vars; restore real values in .env or .env.local.`,
  );
}

export const EnvSchema = z.object({
  PORT: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().default(8080)),
  NODE_ENV: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.enum(['development', 'production', 'test']).default('development'),
  ),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_REPLICA_URL: z.string().optional(),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters'),
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_EXPIRES_IN: z.string().default('30d'),
  TWO_FACTOR_ENCRYPTION_KEY: z.string().optional(),
  TWO_FACTOR_ISSUER: z.string().default('EduTrio School ERP'),
  APP_TIMEZONE: z.string().default('Asia/Kolkata'),
  CORS_ORIGINS: z.string().default('*'),
  STORAGE_ENDPOINT: z.string().default('localhost'),
  STORAGE_PORT: z.coerce.number().default(9000),
  STORAGE_BUCKET: z.string().default('edutrio-files'),
  STORAGE_ACCESS_KEY: z.string().default('minioadmin'),
  STORAGE_SECRET_KEY: z.string().default('minioadmin'),
  STORAGE_USE_SSL: z.coerce.boolean().default(false),
  STORAGE_REGION: z.string().default('us-east-1'),
  ENFORCE_CONTRACT_COVERAGE: z.coerce.boolean().default(false),
});

export type EnvConfig = z.infer<typeof EnvSchema>;

export function normalizeRuntimeDatabaseUrl(rawUrl: string, nodeEnv?: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || (!trimmed.startsWith('postgres://') && !trimmed.startsWith('postgresql://'))) {
    return rawUrl;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return rawUrl;
  }

  if (parsed.hostname.toLowerCase().endsWith('.neon.tech')) {
    const labels = parsed.hostname.split('.');
    if (labels[0] && labels[0].startsWith('ep-') && !labels[0].endsWith('-pooler')) {
      labels[0] = `${labels[0]}-pooler`;
      parsed.hostname = labels.join('.');
    }
    if (!parsed.searchParams.has('pgbouncer')) {
      parsed.searchParams.set('pgbouncer', 'true');
    }
    const existingConnectTimeout = Number(parsed.searchParams.get('connect_timeout'));
    if (!Number.isFinite(existingConnectTimeout) || existingConnectTimeout < 20) {
      parsed.searchParams.set('connect_timeout', '20');
    }
    const existingPoolTimeout = Number(parsed.searchParams.get('pool_timeout'));
    if (!Number.isFinite(existingPoolTimeout) || existingPoolTimeout < 30) {
      parsed.searchParams.set('pool_timeout', '30');
    }
    const existingLimit = Number(parsed.searchParams.get('connection_limit'));
    if (!Number.isFinite(existingLimit) || existingLimit <= 0) {
      const defaultLimit =
        nodeEnv === 'production' || Boolean(process.env.VERCEL) ? '5' : '10';
      parsed.searchParams.set('connection_limit', defaultLimit);
    }
    return parsed.toString();
  }

  return rawUrl;
}

export function sanitizeDatabaseHost(rawUrl?: string): string {
  if (!rawUrl) return 'unknown';
  try {
    const parsed = new URL(rawUrl);
    return parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
  } catch {
    return 'unknown';
  }
}

let parsedConfig: EnvConfig;
try {
  parsedConfig = EnvSchema.parse(process.env);
} catch (err: any) {
  if (err instanceof z.ZodError) {
    console.error('❌ Environment validation failed on startup:');
    for (const issue of err.issues) {
      console.error(`  - [${issue.path.join('.')}] ${issue.message}`);
    }
  } else {
    console.error('❌ Failed to parse environment:', err);
  }
  // Fallback defaults ONLY for automated test runs (Vitest / NODE_ENV=test)
  const isTestEnv = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';
  if (!isTestEnv) {
    throw new Error(
      'Missing or invalid required environment configuration (DATABASE_URL / JWT_SECRET). Refusing to start with insecure fallback defaults.',
    );
  }
  parsedConfig = EnvSchema.parse({
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: process.env.DATABASE_URL || 'postgresql://localhost:5432/edutrio_test',
    JWT_SECRET:
      process.env.JWT_SECRET ||
      'vitest_ephemeral_test_secret_only_32_bytes_min_length',
  });
}

parsedConfig = {
  ...parsedConfig,
  DATABASE_URL: normalizeRuntimeDatabaseUrl(parsedConfig.DATABASE_URL, parsedConfig.NODE_ENV),
};

export const env = parsedConfig;

