import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import crypto from 'crypto';
import argon2 from 'argon2';
import QRCode from 'qrcode';
import { generateSecret, generateURI, verifySync } from '../../common/totp';
import { PrismaService } from '../../infra/db/prisma.service';
import { RedisService } from '../../infra/cache/redis.service';
import { IdGenerator } from '../../common/id.generator';
import { DomainError } from '../../common/domain.error';
import { env } from '../../config/env.config';
import { TokenService } from './token.service';
import {
  decryptTotpSecret,
  encryptTotpSecret,
  generateRecoveryCodes,
  hashChallengeToken,
  hashRecoveryCode,
  isAdminMandatory2FA,
  isRecoveryApproverForTarget,
} from './two-factor-crypto';

const MAX_ATTEMPTS = 5;
const LOCKOUT_SECONDS = 15 * 60;
const LOGIN_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const ENROLL_CHALLENGE_TTL_MS = 10 * 60 * 1000;
const MAX_MEMORY_RATE_ENTRIES = 10_000;

@Injectable()
export class TwoFactorService implements OnModuleInit {
  private readonly logger = new Logger(TwoFactorService.name);
  private readonly memoryRateStore = new Map<string, { count: number; lockedUntil?: number; expiresAt: number }>();
  private schemaEnsured = false;
  private schemaPromise: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly idGen: IdGenerator,
    private readonly tokenService: TokenService,
    @Optional() private readonly redis?: RedisService,
  ) { }

  async onModuleInit() {
    if (process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL)) {
      void this.ensureTwoFactorSchema();
      return;
    }
    await this.ensureTwoFactorSchema();
  }

  async ensureTwoFactorSchema() {
    if (this.schemaEnsured) return;
    if (!this.prisma?.$executeRawUnsafe) {
      this.schemaEnsured = true;
      return;
    }
    if (this.schemaPromise) return this.schemaPromise;
    this.schemaPromise = (async () => {
      try {
        if (typeof this.prisma.$queryRawUnsafe === 'function') {
          const check = await this.prisma.$queryRawUnsafe<Array<{ ready?: boolean }>>(
            `SELECT (
              to_regclass('public.two_factor_recovery_codes') IS NOT NULL AND
              to_regclass('public.two_factor_challenges') IS NOT NULL AND
              to_regclass('public.two_factor_recovery_requests') IS NOT NULL AND
              EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = current_schema()
                  AND table_name = 'users'
                  AND column_name = 'two_factor_enabled'
              )
            ) AS ready`,
          ).catch(() => []);
          if (Array.isArray(check) && check[0]?.ready === true) {
            this.schemaEnsured = true;
            return;
          }
        }

        await this.prisma.$executeRawUnsafe(`
          ALTER TABLE users
            ADD COLUMN IF NOT EXISTS two_factor_enabled BOOLEAN NOT NULL DEFAULT false,
            ADD COLUMN IF NOT EXISTS two_factor_secret_encrypted TEXT,
            ADD COLUMN IF NOT EXISTS two_factor_pending_secret_encrypted TEXT,
            ADD COLUMN IF NOT EXISTS last_totp_step INTEGER,
            ADD COLUMN IF NOT EXISTS two_factor_enabled_at TIMESTAMP(3);
        `);
        await Promise.all([
          this.prisma.$executeRawUnsafe(`
            CREATE TABLE IF NOT EXISTS two_factor_recovery_codes (
              id VARCHAR(64) PRIMARY KEY,
              user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
              code_hash VARCHAR(255) NOT NULL,
              used_at TIMESTAMP(3),
              created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
          `),
          this.prisma.$executeRawUnsafe(`
            CREATE TABLE IF NOT EXISTS two_factor_challenges (
              id VARCHAR(64) PRIMARY KEY,
              user_id VARCHAR(64) NOT NULL,
              tenant_id VARCHAR(64),
              purpose VARCHAR(32) NOT NULL,
              token_hash VARCHAR(255) NOT NULL UNIQUE,
              remember_me BOOLEAN NOT NULL DEFAULT false,
              attempts INTEGER NOT NULL DEFAULT 0,
              locked_until TIMESTAMP(3),
              expires_at TIMESTAMP(3) NOT NULL,
              consumed_at TIMESTAMP(3),
              created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
          `),
          this.prisma.$executeRawUnsafe(`
            CREATE TABLE IF NOT EXISTS two_factor_recovery_requests (
              id VARCHAR(64) PRIMARY KEY,
              target_user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
              initiated_by_user_id VARCHAR(64),
              tenant_id VARCHAR(64),
              action VARCHAR(64) NOT NULL,
              reason TEXT NOT NULL,
              status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
              approved_by VARCHAR(64),
              review_note TEXT,
              created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
              completed_at TIMESTAMP(3)
            );
          `),
        ]);
        await Promise.all([
          this.prisma.$executeRawUnsafe(`
            CREATE INDEX IF NOT EXISTS idx_two_factor_recovery_codes_user ON two_factor_recovery_codes(user_id);
          `),
          this.prisma.$executeRawUnsafe(`
            CREATE INDEX IF NOT EXISTS idx_two_factor_recovery_codes_user_hash ON two_factor_recovery_codes(user_id, code_hash);
          `),
          this.prisma.$executeRawUnsafe(`
            CREATE INDEX IF NOT EXISTS idx_two_factor_challenges_user ON two_factor_challenges(user_id);
          `),
          this.prisma.$executeRawUnsafe(`
            CREATE INDEX IF NOT EXISTS idx_two_factor_recovery_requests_target ON two_factor_recovery_requests(target_user_id);
          `),
          this.prisma.$executeRawUnsafe(`
            CREATE INDEX IF NOT EXISTS idx_two_factor_recovery_requests_tenant_status ON two_factor_recovery_requests(tenant_id, status);
          `),
        ]);
        this.schemaEnsured = true;
      } catch (err: any) {
        this.logger.warn(`2FA schema check skipped: ${err?.message || err}`);
      } finally {
        this.schemaPromise = null;
      }
    })();
    return this.schemaPromise;
  }

  private async checkLockout(userId: string): Promise<void> {
    const key = `2fa:lock:${userId}`;
    const now = Date.now();
    try {
      if (this.redis) {
        const data = await this.redis.get<{ count: number; lockedUntil?: number }>(key);
        if (data?.lockedUntil && data.lockedUntil > now) {
          throw new DomainError(
            'RATE_LIMITED',
            'Too many invalid 2FA attempts. Account verification temporarily locked for 15 minutes.',
          );
        }
      }
    } catch (err) {
      if (err instanceof DomainError) throw err;
    }

    const mem = this.memoryRateStore.get(key);
    if (mem) {
      if (mem.expiresAt <= now) {
        this.memoryRateStore.delete(key);
      } else if (mem.lockedUntil && mem.lockedUntil > now) {
        throw new DomainError(
          'RATE_LIMITED',
          'Too many invalid 2FA attempts. Account verification temporarily locked for 15 minutes.',
        );
      }
    }
  }

  private pruneMemoryRateStore(now: number) {
    if (this.memoryRateStore.size < MAX_MEMORY_RATE_ENTRIES) return;
    for (const [entryKey, entryVal] of this.memoryRateStore.entries()) {
      if (entryVal.expiresAt <= now) {
        this.memoryRateStore.delete(entryKey);
      }
      if (this.memoryRateStore.size < MAX_MEMORY_RATE_ENTRIES) break;
    }
    while (this.memoryRateStore.size >= MAX_MEMORY_RATE_ENTRIES) {
      const oldestKey = this.memoryRateStore.keys().next().value;
      if (!oldestKey) break;
      this.memoryRateStore.delete(oldestKey);
    }
  }

  private async recordFailure(userId: string): Promise<void> {
    const key = `2fa:lock:${userId}`;
    const now = Date.now();
    this.pruneMemoryRateStore(now);
    const existing = this.memoryRateStore.get(key);
    const current = existing && existing.expiresAt > now ? existing : { count: 0 };
    const nextCount = current.count + 1;
    const nextState = {
      count: nextCount,
      lockedUntil: nextCount >= MAX_ATTEMPTS ? now + LOCKOUT_SECONDS * 1000 : undefined,
      expiresAt: now + LOCKOUT_SECONDS * 1000,
    };
    this.memoryRateStore.set(key, nextState);

    try {
      if (this.redis) {
        await this.redis.set(key, nextState, LOCKOUT_SECONDS);
      }
    } catch {
      // safe in-memory fallback
    }
  }

  private async clearFailures(userId: string): Promise<void> {
    const key = `2fa:lock:${userId}`;
    this.memoryRateStore.delete(key);
    try {
      if (this.redis) {
        await this.redis.del(key);
      }
    } catch {
      // ignore
    }
  }

  private async writeAuditLog(
    tenantId: string | null | undefined,
    userId: string | null,
    userName: string | null,
    action: string,
    entityId: string,
    changes: Record<string, any> = {},
  ): Promise<void> {
    if (!tenantId || !this.prisma.auditLog?.create) return;
    try {
      await this.prisma.auditLog.create({
        data: {
          id: `aud_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`,
          tenantId,
          userId,
          userName,
          action,
          entityType: 'USER_2FA',
          entityId,
          changes,
        },
      });
    } catch (err: any) {
      // do not block auth flow if audit log write is mocked/unavailable
      this.logger.warn(`2FA audit log skipped (${action}): ${err?.message || err}`);
    }
  }

  private verifyTotpCode(secret: string, rawOtp: string, lastTotpStep?: number | null): number {
    const token = String(rawOtp || '').replace(/\s+/g, '');
    if (!/^\d{6}$/.test(token)) {
      throw new DomainError('VALIDATION_ERROR', 'OTP must be a 6-digit numeric code');
    }
    const result = verifySync({
      token,
      secret,
      epochTolerance: 30,
    });
    if (!result || !result.valid) {
      throw new DomainError('UNAUTHENTICATED', 'Invalid authenticator OTP code');
    }
    const step = Number((result as any).timeStep);
    if (lastTotpStep !== null && lastTotpStep !== undefined && Number.isFinite(step) && step <= lastTotpStep) {
      throw new DomainError('UNAUTHENTICATED', 'This OTP code has already been used. Wait for the next 30-second code.');
    }
    return Number.isFinite(step) ? step : Math.floor(Date.now() / 30000);
  }

  async createLoginChallenge(
    user: { id: string; tenantId?: string | null; roleKey: string },
    purpose: 'LOGIN_OTP' | 'ENROLL_REQUIRED',
    rememberMe = false,
  ): Promise<{ challengeToken: string; expiresIn: number }> {
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashChallengeToken(rawToken);
    const ttlMs = purpose === 'ENROLL_REQUIRED' ? ENROLL_CHALLENGE_TTL_MS : LOGIN_CHALLENGE_TTL_MS;
    const expiresAt = new Date(Date.now() + ttlMs);

    await this.prisma.twoFactorChallenge.create({
      data: {

        userId: user.id,
        tenantId: user.tenantId || null,
        purpose,
        tokenHash,
        rememberMe: Boolean(rememberMe),
        attempts: 0,
        expiresAt,
      },
    });

    return {
      challengeToken: rawToken,
      expiresIn: Math.floor(ttlMs / 1000),
    };
  }

  private async getValidChallenge(challengeToken: string, expectedPurpose?: 'LOGIN_OTP' | 'ENROLL_REQUIRED') {
    const tokenHash = hashChallengeToken(challengeToken);
    const challenge = await this.prisma.twoFactorChallenge.findUnique({
      where: { tokenHash },
    });
    if (!challenge) {
      throw new DomainError('UNAUTHENTICATED', 'Invalid or expired 2FA challenge');
    }
    if (challenge.consumedAt) {
      throw new DomainError('UNAUTHENTICATED', 'This 2FA challenge has already been used. Please log in again.');
    }
    if (challenge.expiresAt < new Date()) {
      throw new DomainError('TOKEN_EXPIRED', '2FA challenge has expired. Please log in again.');
    }
    if (challenge.lockedUntil && challenge.lockedUntil > new Date()) {
      throw new DomainError('RATE_LIMITED', 'Challenge locked due to too many failed attempts. Please log in again later.');
    }
    if (expectedPurpose && challenge.purpose !== expectedPurpose) {
      throw new DomainError('FORBIDDEN', 'Challenge purpose mismatch');
    }
    return challenge;
  }

  private async consumeChallengeAtomically(challengeId: string): Promise<void> {
    const res = await this.prisma.twoFactorChallenge.updateMany({
      where: {
        id: challengeId,
        consumedAt: null,
        expiresAt: { gt: new Date() },
      },
      data: { consumedAt: new Date() },
    });
    if (res.count !== 1) {
      throw new DomainError('UNAUTHENTICATED', '2FA challenge is already consumed or expired');
    }
  }

  private async replaceRecoveryCodes(userId: string): Promise<string[]> {
    const plainCodes = generateRecoveryCodes(8);
    await this.prisma.twoFactorRecoveryCode.deleteMany({ where: { userId } });
    const records = plainCodes.map((code) => ({
      id: `tfr_${crypto.randomBytes(12).toString('hex')}`,
      userId,
      codeHash: hashRecoveryCode(code),
    }));
    const createManyFn = (this.prisma.twoFactorRecoveryCode as any).createMany;
    if (typeof createManyFn === 'function') {
      await createManyFn.call(this.prisma.twoFactorRecoveryCode, { data: records });
    } else {
      await Promise.all(
        records.map((data) => this.prisma.twoFactorRecoveryCode.create({ data })),
      );
    }
    return plainCodes;
  }

  async getStatus(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        roleKey: true,
        twoFactorEnabled: true,
        twoFactorEnabledAt: true,
        twoFactorPendingSecretEncrypted: true,
      },
    });
    if (!user) {
      throw new DomainError('UNAUTHENTICATED', 'User not found');
    }
    const unusedRecoveryCodesCount = await this.prisma.twoFactorRecoveryCode.count({
      where: { userId, usedAt: null },
    });
    return {
      twoFactorEnabled: Boolean(user.twoFactorEnabled),
      twoFactorPolicy: 'OPTIONAL',
      canDisable: true,
      twoFactorEnabledAt: user.twoFactorEnabledAt ? user.twoFactorEnabledAt.toISOString() : null,
      unusedRecoveryCodesCount,
      hasPendingSetup: Boolean(user.twoFactorPendingSecretEncrypted),
    };
  }

  async startEnrollment(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { tenant: true },
    });
    if (!user) {
      throw new DomainError('UNAUTHENTICATED', 'User not found');
    }

    const secret = generateSecret();
    const pendingEncrypted = encryptTotpSecret(secret);

    await this.prisma.user.update({
      where: { id: userId },
      data: { twoFactorPendingSecretEncrypted: pendingEncrypted },
    });

    const issuer = (env as any).TWO_FACTOR_ISSUER || 'EduTrio School ERP';
    const label = user.tenant?.name ? `${user.email} (${user.tenant.name})` : user.email;
    const otpauthUri = generateURI({
      issuer,
      label,
      secret,
    });
    const qrCodeDataUrl = await QRCode.toDataURL(otpauthUri);

    await this.writeAuditLog(user.tenantId, user.id, user.name, '2FA_ENROLL_STARTED', user.id);

    return {
      qrCodeDataUrl,
      manualEntryKey: secret,
      issuer,
      accountLabel: label,
    };
  }

  async verifyEnrollment(userId: string, otp: string) {
    const result = await this.verifyEnrollmentInternal(userId, otp);
    return {
      enabled: result.enabled,
      twoFactorEnabledAt: result.twoFactorEnabledAt,
      recoveryCodes: result.recoveryCodes,
    };
  }

  private async verifyEnrollmentInternal(userId: string, otp: string) {
    const [, user] = await Promise.all([
      this.checkLockout(userId),
      this.prisma.user.findUnique({ where: { id: userId }, include: { role: true, tenant: true } }),
    ]);
    if (!user) {
      throw new DomainError('UNAUTHENTICATED', 'User not found');
    }
    if (!user.twoFactorPendingSecretEncrypted) {
      throw new DomainError('VALIDATION_ERROR', 'No pending 2FA setup found. Start enrollment first.');
    }

    const plainPendingSecret = decryptTotpSecret(user.twoFactorPendingSecretEncrypted);
    let step: number;
    try {
      step = this.verifyTotpCode(plainPendingSecret, otp, user.lastTotpStep);
    } catch (err) {
      await this.recordFailure(userId);
      throw err;
    }

    const activeEncrypted = encryptTotpSecret(plainPendingSecret);
    const now = new Date();

    const [, recoveryCodes] = await Promise.all([
      this.clearFailures(userId),
      this.replaceRecoveryCodes(userId),
      this.prisma.user.update({
        where: { id: userId },
        data: {
          twoFactorEnabled: true,
          twoFactorSecretEncrypted: activeEncrypted,
          twoFactorPendingSecretEncrypted: null,
          lastTotpStep: step,
          twoFactorEnabledAt: now,
        },
      }),
      this.writeAuditLog(user.tenantId, user.id, user.name, '2FA_ENABLED', user.id),
    ]);

    return {
      enabled: true,
      twoFactorEnabledAt: now.toISOString(),
      recoveryCodes,
      user: {
        ...user,
        twoFactorEnabled: true,
        twoFactorSecretEncrypted: activeEncrypted,
        twoFactorPendingSecretEncrypted: null,
        lastTotpStep: step,
        twoFactorEnabledAt: now,
      },
    };
  }

  async disableTwoFactor(userId: string, password: string, otp: string) {
    await this.checkLockout(userId);
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new DomainError('UNAUTHENTICATED', 'User not found');
    }
    if (!user.twoFactorEnabled || !user.twoFactorSecretEncrypted) {
      throw new DomainError('VALIDATION_ERROR', 'Two-Factor Authentication is not currently enabled.');
    }

    const passwordValid = await argon2.verify(user.passwordHash, password);
    if (!passwordValid) {
      throw new DomainError('UNAUTHENTICATED', 'Invalid password');
    }

    const secret = decryptTotpSecret(user.twoFactorSecretEncrypted);
    try {
      this.verifyTotpCode(secret, otp, user.lastTotpStep);
    } catch (err) {
      await this.recordFailure(userId);
      throw err;
    }

    await this.clearFailures(userId);
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        twoFactorEnabled: false,
        twoFactorSecretEncrypted: null,
        twoFactorPendingSecretEncrypted: null,
        lastTotpStep: null,
        twoFactorEnabledAt: null,
      },
    });
    await this.prisma.twoFactorRecoveryCode.deleteMany({ where: { userId } });
    await this.writeAuditLog(user.tenantId, user.id, user.name, '2FA_DISABLED', user.id);

    return { disabled: true };
  }

  async resetStaffAuthenticator(userId: string, password: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new DomainError('UNAUTHENTICATED', 'User not found');
    }
    const passwordValid = await argon2.verify(user.passwordHash, password);
    if (!passwordValid) {
      throw new DomainError('UNAUTHENTICATED', 'Invalid password');
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        twoFactorEnabled: false,
        twoFactorSecretEncrypted: null,
        twoFactorPendingSecretEncrypted: null,
        lastTotpStep: null,
        twoFactorEnabledAt: null,
      },
    });
    await this.prisma.twoFactorRecoveryCode.deleteMany({ where: { userId } });
    await this.prisma.refreshToken.updateMany({
      where: { userId },
      data: { isRevoked: true },
    });
    await this.writeAuditLog(user.tenantId, user.id, user.name, '2FA_STAFF_SELF_RESET', user.id);

    return this.startEnrollment(userId);
  }

  async regenerateRecoveryCodes(userId: string, password: string, otp: string) {
    await this.checkLockout(userId);
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new DomainError('UNAUTHENTICATED', 'User not found');
    }
    if (!user.twoFactorEnabled || !user.twoFactorSecretEncrypted) {
      throw new DomainError('VALIDATION_ERROR', 'Enable 2FA before regenerating recovery codes.');
    }
    const passwordValid = await argon2.verify(user.passwordHash, password);
    if (!passwordValid) {
      throw new DomainError('UNAUTHENTICATED', 'Invalid password');
    }

    const secret = decryptTotpSecret(user.twoFactorSecretEncrypted);
    let step: number;
    try {
      step = this.verifyTotpCode(secret, otp, user.lastTotpStep);
    } catch (err) {
      await this.recordFailure(userId);
      throw err;
    }

    await this.clearFailures(userId);
    await this.prisma.user.update({
      where: { id: userId },
      data: { lastTotpStep: step },
    });

    const recoveryCodes = await this.replaceRecoveryCodes(userId);
    await this.writeAuditLog(user.tenantId, user.id, user.name, '2FA_RECOVERY_CODES_REGENERATED', user.id);

    return { recoveryCodes };
  }

  async startEnrollmentFromChallenge(challengeToken: string) {
    const challenge = await this.getValidChallenge(challengeToken, 'ENROLL_REQUIRED');
    return this.startEnrollment(challenge.userId);
  }

  async verifyEnrollmentFromChallenge(challengeToken: string, otp: string) {
    const challenge = await this.getValidChallenge(challengeToken, 'ENROLL_REQUIRED');
    const enrollResult = await this.verifyEnrollmentInternal(challenge.userId, otp);
    const tenantForSub = challenge.tenantId || enrollResult.user?.tenantId;
    const [, preloadedSub] = await Promise.all([
      this.consumeChallengeAtomically(challenge.id),
      tenantForSub
        ? this.prisma.subscription.findFirst({
            where: { tenantId: tenantForSub },
            orderBy: { createdAt: 'desc' },
          })
        : Promise.resolve(null),
    ]);

    const loginPayload = await this.issueSessionForVerifiedUser(
      enrollResult.user || challenge.userId,
      challenge.rememberMe,
      { preloadedSub },
    );
    return {
      ...loginPayload,
      recoveryCodes: enrollResult.recoveryCodes,
    };
  }

  async verifyLoginOtp(challengeToken: string, otp: string) {
    const challenge = await this.getValidChallenge(challengeToken, 'LOGIN_OTP');
    const [, user] = await Promise.all([
      this.checkLockout(challenge.userId),
      this.prisma.user.findUnique({
        where: { id: challenge.userId },
        include: { role: true, tenant: true },
      }),
    ]);
    if (!user || !user.twoFactorEnabled || !user.twoFactorSecretEncrypted) {
      throw new DomainError('UNAUTHENTICATED', '2FA is not configured for this account');
    }

    const secret = decryptTotpSecret(user.twoFactorSecretEncrypted);
    let step: number;
    try {
      step = this.verifyTotpCode(secret, otp, user.lastTotpStep);
    } catch (err) {
      const nextAttempts = challenge.attempts + 1;
      await Promise.all([
        this.recordFailure(user.id),
        this.prisma.twoFactorChallenge.update({
          where: { id: challenge.id },
          data: {
            attempts: nextAttempts,
            lockedUntil: nextAttempts >= MAX_ATTEMPTS ? new Date(Date.now() + LOCKOUT_SECONDS * 1000) : null,
          },
        }),
      ]);
      throw err;
    }

    const tenantForSub = user.tenantId || challenge.tenantId;
    const [, preloadedSub] = await Promise.all([
      this.consumeChallengeAtomically(challenge.id),
      tenantForSub
        ? this.prisma.subscription.findFirst({
            where: { tenantId: tenantForSub },
            orderBy: { createdAt: 'desc' },
          })
        : Promise.resolve(null),
    ]);

    return this.issueSessionForVerifiedUser(user, challenge.rememberMe, {
      preloadedSub,
      userUpdateData: { lastTotpStep: step },
      clearLockoutUserId: user.id,
      auditAction: '2FA_LOGIN_VERIFIED',
    });
  }

  async verifyLoginRecoveryCode(challengeToken: string, recoveryCode: string) {
    const challenge = await this.getValidChallenge(challengeToken, 'LOGIN_OTP');
    const [, user] = await Promise.all([
      this.checkLockout(challenge.userId),
      this.prisma.user.findUnique({
        where: { id: challenge.userId },
        include: { role: true, tenant: true },
      }),
    ]);
    if (!user || !user.twoFactorEnabled) {
      throw new DomainError('UNAUTHENTICATED', '2FA is not configured for this account');
    }

    const codeHash = hashRecoveryCode(recoveryCode);
    const consumed = await this.prisma.twoFactorRecoveryCode.updateMany({
      where: {
        userId: user.id,
        codeHash,
        usedAt: null,
      },
      data: { usedAt: new Date() },
    });

    if (consumed.count !== 1) {
      const nextAttempts = challenge.attempts + 1;
      await Promise.all([
        this.recordFailure(user.id),
        this.prisma.twoFactorChallenge.update({
          where: { id: challenge.id },
          data: {
            attempts: nextAttempts,
            lockedUntil: nextAttempts >= MAX_ATTEMPTS ? new Date(Date.now() + LOCKOUT_SECONDS * 1000) : null,
          },
        }),
      ]);
      throw new DomainError('UNAUTHENTICATED', 'Invalid or already used recovery code');
    }

    const tenantForSub = user.tenantId || challenge.tenantId;
    const [, remainingRecoveryCodes, preloadedSub] = await Promise.all([
      this.consumeChallengeAtomically(challenge.id),
      this.prisma.twoFactorRecoveryCode.count({
        where: { userId: user.id, usedAt: null },
      }),
      tenantForSub
        ? this.prisma.subscription.findFirst({
            where: { tenantId: tenantForSub },
            orderBy: { createdAt: 'desc' },
          })
        : Promise.resolve(null),
    ]);

    const loginPayload = await this.issueSessionForVerifiedUser(user, challenge.rememberMe, {
      preloadedSub,
      clearLockoutUserId: user.id,
      auditAction: '2FA_RECOVERY_CODE_USED',
      auditChanges: { remainingRecoveryCodes },
    });
    return {
      ...loginPayload,
      usedRecoveryCode: true,
      remainingRecoveryCodes,
    };
  }

  private async issueSessionForVerifiedUser(
    userOrId: string | any,
    rememberMe: boolean,
    opts?: {
      preloadedSub?: any;
      userUpdateData?: Record<string, any>;
      clearLockoutUserId?: string;
      auditAction?: string;
      auditChanges?: Record<string, any>;
    },
  ) {
    const user =
      typeof userOrId === 'string'
        ? await this.prisma.user.findUnique({
            where: { id: userOrId },
            include: { role: true, tenant: true },
          })
        : userOrId;
    if (!user) {
      throw new DomainError('UNAUTHENTICATED', 'User not found');
    }

    const now = new Date();
    const permissions = Array.isArray(user.role?.permissions) ? (user.role.permissions as string[]) : [];

    const [, tokens, fetchedSub] = await Promise.all([
      this.prisma.user.update({
        where: { id: user.id },
        data: { lastLoginAt: now, ...(opts?.userUpdateData || {}) },
      }),
      this.tokenService.createTokenPair(
        {
          id: user.id,
          tenantId: user.tenantId,
          schoolId: user.tenantId,
          roleId: user.roleId,
          roleKey: (user.role as any)?.key || user.roleKey,
          roleName: user.roleName || (user.role as any)?.name || 'User',
          linkedStaffId: (user as any).linkedStaffId || null,
          permissions,
          twoFactorVerified: true,
        },
        rememberMe,
      ),
      opts && 'preloadedSub' in opts
        ? Promise.resolve(opts.preloadedSub)
        : user.tenantId
          ? this.prisma.subscription.findFirst({
              where: { tenantId: user.tenantId },
              orderBy: { createdAt: 'desc' },
            })
          : Promise.resolve(null),
      opts?.clearLockoutUserId ? this.clearFailures(opts.clearLockoutUserId) : Promise.resolve(),
      opts?.auditAction
        ? this.writeAuditLog(
            user.tenantId,
            user.id,
            user.name,
            opts.auditAction,
            user.id,
            opts.auditChanges || {},
          )
        : Promise.resolve(),
    ]);

    let subscription: any = null;
    if (user.tenantId) {
      const sub = fetchedSub;
      subscription = sub
        ? {
          status: sub.status,
          trialEndsAt: sub.trialEndsAt ? sub.trialEndsAt.toISOString().slice(0, 10) : null,
        }
        : {
          status: user.tenant?.status || 'TRIAL',
          trialEndsAt: null,
        };
    }

    return {
      token: tokens.accessToken,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresIn: tokens.expiresIn,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone || null,
        avatarUrl: user.avatarUrl || null,
        roleId: user.roleId,
        roleKey: user.roleKey,
        roleName: user.roleName || user.role?.name || 'User',
        status: user.status,
        linkedStaffId: user.linkedStaffId || null,
        linkedStudentIds: Array.isArray(user.linkedStudentIds) ? user.linkedStudentIds : [],
        twoFactorEnabled: Boolean(user.twoFactorEnabled),
        twoFactorPolicy: 'OPTIONAL',
        lastLoginAt: now.toISOString(),
        createdAt: user.createdAt.toISOString(),
      },
      tenant: user.tenant
        ? {
          id: user.tenant.id,
          name: user.tenant.name,
          slug: user.tenant.slug,
          logoUrl: user.tenant.logoUrl || null,
          brandColor: user.tenant.brandColor || '#4F46E5',
          board: user.tenant.board || 'CBSE',
          udiseCode: user.tenant.udiseCode || null,
          address: user.tenant.address || null,
          phone: user.tenant.phone || null,
          email: user.tenant.email,
          timezone: user.tenant.timezone || 'Asia/Kolkata',
          currency: user.tenant.currency || 'INR',
          status: user.tenant.status || 'ACTIVE',
          createdAt: user.tenant.createdAt.toISOString(),
        }
        : null,
      permissions,
      subscription,
      mustChangePassword: user.mustChangePassword,
    };
  }

  // ----------------------------------------------------
  // LOST PHONE ADMINISTRATIVE RECOVERY WORKFLOW
  // ----------------------------------------------------

  async submitRecoveryRequest(dto: {
    identifier: string;
    password: string;
    tenantSlug?: string;
    tenantId?: string;
    reason: string;
  }) {
    let tenantId = dto.tenantId;
    if (!tenantId && dto.tenantSlug) {
      const tenant = await this.prisma.tenant.findFirst({
        where: { OR: [{ slug: dto.tenantSlug }, { id: dto.tenantSlug }] },
      });
      tenantId = tenant?.id;
    }

    const user = await this.prisma.user.findFirst({
      where: {
        OR: [{ email: dto.identifier }, { phone: dto.identifier }],
        ...(tenantId ? { tenantId } : {}),
      },
    });
    if (!user) {
      throw new DomainError('UNAUTHENTICATED', 'Invalid credentials');
    }

    const passwordValid = await argon2.verify(user.passwordHash, dto.password);
    if (!passwordValid) {
      throw new DomainError('UNAUTHENTICATED', 'Invalid credentials');
    }

    const action = isAdminMandatory2FA(user.roleKey)
      ? 'ADMIN_LOST_PHONE_RESET'
      : 'STAFF_LOST_PHONE_RESET';

    const request = await this.prisma.twoFactorRecoveryRequest.create({
      data: {
        id: crypto.randomUUID(),
        targetUserId: user.id,
        initiatedByUserId: user.id,
        tenantId: user.tenantId || null,
        action,
        reason: dto.reason,
        status: 'PENDING',
      },
    });

    await this.writeAuditLog(user.tenantId, user.id, user.name, '2FA_RECOVERY_REQUEST_SUBMITTED', request.id, {
      action,
      targetUserId: user.id,
    });

    return {
      id: request.id,
      status: request.status,
      action: request.action,
      createdAt: request.createdAt.toISOString(),
      message: isAdminMandatory2FA(user.roleKey)
        ? 'Recovery request submitted for Platform Security / Super Admin approval.'
        : 'Recovery request submitted for School Administrator approval.',
    };
  }

  async listRecoveryRequests(actor: { userId: string; roleKey?: string; tenantId?: string }) {
    const role = String(actor.roleKey || '').toUpperCase();
    const where: any = {};

    if (role === 'PLATFORM_OWNER') {
      // Platform owner can review all recovery requests
    } else if (isAdminMandatory2FA(role)) {
      where.tenantId = actor.tenantId;
    } else {
      where.targetUserId = actor.userId;
    }

    const items = await this.prisma.twoFactorRecoveryRequest.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        targetUser: {
          select: { id: true, name: true, email: true, roleKey: true, tenantId: true },
        },
      },
    });

    return {
      items: items.map((r: any) => ({
        id: r.id,
        targetUserId: r.targetUserId,
        targetUserName: r.targetUser?.name || null,
        targetUserEmail: r.targetUser?.email || null,
        targetRoleKey: r.targetUser?.roleKey || null,
        tenantId: r.tenantId,
        action: r.action,
        reason: r.reason,
        status: r.status,
        approvedBy: r.approvedBy,
        reviewNote: r.reviewNote,
        createdAt: r.createdAt.toISOString(),
        completedAt: r.completedAt ? r.completedAt.toISOString() : null,
      })),
    };
  }

  async decideRecoveryRequest(
    actor: { userId: string; roleKey?: string; tenantId?: string },
    requestId: string,
    decision: 'APPROVED' | 'REJECTED',
    reviewNote?: string,
  ) {
    const req = await this.prisma.twoFactorRecoveryRequest.findUnique({
      where: { id: requestId },
      include: { targetUser: true },
    });
    if (!req) {
      throw new DomainError('NOT_FOUND', 'Recovery request not found');
    }
    if (req.status !== 'PENDING') {
      throw new DomainError('CONFLICT', `Recovery request is already ${req.status}`);
    }

    const authorized = isRecoveryApproverForTarget(
      actor.userId,
      actor.roleKey,
      actor.tenantId,
      req.targetUserId,
      req.targetUser?.roleKey,
      req.targetUser?.tenantId,
    );
    if (!authorized) {
      throw new DomainError(
        'FORBIDDEN',
        'You are not authorized to approve or reject this 2FA recovery request.',
      );
    }

    const now = new Date();
    if (decision === 'REJECTED') {
      const updated = await this.prisma.twoFactorRecoveryRequest.update({
        where: { id: requestId },
        data: {
          status: 'REJECTED',
          approvedBy: actor.userId,
          reviewNote: reviewNote || null,
          completedAt: now,
        },
      });
      await this.writeAuditLog(req.tenantId, actor.userId, null, '2FA_RECOVERY_REJECTED', requestId, {
        targetUserId: req.targetUserId,
      });
      return { id: updated.id, status: updated.status };
    }

    // APPROVED -> Invalidate old 2FA secret, recovery codes, and all active refresh tokens
    await this.prisma.user.update({
      where: { id: req.targetUserId },
      data: {
        twoFactorEnabled: false,
        twoFactorSecretEncrypted: null,
        twoFactorPendingSecretEncrypted: null,
        lastTotpStep: null,
        twoFactorEnabledAt: null,
      },
    });
    await this.prisma.twoFactorRecoveryCode.deleteMany({
      where: { userId: req.targetUserId },
    });
    await this.prisma.refreshToken.updateMany({
      where: { userId: req.targetUserId },
      data: { isRevoked: true },
    });

    const completed = await this.prisma.twoFactorRecoveryRequest.update({
      where: { id: requestId },
      data: {
        status: 'COMPLETED',
        approvedBy: actor.userId,
        reviewNote: reviewNote || null,
        completedAt: now,
      },
    });

    await this.writeAuditLog(req.tenantId, actor.userId, null, '2FA_RECOVERY_APPROVED_AND_RESET', requestId, {
      targetUserId: req.targetUserId,
      targetRoleKey: req.targetUser?.roleKey,
    });

    return {
      id: completed.id,
      status: completed.status,
      completedAt: now.toISOString(),
      message: '2FA reset completed. All active sessions revoked; user must re-enroll on next login.',
    };
  }
}
