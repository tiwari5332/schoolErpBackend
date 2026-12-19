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

function toDateOrNull(v: any): Date | null {
  if (!v) return null;
  return v instanceof Date ? v : new Date(v);
}

function parseJsonVal<T>(v: any, fallback: T): T {
  if (v === undefined || v === null) return fallback;
  if (typeof v === 'string') {
    try {
      return JSON.parse(v) as T;
    } catch {
      return fallback;
    }
  }
  return v as T;
}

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

    if (typeof (this.prisma as any)?.queryFast === 'function') {
      const challengeId = crypto.randomUUID();
      const fastRes = await (this.prisma as any).queryFast(
        `INSERT INTO two_factor_challenges (
           id, user_id, tenant_id, purpose, token_hash, remember_me, attempts, expires_at, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, 0, $7, NOW())`,
        [
          challengeId,
          user.id,
          user.tenantId || null,
          purpose,
          tokenHash,
          Boolean(rememberMe),
          expiresAt,
        ],
      );
      if (fastRes !== null) {
        return {
          challengeToken: rawToken,
          expiresIn: Math.floor(ttlMs / 1000),
        };
      }
    }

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

  private validateChallengeRecord(challenge: any, expectedPurpose?: 'LOGIN_OTP' | 'ENROLL_REQUIRED') {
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

  private async fetchFastChallengeAndUserBundle(
    challengeToken: string,
    expectedPurpose?: 'LOGIN_OTP' | 'ENROLL_REQUIRED',
  ): Promise<{ challenge: any; user: any; preloadedSub: any } | null> {
    if (typeof (this.prisma as any)?.queryFast !== 'function') {
      return null;
    }
    const tokenHash = hashChallengeToken(challengeToken);
    const rows = await (this.prisma as any).queryFast(
      `SELECT
         ch.id AS ch_id, ch.user_id AS ch_user_id, ch.tenant_id AS ch_tenant_id,
         ch.purpose AS ch_purpose, ch.remember_me AS ch_remember_me, ch.attempts AS ch_attempts,
         ch.locked_until AS ch_locked_until, ch.expires_at AS ch_expires_at, ch.consumed_at AS ch_consumed_at,
         u.id AS u_id, u.tenant_id AS u_tenant_id, u.name AS u_name, u.email AS u_email, u.phone AS u_phone,
         u.avatar_url AS u_avatar_url, u.role_id AS u_role_id, u.role_key AS u_role_key, u.role_name AS u_role_name,
         u.status AS u_status, u.must_change_password AS u_must_change_password, u.linked_staff_id AS u_linked_staff_id,
         u.linked_student_ids AS u_linked_student_ids, u.two_factor_enabled AS u_two_factor_enabled,
         u.two_factor_secret_encrypted AS u_two_factor_secret_encrypted,
         u.last_totp_step AS u_last_totp_step, u.created_at AS u_created_at,
         r.key AS r_key, r.name AS r_name, r.permissions AS r_permissions,
         t.id AS t_id, t.name AS t_name, t.slug AS t_slug, t.logo_url AS t_logo_url,
         t.brand_color AS t_brand_color, t.board AS t_board, t.udise_code AS t_udise_code,
         t.address AS t_address, t.phone AS t_phone, t.email AS t_email,
         t.timezone AS t_timezone, t.currency AS t_currency, t.status AS t_status, t.created_at AS t_created_at,
         sub.status AS sub_status, sub.trial_ends_at AS sub_trial_ends_at
       FROM two_factor_challenges ch
       LEFT JOIN users u ON u.id = ch.user_id
       LEFT JOIN tenant_roles r ON r.id = u.role_id
       LEFT JOIN tenants t ON t.id = u.tenant_id
       LEFT JOIN LATERAL (
         SELECT sb.status, sb.trial_ends_at
         FROM subscriptions sb
         WHERE sb.tenant_id = COALESCE(u.tenant_id, ch.tenant_id)
         ORDER BY sb.created_at DESC
         LIMIT 1
       ) sub ON COALESCE(u.tenant_id, ch.tenant_id) IS NOT NULL
       WHERE ch.token_hash = $1
       LIMIT 1`,
      [tokenHash],
    );

    if (!Array.isArray(rows)) {
      return null;
    }

    const row = rows[0];
    if (!row?.ch_id) {
      throw new DomainError('UNAUTHENTICATED', 'Invalid or expired 2FA challenge');
    }

    const challenge = this.validateChallengeRecord(
      {
        id: row.ch_id,
        userId: row.ch_user_id,
        tenantId: row.ch_tenant_id ?? null,
        purpose: row.ch_purpose,
        rememberMe: Boolean(row.ch_remember_me),
        attempts: Number(row.ch_attempts || 0),
        lockedUntil: toDateOrNull(row.ch_locked_until),
        expiresAt: toDateOrNull(row.ch_expires_at) || new Date(0),
        consumedAt: toDateOrNull(row.ch_consumed_at),
      },
      expectedPurpose,
    );

    const user = row.u_id
      ? {
        id: row.u_id,
        tenantId: row.u_tenant_id ?? null,
        name: row.u_name,
        email: row.u_email,
        phone: row.u_phone ?? null,
        avatarUrl: row.u_avatar_url ?? null,
        roleId: row.u_role_id,
        roleKey: row.r_key || row.u_role_key,
        roleName: row.u_role_name || row.r_name || 'User',
        status: row.u_status,
        mustChangePassword: Boolean(row.u_must_change_password),
        linkedStaffId: row.u_linked_staff_id ?? null,
        linkedStudentIds: parseJsonVal(row.u_linked_student_ids, []),
        twoFactorEnabled: Boolean(row.u_two_factor_enabled),
        twoFactorSecretEncrypted: row.u_two_factor_secret_encrypted ?? null,
        lastTotpStep: row.u_last_totp_step !== null && row.u_last_totp_step !== undefined ? Number(row.u_last_totp_step) : null,
        createdAt: toDateOrNull(row.u_created_at) || new Date(),
        role: {
          id: row.u_role_id,
          key: row.r_key || row.u_role_key,
          name: row.r_name || row.u_role_name,
          permissions: parseJsonVal(row.r_permissions, []),
        },
        tenant: row.t_id
          ? {
            id: row.t_id,
            name: row.t_name,
            slug: row.t_slug,
            logoUrl: row.t_logo_url ?? null,
            brandColor: row.t_brand_color ?? '#4F46E5',
            board: row.t_board ?? 'CBSE',
            udiseCode: row.t_udise_code ?? null,
            address: parseJsonVal(row.t_address, null),
            phone: row.t_phone ?? null,
            email: row.t_email,
            timezone: row.t_timezone ?? 'Asia/Kolkata',
            currency: row.t_currency ?? 'INR',
            status: row.t_status ?? 'ACTIVE',
            createdAt: toDateOrNull(row.t_created_at) || new Date(),
          }
          : null,
      }
      : null;

    const preloadedSub = row.sub_status
      ? { status: row.sub_status, trialEndsAt: toDateOrNull(row.sub_trial_ends_at) }
      : null;

    return { challenge, user, preloadedSub };
  }

  private async recordChallengeFailureAttempt(challengeId: string, nextAttempts: number): Promise<void> {
    const lockedUntil = nextAttempts >= MAX_ATTEMPTS ? new Date(Date.now() + LOCKOUT_SECONDS * 1000) : null;
    if (typeof (this.prisma as any)?.queryFast === 'function') {
      const fastRes = await (this.prisma as any).queryFast(
        `UPDATE two_factor_challenges SET attempts = $2, locked_until = $3 WHERE id = $1`,
        [challengeId, nextAttempts, lockedUntil],
      );
      if (fastRes !== null) return;
    }
    await this.prisma.twoFactorChallenge.update({
      where: { id: challengeId },
      data: { attempts: nextAttempts, lockedUntil },
    });
  }

  private async commitFastChallengeSession(params: {
    challengeId: string;
    user: any;
    now: Date;
    lastTotpStep?: number;
    tokenRecord: { id: string; userId: string; tokenHash: string; familyId: string; expiresAt: Date };
    auditAction: string;
    auditChanges?: Record<string, any>;
  }): Promise<boolean> {
    if (typeof (this.prisma as any)?.queryFast !== 'function') {
      return false;
    }
    const auditId = `aud_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
    const hasAudit = Boolean(params.user.tenantId && params.auditAction);
    const changesJson = JSON.stringify(params.auditChanges || {});
    const rows = await (this.prisma as any).queryFast(
      `WITH consumed AS (
         UPDATE two_factor_challenges
         SET consumed_at = $2
         WHERE id = $1 AND consumed_at IS NULL AND expires_at > $2
         RETURNING id
       ),
       upd_user AS (
         UPDATE users
         SET last_login_at = $2,
             updated_at = $2,
             last_totp_step = COALESCE($4::integer, last_totp_step)
         WHERE id = $3 AND EXISTS (SELECT 1 FROM consumed)
         RETURNING id
       ),
       ins_token AS (
         INSERT INTO refresh_tokens (id, user_id, token_hash, family_id, is_revoked, expires_at, created_at)
         SELECT $5, $3, $6, $7, false, $8, $2
         WHERE EXISTS (SELECT 1 FROM consumed)
       ),
      ins_audit AS (
  INSERT INTO audit_logs (id, tenant_id, user_id, user_name, action, entity_type, entity_id, changes, created_at)
  SELECT $9::text, $10::text, $3::text, $11, $12, 'USER_2FA', $3::text, $13::jsonb, $2
  FROM tenants t
  WHERE $14::boolean = true
    AND t.id = $10::text
    AND EXISTS (SELECT 1 FROM consumed)
)
       SELECT COUNT(*)::int AS consumed_count FROM consumed`,
      [
        params.challengeId,
        params.now,
        params.user.id,
        params.lastTotpStep ?? null,
        params.tokenRecord.id,
        params.tokenRecord.tokenHash,
        params.tokenRecord.familyId,
        params.tokenRecord.expiresAt,
        auditId,
        params.user.tenantId || '',
        params.user.name || null,
        params.auditAction,
        changesJson,
        hasAudit,
      ],
    );
    if (!Array.isArray(rows)) {
      return false;
    }
    if (Number(rows[0]?.consumed_count || 0) !== 1) {
      throw new DomainError('UNAUTHENTICATED', '2FA challenge is already consumed or expired');
    }
    return true;
  }

  private async getValidChallenge(challengeToken: string, expectedPurpose?: 'LOGIN_OTP' | 'ENROLL_REQUIRED') {
    const tokenHash = hashChallengeToken(challengeToken);
    const challenge = await this.prisma.twoFactorChallenge.findUnique({
      where: { tokenHash },
    });
    return this.validateChallengeRecord(challenge, expectedPurpose);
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
    const fastBundle = await this.fetchFastChallengeAndUserBundle(challengeToken, 'LOGIN_OTP');
    if (fastBundle) {
      const { challenge, user, preloadedSub } = fastBundle;
      await this.checkLockout(challenge.userId);
      if (!user || !user.twoFactorEnabled || !user.twoFactorSecretEncrypted) {
        throw new DomainError('UNAUTHENTICATED', '2FA is not configured for this account');
      }
      if (user.status === 'INACTIVE') {
        throw new DomainError('UNAUTHENTICATED', 'Account is deactivated');
      }
      if (user.tenant?.status === 'SUSPENDED') {
        throw new DomainError('SUBSCRIPTION_EXPIRED', 'Tenant subscription is suspended');
      }

      const secret = decryptTotpSecret(user.twoFactorSecretEncrypted);
      let step: number;
      try {
        step = this.verifyTotpCode(secret, otp, user.lastTotpStep);
      } catch (err) {
        const nextAttempts = challenge.attempts + 1;
        await Promise.all([
          this.recordFailure(user.id),
          this.recordChallengeFailureAttempt(challenge.id, nextAttempts),
        ]);
        throw err;
      }

      const now = new Date();
      const permissions = Array.isArray(user.role?.permissions) ? (user.role.permissions as string[]) : [];
      const minted =
        typeof (this.tokenService as any).mintTokenPair === 'function'
          ? (this.tokenService as any).mintTokenPair(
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
            challenge.rememberMe,
          )
          : null;

      if (minted) {
        const [committed] = await Promise.all([
          this.commitFastChallengeSession({
            challengeId: challenge.id,
            user,
            now,
            lastTotpStep: step,
            tokenRecord: minted.tokenRecord,
            auditAction: '2FA_LOGIN_VERIFIED',
          }),
          this.clearFailures(user.id),
        ]);
        if (committed) {
          return this.buildVerifiedAuthResponse(user, minted.tokens, permissions, preloadedSub, now);
        }
      }

      await this.consumeChallengeAtomically(challenge.id);
      return this.issueSessionForVerifiedUser(user, challenge.rememberMe, {
        preloadedSub,
        userUpdateData: { lastTotpStep: step },
        clearLockoutUserId: user.id,
        auditAction: '2FA_LOGIN_VERIFIED',
      });
    }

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
        this.recordChallengeFailureAttempt(challenge.id, nextAttempts),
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
    const fastBundle = await this.fetchFastChallengeAndUserBundle(challengeToken, 'LOGIN_OTP');
    if (fastBundle) {
      const { challenge, user, preloadedSub } = fastBundle;
      await this.checkLockout(challenge.userId);
      if (!user || !user.twoFactorEnabled) {
        throw new DomainError('UNAUTHENTICATED', '2FA is not configured for this account');
      }

      const codeHash = hashRecoveryCode(recoveryCode);
      const now = new Date();
      const consumeRows = await (this.prisma as any).queryFast(
        `WITH target_code AS (
           SELECT id FROM two_factor_recovery_codes
           WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL
           LIMIT 1
         ),
         upd_code AS (
           UPDATE two_factor_recovery_codes
           SET used_at = $3
           WHERE id IN (SELECT id FROM target_code)
           RETURNING id
         )
         SELECT
           (SELECT COUNT(*)::int FROM upd_code) AS used_count,
           (SELECT COUNT(*)::int FROM two_factor_recovery_codes WHERE user_id = $1 AND used_at IS NULL AND id NOT IN (SELECT id FROM upd_code)) AS remaining_count`,
        [user.id, codeHash, now],
      );

      if (Array.isArray(consumeRows)) {
        const usedCount = Number(consumeRows[0]?.used_count || 0);
        const remainingRecoveryCodes = Number(consumeRows[0]?.remaining_count || 0);
        if (usedCount !== 1) {
          const nextAttempts = challenge.attempts + 1;
          await Promise.all([
            this.recordFailure(user.id),
            this.recordChallengeFailureAttempt(challenge.id, nextAttempts),
          ]);
          throw new DomainError('UNAUTHENTICATED', 'Invalid or already used recovery code');
        }

        const permissions = Array.isArray(user.role?.permissions) ? (user.role.permissions as string[]) : [];
        const minted =
          typeof (this.tokenService as any).mintTokenPair === 'function'
            ? (this.tokenService as any).mintTokenPair(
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
              challenge.rememberMe,
            )
            : null;

        if (minted) {
          const [committed] = await Promise.all([
            this.commitFastChallengeSession({
              challengeId: challenge.id,
              user,
              now,
              tokenRecord: minted.tokenRecord,
              auditAction: '2FA_RECOVERY_CODE_USED',
              auditChanges: { remainingRecoveryCodes },
            }),
            this.clearFailures(user.id),
          ]);
          if (committed) {
            return {
              ...this.buildVerifiedAuthResponse(user, minted.tokens, permissions, preloadedSub, now),
              usedRecoveryCode: true,
              remainingRecoveryCodes,
            };
          }
        }
      }
    }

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
        this.recordChallengeFailureAttempt(challenge.id, nextAttempts),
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

  private buildVerifiedAuthResponse(
    user: any,
    tokens: { accessToken: string; refreshToken: string; expiresIn: number },
    permissions: string[],
    sub: any,
    now: Date,
  ) {
    let subscription: any = null;
    if (user.tenantId) {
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
        roleKey: user.role?.key || user.roleKey,
        roleName: user.roleName || user.role?.name || 'User',
        status: user.status,
        linkedStaffId: user.linkedStaffId || null,
        linkedStudentIds: Array.isArray(user.linkedStudentIds) ? user.linkedStudentIds : [],
        twoFactorEnabled: Boolean(user.twoFactorEnabled),
        twoFactorPolicy: 'OPTIONAL',
        lastLoginAt: now.toISOString(),
        createdAt: (user.createdAt instanceof Date ? user.createdAt : new Date(user.createdAt)).toISOString(),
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
          createdAt: (user.tenant.createdAt instanceof Date ? user.tenant.createdAt : new Date(user.tenant.createdAt)).toISOString(),
        }
        : null,
      permissions,
      subscription,
      mustChangePassword: Boolean(user.mustChangePassword),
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

    return this.buildVerifiedAuthResponse(user, tokens, permissions, fetchedSub, now);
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
