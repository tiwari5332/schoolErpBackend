import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { env } from '../../config/env.config';
import { TenantContext } from '../db/tenant-context';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client!: Redis;
  private available = false;

  onModuleInit() {
    this.client = new Redis(env.REDIS_URL, {
      maxRetriesPerRequest: 0,
      enableReadyCheck: false,
      enableOfflineQueue: false,
      connectTimeout: 800,
      lazyConnect: true,
      retryStrategy: () => null,
    });

    this.client.on('ready', () => {
      this.available = true;
    });
    this.client.on('close', () => {
      this.available = false;
    });
    this.client.on('end', () => {
      this.available = false;
    });
    this.client.on('error', (err) => {
      this.available = false;
      this.logger.warn(`Redis client notice: ${err.message}`);
    });

    this.client.connect().then(() => {
      this.available = this.client.status === 'ready';
      this.logger.log('✅ Redis connected successfully.');
    }).catch((err) => {
      this.available = false;
      this.logger.warn(`⚠️ Redis connection failed (${err.message}). In-memory fallback will be used where applicable.`);
    });
  }

  async onModuleDestroy() {
    this.available = false;
    if (this.client) {
      await this.client.quit().catch(() => {});
    }
  }

  isReady(): boolean {
    return this.available && this.client?.status === 'ready';
  }

  getClient(): Redis {
    return this.client;
  }

  private formatKey(key: string): string {
    const tenantId = TenantContext.get()?.tenantId;
    return tenantId ? `t:${tenantId}:${key}` : `global:${key}`;
  }

  async get<T>(key: string): Promise<T | null> {
    if (!this.isReady()) return null;
    try {
      const data = await this.client.get(this.formatKey(key));
      return data ? JSON.parse(data) : null;
    } catch {
      return null;
    }
  }

  async set(key: string, value: any, ttlSeconds?: number): Promise<void> {
    if (!this.isReady()) return;
    try {
      const formattedKey = this.formatKey(key);
      const strVal = JSON.stringify(value);
      if (ttlSeconds && ttlSeconds > 0) {
        await this.client.set(formattedKey, strVal, 'EX', ttlSeconds);
      } else {
        await this.client.set(formattedKey, strVal);
      }
    } catch (err: any) {
      this.logger.warn(`Redis set failed: ${err.message}`);
    }
  }

  async del(key: string): Promise<void> {
    if (!this.isReady()) return;
    try {
      await this.client.del(this.formatKey(key));
    } catch (err: any) {
      this.logger.warn(`Redis del failed: ${err.message}`);
    }
  }

  async invalidatePrefix(prefix: string): Promise<void> {
    if (!this.isReady()) return;
    try {
      const pattern = this.formatKey(`${prefix}*`);
      let cursor = '0';
      do {
        const [nextCursor, keys] = await this.client.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
        cursor = nextCursor;
        if (keys.length > 0) {
          await this.client.del(...keys);
        }
      } while (cursor !== '0');
    } catch (err: any) {
      this.logger.warn(`Redis invalidatePrefix failed: ${err.message}`);
    }
  }
}

