import { describe, it, expect, beforeEach, vi } from 'vitest';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import { TokenService } from '../src/modules/auth/token.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { OnboardingService, DEFAULT_PLANS } from '../src/modules/onboarding/onboarding.service';
import { SubscriptionService } from '../src/modules/subscription/subscription.service';
import { PlatformService } from '../src/modules/platform/platform.service';
import { RolesService } from '../src/modules/roles/roles.service';
import { UsersService } from '../src/modules/users/users.service';
import { Clock } from '../src/common/clock';
import { IdGenerator } from '../src/common/id.generator';
import { env } from '../src/config/env.config';
import { DomainError } from '../src/common/domain.error';

describe('Phase B1: Identity & SaaS Module Suite', () => {
  const clock = new Clock();
  const idGen = new IdGenerator();

  // In-memory mock DB state
  let mockUsers: any[] = [];
  let mockTenants: any[] = [];
  let mockRoles: any[] = [];
  let mockSubscriptions: any[] = [];
  let mockPlans: any[] = [];
  let mockRefreshTokens: any[] = [];
  let mockPasswordResets: any[] = [];
  let mockUserInvites: any[] = [];
  let mockPaymentOrders: any[] = [];
  let mockInvoices: any[] = [];
  let mockAcademicSessions: any[] = [];

  const createMockPrisma = () => {
    return {
      user: {
        findUnique: vi.fn(async ({ where }: any) => mockUsers.find((u) => u.id === where.id)),
        findFirst: vi.fn(async ({ where }: any) => {
          return mockUsers.find((u) => {
            if (where.id && u.id !== where.id) return false;
            if (where.tenantId && u.tenantId !== where.tenantId) return false;
            if (where.email && u.email !== where.email) return false;
            if (where.OR) {
              const matched = where.OR.some((clause: any) => {
                if (clause.email && u.email === clause.email) return true;
                if (clause.phone && u.phone === clause.phone) return true;
                return false;
              });
              if (!matched) return false;
            }
            return true;
          });
        }),
        findMany: vi.fn(async ({ where, skip = 0, take = 50 }: any) => {
          let res = mockUsers.filter((u) => {
            if (where?.tenantId && u.tenantId !== where.tenantId) return false;
            if (where?.roleId && u.roleId !== where.roleId) return false;
            if (where?.status && u.status !== where.status) return false;
            return true;
          });
          return res.slice(skip, skip + take);
        }),
        count: vi.fn(async ({ where }: any) => {
          return mockUsers.filter((u) => {
            if (where?.tenantId && u.tenantId !== where.tenantId) return false;
            if (where?.roleKey && u.roleKey !== where.roleKey) return false;
            if (where?.status && u.status !== where.status) return false;
            return true;
          }).length;
        }),
        create: vi.fn(async ({ data }: any) => {
          const user = { ...data, createdAt: new Date(), updatedAt: new Date(), role: mockRoles.find((r) => r.id === data.roleId) };
          mockUsers.push(user);
          return user;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = mockUsers.findIndex((u) => u.id === where.id);
          if (idx !== -1) {
            mockUsers[idx] = { ...mockUsers[idx], ...data, updatedAt: new Date() };
            return mockUsers[idx];
          }
          return null;
        }),
        groupBy: vi.fn(async () => []),
      },
      tenant: {
        findUnique: vi.fn(async ({ where }: any) => {
          return mockTenants.find((t) => t.id === where.id || t.slug === where.slug);
        }),
        findMany: vi.fn(async ({ skip = 0, take = 50 }: any) => mockTenants.slice(skip, skip + take)),
        count: vi.fn(async (args: any = {}) => {
          const where = args?.where;
          if (!where?.status) return mockTenants.length;
          return mockTenants.filter((t) => t.status === where.status).length;
        }),
        create: vi.fn(async ({ data }: any) => {
          const tenant = { ...data, createdAt: new Date(), updatedAt: new Date() };
          mockTenants.push(tenant);
          return tenant;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = mockTenants.findIndex((t) => t.id === where.id);
          if (idx !== -1) {
            mockTenants[idx] = { ...mockTenants[idx], ...data, updatedAt: new Date() };
            return mockTenants[idx];
          }
          return null;
        }),
      },
      tenantRole: {
        findFirst: vi.fn(async ({ where }: any) => mockRoles.find((r) => r.id === where.id)),
        findMany: vi.fn(async () => mockRoles),
        create: vi.fn(async ({ data }: any) => {
          const role = { ...data, createdAt: new Date(), updatedAt: new Date() };
          mockRoles.push(role);
          return role;
        }),
        createMany: vi.fn(async ({ data }: any) => {
          const arr = Array.isArray(data) ? data : [data];
          for (const item of arr) {
            mockRoles.push({ ...item, createdAt: new Date(), updatedAt: new Date() });
          }
          return { count: arr.length };
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = mockRoles.findIndex((r) => r.id === where.id);
          if (idx !== -1) {
            mockRoles[idx] = { ...mockRoles[idx], ...data, updatedAt: new Date() };
            return mockRoles[idx];
          }
          return null;
        }),
        delete: vi.fn(async ({ where }: any) => {
          mockRoles = mockRoles.filter((r) => r.id !== where.id);
        }),
      },
      saasPlan: {
        findUnique: vi.fn(async ({ where }: any) => {
          return mockPlans.find((p) => p.id === where.id || p.code === where.code);
        }),
        findFirst: vi.fn(async ({ where }: any) => {
          return mockPlans.find((p) => {
            if (where.code && p.code !== where.code) return false;
            if (where.isActive !== undefined && p.isActive !== where.isActive) return false;
            return true;
          });
        }),
        findMany: vi.fn(async () => mockPlans),
        create: vi.fn(async ({ data }: any) => {
          const plan = { ...data, createdAt: new Date(), updatedAt: new Date() };
          mockPlans.push(plan);
          return plan;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = mockPlans.findIndex((p) => p.id === where.id);
          if (idx !== -1) {
            mockPlans[idx] = { ...mockPlans[idx], ...data, updatedAt: new Date() };
            return mockPlans[idx];
          }
          return null;
        }),
      },
      subscription: {
        findFirst: vi.fn(async ({ where }: any) => {
          return mockSubscriptions.filter((s) => s.tenantId === where.tenantId).pop();
        }),
        findMany: vi.fn(async ({ where }: any) => {
          return mockSubscriptions.filter((s) => !where?.status || s.status === where.status);
        }),
        create: vi.fn(async ({ data }: any) => {
          const sub = { ...data, createdAt: new Date(), updatedAt: new Date() };
          mockSubscriptions.push(sub);
          return sub;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = mockSubscriptions.findIndex((s) => s.id === where.id);
          if (idx !== -1) {
            mockSubscriptions[idx] = { ...mockSubscriptions[idx], ...data, updatedAt: new Date() };
            return mockSubscriptions[idx];
          }
          return null;
        }),
      },
      refreshToken: {
        findUnique: vi.fn(async ({ where }: any) => {
          const rt = mockRefreshTokens.find((t) => t.tokenHash === where.tokenHash);
          if (rt) {
            const user = mockUsers.find((u) => u.id === rt.userId);
            return { ...rt, user };
          }
          return null;
        }),
        create: vi.fn(async ({ data }: any) => {
          mockRefreshTokens.push({ ...data });
          return data;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = mockRefreshTokens.findIndex((t) => t.id === where.id);
          if (idx !== -1) {
            mockRefreshTokens[idx] = { ...mockRefreshTokens[idx], ...data };
            return mockRefreshTokens[idx];
          }
          return null;
        }),
        updateMany: vi.fn(async ({ where, data }: any) => {
          for (const rt of mockRefreshTokens) {
            if (where.familyId && rt.familyId === where.familyId) {
              Object.assign(rt, data);
            }
            if (where.tokenHash && rt.tokenHash === where.tokenHash) {
              Object.assign(rt, data);
            }
            if (where.userId && rt.userId === where.userId) {
              Object.assign(rt, data);
            }
          }
        }),
      },
      passwordReset: {
        findUnique: vi.fn(async ({ where }: any) => mockPasswordResets.find((p) => p.tokenHash === where.tokenHash)),
        create: vi.fn(async ({ data }: any) => {
          mockPasswordResets.push(data);
          return data;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = mockPasswordResets.findIndex((p) => p.id === where.id);
          if (idx !== -1) {
            mockPasswordResets[idx] = { ...mockPasswordResets[idx], ...data };
            return mockPasswordResets[idx];
          }
          return null;
        }),
      },
      userInvite: {
        findUnique: vi.fn(async ({ where }: any) => mockUserInvites.find((i) => i.tokenHash === where.tokenHash)),
        create: vi.fn(async ({ data }: any) => {
          mockUserInvites.push(data);
          return data;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = mockUserInvites.findIndex((i) => i.id === where.id);
          if (idx !== -1) {
            mockUserInvites[idx] = { ...mockUserInvites[idx], ...data };
            return mockUserInvites[idx];
          }
          return null;
        }),
      },
      paymentOrder: {
        findUnique: vi.fn(async ({ where }: any) => mockPaymentOrders.find((o) => o.orderId === where.orderId)),
        create: vi.fn(async ({ data }: any) => {
          mockPaymentOrders.push(data);
          return data;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = mockPaymentOrders.findIndex((o) => o.id === where.id);
          if (idx !== -1) {
            mockPaymentOrders[idx] = { ...mockPaymentOrders[idx], ...data };
            return mockPaymentOrders[idx];
          }
          return null;
        }),
      },
      subscriptionInvoice: {
        findMany: vi.fn(async () => mockInvoices),
        count: vi.fn(async () => mockInvoices.length),
        create: vi.fn(async ({ data }: any) => {
          mockInvoices.push(data);
          return data;
        }),
      },
      academicSession: {
        findFirst: vi.fn(async () => mockAcademicSessions[0] || null),
        count: vi.fn(async () => mockAcademicSessions.length),
        create: vi.fn(async ({ data }: any) => {
          mockAcademicSessions.push(data);
          return data;
        }),
      },
      saasAcademicSession: {
        findFirst: vi.fn(async () => mockAcademicSessions[0] || null),
        count: vi.fn(async () => mockAcademicSessions.length),
        create: vi.fn(async ({ data }: any) => {
          mockAcademicSessions.push(data);
          return data;
        }),
      },
      $transaction: vi.fn(async (cb: any) => cb(createMockPrisma())),
    } as any;
  };

  beforeEach(() => {
    mockUsers = [];
    mockTenants = [];
    mockRoles = [];
    mockSubscriptions = [];
    mockPlans = [...DEFAULT_PLANS];
    mockRefreshTokens = [];
    mockPasswordResets = [];
    mockUserInvites = [];
    mockPaymentOrders = [];
    mockInvoices = [];
    mockAcademicSessions = [];
  });

  describe('TokenService (JWT & Refresh Token Family Rotation)', () => {
    it('should generate valid 15-minute access token with expected claims', () => {
      const mockPrisma = createMockPrisma();
      const tokenService = new TokenService(mockPrisma, idGen);

      const user = {
        id: 'usr_test_01',
        tenantId: 'ten_test_01',
        roleKey: 'SUPER_ADMIN',
        permissions: ['students.view', 'attendance.student.mark'],
      };

      const token = tokenService.generateAccessToken(user);
      expect(typeof token).toBe('string');

      const decoded = jwt.verify(token, env.JWT_SECRET) as any;
      expect(decoded.sub).toBe(user.id);
      expect(decoded.tenantId).toBe(user.tenantId);
      expect(decoded.roleKey).toBe('SUPER_ADMIN');
      expect(decoded.permissions).toEqual(user.permissions);
    });

    it('should create token pair and rotate refresh tokens with family tracking', async () => {
      const mockPrisma = createMockPrisma();
      const tokenService = new TokenService(mockPrisma, idGen);

      const role = { id: 'rol_admin', key: 'ADMIN', name: 'Admin', permissions: ['dashboard.view'] };
      mockRoles.push(role);
      const user = { id: 'usr_01', tenantId: 'ten_01', roleId: role.id, roleKey: 'ADMIN', role, roleName: 'Admin', permissions: ['dashboard.view'] };
      mockUsers.push(user);

      const pair = await tokenService.createTokenPair(user);
      expect(pair.accessToken).toBeDefined();
      expect(pair.refreshToken).toBeDefined();
      expect(pair.expiresIn).toBe(900);
      expect(mockRefreshTokens.length).toBe(1);

      // Rotate token
      const nextPair = await tokenService.rotateRefreshToken(pair.refreshToken);
      expect(nextPair.accessToken).toBeDefined();
      expect(nextPair.refreshToken).toBeDefined();
      expect(nextPair.refreshToken).not.toBe(pair.refreshToken);

      // Previous token should be marked revoked
      expect(mockRefreshTokens[0].isRevoked).toBe(true);
      expect(mockRefreshTokens[1].isRevoked).toBe(false);
    });

    it('should trigger family reuse detection when an already revoked token is submitted', async () => {
      const mockPrisma = createMockPrisma();
      const tokenService = new TokenService(mockPrisma, idGen);

      const role = { id: 'rol_admin', key: 'ADMIN', name: 'Admin', permissions: [] };
      mockRoles.push(role);
      const user = { id: 'usr_01', tenantId: 'ten_01', roleId: role.id, roleKey: 'ADMIN', role, roleName: 'Admin', permissions: [] };
      mockUsers.push(user);

      const pair = await tokenService.createTokenPair(user);
      await tokenService.rotateRefreshToken(pair.refreshToken);

      // Attacker or client attempts to reuse old token
      await expect(tokenService.rotateRefreshToken(pair.refreshToken)).rejects.toThrow(
        'Refresh token reuse detected',
      );

      // All tokens in family should now be revoked
      expect(mockRefreshTokens.every((t) => t.isRevoked)).toBe(true);
    });
  });

  describe('AuthService (Login, Password Reset & Profile)', () => {
    it('should authenticate valid user with argon2id and return contract envelope', async () => {
      const mockPrisma = createMockPrisma();
      const tokenService = new TokenService(mockPrisma, idGen);
      const authRepo = {
        findTenantBySlug: vi.fn(async () => mockTenants[0]),
        findTenantById: vi.fn(async () => mockTenants[0]),
        findUserByIdentifier: vi.fn(async () => mockUsers[0]),
        findUserById: vi.fn(async () => mockUsers[0]),
        updateLastLogin: vi.fn(),
        getLatestSubscription: vi.fn(async () => mockSubscriptions[0]),
        getActiveSession: vi.fn(async () => null),
      } as any;

      const authService = new AuthService(authRepo, tokenService, clock, idGen);

      const passwordHash = await argon2.hash('Secret@123', { type: argon2.argon2id });
      const tenant = {
        id: 'ten_sunrise',
        name: 'Sunrise School',
        slug: 'sunrise',
        status: 'ACTIVE',
        email: 'info@sunrise.edu',
        createdAt: new Date(),
      };
      mockTenants.push(tenant);

      const role = { id: 'rol_super', key: 'SUPER_ADMIN', name: 'Super Admin', permissions: ['dashboard.view'] };
      mockRoles.push(role);

      const user = {
        id: 'usr_admin',
        tenantId: tenant.id,
        name: 'Shubham',
        email: 'admin@sunrise.edu',
        phone: '+919876543210',
        passwordHash,
        roleId: role.id,
        roleKey: 'SUPER_ADMIN',
        roleName: 'Super Admin',
        role,
        status: 'ACTIVE',
        mustChangePassword: false,
        createdAt: new Date(),
      };
      mockUsers.push(user);

      const res = await authService.login({
        identifier: 'admin@sunrise.edu',
        password: 'Secret@123',
        tenantSlug: 'sunrise',
      });

      expect(res.accessToken).toBeDefined();
      expect(res.refreshToken).toBeDefined();
      expect(res.user.email).toBe('admin@sunrise.edu');
      expect(res.tenant?.slug).toBe('sunrise');
      expect(res.permissions).toContain('dashboard.view');
    });

    it('should authenticate valid user by tenantId and verify tenantId matching', async () => {
      const mockPrisma = createMockPrisma();
      const tokenService = new TokenService(mockPrisma, idGen);
      const authRepo = {
        findTenantBySlug: vi.fn(async (slug: string) => mockTenants.find((t) => t.slug === slug) || null),
        findTenantById: vi.fn(async (id: string) => mockTenants.find((t) => t.id === id) || null),
        findUserByIdentifier: vi.fn(async (ident: string, tId?: string) => {
          return mockUsers.find((u) => u.email === ident && (!tId || u.tenantId === tId)) || null;
        }),
        updateLastLogin: vi.fn(),
        getLatestSubscription: vi.fn(async () => mockSubscriptions[0]),
        getActiveSession: vi.fn(async () => null),
      } as any;

      const authService = new AuthService(authRepo, tokenService, clock, idGen);

      const passwordHash = await argon2.hash('Secret@123', { type: argon2.argon2id });
      const tenant = {
        id: 'ten_apex_global',
        name: 'Apex Global Academy',
        slug: 'apex-global',
        status: 'ACTIVE',
        email: 'info@apex.edu',
        createdAt: new Date(),
      };
      mockTenants.push(tenant);

      const role = { id: 'rol_admin', key: 'ADMIN', name: 'School Admin', permissions: ['dashboard.view'] };
      mockRoles.push(role);

      const user = {
        id: 'usr_admin_apex',
        tenantId: 'ten_apex_global',
        name: 'Apex Admin',
        email: 'admin.dps@schoolerp.com',
        passwordHash,
        roleId: role.id,
        roleKey: 'ADMIN',
        roleName: 'School Admin',
        role,
        status: 'ACTIVE',
        mustChangePassword: false,
        createdAt: new Date(),
      };
      mockUsers.push(user);

      // Successful login with tenantId
      const res = await authService.login({
        identifier: 'admin.dps@schoolerp.com',
        password: 'Secret@123',
        tenantId: 'ten_apex_global',
      });

      expect(res.accessToken).toBeDefined();
      expect(res.user.email).toBe('admin.dps@schoolerp.com');
      expect(res.tenant?.id).toBe('ten_apex_global');

      // Reject when invalid tenantId is supplied
      await expect(
        authService.login({
          identifier: 'admin.dps@schoolerp.com',
          password: 'Secret@123',
          tenantId: 'ten_non_existent',
        }),
      ).rejects.toThrow(DomainError);
    });

    it('should allow Teacher and Parent login without tenantId (and ignore tenantId when portal is TEACHER/PARENT)', async () => {
      const mockPrisma = createMockPrisma();
      const tokenService = new TokenService(mockPrisma, idGen);
      const authRepo = {
        findTenantBySlug: vi.fn(async () => null),
        findTenantById: vi.fn(async (id: string) => mockTenants.find((t) => t.id === id) || null),
        findUserByIdentifier: vi.fn(async (ident: string, tId?: string) => {
          return mockUsers.find((u) => u.email === ident && (!tId || u.tenantId === tId)) || null;
        }),
        updateLastLogin: vi.fn(),
        getLatestSubscription: vi.fn(async () => mockSubscriptions[0]),
        getActiveSession: vi.fn(async () => null),
      } as any;

      const authService = new AuthService(authRepo, tokenService, clock, idGen);
      const passwordHash = await argon2.hash('Secret@123', { type: argon2.argon2id });

      const tenant = {
        id: 'ten_sunrise',
        name: 'Sunrise School',
        slug: 'sunrise',
        status: 'ACTIVE',
        email: 'info@sunrise.edu',
        createdAt: new Date(),
      };
      mockTenants.push(tenant);

      const teacherRole = { id: 'rol_teacher', key: 'TEACHER', name: 'Teacher', permissions: ['dashboard.view'] };
      const parentRole = { id: 'rol_parent', key: 'PARENT', name: 'Parent', permissions: ['portal.view'] };
      mockUsers.push(
        {
          id: 'usr_teacher_1',
          tenantId: 'ten_sunrise',
          name: 'Anita Teacher',
          email: 'anita.teacher@sunrise.edu',
          passwordHash,
          roleId: teacherRole.id,
          roleKey: 'TEACHER',
          roleName: 'Teacher',
          role: teacherRole,
          status: 'ACTIVE',
          mustChangePassword: false,
          createdAt: new Date(),
        },
        {
          id: 'usr_parent_1',
          tenantId: 'ten_sunrise',
          name: 'Rajesh Parent',
          email: 'rajesh.parent@gmail.com',
          passwordHash,
          roleId: parentRole.id,
          roleKey: 'PARENT',
          roleName: 'Parent',
          role: parentRole,
          status: 'ACTIVE',
          mustChangePassword: false,
          createdAt: new Date(),
        },
      );

      // Teacher login without tenantId
      const teacherRes = await authService.login({
        identifier: 'anita.teacher@sunrise.edu',
        password: 'Secret@123',
      });
      expect(teacherRes.accessToken).toBeDefined();
      expect(teacherRes.user.roleKey).toBe('TEACHER');
      expect(teacherRes.tenant?.id).toBe('ten_sunrise');

      // Parent login with portal='PARENT' ignores any stale tenantId
      const parentRes = await authService.login({
        identifier: 'rajesh.parent@gmail.com',
        password: 'Secret@123',
        portal: 'PARENT',
        tenantId: 'ten_wrong_or_stale',
      });
      expect(parentRes.accessToken).toBeDefined();
      expect(parentRes.user.roleKey).toBe('PARENT');
      expect(parentRes.tenant?.id).toBe('ten_sunrise');
    });

    it('should enforce 48-hour temporary password change window from first login', async () => {
      const mockPrisma = createMockPrisma();
      const tokenService = new TokenService(mockPrisma, idGen);
      const authRepo = {
        findTenantBySlug: vi.fn(async () => null),
        findTenantById: vi.fn(async (id: string) => mockTenants.find((t) => t.id === id) || null),
        findUserByIdentifier: vi.fn(async (ident: string) => mockUsers.find((u) => u.email === ident) || null),
        updateLastLogin: vi.fn(async (id: string) => {
          const u = mockUsers.find((x) => x.id === id);
          if (u) u.lastLoginAt = new Date();
        }),
        getLatestSubscription: vi.fn(async () => mockSubscriptions[0]),
      } as any;

      const authService = new AuthService(authRepo, tokenService, clock, idGen);
      const passwordHash = await argon2.hash('TempPass@1', { type: argon2.argon2id });

      mockTenants.push({
        id: 'ten_sunrise',
        name: 'Sunrise School',
        slug: 'sunrise',
        status: 'ACTIVE',
        email: 'info@sunrise.edu',
        createdAt: new Date(),
      });

      const teacherRole = { id: 'rol_teacher', key: 'TEACHER', name: 'Teacher', permissions: ['dashboard.view'] };
      const teacherUser: any = {
        id: 'usr_temp_teacher',
        tenantId: 'ten_sunrise',
        name: 'Temp Teacher',
        email: 'temp.teacher@sunrise.edu',
        passwordHash,
        roleId: teacherRole.id,
        roleKey: 'TEACHER',
        roleName: 'Teacher',
        role: teacherRole,
        status: 'ACTIVE',
        mustChangePassword: true,
        lastLoginAt: null,
        createdAt: new Date(),
      };
      mockUsers.push(teacherUser);

      // 1. First login starts 48-hour clock and returns deadline
      const firstLogin: any = await authService.login({
        identifier: 'temp.teacher@sunrise.edu',
        password: 'TempPass@1',
      });
      expect(firstLogin.mustChangePassword).toBe(true);
      expect(firstLogin.passwordChangeDeadline).toBeDefined();
      expect(firstLogin.tempPasswordHoursRemaining).toBe(48);
      expect(authRepo.updateLastLogin).toHaveBeenCalledTimes(1);

      // 2. Second login within 48 hours succeeds without resetting lastLoginAt
      teacherUser.lastLoginAt = new Date(Date.now() - 10 * 60 * 60 * 1000); // 10 hours ago
      const secondLogin: any = await authService.login({
        identifier: 'temp.teacher@sunrise.edu',
        password: 'TempPass@1',
      });
      expect(secondLogin.mustChangePassword).toBe(true);
      expect(secondLogin.tempPasswordHoursRemaining).toBe(38);
      expect(authRepo.updateLastLogin).toHaveBeenCalledTimes(1); // Not reset

      // 3. Login after 48 hours without changing password is rejected
      teacherUser.lastLoginAt = new Date(Date.now() - 49 * 60 * 60 * 1000); // 49 hours ago
      await expect(
        authService.login({
          identifier: 'temp.teacher@sunrise.edu',
          password: 'TempPass@1',
        }),
      ).rejects.toThrow(/48 hours/i);
    });

    it('should ignore stale/unknown X-Tenant-Id header during login when tenantId was not in body', async () => {
      const mockPrisma = createMockPrisma();
      const tokenService = new TokenService(mockPrisma, idGen);
      const authRepo = {
        findTenantBySlug: vi.fn(async () => null),
        findTenantById: vi.fn(async (id: string) => mockTenants.find((t) => t.id === id) || null),
        findUserByIdentifier: vi.fn(async (ident: string, tId?: string) => {
          return mockUsers.find((u) => u.email === ident && (!tId || u.tenantId === tId)) || null;
        }),
        updateLastLogin: vi.fn(),
        getLatestSubscription: vi.fn(async () => mockSubscriptions[0]),
      } as any;

      const authService = new AuthService(authRepo, tokenService, clock, idGen);
      const passwordHash = await argon2.hash('vS3BkW@JerTg', { type: argon2.argon2id });

      const tenant = {
        id: 'SCH-RKIC-0001',
        name: 'RKIC School',
        slug: 'rkic-school',
        status: 'ACTIVE',
        email: 'info@rkic.edu',
        createdAt: new Date(),
      };
      mockTenants.push(tenant);

      const role = { id: 'rol_teacher', key: 'TEACHER', name: 'Teacher', permissions: ['dashboard.view'] };
      mockUsers.push({
        id: 'RKIC-USR-0002',
        tenantId: 'SCH-RKIC-0001',
        name: 'Shubham',
        email: 'tiwarishubham5332@gmail.com',
        passwordHash,
        roleId: role.id,
        roleKey: 'TEACHER',
        roleName: 'Teacher',
        role,
        status: 'ACTIVE',
        mustChangePassword: false,
        createdAt: new Date(),
      });

      const res = await authService.login({
        identifier: 'tiwarishubham5332@gmail.com',
        password: 'vS3BkW@JerTg',
        tenantId: 'DPHS_DELHI_01',
        tenantSlug: 'dphs-delhi',
        tenantFromHeader: true,
        rememberMe: true,
      });

      expect(res.accessToken).toBeDefined();
      expect(res.tenant?.id).toBe('SCH-RKIC-0001');
    });

    it('should enforce 48-hour window to change dummy password after first login', async () => {
      const mockPrisma = createMockPrisma();
      const tokenService = new TokenService(mockPrisma, idGen);
      const authRepo = {
        findTenantBySlug: vi.fn(async () => null),
        findTenantById: vi.fn(async (id: string) => mockTenants.find((t) => t.id === id) || null),
        findUserByIdentifier: vi.fn(async (ident: string) => mockUsers.find((u) => u.email === ident) || null),
        updateLastLogin: vi.fn(async (id: string) => {
          const u = mockUsers.find((x) => x.id === id);
          if (u) u.lastLoginAt = new Date();
        }),
        getLatestSubscription: vi.fn(async () => mockSubscriptions[0]),
        getActiveSession: vi.fn(async () => null),
      } as any;

      const authService = new AuthService(authRepo, tokenService, clock, idGen);
      const passwordHash = await argon2.hash('Dummy@1234', { type: argon2.argon2id });

      const role = { id: 'rol_t', key: 'TEACHER', name: 'Teacher', permissions: ['dashboard.view'] };
      const teacherUser: any = {
        id: 'usr_temp_teacher',
        tenantId: 'ten_sunrise',
        name: 'Temp Teacher',
        email: 'temp.teacher@sunrise.edu',
        passwordHash,
        roleId: role.id,
        roleKey: 'TEACHER',
        roleName: 'Teacher',
        role,
        status: 'ACTIVE',
        mustChangePassword: true,
        lastLoginAt: null,
        createdAt: new Date(),
      };
      mockUsers.push(teacherUser);

      // 1. First login succeeds & starts 48h countdown
      const firstLogin: any = await authService.login({
        identifier: 'temp.teacher@sunrise.edu',
        password: 'Dummy@1234',
      });
      expect(firstLogin.accessToken).toBeDefined();
      expect(firstLogin.mustChangePassword).toBe(true);
      expect(firstLogin.passwordChangeDeadline).toBeDefined();
      expect(firstLogin.tempPasswordHoursRemaining).toBe(48);
      expect(authRepo.updateLastLogin).toHaveBeenCalledTimes(1);

      // 2. Login 10 hours later still succeeds without resetting firstLoginAt
      teacherUser.lastLoginAt = new Date(Date.now() - 10 * 60 * 60 * 1000);
      const secondLogin: any = await authService.login({
        identifier: 'temp.teacher@sunrise.edu',
        password: 'Dummy@1234',
      });
      expect(secondLogin.accessToken).toBeDefined();
      expect(secondLogin.mustChangePassword).toBe(true);
      expect(authRepo.updateLastLogin).toHaveBeenCalledTimes(1); // Not overwritten!

      // 3. Login after 49 hours without changing dummy password is rejected
      teacherUser.lastLoginAt = new Date(Date.now() - 49 * 60 * 60 * 1000);
      await expect(
        authService.login({
          identifier: 'temp.teacher@sunrise.edu',
          password: 'Dummy@1234',
        }),
      ).rejects.toThrow(/48 hours/i);
    });

    it('should return list of tenants with only id and name, and support search by name', async () => {
      const mockPrisma = createMockPrisma();
      const tokenService = new TokenService(mockPrisma, idGen);
      const allTenants = [
        { id: 'ten_apex_global', name: 'Apex Global Academy' },
        { id: 'ten_sunrise', name: 'Sunrise Public School' },
      ];
      const authRepo = {
        listTenants: vi.fn(async (search?: string) => {
          if (!search) return allTenants;
          return allTenants.filter((t) => t.name.toLowerCase().includes(search.toLowerCase()));
        }),
      } as any;

      const authService = new AuthService(authRepo, tokenService, clock, idGen);
      const list = await authService.listTenants();

      expect(list.length).toBe(2);
      expect(list[0]).toEqual({
        id: 'ten_apex_global',
        name: 'Apex Global Academy',
      });
      expect(Object.keys(list[0])).toEqual(['id', 'name']);

      // Test search filtering
      const filtered = await authService.listTenants('apex');
      expect(filtered.length).toBe(1);
      expect(filtered[0].id).toBe('ten_apex_global');
      expect(filtered[0].name).toBe('Apex Global Academy');
    });

    it('should reject invalid password with UNAUTHENTICATED', async () => {
      const mockPrisma = createMockPrisma();
      const tokenService = new TokenService(mockPrisma, idGen);
      const authRepo = {
        findTenantBySlug: vi.fn(async () => mockTenants[0]),
        findTenantById: vi.fn(async () => mockTenants[0]),
        findUserByIdentifier: vi.fn(async () => mockUsers[0]),
      } as any;

      const authService = new AuthService(authRepo, tokenService, clock, idGen);
      const passwordHash = await argon2.hash('Secret@123', { type: argon2.argon2id });

      mockUsers.push({
        id: 'usr_admin',
        tenantId: 'ten_01',
        email: 'admin@sunrise.edu',
        passwordHash,
        status: 'ACTIVE',
        role: { permissions: [] },
      });

      await expect(
        authService.login({
          identifier: 'admin@sunrise.edu',
          password: 'WrongPassword',
        }),
      ).rejects.toThrow(DomainError);
    });

    it('should return current user profile and format active session with string or date values in me()', async () => {
      const mockPrisma = createMockPrisma();
      const tokenService = new TokenService(mockPrisma, idGen);
      const authRepo = {
        findUserById: vi.fn(async (id: string) => mockUsers.find((u) => u.id === id) || null),
        findTenantById: vi.fn(async (id: string) => mockTenants.find((t) => t.id === id) || null),
        getActiveSession: vi.fn(async () => ({
          id: 'ses_2026_27',
          name: '2026-27',
          startDate: '2026-04-01',
          endDate: '2027-03-31',
          isActive: true,
        })),
      } as any;

      const authService = new AuthService(authRepo, tokenService, clock, idGen);

      const tenant = {
        id: 'ten_apex_global',
        name: 'Apex Global Academy',
        slug: 'apex-global',
        status: 'ACTIVE',
        email: 'info@apex.edu',
        createdAt: new Date(),
      };
      mockTenants.push(tenant);

      const user = {
        id: 'usr_ten_apex_global_admin',
        tenantId: 'ten_apex_global',
        email: 'admin.dps@schoolerp.com',
        name: 'Admin DPS',
        roleKey: 'ADMIN',
        roleName: 'School Admin',
        roleId: 'rol_admin',
        status: 'ACTIVE',
        createdAt: new Date(),
        role: { permissions: ['dashboard.view', 'students.view'] },
        tenant,
      };
      mockUsers.push(user);

      const res = await authService.me('usr_ten_apex_global_admin', 'ten_apex_global');

      expect(res.user.id).toBe('usr_ten_apex_global_admin');
      expect(res.tenant?.slug).toBe('apex-global');
      expect(res.permissions).toContain('dashboard.view');
      expect(res.activeSession).toBeDefined();
      expect(res.activeSession.id).toBe('ses_2026_27');
      expect(res.activeSession.startDate).toBe('2026-04-01');
      expect(res.activeSession.endDate).toBe('2027-03-31');
    });
  });

  describe('Onboarding & Tenant Registration Flow', () => {
    it('should atomically register new school tenant, super admin user, default roles, trial subscription, and session', async () => {
      const mockPrisma = createMockPrisma();
      const tokenService = new TokenService(mockPrisma, idGen);
      const onboardingService = new OnboardingService(mockPrisma, tokenService, idGen);

      const res = await onboardingService.registerSchool({
        schoolName: 'Sunrise Public School',
        city: 'Prayagraj',
        state: 'Uttar Pradesh',
        adminName: 'Shubham Tiwari',
        email: 'admin@sunrise.edu',
        phone: '+919876543210',
        password: 'Password@123',
        planCode: 'GROWTH',
        billingCycle: 'YEARLY',
        acceptTerms: true,
      });

      expect(res.tenant.name).toBe('Sunrise Public School');
      expect(res.tenant.status).toBe('TRIAL');
      expect(res.user.email).toBe('admin@sunrise.edu');
      expect(res.user.roleKey).toBe('SUPER_ADMIN');
      expect(res.subscription.status).toBe('TRIAL');
      expect(res.accessToken).toBeDefined();
      expect(res.refreshToken).toBeDefined();

      // Verify that default system roles were created
      expect(mockRoles.length).toBeGreaterThanOrEqual(8);
      expect(mockRoles.some((r) => r.key === 'SUPER_ADMIN')).toBe(true);
      expect(mockRoles.some((r) => r.key === 'TEACHER')).toBe(true);
      expect(mockRoles.some((r) => r.key === 'ACCOUNTANT')).toBe(true);

      // Verify academic session created
      expect(mockAcademicSessions.length).toBe(1);
      expect(mockAcademicSessions[0].isActive ?? mockAcademicSessions[0].isCurrent).toBe(true);
    });

    it('should send an onboarding welcome email with login link when school registration succeeds', async () => {
      const mockPrisma = createMockPrisma();
      const tokenService = new TokenService(mockPrisma, idGen);
      const mockMailService = {
        sendOnboardingWelcomeEmail: vi.fn().mockResolvedValue(true),
      } as any;
      const onboardingService = new OnboardingService(mockPrisma, tokenService, idGen, mockMailService);

      await onboardingService.registerSchool({
        schoolName: 'Delhi Heritage Academy',
        city: 'New Delhi',
        state: 'Delhi',
        adminName: 'Rohan Sharma',
        email: 'rohan.admin@delhiheritage.edu',
        phone: '+919811223344',
        password: 'Password@123',
        planCode: 'GROWTH',
        billingCycle: 'YEARLY',
        acceptTerms: true,
      });

      expect(mockMailService.sendOnboardingWelcomeEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          toEmail: 'rohan.admin@delhiheritage.edu',
          adminName: 'Rohan Sharma',
          schoolName: 'Delhi Heritage Academy',
          loginUrl: expect.stringContaining('/login'),
        }),
      );
    });
  });

  describe('Subscription & Plan Management', () => {
    it('should generate gateway order on checkout and activate plan on confirm', async () => {
      const mockPrisma = createMockPrisma();
      const subService = new SubscriptionService(mockPrisma, idGen);

      const plan = mockPlans.find((p) => p.code === 'GROWTH');
      const tenantId = 'ten_test';
      mockTenants.push({ id: tenantId, status: 'TRIAL' });

      // Checkout
      const checkoutRes = await subService.checkout(tenantId, {
        planCode: 'GROWTH',
        billingCycle: 'YEARLY',
        couponCode: 'WELCOME10', // 10% discount
      });

      expect(checkoutRes.orderId).toBeDefined();
      expect(checkoutRes.amount).toBe(Math.round(plan.priceYearly * 0.9));
      expect(checkoutRes.gateway).toBe('RAZORPAY');

      // Confirm
      const confirmRes = await subService.confirm(tenantId, {
        orderId: checkoutRes.orderId,
        paymentId: 'pay_rzp_123',
        signature: 'sig_valid_hash',
      });

      expect(confirmRes.status).toBe('ACTIVE');
      expect(confirmRes.planName).toBe(plan.name);

      // Verify invoice generated
      expect(mockInvoices.length).toBe(1);
      expect(mockInvoices[0].status).toBe('PAID');
    });

    it('should reject plan downgrade if current student count exceeds new plan limit', async () => {
      const mockPrisma = createMockPrisma();
      const subService = new SubscriptionService(mockPrisma, idGen);
      const tenantId = 'ten_large';

      // Current tenant has 800 students
      mockSubscriptions.push({
        id: 'sub_large',
        tenantId,
        planId: 'pln_pro',
        planName: 'Pro',
        status: 'ACTIVE',
        billingCycle: 'YEARLY',
        currentPeriodStart: new Date(),
        currentPeriodEnd: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
        autoRenew: true,
        usage: { students: 800, staff: 50 },
        limits: { students: 3000, staff: 300 },
      });

      // Attempt downgrade to STARTER (limit: 300 students)
      await expect(
        subService.changePlan(tenantId, {
          planCode: 'STARTER',
          billingCycle: 'MONTHLY',
        }),
      ).rejects.toThrow(DomainError);
    });
  });

  describe('Platform Owner Capabilities', () => {
    it('should calculate platform metrics and update tenant status', async () => {
      const mockPrisma = createMockPrisma();
      const platformService = new PlatformService(mockPrisma, idGen);

      mockTenants.push(
        { id: 'ten_01', status: 'ACTIVE' },
        { id: 'ten_02', status: 'TRIAL' },
      );

      const metrics = await platformService.getMetrics();
      expect(metrics.totalSchools).toBe(2);
      expect(metrics.activeSchools).toBe(1);
      expect(metrics.trialSchools).toBe(1);

      // Suspend tenant
      const updatedTenant = await platformService.updateTenantStatus('ten_01', {
        status: 'SUSPENDED',
        reason: 'Payment defaulted',
      });

      expect(updatedTenant.status).toBe('SUSPENDED');
    });
  });

  describe('RBAC Roles & Users Administration', () => {
    it('should create custom role and prevent deleting system roles', async () => {
      const mockPrisma = createMockPrisma();
      const rolesService = new RolesService(mockPrisma, idGen);
      const tenantId = 'ten_rbac';

      const systemRole = {
        id: 'rol_sys_01',
        tenantId,
        key: 'SUPER_ADMIN',
        name: 'Super Admin',
        isSystem: true,
        permissions: ['roles.manage'],
      };
      mockRoles.push(systemRole);

      // Create custom role
      const customRole = await rolesService.createRole(tenantId, {
        name: 'Front Desk Coordinator',
        description: 'Front desk reception desk',
        permissions: ['students.view', 'fees.collect'],
      });

      expect(customRole.name).toBe('Front Desk Coordinator');
      expect(customRole.isSystem).toBe(false);

      // Attempt deleting system role should be forbidden
      await expect(rolesService.deleteRole(tenantId, systemRole.id)).rejects.toThrow(
        'System roles cannot be deleted',
      );

      // Deleting custom role succeeds
      await rolesService.deleteRole(tenantId, customRole.id);
      expect(mockRoles.some((r) => r.id === customRole.id)).toBe(false);
    });

    it('should invite user, prevent deactivating last Super Admin, and accept invite', async () => {
      const mockPrisma = createMockPrisma();
      const tokenService = new TokenService(mockPrisma, idGen);
      const usersService = new UsersService(mockPrisma, tokenService, idGen);
      const tenantId = 'ten_usr_test';

      const teacherRole = {
        id: 'rol_teacher',
        tenantId,
        key: 'TEACHER',
        name: 'Teacher',
        permissions: ['students.view', 'attendance.student.mark'],
      };
      const superAdminRole = {
        id: 'rol_sa',
        tenantId,
        key: 'SUPER_ADMIN',
        name: 'Super Admin',
        permissions: ['roles.manage'],
      };
      mockRoles.push(teacherRole, superAdminRole);

      // Primary Super Admin
      const saUser = {
        id: 'usr_sa',
        tenantId,
        email: 'sa@school.edu',
        roleId: superAdminRole.id,
        roleKey: 'SUPER_ADMIN',
        status: 'ACTIVE',
      };
      mockUsers.push(saUser);

      // Try deactivating the only active super admin -> forbidden
      await expect(
        usersService.updateUserStatus(tenantId, saUser.id, { status: 'INACTIVE' }),
      ).rejects.toThrow('Cannot deactivate the only active Super Admin');

      // Invite teacher
      const inviteRes = await usersService.inviteUser(tenantId, {
        email: 'teacher@school.edu',
        name: 'Amit Sharma',
        roleId: teacherRole.id,
      });

      expect(inviteRes.user.status).toBe('INVITED');
      expect(inviteRes.inviteLink).toContain('/accept-invite?token=');

      // Extract raw token from invite link and accept invite
      const token = inviteRes.inviteLink.split('token=')[1];
      const acceptRes = await usersService.acceptInvite({
        token,
        password: 'NewTeacherPassword@123',
      });

      expect(acceptRes.accessToken).toBeDefined();
      expect(acceptRes.refreshToken).toBeDefined();

      const activatedUser = mockUsers.find((u) => u.email === 'teacher@school.edu');
      expect(activatedUser.status).toBe('ACTIVE');
    });
  });
});
