import 'reflect-metadata';
import { describe, it, expect, vi } from 'vitest';
import argon2 from 'argon2';
import { AuthRepository } from '../src/modules/auth/auth.repository';
import { AuthService } from '../src/modules/auth/auth.service';
import { TokenService } from '../src/modules/auth/token.service';
import { TwoFactorService } from '../src/modules/auth/two-factor.service';
import { encryptTotpSecret } from '../src/modules/auth/two-factor-crypto';
import { generateSecret, generateSync } from '../src/common/totp';
import { Clock } from '../src/common/clock';
import { IdGenerator } from '../src/common/id.generator';
import { PrismaService } from '../src/infra/db/prisma.service';

describe('Login Fast-Path Query Consolidation & Performance', () => {
  it('completes Admin login in exactly 2 consolidated queryFast RTTs without legacy sequential lookups', async () => {
    const passwordHash = await argon2.hash('Admin@1234', { type: argon2.argon2id });
    const queryFastCalls: Array<{ sql: string; params: any[] }> = [];

    const mockPrisma: any = {
      queryFast: vi.fn(async (sql: string, params: any[]) => {
        queryFastCalls.push({ sql, params });
        if (sql.includes('WITH requested_tenant')) {
          return [
            {
              req_t_id: 'ten_1',
              req_t_name: 'Oakridge Academy',
              req_t_slug: 'oakridge',
              req_t_logo_url: null,
              req_t_brand_color: '#4F46E5',
              req_t_board: 'CBSE',
              req_t_udise_code: null,
              req_t_address: null,
              req_t_phone: null,
              req_t_email: 'info@oakridge.edu',
              req_t_timezone: 'Asia/Kolkata',
              req_t_currency: 'INR',
              req_t_status: 'ACTIVE',
              req_t_created_at: new Date('2026-01-01T00:00:00Z'),
              u_id: 'usr_admin_1',
              u_tenant_id: 'ten_1',
              u_name: 'Principal Admin',
              u_email: 'admin@oakridge.edu',
              u_phone: '9876543210',
              u_password_hash: passwordHash,
              u_avatar_url: null,
              u_role_id: 'rol_admin',
              u_role_key: 'ADMIN',
              u_role_name: 'School Admin',
              u_status: 'ACTIVE',
              u_must_change_password: false,
              u_linked_staff_id: 'stf_1',
              u_linked_student_ids: [],
              u_two_factor_enabled: false,
              u_two_factor_secret_encrypted: null,
              u_last_login_at: null,
              u_created_at: new Date('2026-01-01T00:00:00Z'),
              r_id: 'rol_admin',
              r_key: 'ADMIN',
              r_name: 'School Admin',
              r_permissions: ['students.view', 'staff.view'],
              t_id: 'ten_1',
              t_name: 'Oakridge Academy',
              t_slug: 'oakridge',
              t_logo_url: null,
              t_brand_color: '#4F46E5',
              t_board: 'CBSE',
              t_udise_code: null,
              t_address: null,
              t_phone: null,
              t_email: 'info@oakridge.edu',
              t_timezone: 'Asia/Kolkata',
              t_currency: 'INR',
              t_status: 'ACTIVE',
              t_created_at: new Date('2026-01-01T00:00:00Z'),
              st_id: 'stf_1',
              st_status: 'ACTIVE',
              sub_status: 'ACTIVE',
              sub_trial_ends_at: null,
            },
          ];
        }
        return [];
      }),
      tenant: { findFirst: vi.fn(), findUnique: vi.fn() },
      user: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
      saasStaff: { findFirst: vi.fn(), findMany: vi.fn() },
      subscription: { findFirst: vi.fn() },
      refreshToken: { create: vi.fn() },
    };

    const repo = new AuthRepository(mockPrisma);
    const idGen = new IdGenerator(mockPrisma);
    const tokenService = new TokenService(mockPrisma, idGen);
    const authService = new AuthService(repo, tokenService, new Clock(), idGen);

    const res: any = await authService.login({
      identifier: 'admin@oakridge.edu',
      password: 'Admin@1234',
      tenantSlug: 'ten_1',
      rememberMe: true,
    });

    expect(res.accessToken).toBeTruthy();
    expect(res.refreshToken).toBeTruthy();
    expect(res.user.id).toBe('usr_admin_1');
    expect(res.user.roleKey).toBe('ADMIN');
    expect(res.tenant.name).toBe('Oakridge Academy');
    expect(res.subscription.status).toBe('ACTIVE');
    expect(res.permissions).toEqual(['students.view', 'staff.view']);

    // Strictly 2 fast SQL round-trips total: 1 read CTE + 1 write CTE
    expect(queryFastCalls).toHaveLength(2);
    expect(queryFastCalls[0].sql).toContain('WITH requested_tenant');
    expect(queryFastCalls[1].sql).toContain('INSERT INTO refresh_tokens');

    // Legacy ORM methods must NOT be called at all on fast path
    expect(mockPrisma.tenant.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.user.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.saasStaff.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.subscription.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
    expect(mockPrisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('rejects unknown tenant or inactive staff cleanly inside single read CTE with 0 write calls', async () => {
    const passwordHash = await argon2.hash('Pass@1234', { type: argon2.argon2id });
    const queryFast = vi.fn(async () => [
      {
        req_t_id: null,
        u_id: null,
      },
    ]);

    const repo = new AuthRepository({ queryFast } as any);
    const idGen = new IdGenerator({} as any);
    const authService = new AuthService(repo, new TokenService({} as any, idGen), new Clock(), idGen);

    await expect(
      authService.login({
        identifier: 'admin@missing.edu',
        password: 'Pass@1234',
        tenantSlug: 'missing-school',
        rememberMe: false,
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(queryFast).toHaveBeenCalledTimes(1);

    // Resigned staff should be blocked without committing any refresh token
    queryFast.mockResolvedValueOnce([
      {
        req_t_id: 'ten_1',
        req_t_name: 'Oakridge',
        req_t_slug: 'oakridge',
        req_t_email: 'info@oak.edu',
        req_t_status: 'ACTIVE',
        req_t_created_at: new Date(),
        u_id: 'usr_stf_1',
        u_tenant_id: 'ten_1',
        u_name: 'Former Teacher',
        u_email: 'former@oak.edu',
        u_password_hash: passwordHash,
        u_role_id: 'rol_t',
        u_role_key: 'TEACHER',
        u_role_name: 'Teacher',
        u_status: 'ACTIVE',
        u_linked_staff_id: 'stf_old',
        u_linked_student_ids: [],
        u_created_at: new Date(),
        r_id: 'rol_t',
        r_key: 'TEACHER',
        r_name: 'Teacher',
        r_permissions: [],
        t_id: 'ten_1',
        t_name: 'Oakridge',
        t_slug: 'oakridge',
        t_email: 'info@oak.edu',
        t_status: 'ACTIVE',
        t_created_at: new Date(),
        st_id: 'stf_old',
        st_status: 'RESIGNED',
      },
    ]);

    await expect(
      authService.login({
        identifier: 'former@oak.edu',
        password: 'Pass@1234',
        tenantSlug: 'ten_1',
        rememberMe: false,
      }),
    ).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
      message: 'Staff employment is no longer active',
    });
    expect(queryFast).toHaveBeenCalledTimes(2);
  });

  it('PrismaService.queryFast returns null safely in VITEST mode without opening external pools', async () => {
    const svc = new PrismaService();
    const res = await svc.queryFast('SELECT 1');
    expect(res).toBeNull();
  });

  it('completes 2FA createLoginChallenge and verifyLoginOtp in minimal queryFast RTTs without legacy Prisma hops', async () => {
    const secret = generateSecret();
    const encryptedSecret = encryptTotpSecret(secret);
    const otp = generateSync({ secret });
    const queryFastCalls: Array<{ sql: string; params: any[] }> = [];

    const mockPrisma: any = {
      queryFast: vi.fn(async (sql: string, params: any[]) => {
        queryFastCalls.push({ sql, params });
        if (sql.includes('INSERT INTO two_factor_challenges')) {
          return [];
        }
        if (sql.includes('FROM two_factor_challenges ch')) {
          return [
            {
              ch_id: 'ch_fast_1',
              ch_user_id: 'usr_2fa_1',
              ch_tenant_id: 'ten_1',
              ch_purpose: 'LOGIN_OTP',
              ch_remember_me: true,
              ch_attempts: 0,
              ch_locked_until: null,
              ch_expires_at: new Date(Date.now() + 300_000),
              ch_consumed_at: null,
              u_id: 'usr_2fa_1',
              u_tenant_id: 'ten_1',
              u_name: 'Admin 2FA',
              u_email: 'admin2fa@oak.edu',
              u_phone: '9999999999',
              u_avatar_url: null,
              u_role_id: 'rol_admin',
              u_role_key: 'ADMIN',
              u_role_name: 'School Admin',
              u_status: 'ACTIVE',
              u_must_change_password: false,
              u_linked_staff_id: null,
              u_linked_student_ids: [],
              u_two_factor_enabled: true,
              u_two_factor_secret_encrypted: encryptedSecret,
              u_last_totp_step: null,
              u_created_at: new Date('2026-01-01T00:00:00Z'),
              r_key: 'ADMIN',
              r_name: 'School Admin',
              r_permissions: ['dashboard.view'],
              t_id: 'ten_1',
              t_name: 'Oakridge',
              t_slug: 'oakridge',
              t_logo_url: null,
              t_brand_color: '#4F46E5',
              t_board: 'CBSE',
              t_udise_code: null,
              t_address: null,
              t_phone: null,
              t_email: 'info@oak.edu',
              t_timezone: 'Asia/Kolkata',
              t_currency: 'INR',
              t_status: 'ACTIVE',
              t_created_at: new Date('2026-01-01T00:00:00Z'),
              sub_status: 'ACTIVE',
              sub_trial_ends_at: null,
            },
          ];
        }
        if (sql.includes('WITH consumed AS')) {
          return [{ consumed_count: 1 }];
        }
        return [];
      }),
      twoFactorChallenge: { create: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
      user: { findUnique: vi.fn(), update: vi.fn() },
      refreshToken: { create: vi.fn() },
      subscription: { findFirst: vi.fn() },
      auditLog: { create: vi.fn() },
    };

    const idGen = new IdGenerator(mockPrisma);
    const twoFactor = new TwoFactorService(mockPrisma, idGen, new TokenService(mockPrisma, idGen));

    const challenge = await twoFactor.createLoginChallenge(
      { id: 'usr_2fa_1', tenantId: 'ten_1', roleKey: 'ADMIN' },
      'LOGIN_OTP',
      true,
    );
    expect(queryFastCalls).toHaveLength(1);
    expect(queryFastCalls[0].sql).toContain('INSERT INTO two_factor_challenges');

    const verified = await twoFactor.verifyLoginOtp(challenge.challengeToken, otp);
    expect(verified.accessToken).toBeTruthy();
    expect(verified.refreshToken).toBeTruthy();
    expect(verified.permissions).toEqual(['dashboard.view']);

    // Strictly 2 queryFast calls for verifyLoginOtp (total 3 across createChallenge + verifyLoginOtp)
    expect(queryFastCalls).toHaveLength(3);
    expect(queryFastCalls[1].sql).toContain('FROM two_factor_challenges ch');
    expect(queryFastCalls[2].sql).toContain('WITH consumed AS');
    expect(queryFastCalls[2].sql).toContain('INSERT INTO refresh_tokens');

    // Legacy ORM methods bypassed completely
    expect(mockPrisma.twoFactorChallenge.create).not.toHaveBeenCalled();
    expect(mockPrisma.twoFactorChallenge.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
    expect(mockPrisma.refreshToken.create).not.toHaveBeenCalled();
  });

  it('rejects invalid OTP and replayed challenges on fast path without issuing refresh tokens', async () => {
    const secret = generateSecret();
    const encryptedSecret = encryptTotpSecret(secret);
    const validOtp = generateSync({ secret });
    const badOtp = validOtp === '000000' ? '111111' : '000000';

    const queryFast = vi.fn(async (sql: string) => {
      if (sql.includes('FROM two_factor_challenges ch')) {
        return [
          {
            ch_id: 'ch_2',
            ch_user_id: 'usr_2',
            ch_tenant_id: 'ten_1',
            ch_purpose: 'LOGIN_OTP',
            ch_remember_me: false,
            ch_attempts: 0,
            ch_locked_until: null,
            ch_expires_at: new Date(Date.now() + 300_000),
            ch_consumed_at: null,
            u_id: 'usr_2',
            u_tenant_id: 'ten_1',
            u_name: 'Admin 2',
            u_email: 'a2@oak.edu',
            u_role_id: 'rol_admin',
            u_role_key: 'ADMIN',
            u_role_name: 'Admin',
            u_status: 'ACTIVE',
            u_two_factor_enabled: true,
            u_two_factor_secret_encrypted: encryptedSecret,
            u_created_at: new Date(),
            r_key: 'ADMIN',
            r_name: 'Admin',
            r_permissions: [],
            t_id: 'ten_1',
            t_name: 'Oak',
            t_slug: 'oak',
            t_email: 'i@oak.edu',
            t_status: 'ACTIVE',
            t_created_at: new Date(),
          },
        ];
      }
      if (sql.includes('WITH consumed AS')) {
        return [{ consumed_count: 0 }];
      }
      return [];
    });

    const mockPrisma: any = { queryFast };
    const idGen = new IdGenerator(mockPrisma);
    const twoFactor = new TwoFactorService(mockPrisma, idGen, new TokenService(mockPrisma, idGen));

    await expect(twoFactor.verifyLoginOtp('raw_tok', badOtp)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    expect(queryFast).toHaveBeenCalledTimes(2);
    expect(queryFast.mock.calls[1][0]).toContain('UPDATE two_factor_challenges SET attempts');

    // Valid OTP on replay race (consumed_count = 0) fails cleanly
    await expect(twoFactor.verifyLoginOtp('raw_tok', validOtp)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
      message: '2FA challenge is already consumed or expired',
    });
  });
});
