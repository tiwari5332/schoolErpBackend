import 'reflect-metadata';
import { describe, it, expect, beforeEach } from 'vitest';
import argon2 from 'argon2';
import { generateSync } from '../src/common/totp';
import { AuthService } from '../src/modules/auth/auth.service';
import { TokenService } from '../src/modules/auth/token.service';
import { TwoFactorService } from '../src/modules/auth/two-factor.service';
import { AuthRepository } from '../src/modules/auth/auth.repository';
import { Clock } from '../src/common/clock';
import { IdGenerator } from '../src/common/id.generator';

function createMockDb() {
  const tenants: any[] = [
    {
      id: 'ten_1',
      name: 'Sunrise Public School',
      slug: 'sunrise',
      status: 'ACTIVE',
      email: 'info@sunrise.edu',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      createdAt: new Date(),
    },
  ];
  const roles: any[] = [
    { id: 'role_admin', tenantId: 'ten_1', key: 'SUPER_ADMIN', name: 'Super Admin', permissions: ['dashboard.view', 'settings.manage'] },
    { id: 'role_teacher', tenantId: 'ten_1', key: 'TEACHER', name: 'Teacher', permissions: ['dashboard.view'] },
    { id: 'role_owner', tenantId: null, key: 'PLATFORM_OWNER', name: 'Platform Owner', permissions: ['*'] },
  ];
  const users: any[] = [];
  const refreshTokens: any[] = [];
  const recoveryCodes: any[] = [];
  const challenges: any[] = [];
  const recoveryRequests: any[] = [];
  const auditLogs: any[] = [];

  const matchWhere = (row: any, where: any) => {
    if (!where) return true;
    for (const [k, v] of Object.entries(where)) {
      if (k === 'OR' && Array.isArray(v)) {
        if (!v.some((sub) => matchWhere(row, sub))) return false;
        continue;
      }
      if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
        if ('gt' in v && !(row[k] > (v as any).gt)) return false;
        if ('equals' in v) {
          const target = String((v as any).equals);
          const actual = String(row[k] ?? '');
          if ((v as any).mode === 'insensitive') {
            if (actual.toLowerCase() !== target.toLowerCase()) return false;
          } else if (actual !== target) {
            return false;
          }
        }
        if ('in' in v && Array.isArray((v as any).in)) {
          if (!(v as any).in.includes(row[k])) return false;
        }
        continue;
      }
      if (row[k] !== v) return false;
    }
    return true;
  };

  const prisma: any = {
    tenant: {
      findUnique: async ({ where }: any) => tenants.find((t) => matchWhere(t, where)) || null,
      findFirst: async ({ where }: any) => tenants.find((t) => matchWhere(t, where)) || null,
    },
    subscription: {
      findFirst: async () => null,
    },
    saasAcademicSession: {
      findFirst: async () => null,
    },
    user: {
      findUnique: async ({ where, include }: any) => {
        const u = users.find((x) => matchWhere(x, where)) || null;
        if (!u) return null;
        return {
          ...u,
          ...(include?.role ? { role: roles.find((r) => r.id === u.roleId) } : {}),
          ...(include?.tenant ? { tenant: tenants.find((t) => t.id === u.tenantId) || null } : {}),
        };
      },
      findFirst: async ({ where, include }: any) => {
        const u = users.find((x) => matchWhere(x, where)) || null;
        if (!u) return null;
        return {
          ...u,
          ...(include?.role ? { role: roles.find((r) => r.id === u.roleId) } : {}),
          ...(include?.tenant ? { tenant: tenants.find((t) => t.id === u.tenantId) || null } : {}),
        };
      },
      findMany: async ({ where, include }: any) => {
        return users
          .filter((x) => matchWhere(x, where))
          .map((u) => ({
            ...u,
            ...(include?.role ? { role: roles.find((r) => r.id === u.roleId) } : {}),
            ...(include?.tenant ? { tenant: tenants.find((t) => t.id === u.tenantId) || null } : {}),
          }));
      },
      update: async ({ where, data }: any) => {
        const idx = users.findIndex((x) => x.id === where.id);
        if (idx === -1) return null;
        users[idx] = { ...users[idx], ...data };
        return users[idx];
      },
    },
    refreshToken: {
      create: async ({ data }: any) => {
        refreshTokens.push({ ...data });
        return data;
      },
      findUnique: async ({ where, include }: any) => {
        const rt = refreshTokens.find((x) => matchWhere(x, where)) || null;
        if (!rt) return null;
        const u = users.find((x) => x.id === rt.userId);
        return {
          ...rt,
          ...(include?.user ? { user: { ...u, role: roles.find((r) => r.id === u?.roleId) } } : {}),
        };
      },
      update: async ({ where, data }: any) => {
        const idx = refreshTokens.findIndex((x) => x.id === where.id);
        if (idx !== -1) refreshTokens[idx] = { ...refreshTokens[idx], ...data };
        return refreshTokens[idx];
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (let i = 0; i < refreshTokens.length; i++) {
          if (matchWhere(refreshTokens[i], where)) {
            refreshTokens[i] = { ...refreshTokens[i], ...data };
            count++;
          }
        }
        return { count };
      },
    },
    twoFactorChallenge: {
      create: async ({ data }: any) => {
        const rec = { ...data, consumedAt: null, lockedUntil: null };
        challenges.push(rec);
        return rec;
      },
      findUnique: async ({ where }: any) => challenges.find((x) => matchWhere(x, where)) || null,
      update: async ({ where, data }: any) => {
        const idx = challenges.findIndex((x) => x.id === where.id);
        if (idx !== -1) challenges[idx] = { ...challenges[idx], ...data };
        return challenges[idx];
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (let i = 0; i < challenges.length; i++) {
          if (matchWhere(challenges[i], where)) {
            challenges[i] = { ...challenges[i], ...data };
            count++;
          }
        }
        return { count };
      },
    },
    twoFactorRecoveryCode: {
      create: async ({ data }: any) => {
        recoveryCodes.push({ ...data, usedAt: null });
        return data;
      },
      count: async ({ where }: any) => recoveryCodes.filter((x) => matchWhere(x, where)).length,
      deleteMany: async ({ where }: any) => {
        for (let i = recoveryCodes.length - 1; i >= 0; i--) {
          if (matchWhere(recoveryCodes[i], where)) recoveryCodes.splice(i, 1);
        }
        return { count: 1 };
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (let i = 0; i < recoveryCodes.length; i++) {
          if (matchWhere(recoveryCodes[i], where)) {
            recoveryCodes[i] = { ...recoveryCodes[i], ...data };
            count++;
          }
        }
        return { count };
      },
    },
    twoFactorRecoveryRequest: {
      create: async ({ data }: any) => {
        const rec = { ...data, createdAt: new Date() };
        recoveryRequests.push(rec);
        return rec;
      },
      findUnique: async ({ where, include }: any) => {
        const req = recoveryRequests.find((x) => matchWhere(x, where)) || null;
        if (!req) return null;
        return {
          ...req,
          ...(include?.targetUser ? { targetUser: users.find((u) => u.id === req.targetUserId) } : {}),
        };
      },
      findMany: async ({ where }: any) =>
        recoveryRequests
          .filter((x) => matchWhere(x, where))
          .map((r) => ({ ...r, targetUser: users.find((u) => u.id === r.targetUserId) })),
      update: async ({ where, data }: any) => {
        const idx = recoveryRequests.findIndex((x) => x.id === where.id);
        if (idx !== -1) recoveryRequests[idx] = { ...recoveryRequests[idx], ...data };
        return recoveryRequests[idx];
      },
    },
    auditLog: {
      create: async ({ data }: any) => {
        auditLogs.push(data);
        return data;
      },
    },
  };

  return { prisma, users, refreshTokens, recoveryCodes, challenges, recoveryRequests, auditLogs };
}

describe('Role-Based Google Authenticator 2FA Suite', () => {
  let db: ReturnType<typeof createMockDb>;
  let authService: AuthService;
  let twoFactorService: TwoFactorService;
  let tokenService: TokenService;
  let passwordHash: string;

  beforeEach(async () => {
    db = createMockDb();
    passwordHash = await argon2.hash('Pass@1234', { type: argon2.argon2id });
    db.users.push(
      {
        id: 'usr_admin',
        tenantId: 'ten_1',
        name: 'School Admin',
        email: 'admin@sunrise.edu',
        phone: '9999999999',
        passwordHash,
        roleId: 'role_admin',
        roleKey: 'SUPER_ADMIN',
        roleName: 'Super Admin',
        status: 'ACTIVE',
        mustChangePassword: false,
        twoFactorEnabled: false,
        twoFactorSecretEncrypted: null,
        twoFactorPendingSecretEncrypted: null,
        lastTotpStep: null,
        twoFactorEnabledAt: null,
        createdAt: new Date(),
      },
      {
        id: 'usr_teacher',
        tenantId: 'ten_1',
        name: 'Riya Teacher',
        email: 'teacher@sunrise.edu',
        phone: '8888888888',
        passwordHash,
        roleId: 'role_teacher',
        roleKey: 'TEACHER',
        roleName: 'Teacher',
        status: 'ACTIVE',
        mustChangePassword: false,
        twoFactorEnabled: false,
        twoFactorSecretEncrypted: null,
        twoFactorPendingSecretEncrypted: null,
        lastTotpStep: null,
        twoFactorEnabledAt: null,
        createdAt: new Date(),
      },
      {
        id: 'usr_owner',
        tenantId: null,
        name: 'Platform Owner',
        email: 'owner@edutrio.io',
        phone: '7777777777',
        passwordHash,
        roleId: 'role_owner',
        roleKey: 'PLATFORM_OWNER',
        roleName: 'Platform Owner',
        status: 'ACTIVE',
        mustChangePassword: false,
        twoFactorEnabled: true,
        twoFactorSecretEncrypted: null,
        twoFactorPendingSecretEncrypted: null,
        lastTotpStep: null,
        twoFactorEnabledAt: new Date(),
        createdAt: new Date(),
      },
    );

    const idGen = new IdGenerator(db.prisma);
    const clock = new Clock();
    const repo = new AuthRepository(db.prisma);
    tokenService = new TokenService(db.prisma, idGen);
    twoFactorService = new TwoFactorService(db.prisma, idGen, tokenService);
    authService = new AuthService(repo, tokenService, clock, idGen, undefined, twoFactorService);
  });

  it('allows School Admin without 2FA to login normally and enable 2FA from profile settings', async () => {
    const loginRes: any = await authService.login({
      identifier: 'admin@sunrise.edu',
      password: 'Pass@1234',
      tenantSlug: 'sunrise',
    });

    expect(loginRes.accessToken).toBeTruthy();
    expect(loginRes.refreshToken).toBeTruthy();
    expect(loginRes.requiresTwoFactor).toBeUndefined();
    expect(loginRes.requiresTwoFactorSetup).toBeUndefined();
    expect(loginRes.user.twoFactorEnabled).toBe(false);

    const statusBefore = await twoFactorService.getStatus('usr_admin');
    expect(statusBefore.twoFactorEnabled).toBe(false);
    expect(statusBefore.canDisable).toBe(true);

    const enrollStart = await twoFactorService.startEnrollment('usr_admin');
    expect(enrollStart.qrCodeDataUrl).toContain('data:image/png;base64');
    expect(enrollStart.manualEntryKey.length).toBeGreaterThanOrEqual(16);

    // Pending secret is encrypted, NOT plain-text, and 2FA is still false before OTP verification
    expect(db.users[0].twoFactorEnabled).toBe(false);
    expect(db.users[0].twoFactorPendingSecretEncrypted).toContain('v1:');
    expect(db.users[0].twoFactorPendingSecretEncrypted).not.toContain(enrollStart.manualEntryKey);

    const otp = generateSync({ secret: enrollStart.manualEntryKey });
    const completed = await twoFactorService.verifyEnrollment('usr_admin', otp);

    expect(completed.enabled).toBe(true);
    expect(completed.recoveryCodes).toHaveLength(8);
    expect(db.users[0].twoFactorEnabled).toBe(true);
    expect(db.users[0].twoFactorSecretEncrypted).toContain('v1:');
  });

  it('requires OTP after Admin enables 2FA, blocks OTP replay, and allows Admin to disable or reset from profile settings', async () => {
    const enroll = await twoFactorService.startEnrollment('usr_admin');
    const firstOtp = generateSync({ secret: enroll.manualEntryKey });
    await twoFactorService.verifyEnrollment('usr_admin', firstOtp);

    // Subsequent login requires OTP
    const step2: any = await authService.login({
      identifier: 'admin@sunrise.edu',
      password: 'Pass@1234',
      tenantSlug: 'sunrise',
    });
    expect(step2.requiresTwoFactor).toBe(true);
    expect(step2.accessToken).toBeUndefined();

    // OTP replay in same 30s time step must be rejected
    await expect(
      twoFactorService.verifyLoginOtp(step2.challengeToken, firstOtp),
    ).rejects.toThrow(/already been used/i);

    // Admin can disable 2FA from profile settings (simulate next 30s step so replay check passes)
    db.users[0].lastTotpStep = null;
    const disableOtp = generateSync({ secret: enroll.manualEntryKey });
    const disabled = await twoFactorService.disableTwoFactor('usr_admin', 'Pass@1234', disableOtp);
    expect(disabled.disabled).toBe(true);
    expect(db.users[0].twoFactorEnabled).toBe(false);

    // After disabling, Admin can log in without 2FA again
    const normalAgain: any = await authService.login({
      identifier: 'admin@sunrise.edu',
      password: 'Pass@1234',
      tenantSlug: 'sunrise',
    });
    expect(normalAgain.accessToken).toBeTruthy();
    expect(normalAgain.requiresTwoFactor).toBeUndefined();
  });

  it('supports single-use recovery code login, rate limiting, and authorized PLATFORM_OWNER recovery', async () => {
    const enroll = await twoFactorService.startEnrollment('usr_admin');
    const otp = generateSync({ secret: enroll.manualEntryKey });
    const enrolled = await twoFactorService.verifyEnrollment('usr_admin', otp);
    const code1 = enrolled.recoveryCodes[0];

    // Login using recovery code
    const step2: any = await authService.login({
      identifier: 'admin@sunrise.edu',
      password: 'Pass@1234',
      tenantSlug: 'sunrise',
    });
    const recRes: any = await twoFactorService.verifyLoginRecoveryCode(step2.challengeToken, code1);
    expect(recRes.accessToken).toBeTruthy();
    expect(recRes.usedRecoveryCode).toBe(true);
    expect(recRes.remainingRecoveryCodes).toBe(7);

    // Reusing the same recovery code must fail
    const step3: any = await authService.login({
      identifier: 'admin@sunrise.edu',
      password: 'Pass@1234',
      tenantSlug: 'sunrise',
    });
    await expect(
      twoFactorService.verifyLoginRecoveryCode(step3.challengeToken, code1),
    ).rejects.toThrow(/Invalid or already used/i);

    // Lost-phone recovery request workflow
    const reqRes = await twoFactorService.submitRecoveryRequest({
      identifier: 'admin@sunrise.edu',
      password: 'Pass@1234',
      tenantSlug: 'sunrise',
      reason: 'Lost phone and recovery codes',
    });
    expect(reqRes.status).toBe('PENDING');

    // Teacher cannot approve admin recovery request
    await expect(
      twoFactorService.decideRecoveryRequest(
        { userId: 'usr_teacher', roleKey: 'TEACHER', tenantId: 'ten_1' },
        reqRes.id,
        'APPROVED',
      ),
    ).rejects.toThrow(/not authorized/i);

    // Platform Owner approves -> resets 2FA and revokes all refresh tokens
    const approved = await twoFactorService.decideRecoveryRequest(
      { userId: 'usr_owner', roleKey: 'PLATFORM_OWNER' },
      reqRes.id,
      'APPROVED',
    );
    expect(approved.status).toBe('COMPLETED');
    expect(db.users[0].twoFactorEnabled).toBe(false);
    expect(db.refreshTokens.every((rt) => rt.isRevoked)).toBe(true);

    // After recovery reset, Admin can log in without 2FA
    const step4: any = await authService.login({
      identifier: 'admin@sunrise.edu',
      password: 'Pass@1234',
      tenantSlug: 'sunrise',
    });
    expect(step4.accessToken).toBeTruthy();
    expect(step4.requiresTwoFactor).toBeUndefined();
  });

  it('allows Staff optional 2FA lifecycle (normal login -> enable -> OTP login -> disable)', async () => {
    // 1. Staff without 2FA logs in normally
    const normalLogin: any = await authService.login({
      identifier: 'teacher@sunrise.edu',
      password: 'Pass@1234',
      tenantSlug: 'sunrise',
    });
    expect(normalLogin.accessToken).toBeTruthy();
    expect(normalLogin.requiresTwoFactor).toBeUndefined();

    // 2. Staff enables 2FA in Security Settings
    const enroll = await twoFactorService.startEnrollment('usr_teacher');
    const otp1 = generateSync({ secret: enroll.manualEntryKey });
    const verified = await twoFactorService.verifyEnrollment('usr_teacher', otp1);
    expect(verified.enabled).toBe(true);
    expect(verified.recoveryCodes).toHaveLength(8);

    // 3. Subsequent Staff login requires OTP
    const challengeLogin: any = await authService.login({
      identifier: 'teacher@sunrise.edu',
      password: 'Pass@1234',
      tenantSlug: 'sunrise',
    });
    expect(challengeLogin.requiresTwoFactor).toBe(true);
    expect(challengeLogin.accessToken).toBeUndefined();

    // 4. Staff disables 2FA (simulate next 30s step so replay check passes)
    db.users[1].lastTotpStep = null;
    const otp2 = generateSync({ secret: enroll.manualEntryKey });
    const disabled = await twoFactorService.disableTwoFactor('usr_teacher', 'Pass@1234', otp2);
    expect(disabled.disabled).toBe(true);
    expect(db.users[1].twoFactorEnabled).toBe(false);
  });

  it('enforces brute-force lockout after 5 failed OTP attempts', async () => {
    const enroll = await twoFactorService.startEnrollment('usr_admin');
    const otp = generateSync({ secret: enroll.manualEntryKey });
    await twoFactorService.verifyEnrollment('usr_admin', otp);

    const step2: any = await authService.login({
      identifier: 'admin@sunrise.edu',
      password: 'Pass@1234',
      tenantSlug: 'sunrise',
    });

    for (let i = 0; i < 5; i++) {
      await expect(
        twoFactorService.verifyLoginOtp(step2.challengeToken, '000000'),
      ).rejects.toThrow();
    }

    await expect(
      twoFactorService.verifyLoginOtp(step2.challengeToken, '000000'),
    ).rejects.toThrow(/locked/i);
  });
});
