import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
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

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private keepAliveTimer: NodeJS.Timeout | null = null;
  private reconnectPromise: Promise<void> | null = null;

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

  async onModuleInit() {
    const dbHost = sanitizeDatabaseHost(env.DATABASE_URL);
    const maxAttempts = 2;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await this.$connect();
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
      }, 240_000);
      this.keepAliveTimer.unref?.();
    }
  }

  async onModuleDestroy() {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    await this.$disconnect();
    this.logger.log('Prisma disconnected.');
  }
}
