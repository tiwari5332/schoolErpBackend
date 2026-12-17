import 'reflect-metadata';
import { describe, it, expect, vi } from 'vitest';
import { ArgumentsHost } from '@nestjs/common';
import { normalizeRuntimeDatabaseUrl, sanitizeDatabaseHost } from '../src/config/env.config';
import { PrismaService, isTransientConnectionError } from '../src/infra/db/prisma.service';
import { GlobalExceptionFilter } from '../src/common/exception.filter';
import { TokenService } from '../src/modules/auth/token.service';
import { IdGenerator } from '../src/common/id.generator';
import { TwoFactorService } from '../src/modules/auth/two-factor.service';
import { Clock } from '../src/common/clock';
import { generateSync } from '../src/common/totp';

describe('Database Pooling, Reconnect Resilience & Auth Fast-Path Tests', () => {
  it('rewrites unpooled Neon endpoints to -pooler with pgbouncer and timeout tuning while preserving credentials', () => {
    const raw =
      'postgresql://user_abc:s3cr3t_pass@ep-purple-dew-b58oplfu.c-7.us-east-2.aws.neon.tech/neondb?sslmode=require';
    const normalized = normalizeRuntimeDatabaseUrl(raw, 'production');
    const url = new URL(normalized);

    expect(url.hostname).toBe('ep-purple-dew-b58oplfu-pooler.c-7.us-east-2.aws.neon.tech');
    expect(url.username).toBe('user_abc');
    expect(url.password).toBe('s3cr3t_pass');
    expect(url.searchParams.get('sslmode')).toBe('require');
    expect(url.searchParams.get('pgbouncer')).toBe('true');
    expect(url.searchParams.get('connect_timeout')).toBe('20');
    expect(url.searchParams.get('pool_timeout')).toBe('30');
    expect(url.searchParams.get('connection_limit')).toBe('5');
    expect(sanitizeDatabaseHost(normalized)).toBe(
      'ep-purple-dew-b58oplfu-pooler.c-7.us-east-2.aws.neon.tech',
    );
  });

  it('preserves higher timeout/connection_limit values and non-Neon URLs', () => {
    const alreadyTuned =
      'postgresql://u:p@ep-cool-pooler.us-east-2.aws.neon.tech/db?pgbouncer=true&connect_timeout=45&pool_timeout=60&connection_limit=20';
    const res = new URL(normalizeRuntimeDatabaseUrl(alreadyTuned, 'development'));
    expect(res.hostname).toBe('ep-cool-pooler.us-east-2.aws.neon.tech');
    expect(res.searchParams.get('connect_timeout')).toBe('45');
    expect(res.searchParams.get('pool_timeout')).toBe('60');
    expect(res.searchParams.get('connection_limit')).toBe('20');

    const local = 'postgresql://postgres:postgres@localhost:5432/school_erp';
    expect(normalizeRuntimeDatabaseUrl(local, 'development')).toBe(local);
  });

  it('coordinates single-flight reconnect on transient P1001 failures and detects transient errors', () => {
    expect(isTransientConnectionError({ code: 'P1001', message: "Can't reach database server" })).toBe(true);
    expect(isTransientConnectionError({ code: 'P2002', message: 'Unique constraint' })).toBe(false);

    // Ensure PrismaService class instantiates and middleware coordinates single-flight reconnect
    const svc = new PrismaService();
    let connectCalls = 0;
    svc.$connect = vi.fn(async () => {
      connectCalls += 1;
      await new Promise((r) => setTimeout(r, 20));
    }) as any;

    return Promise.all([
      (svc as any).ensureSingleFlightReconnect(),
      (svc as any).ensureSingleFlightReconnect(),
      (svc as any).ensureSingleFlightReconnect(),
    ]).then(() => {
      expect(connectCalls).toBe(1);
    });
  });

  it('maps unrecoverable Prisma transient errors to 503 SERVICE_UNAVAILABLE in GlobalExceptionFilter', () => {
    const filter = new GlobalExceptionFilter();
    const statusMock = vi.fn();
    const sendMock = vi.fn();
    const headerMock = vi.fn();

    statusMock.mockReturnValue({ send: sendMock });
    const host = {
      switchToHttp: () => ({
        getRequest: () => ({ headers: { 'x-request-id': 'req_test_503' } }),
        getResponse: () => ({ header: headerMock, status: statusMock }),
      }),
    } as unknown as ArgumentsHost;

    filter.catch(
      { code: 'P1001', message: "Can't reach database server at ep-purple-dew-b58oplfu.c-7.us-east-2.aws.neon.tech:5432" },
      host,
    );

    expect(statusMock).toHaveBeenCalledWith(503);
    expect(sendMock).toHaveBeenCalledWith({
      success: false,
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Database temporarily unavailable. Please retry shortly.',
      },
      requestId: 'req_test_503',
    });
  });

  it('mints refresh tokens without DB sequence round-trips and avoids duplicate user queries during 2FA verifyLoginOtp', async () => {
    const nextIdSpy = vi.fn();
    const userFindUniqueSpy = vi.fn();
    const userUpdateSpy = vi.fn();
    const refreshCreateSpy = vi.fn();

    let enrollmentSecret = '';
    const userRecord: any = {
      id: 'usr_fast_1',
      tenantId: 'ten_1',
      name: 'Fast Admin',
      email: 'fast@school.edu',
      phone: '9999999999',
      roleId: 'role_admin',
      roleKey: 'ADMIN',
      roleName: 'Admin',
      status: 'ACTIVE',
      twoFactorEnabled: false,
      twoFactorSecretEncrypted: null,
      twoFactorPendingSecretEncrypted: null,
      lastTotpStep: null,
      mustChangePassword: false,
      createdAt: new Date(),
      role: { id: 'role_admin', key: 'ADMIN', name: 'Admin', permissions: ['dashboard.view'] },
      tenant: {
        id: 'ten_1',
        name: 'Fast School',
        slug: 'fast-school',
        email: 'info@fast.edu',
        status: 'ACTIVE',
        createdAt: new Date(),
      },
    };
    const challenges: any[] = [];

    const mockPrisma: any = {
      user: {
        findUnique: async (args: any) => {
          userFindUniqueSpy(args);
          return args?.where?.id === userRecord.id ? { ...userRecord } : null;
        },
        update: async ({ data }: any) => {
          userUpdateSpy(data);
          Object.assign(userRecord, data);
          return userRecord;
        },
      },
      twoFactorChallenge: {
        create: async ({ data }: any) => {
          const rec = { id: `ch_${challenges.length + 1}`, consumedAt: null, lockedUntil: null, ...data };
          challenges.push(rec);
          return rec;
        },
        findUnique: async ({ where }: any) => challenges.find((c) => c.tokenHash === where.tokenHash) || null,
        updateMany: async ({ where, data }: any) => {
          const hit = challenges.find((c) => c.id === where.id && c.consumedAt === null);
          if (!hit) return { count: 0 };
          Object.assign(hit, data);
          return { count: 1 };
        },
      },
      twoFactorRecoveryCode: {
        deleteMany: async () => ({ count: 0 }),
        createMany: async () => ({ count: 8 }),
      },
      refreshToken: {
        create: async ({ data }: any) => {
          refreshCreateSpy(data);
          return data;
        },
      },
      subscription: {
        findFirst: async () => null,
      },
      auditLog: {
        create: async () => ({}),
      },
    };

    const idGen = new IdGenerator(mockPrisma);
    idGen.nextId = nextIdSpy;
    const tokenService = new TokenService(mockPrisma, idGen);
    const twoFactor = new TwoFactorService(mockPrisma, idGen, tokenService);

    const enrollStart = await twoFactor.startEnrollment(userRecord.id);
    enrollmentSecret = enrollStart.manualEntryKey;
    const enrollOtp = generateSync({ secret: enrollmentSecret });
    userRecord.lastTotpStep = null;
    await twoFactor.verifyEnrollment(userRecord.id, enrollOtp);

    // Simulate next 30s time step before login OTP test
    userRecord.lastTotpStep = null;
    const loginChallenge = await twoFactor.createLoginChallenge(
      { id: userRecord.id, tenantId: userRecord.tenantId, roleKey: 'ADMIN' },
      'LOGIN_OTP',
      false,
    );

    userFindUniqueSpy.mockClear();
    userUpdateSpy.mockClear();
    nextIdSpy.mockClear();
    refreshCreateSpy.mockClear();

    const loginOtp = generateSync({ secret: enrollmentSecret });
    const session = await twoFactor.verifyLoginOtp(loginChallenge.challengeToken, loginOtp);

    expect(session.accessToken).toBeTruthy();
    expect(session.refreshToken).toBeTruthy();
    // Critical performance assertions: 1 user lookup, 1 combined user update, 0 saas_id_sequences nextId calls
    expect(userFindUniqueSpy).toHaveBeenCalledTimes(1);
    expect(userUpdateSpy).toHaveBeenCalledTimes(1);
    expect(nextIdSpy).toHaveBeenCalledTimes(0);
    expect(refreshCreateSpy).toHaveBeenCalledTimes(1);
    expect(refreshCreateSpy.mock.calls[0][0].id).toMatch(/^RT-/);
    expect(refreshCreateSpy.mock.calls[0][0].familyId).toMatch(/^RTF-/);
    void Clock;
  });
});
