import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { env } from '../../config/env.config';

const TRANSIENT_CODES = new Set(['P1001', 'P1017', 'P2024']);

function isTransientConnectionError(err: unknown): boolean {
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

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private keepAliveTimer: NodeJS.Timeout | null = null;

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
              { emit: 'event', level: 'query' },
              { emit: 'stdout', level: 'error' },
              { emit: 'stdout', level: 'warn' },
            ]
          : [{ emit: 'stdout', level: 'error' }],
    });

    this.$use(async (params, next) => {
      try {
        return await next(params);
      } catch (err) {
        if (!isTransientConnectionError(err)) throw err;
        try {
          await this.$connect();
        } catch {
          // Best-effort reconnect before single retry
        }
        await new Promise((r) => setTimeout(r, 150));
        return next(params);
      }
    });
  }

  async onModuleInit() {
    try {
      await this.$connect();
      this.logger.log('✅ PostgreSQL connected via Prisma Client.');
    } catch (err: any) {
      this.logger.error(`❌ Prisma connection failed: ${err.message}`);
    }

    if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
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
