import { env } from './config/env.config';
import express, { Request, Response } from 'express';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import helmet from '@fastify/helmet';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import multipart from '@fastify/multipart';
import { Logger } from '@nestjs/common';
import { SwaggerModule } from '@nestjs/swagger';
import fs from 'fs';
import path from 'path';

import { AppModule } from './app.module';

let cachedApp: NestFastifyApplication | null = null;

export async function bootstrapServer(): Promise<NestFastifyApplication> {
  if (cachedApp) {
    return cachedApp;
  }

  const logger = new Logger('Bootstrap');

  const fastifyAdapter = new FastifyAdapter({
    logger: env.NODE_ENV === 'development',
    bodyLimit: 8 * 1024 * 1024, // 8 MB JSON limit (supports base64 attachments up to 5 MB raw)
  });

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    fastifyAdapter,
  );

  // Global prefix /api/v1
  app.setGlobalPrefix('api/v1', {
    exclude: ['health/live', 'health/ready', 'docs', 'docs/json'],
  });

  // Security headers via Helmet
  await app.register(helmet as any, {
    contentSecurityPolicy: false,
  });

  // CORS configuration (enforces configured allowlist; omits wildcard credential reflection in production)
  const allowedOrigins = env.CORS_ORIGINS
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  const allowAnyOrigin = allowedOrigins.includes('*');

  await app.register(cors as any, {
    origin: (origin: string | undefined, cb: (err: Error | null, allow: boolean) => void) => {
      if (!origin) {
        return cb(null, true);
      }
      if (allowAnyOrigin) {
        if (env.NODE_ENV === 'production') {
          logger.warn('CORS_ORIGINS is set to "*" in production; configure explicit origins.');
        }
        return cb(null, true);
      }
      const normalized = origin.trim().replace(/\/+$/, '');
      return cb(null, allowedOrigins.includes(normalized));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Session-Id',
      'X-Request-Id',
      'Idempotency-Key',
      'x-tenant-slug',
      'x-tenant-id',
      'X-Tenant-Slug',
      'X-Tenant-Id',
      'x-session-id',
      'X-Child-Id',
      'x-child-id',
      'X-Device-Id',
      'x-device-id',
      'X-App-Version',
      'x-app-version',
      'X-Platform',
      'x-platform',
      'Accept-Language',
      'accept-language',
      'Accept',
      'Origin',
    ],
    exposedHeaders: ['X-Session-Id', 'X-Request-Id', 'Content-Disposition'],
  });

  // Global Rate Limiting
  await app.register(rateLimit as any, {
    max: 100,
    timeWindow: '1 minute',
  });

  // Multipart uploads (10 MB limit)
  await app.register(multipart as any, {
    limits: {
      fileSize: 10 * 1024 * 1024,
    },
  });

  // Serve OpenAPI at /docs in non-production
  if (env.NODE_ENV !== 'production') {
    const openApiPath = path.resolve(__dirname, 'contract/generated/openapi.json');
    if (fs.existsSync(openApiPath)) {
      const openApiDocument = JSON.parse(fs.readFileSync(openApiPath, 'utf8'));
      SwaggerModule.setup('docs', app as any, openApiDocument as any);
      logger.log(`📚 OpenAPI 3.1 Documentation available at /docs`);
    }
  }

  app.enableShutdownHooks();

  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  cachedApp = app;
  return cachedApp;
}

// Express app wrapper for Vercel deployment detection & serverless routing
const server = express();

server.all('*', async (req: Request, res: Response) => {
  const app = await bootstrapServer();
  const fastifyInstance = app.getHttpAdapter().getInstance();
  fastifyInstance.server.emit('request', req, res);
});

export default server;
