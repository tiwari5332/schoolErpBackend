import 'reflect-metadata';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import argon2 from 'argon2';
import { AuthRepository } from '../src/modules/auth/auth.repository';
import { AuthService } from '../src/modules/auth/auth.service';
import { SettingsController } from '../src/modules/settings/settings.controller';
import { SettingsService, DEFAULT_PREFERENCES } from '../src/modules/settings/settings.service';
import { AttendanceController } from '../src/modules/attendance/attendance.controller';
import { AttendanceService } from '../src/modules/attendance/attendance.service';
import { StaffController } from '../src/modules/staff/staff.controller';
import { StaffService } from '../src/modules/staff/staff.service';
import { TwoFactorService } from '../src/modules/auth/two-factor.service';
import { TokenService } from '../src/modules/auth/token.service';
import { Clock } from '../src/common/clock';
import { IdGenerator } from '../src/common/id.generator';
import { backfillExistingSchoolGeofence } from '../prisma/backfill-school-geofence';

function createStatefulMockDb() {
  const tenantId = 'ten_geo_01';
  // Note: Tenant objects intentionally omit campusLat / campusLng / geofenceRadiusMeters
  // to mirror production schema & databases where tenants.campus_lat does not exist.
  const tenants: any[] = [
    {
      id: tenantId,
      name: 'Apex Public School',
      slug: 'apex-public',
      logoUrl: null,
      brandColor: '#4F46E5',
      board: 'CBSE',
      udiseCode: '0911001',
      address: { city: 'Noida' },
      phone: '9876543210',
      email: 'info@apex.edu',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      status: 'ACTIVE',
      onboardingDismissed: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ];
  // Optional simulated DB columns on `tenants` (only populated when tenantColumnsExist = true)
  const tenantColumnGeoStore = new Map<
    string,
    { campus_lat: number | null; campus_lng: number | null; geofence_radius_meters: number | null }
  >();
  const preferencesStore = new Map<string, any>();
  let preferencesTableExists = true;
  let allowCreatePreferencesTable = true;
  let tenantColumnsExist = false;

  const roles: any[] = [
    {
      id: 'rol_teacher',
      tenantId,
      key: 'TEACHER',
      name: 'Teacher',
      permissions: ['attendance.staff.view', 'attendance.staff.mark', 'leave.apply'],
    },
    {
      id: 'rol_admin',
      tenantId,
      key: 'ADMIN',
      name: 'Admin',
      permissions: ['settings.manage', 'attendance.staff.mark', 'leave.approve'],
    },
  ];

  const staff: any[] = [
    {
      id: 'stf_t1',
      tenantId,
      userId: 'usr_t1',
      employeeCode: 'EMP-001',
      firstName: 'Asha',
      lastName: 'Verma',
      fullName: 'Asha Verma',
      email: 'asha@apex.edu',
      phone: '9876543211',
      status: 'ACTIVE',
    },
    {
      id: 'stf_admin',
      tenantId,
      userId: 'usr_admin',
      employeeCode: 'EMP-000',
      firstName: 'Principal',
      lastName: 'Admin',
      fullName: 'Principal Admin',
      email: 'admin@apex.edu',
      phone: '9876543200',
      status: 'ACTIVE',
    },
  ];

  const users: any[] = [
    {
      id: 'usr_t1',
      tenantId,
      name: 'Asha Verma',
      email: 'asha@apex.edu',
      phone: '9876543211',
      passwordHash: '',
      roleId: 'rol_teacher',
      roleKey: 'TEACHER',
      roleName: 'Teacher',
      status: 'ACTIVE',
      mustChangePassword: false,
      linkedStaffId: 'stf_t1',
      linkedStudentIds: [],
      twoFactorEnabled: false,
      twoFactorSecretEncrypted: null,
      twoFactorPendingSecretEncrypted: null,
      lastTotpStep: null,
      lastLoginAt: null,
      createdAt: new Date(),
    },
  ];
  const subscriptions: any[] = [
    {
      id: 'sub_01',
      tenantId,
      status: 'ACTIVE',
      trialEndsAt: null,
      createdAt: new Date(),
    },
  ];
  const refreshTokens: any[] = [];
  const students: any[] = [
    {
      id: 'stu_01',
      tenantId,
      classId: 'cls_1',
      sectionId: 'sec_1',
      rollNo: '1',
      fullName: 'Aarav Sharma',
      status: 'ACTIVE',
    },
  ];
  const studentAttendance: any[] = [];
  const calendarEvents: any[] = [];
  const staffAttendance: any[] = [];
  const leaves: any[] = [];
  const auditLogs: any[] = [];
  const recoveryRequests: any[] = [];

  const assertNoPrismaTenantGeoFields = (args: any) => {
    const checkObj = (obj: any) => {
      if (!obj || typeof obj !== 'object') return;
      for (const key of ['campusLat', 'campusLng', 'geofenceRadiusMeters']) {
        if (key in obj) {
          throw new Error(
            `The column tenants.${key} does not exist in the current database (Prisma Tenant model must not include geofence columns).`,
          );
        }
      }
    };
    checkObj(args?.select);
    checkObj(args?.data);
    checkObj(args?.where);
  };

  const matchStr = (actual: any, cond: any): boolean => {
    if (cond === undefined) return true;
    if (cond === null) return actual == null;
    if (typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof Date)) {
      if ('lte' in cond && !(actual <= cond.lte)) return false;
      if ('gte' in cond && !(actual >= cond.gte)) return false;
      if ('startsWith' in cond && !String(actual || '').startsWith(cond.startsWith)) return false;
      if ('in' in cond && Array.isArray(cond.in) && !cond.in.includes(actual)) return false;
      if ('equals' in cond) {
        if (cond.mode === 'insensitive') {
          return String(actual || '').toLowerCase() === String(cond.equals || '').toLowerCase();
        }
        return actual === cond.equals;
      }
      if ('not' in cond) return actual !== cond.not;
      return true;
    }
    return actual === cond;
  };

  const matchRow = (row: any, where: any): boolean => {
    if (!where) return true;
    for (const [k, v] of Object.entries(where)) {
      if (v === undefined) continue;
      if (k === 'OR' && Array.isArray(v)) {
        if (!v.some((sub) => matchRow(row, sub))) return false;
        continue;
      }
      if (!matchStr(row[k], v)) return false;
    }
    return true;
  };

  const attachUserRelations = (u: any, include?: any) => ({
    ...u,
    ...(include?.role ? { role: roles.find((r) => r.id === u.roleId) || null } : {}),
    ...(include?.tenant ? { tenant: tenants.find((t) => t.id === u.tenantId) || null } : {}),
  });

  const prisma: any = {
    $executeRawUnsafe: vi.fn(async (sql: string, ...params: any[]) => {
      if (sql.includes('CREATE TABLE IF NOT EXISTS saas_tenant_preferences')) {
        if (!allowCreatePreferencesTable) {
          throw new Error('permission denied to create table saas_tenant_preferences');
        }
        preferencesTableExists = true;
        return 0;
      }
      if (sql.includes('INSERT INTO saas_tenant_preferences')) {
        if (!preferencesTableExists) {
          throw new Error('relation "saas_tenant_preferences" does not exist');
        }
        const [tid, json] = params;
        preferencesStore.set(tid, JSON.parse(json));
        return 1;
      }
      if (sql.includes('UPDATE saas_tenant_preferences')) {
        if (!preferencesTableExists) {
          throw new Error('relation "saas_tenant_preferences" does not exist');
        }
        const [tid, json] = params;
        if (preferencesStore.has(tid)) {
          preferencesStore.set(tid, JSON.parse(json));
          return 1;
        }
        return 0;
      }
      if (sql.includes('UPDATE tenants')) {
        if (!tenantColumnsExist) {
          throw new Error('column "campus_lat" of relation "tenants" does not exist');
        }
        const [tid, lat, lng, radius] = params;
        const cur = tenantColumnGeoStore.get(tid) || {
          campus_lat: null,
          campus_lng: null,
          geofence_radius_meters: 50,
        };
        tenantColumnGeoStore.set(tid, {
          campus_lat: lat ?? null,
          campus_lng: lng ?? null,
          geofence_radius_meters:
            typeof radius === 'number' ? radius : cur.geofence_radius_meters,
        });
        return 1;
      }
      return 1;
    }),
    $queryRawUnsafe: vi.fn(async (sql: string, ...params: any[]) => {
      if (sql.includes('to_regclass')) {
        return [{ reg: preferencesTableExists ? 'saas_tenant_preferences' : null }];
      }
      if (sql.includes('information_schema.columns') && sql.includes("table_name = 'tenants'")) {
        if (!tenantColumnsExist) return [];
        return [
          { column_name: 'campus_lat' },
          { column_name: 'campus_lng' },
          { column_name: 'geofence_radius_meters' },
        ];
      }
      if (sql.includes('FROM tenants')) {
        if (!tenantColumnsExist) {
          throw new Error('column tenants.campus_lat does not exist in the current database');
        }
        if (sql.includes('ANY(')) {
          const [ids] = params;
          return (Array.isArray(ids) ? ids : []).map((id: string) => {
            const col = tenantColumnGeoStore.get(id) || {
              campus_lat: null,
              campus_lng: null,
              geofence_radius_meters: 50,
            };
            return { id, ...col };
          });
        }
        const [tid] = params;
        if (!tenants.some((t) => t.id === tid)) return [];
        const col = tenantColumnGeoStore.get(tid) || {
          campus_lat: null,
          campus_lng: null,
          geofence_radius_meters: 50,
        };
        return [col];
      }
      if (sql.includes('FROM saas_tenant_preferences')) {
        if (!preferencesTableExists) {
          throw new Error('relation "saas_tenant_preferences" does not exist');
        }
        if (sql.includes('ANY(')) {
          const [ids] = params;
          return (Array.isArray(ids) ? ids : [])
            .filter((tid: string) => preferencesStore.has(tid))
            .map((tid: string) => ({ tenant_id: tid, data: preferencesStore.get(tid) }));
        }
        const [tid] = params;
        const data = preferencesStore.get(tid);
        return data ? [{ data }] : [];
      }
      return [];
    }),
    tenant: {
      findFirst: vi.fn(async (args: any) => {
        assertNoPrismaTenantGeoFields(args);
        return tenants.find((t) => matchRow(t, args?.where)) || null;
      }),
      findUnique: vi.fn(async (args: any) => {
        assertNoPrismaTenantGeoFields(args);
        return tenants.find((t) => matchRow(t, args?.where)) || null;
      }),
      findMany: vi.fn(async (args: any = {}) => {
        assertNoPrismaTenantGeoFields(args);
        const { where, skip = 0, take } = args;
        const filtered = tenants.filter((t) => matchRow(t, where));
        return typeof take === 'number' ? filtered.slice(skip, skip + take) : filtered.slice(skip);
      }),
      update: vi.fn(async (args: any) => {
        assertNoPrismaTenantGeoFields(args);
        const { where, data } = args;
        const idx = tenants.findIndex((t) => t.id === where.id);
        if (idx === -1) return null;
        tenants[idx] = { ...tenants[idx], ...data, updatedAt: new Date() };
        return tenants[idx];
      }),
    },
    user: {
      findUnique: vi.fn(async ({ where, include }: any) => {
        const u = users.find((x) => matchRow(x, where)) || null;
        return u ? attachUserRelations(u, include) : null;
      }),
      findFirst: vi.fn(async ({ where, include }: any) => {
        const u = users.find((x) => matchRow(x, where)) || null;
        return u ? attachUserRelations(u, include) : null;
      }),
      findMany: vi.fn(async ({ where, include }: any) => {
        return users.filter((x) => matchRow(x, where)).map((u) => attachUserRelations(u, include));
      }),
      update: vi.fn(async ({ where, data, include }: any) => {
        const idx = users.findIndex((x) => x.id === where.id);
        if (idx === -1) return null;
        users[idx] = { ...users[idx], ...data };
        return attachUserRelations(users[idx], include);
      }),
    },
    subscription: {
      findFirst: vi.fn(
        async ({ where }: any) => subscriptions.find((s) => matchRow(s, where)) || null,
      ),
    },
    refreshToken: {
      create: vi.fn(async ({ data }: any) => {
        refreshTokens.push(data);
        return data;
      }),
    },
    saasStaff: {
      findFirst: vi.fn(async ({ where }: any) => staff.find((s) => matchRow(s, where)) || null),
      findMany: vi.fn(async ({ where }: any) => staff.filter((s) => matchRow(s, where))),
    },
    saasStudent: {
      findMany: vi.fn(async ({ where }: any) => students.filter((s) => matchRow(s, where))),
    },
    saasStudentAttendance: {
      findMany: vi.fn(async ({ where }: any) => studentAttendance.filter((a) => matchRow(a, where))),
    },
    calendarEvent: {
      findFirst: vi.fn(async ({ where }: any) => calendarEvents.find((c) => matchRow(c, where)) || null),
    },
    saasStaffAttendance: {
      findFirst: vi.fn(
        async ({ where }: any) => staffAttendance.find((a) => matchRow(a, where)) || null,
      ),
      findMany: vi.fn(async ({ where }: any) => staffAttendance.filter((a) => matchRow(a, where))),
      create: vi.fn(async ({ data }: any) => {
        if (staffAttendance.some((a) => a.id === data.id)) {
          throw new Error(`Unique constraint failed on the fields: (id)`);
        }
        const rec = { ...data, createdAt: new Date(), updatedAt: new Date(), markedAt: new Date() };
        staffAttendance.push(rec);
        return rec;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const idx = staffAttendance.findIndex((a) => a.id === where.id);
        if (idx === -1) return null;
        staffAttendance[idx] = { ...staffAttendance[idx], ...data, updatedAt: new Date() };
        return staffAttendance[idx];
      }),
    },
    saasLeave: {
      findFirst: vi.fn(async ({ where }: any) => leaves.find((l) => matchRow(l, where)) || null),
      findMany: vi.fn(async ({ where }: any) => leaves.filter((l) => matchRow(l, where))),
      update: vi.fn(async ({ where, data }: any) => {
        const idx = leaves.findIndex((l) => l.id === where.id);
        if (idx === -1) return null;
        leaves[idx] = { ...leaves[idx], ...data, updatedAt: new Date() };
        return leaves[idx];
      }),
    },
    auditLog: {
      create: vi.fn(async ({ data }: any) => {
        if (auditLogs.some((a) => a.id === data.id)) {
          throw new Error(`Unique constraint failed on the fields: (id)`);
        }
        const rec = { ...data, createdAt: new Date() };
        auditLogs.push(rec);
        return rec;
      }),
    },
    twoFactorRecoveryRequest: {
      create: vi.fn(async ({ data }: any) => {
        if (recoveryRequests.some((r) => r.id === data.id)) {
          throw new Error(`Unique constraint failed on the fields: (id)`);
        }
        const rec = { ...data, createdAt: new Date() };
        recoveryRequests.push(rec);
        return rec;
      }),
    },
  };

  return {
    tenantId,
    prisma,
    tenants,
    tenantColumnGeoStore,
    preferencesStore,
    setPreferencesTableExists: (exists: boolean) => {
      preferencesTableExists = exists;
    },
    setAllowCreatePreferencesTable: (allowed: boolean) => {
      allowCreatePreferencesTable = allowed;
    },
    setTenantColumnsExist: (exists: boolean) => {
      tenantColumnsExist = exists;
    },
    staff,
    users,
    staffAttendance,
    leaves,
    auditLogs,
    recoveryRequests,
  };
}

describe('Campus Geofence Settings, Server-Side Attendance, Leave Decision Lock & Unique Audit IDs', () => {
  const clock = new Clock();
  let db: ReturnType<typeof createStatefulMockDb>;
  let idGen: IdGenerator;
  let authRepo: AuthRepository;
  let tokenService: TokenService;
  let authService: AuthService;
  let settingsService: SettingsService;
  let settingsController: SettingsController;
  let attendanceService: AttendanceService;
  let attendanceController: AttendanceController;
  let staffService: StaffService;
  let staffController: StaffController;

  beforeEach(() => {
    db = createStatefulMockDb();
    idGen = new IdGenerator(db.prisma);
    authRepo = new AuthRepository(db.prisma);
    tokenService = new TokenService(db.prisma, idGen);
    authService = new AuthService(authRepo, tokenService, clock, idGen);
    settingsService = new SettingsService(db.prisma, clock, idGen);
    settingsController = new SettingsController(settingsService);
    attendanceService = new AttendanceService(db.prisma, clock, idGen);
    attendanceController = new AttendanceController(attendanceService);
    staffService = new StaffService(db.prisma, clock, idGen);
    staffController = new StaffController(staffService);
  });

  describe('1. Non-Blocking Unmigrated DB Resilience + Settings & Server-Side Haversine via saas_tenant_preferences', () => {
    const adminUser = {
      userId: 'usr_admin',
      tenantId: 'ten_geo_01',
      roleKey: 'ADMIN',
      permissions: ['settings.manage'],
    };

    const teacherUser = {
      userId: 'usr_t1',
      tenantId: 'ten_geo_01',
      roleKey: 'TEACHER',
      permissions: ['attendance.staff.view', 'attendance.staff.mark'],
    };

    it('never fails AuthRepository/AuthService.login, SettingsService, or non-punch Attendance endpoints when tenants lacks campus_lat/campus_lng columns', async () => {
      db.setTenantColumnsExist(false);
      db.setPreferencesTableExists(false);
      db.setAllowCreatePreferencesTable(false);
      db.users[0].passwordHash = await argon2.hash('Secret@123', { type: argon2.argon2id });

      // 1. AuthRepository & AuthService.login succeed without touching tenants.campus_lat
      const foundTenant = await authRepo.findTenantById(db.tenantId);
      expect(foundTenant?.id).toBe(db.tenantId);
      const loginRes: any = await authService.login({
        identifier: 'asha@apex.edu',
        password: 'Secret@123',
        tenantId: db.tenantId,
      });
      expect(loginRes.accessToken).toBeTruthy();
      expect(loginRes.tenant.id).toBe(db.tenantId);

      // 2. SettingsService.getSchoolProfile succeeds cleanly with safe defaults
      const profile = await settingsService.getSchoolProfile(db.tenantId);
      expect(profile.id).toBe(db.tenantId);
      expect(profile.campusLat).toBeNull();
      expect(profile.campusLng).toBeNull();
      expect(profile.geofenceRadiusMeters).toBe(50);

      // 3. Non-punch attendance endpoints succeed cleanly even when geofence table/columns are missing
      const myAtt = await attendanceService.getMyStaffAttendance(db.tenantId, 'usr_t1');
      expect(myAtt.campusGeofence).toEqual({
        name: 'Apex Public School',
        lat: null,
        lng: null,
        radiusMeters: 50,
      });

      const stuAtt = await attendanceService.getStudentAttendance(db.tenantId, {
        classId: 'cls_1',
        sectionId: 'sec_1',
        date: '2026-12-10',
      });
      expect(stuAtt.records).toHaveLength(1);

      const staffMark = await attendanceService.markStaffAttendance(db.tenantId, 'usr_admin', {
        date: '2026-12-10',
        records: [{ staffId: 'stf_t1', status: 'PRESENT' }],
      });
      expect(staffMark.present).toBe(1);
    });

    it('defaults campus coordinates to null and radius to 50m, and persists updates via saas_tenant_preferences without requiring Tenant columns', async () => {
      db.setTenantColumnsExist(false);

      const initialProfile = await settingsController.getSchoolProfile(adminUser);
      expect(initialProfile.campusLat).toBeNull();
      expect(initialProfile.campusLng).toBeNull();
      expect(initialProfile.geofenceRadiusMeters).toBe(50);

      const initialPrefs = await settingsController.getPreferences(adminUser);
      expect(initialPrefs.campusLat).toBeNull();
      expect(initialPrefs.campusLng).toBeNull();
      expect(initialPrefs.geofenceRadiusMeters).toBe(50);

      // Update via PUT /settings/school -> persisted in saas_tenant_preferences
      const updatedProfile = await settingsController.updateSchoolProfile(adminUser, {
        campusLat: 28.5355,
        campusLng: 77.391,
        geofenceRadiusMeters: 120,
      });
      expect(updatedProfile.campusLat).toBe(28.5355);
      expect(updatedProfile.campusLng).toBe(77.391);
      expect(updatedProfile.geofenceRadiusMeters).toBe(120);
      expect(db.preferencesStore.get(db.tenantId)).toMatchObject({
        campusLat: 28.5355,
        campusLng: 77.391,
        geofenceRadiusMeters: 120,
      });

      // Synced in GET /settings/preferences and GET /attendance/staff/me
      const syncedPrefs = await settingsController.getPreferences(adminUser);
      expect(syncedPrefs.campusLat).toBe(28.5355);
      expect(syncedPrefs.campusLng).toBe(77.391);
      expect(syncedPrefs.geofenceRadiusMeters).toBe(120);

      const myAtt = await attendanceController.getMyStaffAttendance(teacherUser);
      expect(myAtt.campusGeofence).toEqual({
        name: 'Apex Public School',
        lat: 28.5355,
        lng: 77.391,
        radiusMeters: 120,
      });

      // Update via PUT /settings/preferences
      const updatedPrefs = await settingsController.updatePreferences(adminUser, {
        campusLat: 28.6139,
        campusLng: 77.209,
        geofenceRadiusMeters: 250,
      });
      expect(updatedPrefs.campusLat).toBe(28.6139);
      expect(updatedPrefs.campusLng).toBe(77.209);
      expect(updatedPrefs.geofenceRadiusMeters).toBe(250);

      const syncedProfile = await settingsController.getSchoolProfile(adminUser);
      expect(syncedProfile.campusLat).toBe(28.6139);
      expect(syncedProfile.campusLng).toBe(77.209);
      expect(syncedProfile.geofenceRadiusMeters).toBe(250);

      // Clearing back to null persists cleanly without leaking stale coordinates
      const cleared = await settingsController.updateSchoolProfile(adminUser, {
        campusLat: null,
        campusLng: null,
      });
      expect(cleared.campusLat).toBeNull();
      expect(cleared.campusLng).toBeNull();

      const afterClearAtt = await attendanceController.getMyStaffAttendance(teacherUser);
      expect(afterClearAtt.campusGeofence.lat).toBeNull();
      expect(afterClearAtt.campusGeofence.lng).toBeNull();
    });

    it('rejects out-of-range or unpaired coordinates and invalid geofence radius', async () => {
      await expect(
        settingsController.updateSchoolProfile(adminUser, { campusLat: 95, campusLng: 77.39 }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

      await expect(
        settingsController.updatePreferences(adminUser, { campusLat: 28.5, campusLng: 185 }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

      await expect(
        settingsController.updatePreferences(adminUser, { geofenceRadiusMeters: 5 }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

      await expect(
        settingsController.updatePreferences(adminUser, { geofenceRadiusMeters: 5001 }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

      await expect(
        settingsController.updateSchoolProfile(adminUser, { campusLat: 28.5 }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    });

    it('blocks ONLY punch-in on missing/outside GPS when geofence is configured in saas_tenant_preferences while keeping all non-punch features unblocked', async () => {
      db.setTenantColumnsExist(false);

      // Unconfigured campus -> getMyStaffAttendance returns null coords + 50m default, and web punch succeeds
      const beforeConfig = await attendanceController.getMyStaffAttendance(teacherUser);
      expect(beforeConfig.campusGeofence).toEqual({
        name: 'Apex Public School',
        lat: null,
        lng: null,
        radiusMeters: 50,
      });
      const unconfiguredPunch = await attendanceController.staffSelfCheckIn(teacherUser, {
        action: 'CHECK_IN',
      });
      expect(unconfiguredPunch.status).toBe('PRESENT');

      // Reset today's attendance and configure school geofence via saas_tenant_preferences: (28.5355, 77.3910), radius 100m
      db.staffAttendance.length = 0;
      await settingsController.updatePreferences(adminUser, {
        campusLat: 28.5355,
        campusLng: 77.391,
        geofenceRadiusMeters: 100,
      });

      // Missing coordinates when campus is configured -> blocks ONLY punch-in with VALIDATION_ERROR even if client spoofs inCampus/distanceMeters
      await expect(
        attendanceController.staffSelfCheckIn(teacherUser, {
          action: 'CHECK_IN',
          inCampus: true,
          distanceMeters: 5,
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

      // Out-of-range coordinates -> VALIDATION_ERROR
      await expect(
        attendanceController.staffSelfCheckIn(teacherUser, {
          action: 'CHECK_IN',
          lat: 91,
          lng: 77.391,
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

      // Outside configured 100m perimeter (~278m north) EVEN WITH spoofed inCampus=true & distanceMeters=10 -> blocked
      await expect(
        attendanceController.staffSelfCheckIn(teacherUser, {
          action: 'CHECK_IN',
          lat: 28.538,
          lng: 77.391,
          inCampus: true,
          distanceMeters: 10,
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

      // Non-punch features remain completely unblocked even after punch-in rejections
      const myAttAfterBlock = await attendanceController.getMyStaffAttendance(teacherUser);
      expect(myAttAfterBlock.campusGeofence.lat).toBe(28.5355);
      const profileAfterBlock = await settingsController.getSchoolProfile(adminUser);
      expect(profileAfterBlock.campusLat).toBe(28.5355);

      // Inside configured 100m perimeter (~56m north) -> succeeds with server-computed distance
      const validIn = await attendanceController.staffSelfCheckIn(teacherUser, {
        action: 'CHECK_IN',
        lat: 28.536,
        lng: 77.391,
      });
      expect(validIn.status).toBe('PRESENT');
      expect(validIn.mode).toMatch(/^GPS Geofence \(\d+m\)$/);

      // Self check-out on the same self-checked-in row succeeds
      const validOut = await attendanceController.staffSelfCheckIn(teacherUser, {
        action: 'CHECK_OUT',
        lat: 28.536,
        lng: 77.391,
      });
      expect(validOut.checkOut).toBeTruthy();
    });
  });

  describe('2. Prevent Staff from Cancelling Decided Leaves or Overriding Admin-Locked Attendance', () => {
    const teacherActor = {
      userId: 'usr_t1',
      tenantId: 'ten_geo_01',
      roleKey: 'TEACHER',
      permissions: ['leave.apply', 'attendance.staff.mark'],
    };
    const adminActor = {
      userId: 'usr_admin',
      tenantId: 'ten_geo_01',
      roleKey: 'ADMIN',
      permissions: ['leave.approve', 'attendance.staff.mark'],
    };
    const principalActor = {
      userId: 'usr_principal',
      tenantId: 'ten_geo_01',
      roleKey: 'PRINCIPAL',
      permissions: ['leave.approve', 'attendance.staff.mark'],
    };

    it('rejects non-admin cancellation of APPROVED and REJECTED leaves while allowing PENDING and Admin overrides', async () => {
      db.leaves.push(
        {
          id: 'lev_pending',
          tenantId: db.tenantId,
          staffId: 'stf_t1',
          staffName: 'Asha Verma',
          type: 'CASUAL',
          fromDate: '2026-12-15',
          toDate: '2026-12-15',
          days: 1,
          reason: 'Errand',
          status: 'PENDING',
        },
        {
          id: 'lev_approved',
          tenantId: db.tenantId,
          staffId: 'stf_t1',
          staffName: 'Asha Verma',
          type: 'SICK',
          fromDate: '2026-12-16',
          toDate: '2026-12-16',
          days: 1,
          reason: 'Checkup',
          status: 'APPROVED',
        },
        {
          id: 'lev_rejected',
          tenantId: db.tenantId,
          staffId: 'stf_t1',
          staffName: 'Asha Verma',
          type: 'EARNED',
          fromDate: '2026-12-17',
          toDate: '2026-12-17',
          days: 1,
          reason: 'Trip',
          status: 'REJECTED',
        },
      );

      await expect(staffController.cancelLeave(teacherActor, 'lev_approved')).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      expect(db.leaves.find((l) => l.id === 'lev_approved')?.status).toBe('APPROVED');

      await expect(staffController.cancelLeave(teacherActor, 'lev_rejected')).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      expect(db.leaves.find((l) => l.id === 'lev_rejected')?.status).toBe('REJECTED');

      await staffController.cancelLeave(teacherActor, 'lev_pending');
      expect(db.leaves.find((l) => l.id === 'lev_pending')?.status).toBe('CANCELLED');

      await staffController.cancelLeave(adminActor, 'lev_approved');
      expect(db.leaves.find((l) => l.id === 'lev_approved')?.status).toBe('CANCELLED');

      await staffController.cancelLeave(principalActor, 'lev_rejected');
      expect(db.leaves.find((l) => l.id === 'lev_rejected')?.status).toBe('CANCELLED');
    });

    it('blocks non-admin self check-in/out when today is marked by Admin or covered by APPROVED leave', async () => {
      const today = clock.now().toISOString().split('T')[0];

      await attendanceService.markStaffAttendance(db.tenantId, 'usr_admin', {
        date: today,
        records: [{ staffId: 'stf_t1', status: 'ABSENT', remark: 'Absent without notice' }],
      });
      const markedRow = db.staffAttendance.find((a) => a.staffId === 'stf_t1' && a.date === today);
      expect(markedRow.markedBy).toBe('usr_admin');
      expect(markedRow.source).toBe('MANUAL');

      await expect(
        attendanceController.staffSelfCheckIn(teacherActor, { action: 'CHECK_IN' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        attendanceController.staffSelfCheckIn(teacherActor, { action: 'CHECK_OUT' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(db.staffAttendance.find((a) => a.staffId === 'stf_t1')?.status).toBe('ABSENT');

      db.staffAttendance.length = 0;
      db.leaves.push({
        id: 'lev_today_approved',
        tenantId: db.tenantId,
        staffId: 'stf_t1',
        staffName: 'Asha Verma',
        type: 'CASUAL',
        fromDate: today,
        toDate: today,
        days: 1,
        reason: 'Approved day off',
        status: 'APPROVED',
      });

      await expect(
        attendanceController.staffSelfCheckIn(teacherActor, { action: 'CHECK_IN' }),
      ).rejects.toMatchObject({ code: 'CONFLICT' });

      db.staffAttendance.push({
        id: 'att_admin_self',
        tenantId: db.tenantId,
        staffId: 'stf_admin',
        date: today,
        status: 'ABSENT',
        source: 'MANUAL',
        markedBy: 'usr_super_admin',
      });
      const adminOverride = await attendanceController.staffSelfCheckIn(adminActor, {
        action: 'CHECK_IN',
      });
      expect(adminOverride.status).toBe('PRESENT');
    });
  });

  describe('3. Collision-Free Audit Log & Recovery Request IDs Across Restarts', () => {
    it('generates unique, non-colliding auditLog IDs across separate TwoFactorService instances without failing PK constraints', async () => {
      const idGenBoot1 = new IdGenerator(db.prisma);
      const tokenService1 = new TokenService(db.prisma, idGenBoot1);
      const twoFactorBoot1 = new TwoFactorService(db.prisma, idGenBoot1, tokenService1);

      const idGenBoot2 = new IdGenerator(db.prisma);
      const tokenService2 = new TokenService(db.prisma, idGenBoot2);
      const twoFactorBoot2 = new TwoFactorService(db.prisma, idGenBoot2, tokenService2);

      await twoFactorBoot1.startEnrollment('usr_t1');
      await twoFactorBoot2.startEnrollment('usr_t1');
      await twoFactorBoot2.startEnrollment('usr_t1');

      expect(db.auditLogs).toHaveLength(3);
      const ids = db.auditLogs.map((a) => a.id);
      expect(new Set(ids).size).toBe(3);
      for (const id of ids) {
        expect(typeof id).toBe('string');
        expect(id.length).toBeLessThanOrEqual(64);
        expect(id).not.toBe('AUD-0001');
      }

      const gen1 = IdGenerator.create('AUD');
      const gen2 = IdGenerator.create('AUD');
      expect(gen1).not.toBe(gen2);
      expect(gen1).not.toBe('AUD-0001');
    });
  });

  describe('4. Idempotent Backfill of Existing School Geofence Coordinates (28.6139, 77.2090)', () => {
    it('backfills cleanly via saas_tenant_preferences when tenants.campus_lat does not exist (creating table if missing) and is idempotent', async () => {
      db.setTenantColumnsExist(false);
      db.setPreferencesTableExists(false);

      // School A (ten_geo_01): no preferences row yet
      // School B: already has custom coordinates in preferencesStore once table exists
      db.tenants.push({
        id: 'ten_geo_custom',
        name: 'Custom Campus School',
        slug: 'custom-campus',
        email: 'custom@school.edu',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      db.preferencesStore.set('ten_geo_custom', {
        feeDueDay: 15,
        campusLat: 28.5355,
        campusLng: 77.391,
        geofenceRadiusMeters: 150,
      });

      // School C: preferences row has null coords and invalid radius 0
      db.tenants.push({
        id: 'ten_geo_partial',
        name: 'Partial Geo School',
        slug: 'partial-geo',
        email: 'partial@school.edu',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      db.preferencesStore.set('ten_geo_partial', {
        feeDueDay: 10,
        campusLat: null,
        campusLng: 77.12,
        geofenceRadiusMeters: 0,
      });

      const firstRun = await backfillExistingSchoolGeofence(db.prisma);
      expect(firstRun).toEqual({
        totalTenantsScanned: 3,
        tenantsUpdated: 0,
        tenantsPreserved: 0,
        tenantColumnsPresent: false,
        preferencesTablePresent: true,
        preferencesUpdated: 2,
        preferencesPreserved: 1,
        coordinates: {
          lat: 28.6139,
          lng: 77.209,
          defaultRadiusMeters: 50,
        },
      });

      expect(db.preferencesStore.get('ten_geo_01')).toEqual({
        campusLat: 28.6139,
        campusLng: 77.209,
        geofenceRadiusMeters: 50,
      });
      expect(db.preferencesStore.get('ten_geo_custom')).toEqual({
        feeDueDay: 15,
        campusLat: 28.5355,
        campusLng: 77.391,
        geofenceRadiusMeters: 150,
      });
      expect(db.preferencesStore.get('ten_geo_partial')).toEqual({
        feeDueDay: 10,
        campusLat: 28.6139,
        campusLng: 77.209,
        geofenceRadiusMeters: 50,
      });

      const secondRun = await backfillExistingSchoolGeofence(db.prisma);
      expect(secondRun).toEqual({
        totalTenantsScanned: 3,
        tenantsUpdated: 0,
        tenantsPreserved: 0,
        tenantColumnsPresent: false,
        preferencesTablePresent: true,
        preferencesUpdated: 0,
        preferencesPreserved: 3,
        coordinates: {
          lat: 28.6139,
          lng: 77.209,
          defaultRadiusMeters: 50,
        },
      });
    });

    it('also syncs optional tenants SQL columns safely when migrated columns exist, preserving custom schools on both sides', async () => {
      db.setTenantColumnsExist(true);
      db.setPreferencesTableExists(true);

      // School A (ten_geo_01): null columns, preference row has null coords
      db.tenantColumnGeoStore.set('ten_geo_01', {
        campus_lat: null,
        campus_lng: null,
        geofence_radius_meters: 50,
      });
      db.preferencesStore.set('ten_geo_01', {
        feeDueDay: 10,
        campusLat: null,
        campusLng: null,
        geofenceRadiusMeters: 50,
      });

      // School B: custom coordinates on both -> must NOT be overwritten
      db.tenants.push({
        id: 'ten_geo_custom',
        name: 'Custom Campus School',
        slug: 'custom-campus',
        email: 'custom@school.edu',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      db.tenantColumnGeoStore.set('ten_geo_custom', {
        campus_lat: 28.5355,
        campus_lng: 77.391,
        geofence_radius_meters: 150,
      });
      db.preferencesStore.set('ten_geo_custom', {
        feeDueDay: 15,
        campusLat: 28.5355,
        campusLng: 77.391,
        geofenceRadiusMeters: 150,
      });

      // School C: partial null column coords + invalid radius 0, no preferences row
      db.tenants.push({
        id: 'ten_geo_partial',
        name: 'Partial Geo School',
        slug: 'partial-geo',
        email: 'partial@school.edu',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      db.tenantColumnGeoStore.set('ten_geo_partial', {
        campus_lat: null,
        campus_lng: 77.12,
        geofence_radius_meters: 0,
      });

      // School D: custom tenant column coords, preferences row lacks campusLat/campusLng
      db.tenants.push({
        id: 'ten_geo_tenant_only',
        name: 'Mumbai Campus School',
        slug: 'mumbai-campus',
        email: 'mumbai@school.edu',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      db.tenantColumnGeoStore.set('ten_geo_tenant_only', {
        campus_lat: 19.076,
        campus_lng: 72.8777,
        geofence_radius_meters: 200,
      });
      db.preferencesStore.set('ten_geo_tenant_only', {
        feeDueDay: 5,
      });

      // School E: null tenant column coords, custom coords already saved in preferences
      db.tenants.push({
        id: 'ten_geo_prefs_only',
        name: 'Bengaluru Campus School',
        slug: 'blr-campus',
        email: 'blr@school.edu',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      db.tenantColumnGeoStore.set('ten_geo_prefs_only', {
        campus_lat: null,
        campus_lng: null,
        geofence_radius_meters: 75,
      });
      db.preferencesStore.set('ten_geo_prefs_only', {
        feeDueDay: 12,
        campusLat: 12.9716,
        campusLng: 77.5946,
        geofenceRadiusMeters: 120,
      });

      const firstRun = await backfillExistingSchoolGeofence(db.prisma);
      expect(firstRun).toEqual({
        totalTenantsScanned: 5,
        tenantsUpdated: 3,
        tenantsPreserved: 2,
        tenantColumnsPresent: true,
        preferencesTablePresent: true,
        preferencesUpdated: 3,
        preferencesPreserved: 2,
        coordinates: {
          lat: 28.6139,
          lng: 77.209,
          defaultRadiusMeters: 50,
        },
      });

      expect(db.tenantColumnGeoStore.get('ten_geo_01')).toEqual({
        campus_lat: 28.6139,
        campus_lng: 77.209,
        geofence_radius_meters: 50,
      });
      expect(db.preferencesStore.get('ten_geo_01')).toEqual({
        feeDueDay: 10,
        campusLat: 28.6139,
        campusLng: 77.209,
        geofenceRadiusMeters: 50,
      });

      expect(db.tenantColumnGeoStore.get('ten_geo_partial')).toEqual({
        campus_lat: 28.6139,
        campus_lng: 77.209,
        geofence_radius_meters: 50,
      });
      expect(db.preferencesStore.get('ten_geo_partial')).toEqual({
        campusLat: 28.6139,
        campusLng: 77.209,
        geofenceRadiusMeters: 50,
      });

      expect(db.preferencesStore.get('ten_geo_tenant_only')).toEqual({
        feeDueDay: 5,
        campusLat: 19.076,
        campusLng: 72.8777,
        geofenceRadiusMeters: 200,
      });
      expect(db.tenantColumnGeoStore.get('ten_geo_prefs_only')).toEqual({
        campus_lat: 12.9716,
        campus_lng: 77.5946,
        geofence_radius_meters: 75,
      });

      const secondRun = await backfillExistingSchoolGeofence(db.prisma);
      expect(secondRun).toEqual({
        totalTenantsScanned: 5,
        tenantsUpdated: 0,
        tenantsPreserved: 5,
        tenantColumnsPresent: true,
        preferencesTablePresent: true,
        preferencesUpdated: 0,
        preferencesPreserved: 5,
        coordinates: {
          lat: 28.6139,
          lng: 77.209,
          defaultRadiusMeters: 50,
        },
      });
    });

    it('skips saas_tenant_preferences safely when table creation is not permitted and preserves new-school null defaults', async () => {
      db.setTenantColumnsExist(true);
      db.setPreferencesTableExists(false);
      db.setAllowCreatePreferencesTable(false);
      db.tenantColumnGeoStore.set('ten_geo_01', {
        campus_lat: null,
        campus_lng: null,
        geofence_radius_meters: 120,
      });
      db.tenants.push({
        id: 'ten_geo_keep',
        name: 'Already Configured School',
        slug: 'already-configured',
        email: 'keep@school.edu',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      db.tenantColumnGeoStore.set('ten_geo_keep', {
        campus_lat: 26.9124,
        campus_lng: 75.7873,
        geofence_radius_meters: 80,
      });

      const result = await backfillExistingSchoolGeofence(db.prisma);
      expect(result.preferencesTablePresent).toBe(false);
      expect(result.tenantsUpdated).toBe(1);
      expect(result.tenantsPreserved).toBe(1);
      expect(result.preferencesUpdated).toBe(0);
      expect(db.tenantColumnGeoStore.get('ten_geo_01')).toEqual({
        campus_lat: 28.6139,
        campus_lng: 77.209,
        geofence_radius_meters: 120,
      });
      expect(db.tenantColumnGeoStore.get('ten_geo_keep')).toEqual({
        campus_lat: 26.9124,
        campus_lng: 75.7873,
        geofence_radius_meters: 80,
      });

      expect(DEFAULT_PREFERENCES.campusLat).toBeNull();
      expect(DEFAULT_PREFERENCES.campusLng).toBeNull();
      expect(DEFAULT_PREFERENCES.geofenceRadiusMeters).toBe(50);
    });

    it('handles batched pagination (>200 tenants) and validates coordinate/radius bounds', async () => {
      db.setTenantColumnsExist(false);
      await expect(backfillExistingSchoolGeofence(db.prisma, { lat: 95 })).rejects.toThrow(
        RangeError,
      );
      await expect(backfillExistingSchoolGeofence(db.prisma, { lng: -181 })).rejects.toThrow(
        RangeError,
      );
      await expect(
        backfillExistingSchoolGeofence(db.prisma, { defaultRadiusMeters: 5 }),
      ).rejects.toThrow(RangeError);

      db.tenants.length = 0;
      for (let i = 0; i < 205; i += 1) {
        const tid = `ten_batch_${String(i).padStart(3, '0')}`;
        db.tenants.push({
          id: tid,
          name: `School ${i}`,
          slug: `school-${i}`,
          email: `s${i}@school.edu`,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        if (i % 5 === 0) {
          db.preferencesStore.set(tid, {
            campusLat: 28.5,
            campusLng: 77.3,
            geofenceRadiusMeters: 50,
          });
        }
      }

      const batchResult = await backfillExistingSchoolGeofence(db.prisma);
      expect(batchResult.totalTenantsScanned).toBe(205);
      expect(batchResult.preferencesPreserved).toBe(41);
      expect(batchResult.preferencesUpdated).toBe(164);
    });
  });
});
