import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import dns from 'dns';
import { Pool } from 'pg';
import { env, sanitizeDatabaseHost } from '../../config/env.config';

export const TRANSIENT_CODES = new Set(['P1001', 'P1002', 'P1017', 'P2024']);

const RETRY_DELAYS_MS = [300, 900, 2000];

const READ_IDEMPOTENT_ACTIONS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
  'queryRaw',
  'queryRawUnsafe',
]);

export function isTransientConnectionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: string }).code;
  if (code && TRANSIENT_CODES.has(code)) return true;
  const msg = String((err as { message?: string }).message || '');
  return (
    msg.includes('Server has closed the connection') ||
    msg.includes("Can't reach database server") ||
    msg.includes('ConnectionReset') ||
    msg.includes('Timed out fetching a new connection') ||
    msg.includes('terminating connection due to administrator command')
  );
}

function isPreConnectFailure(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: string }).code;
  if (code === 'P1001' || code === 'P1002' || code === 'P2024') return true;
  const msg = String((err as { message?: string }).message || '');
  return (
    msg.includes("Can't reach database server") ||
    msg.includes('Timed out fetching a new connection')
  );
}

function isRetryableParamsError(params: { action?: string }, err: unknown): boolean {
  if (!isTransientConnectionError(err)) return false;
  const action = String(params?.action || '');
  if (READ_IDEMPOTENT_ACTIONS.has(action)) return true;
  // Pre-connect failures occur before SQL execution starts, so even writes can safely retry once reconnected
  return isPreConnectFailure(err);
}

function buildFastPgPoolConfig(rawUrl: string) {
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();
  const sslMode = parsed.searchParams.get('sslmode');
  const useSsl = host.endsWith('.neon.tech') || (sslMode !== null && sslMode !== 'disable');

  // Strip Prisma-only/PgBouncer URL query flags so pg uses clean libpq defaults without warnings
  parsed.searchParams.delete('pgbouncer');
  parsed.searchParams.delete('sslmode');
  parsed.searchParams.delete('connection_limit');
  parsed.searchParams.delete('pool_timeout');
  parsed.searchParams.delete('connect_timeout');

  return {
    connectionString: parsed.toString(),
    max: process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL) ? 5 : 6,
    idleTimeoutMillis: 120_000,
    connectionTimeoutMillis: 20_000,
    keepAlive: true,
    ssl: useSsl ? { rejectUnauthorized: false } : undefined,
    // Prefer IPv4 on lookup to avoid 1.3s+ Happy Eyeballs IPv6 fallback stalls against AWS/Neon on Windows
    lookup: ((hostname: string, options: any, cb: any) => {
      if (typeof options === 'function') {
        cb = options;
        options = {};
      }
      dns.lookup(hostname, { ...(options || {}), family: 4 }, (err, address, family) => {
        if (!err && address) {
          cb(null, address, family);
          return;
        }
        dns.lookup(hostname, options, cb);
      });
    }) as any,
  };
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private keepAliveTimer: NodeJS.Timeout | null = null;
  private reconnectPromise: Promise<void> | null = null;
  private fastPool: Pool | null = null;

  constructor() {
    super({
      datasources: {
        db: {
          url: env.DATABASE_URL,
        },
      },
      log:
        env.NODE_ENV === 'development'
          ? [
              { emit: 'stdout', level: 'error' },
              { emit: 'stdout', level: 'warn' },
            ]
          : [{ emit: 'stdout', level: 'error' }],
    });

    this.$use(async (params, next) => {
      let attempt = 0;
      while (true) {
        try {
          return await next(params);
        } catch (err) {
          if (attempt >= RETRY_DELAYS_MS.length || !isRetryableParamsError(params, err)) {
            throw err;
          }
          const delayMs = RETRY_DELAYS_MS[attempt];
          attempt += 1;
          await this.ensureSingleFlightReconnect();
          await new Promise((r) => setTimeout(r, delayMs));
        }
      }
    });
  }

  private async ensureSingleFlightReconnect(): Promise<void> {
    if (!this.reconnectPromise) {
      this.reconnectPromise = (async () => {
        try {
          await this.$connect();
        } catch {
          // Best-effort reconnect; next retry will backoff cleanly
        }
      })().finally(() => {
        this.reconnectPromise = null;
      });
    }
    return this.reconnectPromise;
  }

  private getOrCreateFastPool(): Pool | null {
    if (process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST)) {
      return null;
    }
    if (this.fastPool) return this.fastPool;
    const rawUrl = String(env.DATABASE_URL || '').trim();
    if (!rawUrl.startsWith('postgres://') && !rawUrl.startsWith('postgresql://')) {
      return null;
    }
    try {
      this.fastPool = new Pool(buildFastPgPoolConfig(rawUrl));
      this.fastPool.on('error', (err) => {
        this.logger.warn(`Fast PG pool notice: ${err?.message || err}`);
      });
      return this.fastPool;
    } catch {
      return null;
    }
  }

  /**
   * Executes a single parameterized SQL statement via pg.Pool using unnamed protocol
   * messages, bypassing Prisma's PgBouncer multi-round-trip penalty (~265ms vs ~1,325ms).
   * Returns null when disabled (e.g. unit tests) so callers fall back to Prisma ORM.
   */
  async queryFast<T = any>(sql: string, params: any[] = []): Promise<T[] | null> {
    const pool = this.getOrCreateFastPool();
    if (!pool) return null;
    try {
      const result = await pool.query(sql, params);
      return result.rows as T[];
    } catch (err) {
      if (isTransientConnectionError(err)) {
        const retryResult = await pool.query(sql, params);
        return retryResult.rows as T[];
      }
      throw err;
    }
  }

  async onModuleInit() {
    const dbHost = sanitizeDatabaseHost(env.DATABASE_URL);
    const maxAttempts = 2;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await Promise.all([
          this.$connect(),
          this.queryFast('SELECT 1').catch(() => null),
        ]);
        this.logger.log(`✅ PostgreSQL connected via Prisma Client (${dbHost}).`);
        break;
      } catch (err: any) {
        if (attempt < maxAttempts) {
          this.logger.warn(`⚠️ Prisma connect attempt ${attempt} failed (${dbHost}), retrying shortly...`);
          await new Promise((r) => setTimeout(r, 300));
        } else {
          this.logger.error(`❌ Prisma connection failed (${dbHost}): ${err?.message || err}`);
        }
      }
    }

    if (process.env.NODE_ENV !== 'test' && !process.env.VITEST && !process.env.VERCEL) {
      this.keepAliveTimer = setInterval(() => {
        this.$queryRawUnsafe('SELECT 1').catch(() => {});
        this.queryFast('SELECT 1').catch(() => {});
      }, 240_000);
      this.keepAliveTimer.unref?.();
    }
  }

  async onModuleDestroy() {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    if (this.fastPool) {
      await this.fastPool.end().catch(() => {});
      this.fastPool = null;
    }
    await this.$disconnect();
    this.logger.log('Prisma disconnected.');
  }
}
