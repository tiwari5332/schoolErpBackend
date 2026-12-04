import 'reflect-metadata';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import { Reflector } from '@nestjs/core';
import { env } from '../src/config/env.config';
import { Clock } from '../src/common/clock';
import { IdGenerator } from '../src/common/id.generator';
import { DomainError } from '../src/common/domain.error';
import { AuthGuard } from '../src/common/guards/auth.guard';
import { PermissionsGuard } from '../src/common/guards/permissions.guard';
import { AuthRepository } from '../src/modules/auth/auth.repository';
import { TokenService } from '../src/modules/auth/token.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { AuthController } from '../src/modules/auth/auth.controller';
import { StaffService } from '../src/modules/staff/staff.service';
import { StaffController } from '../src/modules/staff/staff.controller';
import { UsersService } from '../src/modules/users/users.service';
import { TimetableService } from '../src/modules/timetable/timetable.service';
import { TimetableController } from '../src/modules/timetable/timetable.controller';
import { AttendanceService } from '../src/modules/attendance/attendance.service';
import { AttendanceController } from '../src/modules/attendance/attendance.controller';
import { AcademicService } from '../src/modules/academic/academic.service';
import { AcademicController } from '../src/modules/academic/academic.controller';
import { StudentsService } from '../src/modules/students/students.service';
import { StudentsController } from '../src/modules/students/students.controller';
import { DashboardService } from '../src/modules/dashboard/dashboard.service';
import { DashboardController } from '../src/modules/dashboard/dashboard.controller';
import { DEFAULT_SYSTEM_ROLES } from '../src/modules/roles/default-roles';

describe('Employee Lifecycle E2E: Onboarding -> DB Linkage -> Login -> Live Tenant-Isolated APIs', () => {
  const clock = new Clock();
  const idGen = new IdGenerator();

  let db: {
    tenants: any[];
    subscriptions: any[];
    sessions: any[];
    roles: any[];
    users: any[];
    userInvites: any[];
    refreshTokens: any[];
    staff: any[];
    extProfiles: Map<string, any>;
    sectionSubjectMappings: any[];
    classes: any[];
    sections: any[];
    subjects: any[];
    students: any[];
    leaves: any[];
    approvals: any[];
    studentAttendance: any[];
    staffAttendance: any[];
    periods: any[];
    timetableEntries: any[];
    substitutions: any[];
    calendarEvents: any[];
    feePayments: any[];
    feeLines: any[];
    auditLogs: any[];
  };

  const matchStringCond = (actual: any, cond: any): boolean => {
    if (cond === undefined) return true;
    if (cond === null) return actual === null || actual === undefined;
    if (typeof cond === 'object') {
      if (cond.in && Array.isArray(cond.in)) {
        return cond.in.includes(actual);
      }
      if (cond.not !== undefined) {
        return !matchStringCond(actual, cond.not);
      }
      if (cond.equals !== undefined) {
        if (cond.mode === 'insensitive') {
          return String(actual || '').toLowerCase() === String(cond.equals || '').toLowerCase();
        }
        return actual === cond.equals;
      }
      if (cond.contains !== undefined) {
        const hay = String(actual || '');
        const needle = String(cond.contains || '');
        return cond.mode === 'insensitive'
          ? hay.toLowerCase().includes(needle.toLowerCase())
          : hay.includes(needle);
      }
      if (cond.startsWith !== undefined) {
        return String(actual || '').startsWith(String(cond.startsWith));
      }
      if (cond.gt !== undefined) return Number(actual) > Number(cond.gt);
      if (cond.gte !== undefined) {
        const a = actual instanceof Date ? actual.getTime() : actual;
        const b = cond.gte instanceof Date ? cond.gte.getTime() : cond.gte;
        return a >= b;
      }
      if (cond.lt !== undefined) {
        const a = actual instanceof Date ? actual.getTime() : actual;
        const b = cond.lt instanceof Date ? cond.lt.getTime() : cond.lt;
        return a < b;
      }
      if (cond.lte !== undefined) {
        const a = actual instanceof Date ? actual.getTime() : actual;
        const b = cond.lte instanceof Date ? cond.lte.getTime() : cond.lte;
        return a <= b;
      }
    }
    return actual === cond;
  };

  const matchRow = (row: any, where: any): boolean => {
    if (!where) return true;
    for (const [key, val] of Object.entries(where)) {
      if (val === undefined) continue;
      if (key === 'OR' && Array.isArray(val)) {
        if (!val.some((sub) => matchRow(row, sub))) return false;
        continue;
      }
      if (key === 'AND' && Array.isArray(val)) {
        if (!val.every((sub) => matchRow(row, sub))) return false;
        continue;
      }
      if (key === 'NOT') {
        if (Array.isArray(val)) {
          if (val.some((sub) => matchRow(row, sub))) return false;
        } else if (matchRow(row, val)) {
          return false;
        }
        continue;
      }
      if (!matchStringCond(row[key], val)) return false;
    }
    return true;
  };

  const createStatefulPrisma = () => {
    const prisma: any = {
      tenant: {
        findUnique: vi.fn(async ({ where }: any) => db.tenants.find((t) => matchRow(t, where)) || null),
        findFirst: vi.fn(async ({ where }: any) => db.tenants.find((t) => matchRow(t, where)) || null),
        findMany: vi.fn(async ({ where }: any = {}) => db.tenants.filter((t) => matchRow(t, where))),
      },
      subscription: {
        findFirst: vi.fn(async ({ where }: any) => db.subscriptions.find((s) => matchRow(s, where)) || null),
      },
      saasAcademicSession: {
        findFirst: vi.fn(async ({ where }: any) => db.sessions.find((s) => matchRow(s, where)) || null),
      },
      tenantRole: {
        findFirst: vi.fn(async ({ where }: any) => db.roles.find((r) => matchRow(r, where)) || null),
        findMany: vi.fn(async ({ where }: any = {}) => db.roles.filter((r) => matchRow(r, where))),
      },
      user: {
        findUnique: vi.fn(async ({ where, include }: any) => {
          const u = db.users.find((x) => matchRow(x, where)) || null;
          if (!u) return null;
          return {
            ...u,
            ...(include?.role ? { role: db.roles.find((r) => r.id === u.roleId) || null } : {}),
            ...(include?.tenant ? { tenant: db.tenants.find((t) => t.id === u.tenantId) || null } : {}),
          };
        }),
        findFirst: vi.fn(async ({ where, include }: any) => {
          const u = db.users.find((x) => matchRow(x, where)) || null;
          if (!u) return null;
          return {
            ...u,
            ...(include?.role ? { role: db.roles.find((r) => r.id === u.roleId) || null } : {}),
            ...(include?.tenant ? { tenant: db.tenants.find((t) => t.id === u.tenantId) || null } : {}),
          };
        }),
        findMany: vi.fn(async ({ where, include, skip = 0, take }: any = {}) => {
          let rows = db.users.filter((x) => matchRow(x, where));
          if (take !== undefined) rows = rows.slice(skip, skip + take);
          return rows.map((u) => ({
            ...u,
            ...(include?.role ? { role: db.roles.find((r) => r.id === u.roleId) || null } : {}),
            ...(include?.tenant ? { tenant: db.tenants.find((t) => t.id === u.tenantId) || null } : {}),
          }));
        }),
        count: vi.fn(async ({ where }: any = {}) => db.users.filter((x) => matchRow(x, where)).length),
        create: vi.fn(async ({ data, include }: any) => {
          const u = {
            ...data,
            linkedStudentIds: data.linkedStudentIds || [],
            twoFactorEnabled: false,
            lastLoginAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          db.users.push(u);
          return {
            ...u,
            ...(include?.role ? { role: db.roles.find((r) => r.id === u.roleId) || null } : {}),
          };
        }),
        update: vi.fn(async ({ where, data, include }: any) => {
          const idx = db.users.findIndex((x) => x.id === where.id);
          if (idx === -1) return null;
          db.users[idx] = { ...db.users[idx], ...data, updatedAt: new Date() };
          const u = db.users[idx];
          return {
            ...u,
            ...(include?.role ? { role: db.roles.find((r) => r.id === u.roleId) || null } : {}),
            ...(include?.tenant ? { tenant: db.tenants.find((t) => t.id === u.tenantId) || null } : {}),
          };
        }),
      },
      userInvite: {
        findUnique: vi.fn(async ({ where }: any) => db.userInvites.find((i) => matchRow(i, where)) || null),
        create: vi.fn(async ({ data }: any) => {
          const inv = { ...data, acceptedAt: null, createdAt: new Date() };
          db.userInvites.push(inv);
          return inv;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = db.userInvites.findIndex((i) => i.id === where.id);
          if (idx !== -1) {
            db.userInvites[idx] = { ...db.userInvites[idx], ...data };
            return db.userInvites[idx];
          }
          return null;
        }),
      },
      refreshToken: {
        create: vi.fn(async ({ data }: any) => {
          const rt = { ...data, createdAt: new Date() };
          db.refreshTokens.push(rt);
          return rt;
        }),
        findUnique: vi.fn(async ({ where, include }: any) => {
          const rt = db.refreshTokens.find((x) => matchRow(x, where)) || null;
          if (!rt) return null;
          if (include?.user) {
            const u = db.users.find((x) => x.id === rt.userId) || null;
            return {
              ...rt,
              user: u
                ? {
                    ...u,
                    ...(include.user.include?.role
                      ? { role: db.roles.find((r) => r.id === u.roleId) || null }
                      : {}),
                  }
                : null,
            };
          }
          return rt;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = db.refreshTokens.findIndex((r) => r.id === where.id);
          if (idx !== -1) {
            db.refreshTokens[idx] = { ...db.refreshTokens[idx], ...data };
            return db.refreshTokens[idx];
          }
          return null;
        }),
        updateMany: vi.fn(async ({ where, data }: any) => {
          let count = 0;
          for (const rt of db.refreshTokens) {
            if (matchRow(rt, where)) {
              Object.assign(rt, data);
              count++;
            }
          }
          return { count };
        }),
      },
      saasStaff: {
        findMany: vi.fn(async ({ where, skip = 0, take }: any = {}) => {
          const rows = db.staff.filter((s) => matchRow(s, where));
          return take !== undefined ? rows.slice(skip, skip + take) : rows;
        }),
        findFirst: vi.fn(async ({ where }: any) => db.staff.find((s) => matchRow(s, where)) || null),
        count: vi.fn(async ({ where }: any = {}) => db.staff.filter((s) => matchRow(s, where)).length),
        create: vi.fn(async ({ data }: any) => {
          const s = { ...data, createdAt: new Date(), updatedAt: new Date() };
          db.staff.push(s);
          return s;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = db.staff.findIndex((s) => s.id === where.id);
          if (idx === -1) return null;
          db.staff[idx] = { ...db.staff[idx], ...data, updatedAt: new Date() };
          return db.staff[idx];
        }),
        delete: vi.fn(async ({ where }: any) => {
          const idx = db.staff.findIndex((s) => s.id === where.id);
          if (idx !== -1) db.staff.splice(idx, 1);
        }),
      },
      schoolClass: {
        findMany: vi.fn(async ({ where, include }: any = {}) => {
          return db.classes
            .filter((c) => matchRow(c, where))
            .map((c) => ({
              ...c,
              ...(include?.sections ? { sections: db.sections.filter((s) => s.classId === c.id && s.tenantId === c.tenantId) } : {}),
            }));
        }),
        findFirst: vi.fn(async ({ where, include }: any) => {
          const c = db.classes.find((x) => matchRow(x, where)) || null;
          if (!c) return null;
          return {
            ...c,
            ...(include?.sections ? { sections: db.sections.filter((s) => s.classId === c.id && s.tenantId === c.tenantId) } : {}),
          };
        }),
        count: vi.fn(async ({ where }: any = {}) => db.classes.filter((c) => matchRow(c, where)).length),
      },
      classSection: {
        findMany: vi.fn(async ({ where, include }: any = {}) => {
          return db.sections
            .filter((s) => matchRow(s, where))
            .map((s) => ({
              ...s,
              ...(include?.class ? { class: db.classes.find((c) => c.id === s.classId) || null } : {}),
            }));
        }),
        findFirst: vi.fn(async ({ where }: any) => db.sections.find((s) => matchRow(s, where)) || null),
        updateMany: vi.fn(async ({ where, data }: any) => {
          let count = 0;
          for (const s of db.sections) {
            if (matchRow(s, where)) {
              Object.assign(s, data);
              count++;
            }
          }
          return { count };
        }),
      },
      schoolSubject: {
        findMany: vi.fn(async ({ where }: any = {}) => db.subjects.filter((s) => matchRow(s, where))),
        findFirst: vi.fn(async ({ where }: any) => db.subjects.find((s) => matchRow(s, where)) || null),
        count: vi.fn(async ({ where }: any = {}) => db.subjects.filter((s) => matchRow(s, where)).length),
      },
      saasStudent: {
        findMany: vi.fn(async ({ where, skip = 0, take }: any = {}) => {
          const rows = db.students.filter((s) => matchRow(s, where));
          return take !== undefined ? rows.slice(skip, skip + take) : rows;
        }),
        findFirst: vi.fn(async ({ where }: any) => db.students.find((s) => matchRow(s, where)) || null),
        count: vi.fn(async ({ where }: any = {}) => db.students.filter((s) => matchRow(s, where)).length),
      },
      saasLeave: {
        findMany: vi.fn(async ({ where, skip = 0, take }: any = {}) => {
          const rows = db.leaves.filter((l) => matchRow(l, where));
          return take !== undefined ? rows.slice(skip, skip + take) : rows;
        }),
        findFirst: vi.fn(async ({ where }: any) => db.leaves.find((l) => matchRow(l, where)) || null),
        count: vi.fn(async ({ where }: any = {}) => db.leaves.filter((l) => matchRow(l, where)).length),
        create: vi.fn(async ({ data }: any) => {
          const l = { ...data, createdAt: new Date(), updatedAt: new Date() };
          db.leaves.push(l);
          return l;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = db.leaves.findIndex((l) => l.id === where.id);
          if (idx !== -1) {
            db.leaves[idx] = { ...db.leaves[idx], ...data, updatedAt: new Date() };
            return db.leaves[idx];
          }
          return null;
        }),
      },
      saasApproval: {
        findMany: vi.fn(async ({ where, take }: any = {}) => {
          const rows = db.approvals.filter((a) => matchRow(a, where));
          return take !== undefined ? rows.slice(0, take) : rows;
        }),
        findFirst: vi.fn(async ({ where }: any) => db.approvals.find((a) => matchRow(a, where)) || null),
        count: vi.fn(async ({ where }: any = {}) => db.approvals.filter((a) => matchRow(a, where)).length),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = db.approvals.findIndex((a) => a.id === where.id);
          if (idx !== -1) {
            db.approvals[idx] = { ...db.approvals[idx], ...data };
            return db.approvals[idx];
          }
          return null;
        }),
      },
      saasStudentAttendance: {
        findMany: vi.fn(async ({ where }: any = {}) => db.studentAttendance.filter((a) => matchRow(a, where))),
        findFirst: vi.fn(async ({ where }: any) => db.studentAttendance.find((a) => matchRow(a, where)) || null),
      },
      saasStaffAttendance: {
        findMany: vi.fn(async ({ where }: any = {}) => db.staffAttendance.filter((a) => matchRow(a, where))),
        findFirst: vi.fn(async ({ where }: any) => db.staffAttendance.find((a) => matchRow(a, where)) || null),
        count: vi.fn(async ({ where }: any = {}) => db.staffAttendance.filter((a) => matchRow(a, where)).length),
        create: vi.fn(async ({ data }: any) => {
          const r = { ...data, createdAt: new Date(), updatedAt: new Date(), markedAt: new Date() };
          db.staffAttendance.push(r);
          return r;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = db.staffAttendance.findIndex((a) => a.id === where.id);
          if (idx !== -1) {
            db.staffAttendance[idx] = { ...db.staffAttendance[idx], ...data, updatedAt: new Date() };
            return db.staffAttendance[idx];
          }
          return null;
        }),
      },
      saasPeriod: {
        findMany: vi.fn(async ({ where }: any = {}) => db.periods.filter((p) => matchRow(p, where))),
      },
      saasTimetableEntry: {
        findMany: vi.fn(async ({ where }: any = {}) => db.timetableEntries.filter((e) => matchRow(e, where))),
        findFirst: vi.fn(async ({ where }: any) => db.timetableEntries.find((e) => matchRow(e, where)) || null),
        count: vi.fn(async ({ where }: any = {}) => db.timetableEntries.filter((e) => matchRow(e, where)).length),
        create: vi.fn(async ({ data }: any) => {
          const e = { ...data, createdAt: new Date(), updatedAt: new Date() };
          db.timetableEntries.push(e);
          return e;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const idx = db.timetableEntries.findIndex((e) => e.id === where.id);
          if (idx !== -1) {
            db.timetableEntries[idx] = { ...db.timetableEntries[idx], ...data, updatedAt: new Date() };
            return db.timetableEntries[idx];
          }
          return null;
        }),
      },
      saasTimetableSubstitution: {
        findMany: vi.fn(async ({ where }: any = {}) => db.substitutions.filter((s) => matchRow(s, where))),
        findFirst: vi.fn(async ({ where }: any) => db.substitutions.find((s) => matchRow(s, where)) || null),
      },
      saasFeePayment: {
        findMany: vi.fn(async ({ where }: any = {}) => db.feePayments.filter((p) => matchRow(p, where))),
      },
      saasStudentFeeLine: {
        findMany: vi.fn(async ({ where }: any = {}) => db.feeLines.filter((l) => matchRow(l, where))),
      },
      saasFeeStructure: {
        count: vi.fn(async () => 0),
      },
      calendarEvent: {
        findFirst: vi.fn(async ({ where }: any) => db.calendarEvents.find((e) => matchRow(e, where)) || null),
      },
      auditLog: {
        create: vi.fn(async ({ data }: any) => {
          db.auditLogs.push(data);
          return data;
        }),
      },
      $executeRawUnsafe: vi.fn(async (sql: string, ...params: any[]) => {
        if (sql.includes('INSERT INTO saas_staff_extended_profiles')) {
          const [staffId, tenantId, dataJson] = params;
          db.extProfiles.set(`${tenantId}:${staffId}`, JSON.parse(dataJson));
        } else if (sql.includes('DELETE FROM saas_staff_extended_profiles')) {
          const [staffId, tenantId] = params;
          db.extProfiles.delete(`${tenantId}:${staffId}`);
        } else if (sql.includes('INSERT INTO saas_section_subject_mappings')) {
          const [id, tenantId, sectionId, subjectId, teacherId] = params;
          const idx = db.sectionSubjectMappings.findIndex(
            (m) => m.tenantId === tenantId && m.sectionId === sectionId && m.subjectId === subjectId,
          );
          if (idx !== -1) {
            db.sectionSubjectMappings[idx].teacherId = teacherId;
          } else {
            db.sectionSubjectMappings.push({ id, tenantId, sectionId, subjectId, teacherId });
          }
        } else if (sql.includes('UPDATE saas_section_subject_mappings')) {
          if (sql.includes('AND section_id')) {
            const [tenantId, sectionId, subjectId, teacherId] = params;
            for (const m of db.sectionSubjectMappings) {
              if (m.tenantId === tenantId && m.sectionId === sectionId && m.subjectId === subjectId && m.teacherId === teacherId) {
                m.teacherId = null;
              }
            }
          } else {
            const [tenantId, teacherId] = params;
            for (const m of db.sectionSubjectMappings) {
              if (m.tenantId === tenantId && m.teacherId === teacherId) {
                m.teacherId = null;
              }
            }
          }
        }
        return 1;
      }),
      $queryRawUnsafe: vi.fn(async (sql: string, ...params: any[]) => {
        if (sql.includes('FROM saas_staff_extended_profiles')) {
          if (params.length === 2) {
            const [staffId, tenantId] = params;
            const d = db.extProfiles.get(`${tenantId}:${staffId}`);
            return d ? [{ data: d }] : [];
          }
          const [tenantId] = params;
          const out: any[] = [];
          for (const [k, v] of db.extProfiles.entries()) {
            if (k.startsWith(`${tenantId}:`)) {
              out.push({ staff_id: k.slice(tenantId.length + 1), data: v });
            }
          }
          return out;
        }
        if (sql.includes('FROM saas_section_subject_mappings')) {
          const [tenantId, teacherId] = params;
          if (sql.includes('JOIN class_sections')) {
            return db.sectionSubjectMappings
              .filter((m) => m.tenantId === tenantId && m.teacherId === teacherId)
              .map((m) => {
                const sec = db.sections.find((s) => s.id === m.sectionId && s.tenantId === tenantId);
                return { sectionId: m.sectionId, classId: sec?.classId || '' };
              });
          }
          return db.sectionSubjectMappings
            .filter((m) => m.tenantId === tenantId && (!teacherId || m.teacherId === teacherId))
            .map((m) => ({ sectionId: m.sectionId, subjectId: m.subjectId, teacherId: m.teacherId }));
        }
        if (sql.includes('FROM saas_students') && sql.includes('GROUP BY section_id')) {
          const [tenantId] = params;
          const counts = new Map<string, number>();
          for (const st of db.students) {
            if (st.tenantId === tenantId && st.sectionId && st.status === 'ACTIVE') {
              counts.set(st.sectionId, (counts.get(st.sectionId) || 0) + 1);
            }
          }
          return Array.from(counts.entries()).map(([sectionId, cnt]) => ({ sectionId, cnt }));
        }
        return [];
      }),
    };
    prisma.$transaction = vi.fn(async (cb: any) => (typeof cb === 'function' ? cb(prisma) : Promise.all(cb)));
    return prisma;
  };

  let prisma: any;
  let mailMock: any;
  let authController: AuthController;
  let staffController: StaffController;
  let timetableController: TimetableController;
  let attendanceController: AttendanceController;
  let academicController: AcademicController;
  let studentsController: StudentsController;
  let dashboardController: DashboardController;
  let authService: AuthService;
  let staffService: StaffService;
  let usersService: UsersService;
  let timetableService: TimetableService;
  let dashboardService: DashboardService;
  let authGuard: AuthGuard;
  let permissionsGuard: PermissionsGuard;

  const extractJwtPayloadUser = (accessToken: string) => {
    const decoded: any = jwt.verify(accessToken, env.JWT_SECRET, { algorithms: ['HS256'] });
    return {
      id: decoded.sub,
      userId: decoded.sub,
      tenantId: decoded.tenantId || '',
      schoolId: decoded.schoolId || decoded.tenantId || '',
      roleId: decoded.roleId,
      roleKey: decoded.roleKey,
      roleName: decoded.roleName,
      linkedStaffId: decoded.linkedStaffId || null,
      permissions: decoded.permissions || [],
      isPlatformOwner: Boolean(decoded.isPlatformOwner),
    };
  };

  const assertRouteAllowed = (controllerClass: any, methodName: string, accessToken: string) => {
    const handler = controllerClass.prototype[methodName];
    const req: any = {
      headers: { authorization: `Bearer ${accessToken}` },
      user: undefined,
    };
    const ctx: any = {
      switchToHttp: () => ({ getRequest: () => req }),
      getHandler: () => handler,
      getClass: () => controllerClass,
    };
    expect(authGuard.canActivate(ctx)).toBe(true);
    expect(permissionsGuard.canActivate(ctx)).toBe(true);
    return req.user;
  };

  beforeEach(async () => {
    db = {
      tenants: [
        {
          id: 'ten_alpha',
          name: 'Alpha International School',
          slug: 'alpha-school',
          board: 'CBSE',
          status: 'ACTIVE',
          email: 'info@alpha.edu',
          timezone: 'Asia/Kolkata',
          currency: 'INR',
          createdAt: new Date(),
        },
        {
          id: 'ten_beta',
          name: 'Beta Public School',
          slug: 'beta-school',
          board: 'ICSE',
          status: 'ACTIVE',
          email: 'info@beta.edu',
          timezone: 'Asia/Kolkata',
          currency: 'INR',
          createdAt: new Date(),
        },
        {
          id: 'ten_empty',
          name: 'Empty New School',
          slug: 'empty-school',
          board: 'CBSE',
          status: 'ACTIVE',
          email: 'info@empty.edu',
          timezone: 'Asia/Kolkata',
          currency: 'INR',
          createdAt: new Date(),
        },
      ],
      subscriptions: [
        { tenantId: 'ten_alpha', status: 'ACTIVE', limits: { staff: 100, students: 1000 } },
        { tenantId: 'ten_beta', status: 'ACTIVE', limits: { staff: 100, students: 1000 } },
      ],
      sessions: [
        {
          id: 'ses_alpha_26',
          tenantId: 'ten_alpha',
          name: '2026-27',
          startDate: '2026-04-01',
          endDate: '2027-03-31',
          isActive: true,
          createdAt: new Date(),
        },
      ],
      roles: [],
      users: [],
      userInvites: [],
      refreshTokens: [],
      staff: [],
      extProfiles: new Map(),
      sectionSubjectMappings: [],
      classes: [
        { id: 'cls_a_10', tenantId: 'ten_alpha', name: 'Class 10', displayOrder: 10, subjectIds: ['sub_a_math'] },
        { id: 'cls_a_9', tenantId: 'ten_alpha', name: 'Class 9', displayOrder: 9, subjectIds: ['sub_a_eng'] },
        { id: 'cls_b_10', tenantId: 'ten_beta', name: 'Grade 10 Beta', displayOrder: 10, subjectIds: ['sub_b_math'] },
      ],
      sections: [
        { id: 'sec_a_10a', tenantId: 'ten_alpha', classId: 'cls_a_10', name: 'A', capacity: 40, classTeacherId: null, classTeacherName: null },
        { id: 'sec_a_10b', tenantId: 'ten_alpha', classId: 'cls_a_10', name: 'B', capacity: 40, classTeacherId: null, classTeacherName: null },
        { id: 'sec_a_9a', tenantId: 'ten_alpha', classId: 'cls_a_9', name: 'A', capacity: 40, classTeacherId: null, classTeacherName: null },
        { id: 'sec_b_10a', tenantId: 'ten_beta', classId: 'cls_b_10', name: 'A', capacity: 40, classTeacherId: null, classTeacherName: null },
      ],
      subjects: [
        { id: 'sub_a_math', tenantId: 'ten_alpha', name: 'Mathematics', code: 'MATH' },
        { id: 'sub_a_eng', tenantId: 'ten_alpha', name: 'English', code: 'ENG' },
        { id: 'sub_b_math', tenantId: 'ten_beta', name: 'Beta Mathematics', code: 'BMATH' },
      ],
      students: [
        {
          id: 'stu_a_1',
          tenantId: 'ten_alpha',
          admissionNo: 'ALP-001',
          fullName: 'Riya Kapoor',
          classId: 'cls_a_10',
          className: 'Class 10',
          sectionId: 'sec_a_10a',
          sectionName: 'A',
          rollNo: '1',
          status: 'ACTIVE',
          admissionDate: clock.today().slice(0, 7) + '-01',
          feeDue: 2500,
          attendancePercent: 95,
          guardians: [],
        },
        {
          id: 'stu_a_2',
          tenantId: 'ten_alpha',
          admissionNo: 'ALP-002',
          fullName: 'Kabir Verma',
          classId: 'cls_a_9',
          className: 'Class 9',
          sectionId: 'sec_a_9a',
          sectionName: 'A',
          rollNo: '1',
          status: 'ACTIVE',
          admissionDate: '2025-04-01',
          feeDue: 0,
          attendancePercent: 90,
          guardians: [],
        },
        {
          id: 'stu_b_1',
          tenantId: 'ten_beta',
          admissionNo: 'BET-001',
          fullName: 'Zoya Khan (Beta)',
          classId: 'cls_b_10',
          className: 'Grade 10 Beta',
          sectionId: 'sec_b_10a',
          sectionName: 'A',
          rollNo: '1',
          status: 'ACTIVE',
          admissionDate: '2025-04-01',
          feeDue: 8000,
          attendancePercent: 92,
          guardians: [],
        },
      ],
      leaves: [],
      approvals: [],
      studentAttendance: [],
      staffAttendance: [],
      periods: [],
      timetableEntries: [],
      substitutions: [],
      calendarEvents: [],
      feePayments: [],
      feeLines: [],
      auditLogs: [],
    };

    for (const def of DEFAULT_SYSTEM_ROLES) {
      db.roles.push({
        id: `rol_alpha_${def.key.toLowerCase()}`,
        tenantId: 'ten_alpha',
        key: def.key,
        name: def.name,
        isSystem: true,
        permissions: def.permissions,
      });
      db.roles.push({
        id: `rol_beta_${def.key.toLowerCase()}`,
        tenantId: 'ten_beta',
        key: def.key,
        name: def.name,
        isSystem: true,
        permissions: def.permissions,
      });
    }
    db.roles.push({
      id: 'rol_alpha_librarian',
      tenantId: 'ten_alpha',
      key: 'LIBRARIAN',
      name: 'Chief Librarian',
      isSystem: false,
      permissions: ['dashboard.view', 'leave.apply'],
    });

    const adminHash = await argon2.hash('Admin@123', { type: argon2.argon2id });
    db.users.push({
      id: 'usr_alpha_admin',
      tenantId: 'ten_alpha',
      name: 'Alpha Admin',
      email: 'admin@alpha.edu',
      phone: '9999900001',
      passwordHash: adminHash,
      roleId: 'rol_alpha_admin',
      roleKey: 'ADMIN',
      roleName: 'Administrator',
      status: 'ACTIVE',
      mustChangePassword: false,
      linkedStaffId: null,
      linkedStudentIds: [],
      createdAt: new Date(),
    });

    prisma = createStatefulPrisma();
    mailMock = {
      sendPortalInvitationEmail: vi.fn().mockResolvedValue(true),
      sendNotificationEmail: vi.fn().mockResolvedValue(true),
      sendMailDetailed: vi.fn().mockResolvedValue({ sent: true }),
    };

    const tokenService = new TokenService(prisma, idGen);
    const authRepo = new AuthRepository(prisma);
    authService = new AuthService(authRepo, tokenService, clock, idGen, mailMock);
    staffService = new StaffService(prisma, clock, idGen, mailMock);
    usersService = new UsersService(prisma, tokenService, idGen, mailMock);
    timetableService = new TimetableService(prisma, clock, idGen);
    const attendanceService = new AttendanceService(prisma, clock, idGen, mailMock);
    const academicService = new AcademicService(prisma, idGen);
    const studentsService = new StudentsService(prisma, clock, idGen, mailMock);
    dashboardService = new DashboardService(prisma, clock, idGen);

    authController = new AuthController(authService);
    staffController = new StaffController(staffService);
    timetableController = new TimetableController(timetableService);
    attendanceController = new AttendanceController(attendanceService);
    academicController = new AcademicController(academicService);
    studentsController = new StudentsController(studentsService);
    dashboardController = new DashboardController(dashboardService);

    const reflector = new Reflector();
    authGuard = new AuthGuard(reflector);
    permissionsGuard = new PermissionsGuard(reflector);
  });

  it('onboards employees with exact roles, credentials, HR profile, assignments, and bidirectional DB linkage', async () => {
    const adminUser = {
      userId: 'usr_alpha_admin',
      tenantId: 'ten_alpha',
      roleKey: 'ADMIN',
      permissions: DEFAULT_SYSTEM_ROLES.find((r) => r.key === 'ADMIN')!.permissions,
    };

    // 1. Admin creates a Teacher with class teacher & subject assignments and Payroll PIN
    const createdTeacher = await staffController.createStaff(adminUser as any, {
      employeeCode: 'EMP-ALP-01',
      firstName: 'Neha',
      lastName: 'Sharma',
      gender: 'FEMALE',
      dob: '1991-04-12',
      email: 'neha.sharma@alpha.edu',
      phone: '9876543210',
      designation: 'Senior Mathematics Teacher',
      department: 'Mathematics',
      joiningDate: '2026-04-01',
      qualification: 'M.Sc. Mathematics, B.Ed.',
      roleId: 'rol_alpha_teacher',
      panNumber: 'ABCDE1234F',
      bankName: 'HDFC Bank',
      bankAccountNumber: '5010099887766',
      uanNumber: '100998877665',
      payrollPin: '4829',
      assignments: [
        {
          classId: 'cls_a_10',
          sectionId: 'sec_a_10a',
          subjectId: 'sub_a_math',
          isClassTeacher: true,
        },
      ],
    });

    expect(createdTeacher.employeeCode).toBe('EMP-ALP-01');
    expect(createdTeacher.roleId).toBe('rol_alpha_teacher');
    expect(createdTeacher.userId).toBeTruthy();
    expect((createdTeacher as any).payrollPin).toBeUndefined();
    expect((createdTeacher as any).payrollPinHash).toBeUndefined();
    expect(createdTeacher.assignments).toEqual([
      {
        classId: 'cls_a_10',
        className: 'Class 10',
        sectionId: 'sec_a_10a',
        sectionName: 'A',
        subjectId: 'sub_a_math',
        subjectName: 'Mathematics',
        isClassTeacher: true,
      },
    ]);

    // Verify DB linkage: User <-> SaasStaff, ClassSection, saas_section_subject_mappings
    const userRow = db.users.find((u) => u.id === createdTeacher.userId);
    expect(userRow).toBeDefined();
    expect(userRow.tenantId).toBe('ten_alpha');
    expect(userRow.roleId).toBe('rol_alpha_teacher');
    expect(userRow.roleKey).toBe('TEACHER');
    expect(userRow.roleName).toBe('Teacher');
    expect(userRow.mustChangePassword).toBe(true);
    expect(userRow.linkedStaffId).toBe(createdTeacher.id);
    expect(userRow.passwordHash).toBeTruthy();

    const secRow = db.sections.find((s) => s.id === 'sec_a_10a');
    expect(secRow.classTeacherId).toBe(createdTeacher.id);
    expect(secRow.classTeacherName).toBe('Neha Sharma');

    const ssmRow = db.sectionSubjectMappings.find(
      (m) => m.tenantId === 'ten_alpha' && m.sectionId === 'sec_a_10a' && m.subjectId === 'sub_a_math',
    );
    expect(ssmRow?.teacherId).toBe(createdTeacher.id);

    // 2. Admin creates an Accountant (honors roleId -> ACCOUNTANT, NOT hardcoded TEACHER!)
    const createdAccountant = await staffController.createStaff(adminUser as any, {
      employeeCode: 'EMP-ALP-02',
      firstName: 'Vikram',
      lastName: 'Joshi',
      gender: 'MALE',
      dob: '1988-09-15',
      email: 'vikram.acc@alpha.edu',
      phone: '9876500002',
      designation: 'Senior Accounts Officer',
      department: 'Accounts',
      joiningDate: '2026-04-01',
      roleId: 'rol_alpha_accountant',
    });

    const accUser = db.users.find((u) => u.id === createdAccountant.userId);
    expect(accUser.roleId).toBe('rol_alpha_accountant');
    expect(accUser.roleKey).toBe('ACCOUNTANT');
    expect(accUser.roleName).toBe('Accountant');
    expect(accUser.linkedStaffId).toBe(createdAccountant.id);
    expect(mailMock.sendPortalInvitationEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        toEmail: 'vikram.acc@alpha.edu',
        roleName: 'Accountant',
        userId: 'EMP-ALP-02',
      }),
    );

    // 3. Admin creates a custom-role employee (LIBRARIAN)
    const createdLibrarian = await staffController.createStaff(adminUser as any, {
      employeeCode: 'EMP-ALP-03',
      firstName: 'Sunita',
      lastName: 'Rao',
      gender: 'FEMALE',
      dob: '1990-02-10',
      email: 'sunita.lib@alpha.edu',
      phone: '9876500003',
      designation: 'Chief Librarian',
      department: 'Library',
      joiningDate: '2026-04-01',
      roleId: 'rol_alpha_librarian',
    });

    const libUser = db.users.find((u) => u.id === createdLibrarian.userId);
    expect(libUser.roleKey).toBe('LIBRARIAN');
    expect(libUser.roleName).toBe('Chief Librarian');

    // 4. Rejects cross-tenant class/section assignment
    await expect(
      staffController.createStaff(adminUser as any, {
        employeeCode: 'EMP-ALP-BAD',
        firstName: 'Bad',
        lastName: 'Teacher',
        gender: 'MALE',
        dob: '1990-01-01',
        email: 'bad@alpha.edu',
        phone: '9876500099',
        designation: 'Teacher',
        department: 'Math',
        joiningDate: '2026-04-01',
        roleId: 'rol_alpha_teacher',
        assignments: [
          {
            classId: 'cls_b_10',
            sectionId: 'sec_b_10a',
            subjectId: 'sub_b_math',
            isClassTeacher: false,
          },
        ],
      }),
    ).rejects.toThrow(DomainError);
  });

  it('supports login via email, normalized phone, and employeeCode with strict tenant isolation and returns live employee data', async () => {
    const adminAlpha = {
      userId: 'usr_alpha_admin',
      tenantId: 'ten_alpha',
      roleKey: 'ADMIN',
      permissions: DEFAULT_SYSTEM_ROLES.find((r) => r.key === 'ADMIN')!.permissions,
    };

    // Admin creates Teacher in Alpha School
    const created = await staffController.createStaff(adminAlpha as any, {
      employeeCode: 'EMP-ALP-10',
      firstName: 'Priya',
      lastName: 'Deshmukh',
      gender: 'FEMALE',
      dob: '1992-08-21',
      email: 'priya.math@alpha.edu',
      phone: '9811122233',
      designation: 'PGT Mathematics',
      department: 'Mathematics',
      joiningDate: '2026-04-01',
      qualification: 'M.Sc., B.Ed.',
      roleId: 'rol_alpha_teacher',
      panNumber: 'ABCDE9999K',
      bankName: 'SBI',
      bankAccountNumber: '123456789012',
      uanNumber: '101122334455',
      payrollPin: '7391',
      assignments: [
        {
          classId: 'cls_a_10',
          sectionId: 'sec_a_10a',
          subjectId: 'sub_a_math',
          isClassTeacher: true,
        },
      ],
    });

    // Admin also creates Timetable Entry & Fee Payment & Other Teacher in Alpha + Data in Beta
    await timetableService.upsertEntry('ten_alpha', {
      classId: 'cls_a_10',
      sectionId: 'sec_a_10a',
      dayOfWeek: 1,
      periodId: 'per_01',
      subjectId: 'sub_a_math',
      teacherId: created.id,
      room: 'Room-10A',
    });

    const otherAlphaStaff = await staffController.createStaff(adminAlpha as any, {
      employeeCode: 'EMP-ALP-11',
      firstName: 'Ramesh',
      lastName: 'Kulkarni',
      gender: 'MALE',
      dob: '1989-01-10',
      email: 'ramesh@alpha.edu',
      phone: '9811122244',
      designation: 'English Teacher',
      department: 'English',
      joiningDate: '2026-04-01',
      roleId: 'rol_alpha_teacher',
    });
    // Seed leave for Ramesh & Beta school
    db.leaves.push(
      {
        id: 'lev_ramesh',
        tenantId: 'ten_alpha',
        staffId: otherAlphaStaff.id,
        staffName: otherAlphaStaff.fullName,
        type: 'SICK',
        fromDate: '2026-12-01',
        toDate: '2026-12-01',
        days: 1,
        reason: 'Fever',
        status: 'PENDING',
        createdAt: new Date(),
      },
      {
        id: 'lev_beta',
        tenantId: 'ten_beta',
        staffId: 'stf_beta_1',
        staffName: 'Beta Teacher',
        type: 'CASUAL',
        fromDate: '2026-12-01',
        toDate: '2026-12-02',
        days: 2,
        reason: 'Personal',
        status: 'PENDING',
        createdAt: new Date(),
      },
    );

    // Seed Beta school teacher + timetable + student with SAME employeeCode EMP-DUP later
    const mailCall = mailMock.sendPortalInvitationEmail.mock.calls.find(
      (c: any[]) => c[0]?.toEmail === 'priya.math@alpha.edu',
    );
    const tempPassword = mailCall![0].tempPassword;

    // 1. Login via email (/auth/login)
    const emailLoginRes = await authController.login({
      identifier: 'priya.math@alpha.edu',
      password: tempPassword,
      schoolId: 'ten_alpha',
    });
    expect(emailLoginRes.accessToken).toBeDefined();
    expect(emailLoginRes.mustChangePassword).toBe(true);
    expect(emailLoginRes.user.roleKey).toBe('TEACHER');
    expect(emailLoginRes.user.schoolId).toBe('ten_alpha');
    expect(emailLoginRes.user.linkedStaffId).toBe(created.id);

    const tokenClaims = extractJwtPayloadUser(emailLoginRes.accessToken);
    expect(tokenClaims.schoolId).toBe('ten_alpha');
    expect(tokenClaims.roleId).toBe('rol_alpha_teacher');
    expect(tokenClaims.roleKey).toBe('TEACHER');
    expect(tokenClaims.roleName).toBe('Teacher');
    expect(tokenClaims.linkedStaffId).toBe(created.id);

    // 2. Login via normalized phone (+91 format) via /auth/teacher/login
    const phoneLoginRes = await authController.teacherLogin({
      identifier: '+91 9811122233',
      password: tempPassword,
      schoolId: 'ten_alpha',
    });
    expect(phoneLoginRes.user.id).toBe(created.userId);

    // 3. Login via employeeCode (case-insensitive) via /auth/teacher/login
    const empCodeLoginRes = await authController.teacherLogin({
      identifier: 'emp-alp-10',
      password: tempPassword,
      tenantSlug: 'alpha-school',
    });
    expect(empCodeLoginRes.user.id).toBe(created.userId);

    // 4. Cross-tenant login attempt MUST fail when Beta schoolId is requested
    await expect(
      authController.teacherLogin({
        identifier: 'priya.math@alpha.edu',
        password: tempPassword,
        schoolId: 'ten_beta',
      }),
    ).rejects.toThrow(DomainError);

    // 5. GET /auth/me reflects exact linked staff claims
    const meUser = assertRouteAllowed(AuthController, 'me', emailLoginRes.accessToken);
    const meRes = await authController.me(meUser);
    expect(meRes.user.id).toBe(created.userId);
    expect(meRes.user.linkedStaffId).toBe(created.id);
    expect(meRes.user.roleKey).toBe('TEACHER');
    expect(meRes.tenant?.id).toBe('ten_alpha');

    // 6. Teacher calls /staff/me/profile -> live Admin data & enriched classes
    const profileUser = assertRouteAllowed(StaffController, 'getMyProfile', emailLoginRes.accessToken);
    const myProfile = await staffController.getMyProfile(profileUser);
    expect(myProfile.id).toBe(created.id);
    expect(myProfile.empId).toBe('EMP-ALP-10');
    expect(myProfile.name).toBe('Priya Deshmukh');
    expect(myProfile.designation).toBe('PGT Mathematics');
    expect(myProfile.panMasked).toBe('ABCDE****K');
    expect(myProfile.bankMasked).toContain('9012');
    expect(myProfile.uan).toBe('101122334455');
    expect(myProfile.classes).toContain('Class 10 - A (Class Teacher)');
    expect(myProfile.classes).toContain('Class 10 - A (Mathematics)');

    // 7. Teacher verifies HR Payroll PIN created by Admin & tests wrong PIN lockout
    const pinUser = assertRouteAllowed(StaffController, 'verifyMyPayrollPin', emailLoginRes.accessToken);
    const pinOk = await staffController.verifyMyPayrollPin(pinUser, { pin: '7391' });
    expect(pinOk).toEqual({ verified: true });
    await expect(staffController.verifyMyPayrollPin(pinUser, { pin: '0000' })).rejects.toThrow(DomainError);

    // 8. Teacher applies for leave -> GET /staff/me/leaves and GET /leaves return ONLY Priya's leaves
    const leaveApplyUser = assertRouteAllowed(StaffController, 'applyLeave', emailLoginRes.accessToken);
    const appliedLeave = await staffController.applyLeave(leaveApplyUser, {
      type: 'CASUAL',
      fromDate: '2026-12-10',
      toDate: '2026-12-11',
      reason: 'Family wedding',
    });
    expect(appliedLeave.staffId).toBe(created.id);

    const myLeavesUser = assertRouteAllowed(StaffController, 'getMyLeaves', emailLoginRes.accessToken);
    const myLeavesRes = await staffController.getMyLeaves(myLeavesUser);
    expect(myLeavesRes.items).toHaveLength(1);
    expect(myLeavesRes.items[0].id).toBe(appliedLeave.id);

    const leavesListUser = assertRouteAllowed(StaffController, 'getLeaves', emailLoginRes.accessToken);
    const leavesListRes = await staffController.getLeaves(leavesListUser, {});
    expect(leavesListRes.items.map((i: any) => i.id)).toEqual([appliedLeave.id]);

    // 9. Timetable endpoints (/timetable/teacher & /timetable/teacher/:teacherId)
    const ttQueryUser = assertRouteAllowed(TimetableController, 'getTimetableByTeacher', emailLoginRes.accessToken);
    const myTimetable = await timetableController.getTimetableByTeacher(ttQueryUser, {});
    expect(myTimetable.entries).toHaveLength(1);
    expect(myTimetable.entries[0].subjectName).toBe('Mathematics');

    const ttParamUser = assertRouteAllowed(TimetableController, 'getTimetableByTeacherParam', emailLoginRes.accessToken);
    const ttByStaffParam = await timetableController.getTimetableByTeacherParam(ttParamUser, created.id, {});
    expect(ttByStaffParam.entries).toHaveLength(1);
    const ttByUserIdParam = await timetableController.getTimetableByTeacherParam(ttParamUser, created.userId!, {});
    expect(ttByUserIdParam.entries).toHaveLength(1);
    const ttByMeParam = await timetableController.getTimetableByTeacherParam(ttParamUser, 'me', {});
    expect(ttByMeParam.entries).toHaveLength(1);

    // Cross-tenant teacher timetable isolation
    db.staff.push({
      id: 'stf_beta_1',
      tenantId: 'ten_beta',
      employeeCode: 'EMP-BET-01',
      fullName: 'Beta Teacher',
      status: 'ACTIVE',
      assignments: [],
    });
    db.timetableEntries.push({
      id: 'ttb_beta_1',
      tenantId: 'ten_beta',
      classId: 'cls_b_10',
      sectionId: 'sec_b_10a',
      dayOfWeek: 1,
      periodId: 'per_01',
      subjectId: 'sub_b_math',
      subjectName: 'Beta Mathematics',
      teacherId: 'stf_beta_1',
      teacherName: 'Beta Teacher',
    });
    const crossTenantTt = await timetableController.getTimetableByTeacherParam(ttParamUser, 'stf_beta_1', {});
    expect(crossTenantTt.entries).toEqual([]);

    // 10. Staff self check-in & /attendance/staff/me
    const checkInUser = assertRouteAllowed(AttendanceController, 'staffSelfCheckIn', emailLoginRes.accessToken);
    const checkInRes = await attendanceController.staffSelfCheckIn(checkInUser, {
      action: 'CHECK_IN',
      distanceMeters: 15,
    });
    expect(checkInRes.status).toBe('PRESENT');

    const myAttUser = assertRouteAllowed(AttendanceController, 'getMyStaffAttendance', emailLoginRes.accessToken);
    const myAttRes = await attendanceController.getMyStaffAttendance(myAttUser);
    expect(myAttRes.staffId).toBe(created.id);
    expect(myAttRes.presentDays).toBe(1);
    expect(myAttRes.today.punchedIn).toBe(true);

    // 11. /academic/classes?assignedOnly=true and /students?assignedOnly=true return ONLY assigned sections/students in ten_alpha
    const classesUser = assertRouteAllowed(AcademicController, 'getClasses', emailLoginRes.accessToken);
    const assignedClasses = await academicController.getClasses(classesUser, 'true');
    expect(assignedClasses.items).toHaveLength(1);
    expect(assignedClasses.items[0].id).toBe('cls_a_10');
    expect(assignedClasses.items[0].sections).toHaveLength(1);
    expect(assignedClasses.items[0].sections[0].id).toBe('sec_a_10a');
    expect(assignedClasses.items[0].sections[0].classTeacherName).toBe('Priya Deshmukh');
    expect(assignedClasses.items[0].sections[0].studentCount).toBe(1);

    const studentsUser = assertRouteAllowed(StudentsController, 'getStudents', emailLoginRes.accessToken);
    const assignedStudents = await studentsController.getStudents(studentsUser, { assignedOnly: 'true' });
    expect(assignedStudents.items).toHaveLength(1);
    expect(assignedStudents.items[0].id).toBe('stu_a_1');
    expect(assignedStudents.items[0].fullName).toBe('Riya Kapoor');

    // 12. Dashboard returns live tenant-scoped data (and zero fake fallbacks on empty tenant)
    const dashKpiStudentsUser = assertRouteAllowed(DashboardController, 'getStudentsKpi', emailLoginRes.accessToken);
    const alphaStudentsKpi = await dashboardController.getStudentsKpi(dashKpiStudentsUser);
    expect(alphaStudentsKpi.total).toBe(2); // stu_a_1 & stu_a_2 ONLY (not stu_b_1)
    expect(alphaStudentsKpi.newThisMonth).toBe(1);

    const emptyDashStudents = await dashboardService.getStudentsKpi('ten_empty');
    expect(emptyDashStudents.total).toBe(0);
    expect(emptyDashStudents.active).toBe(0);
    expect(emptyDashStudents.newThisMonth).toBe(0);

    const emptyDashStaff = await dashboardService.getStaffKpi('ten_empty');
    expect(emptyDashStaff.total).toBe(0);
    expect(emptyDashStaff.active).toBe(0);
    expect(emptyDashStaff.onLeaveToday).toBe(0);

    const emptyFees = await dashboardService.getFeesTodayKpi('ten_empty');
    expect(emptyFees.collectedToday).toBe(0);
    expect(emptyFees.collectedThisMonth).toBe(0);
    expect(emptyFees.pendingDues).toBe(0);

    const emptyApprovals = await dashboardService.getPendingApprovals('ten_empty');
    expect(emptyApprovals.count).toBe(0);
    expect(emptyApprovals.items).toEqual([]);

    const emptyList = await dashboardService.getApprovalsList('ten_empty', {});
    expect(emptyList.items).toEqual([]);

    await expect(
      dashboardService.decideApproval('ten_empty', 'nonexistent_id', 'usr_alpha_admin', { decision: 'APPROVED' }),
    ).rejects.toThrow(DomainError);

    // 13. Resigned staff cannot log in or refresh
    await staffController.updateStatus(adminAlpha as any, created.id, { status: 'RESIGNED' });
    await expect(
      authController.login({
        identifier: 'priya.math@alpha.edu',
        password: tempPassword,
        schoolId: 'ten_alpha',
      }),
    ).rejects.toThrow(DomainError);
  });

  it('prevents cross-tenant collision when two schools share employeeCode & password without tenantId and handles invite/reset-password links', async () => {
    const sharedHash = await argon2.hash('SharedPass@99', { type: argon2.argon2id });

    // Seed identical employeeCode EMP-SHARED across ten_alpha & ten_beta
    db.staff.push(
      {
        id: 'stf_shared_a',
        tenantId: 'ten_alpha',
        employeeCode: 'EMP-SHARED',
        firstName: 'Asha',
        lastName: 'Alpha',
        fullName: 'Asha Alpha',
        email: 'asha@alpha.edu',
        phone: '9000000001',
        roleId: 'rol_alpha_teacher',
        status: 'ACTIVE',
        userId: 'usr_shared_a',
        assignments: [],
      },
      {
        id: 'stf_shared_b',
        tenantId: 'ten_beta',
        employeeCode: 'EMP-SHARED',
        firstName: 'Bina',
        lastName: 'Beta',
        fullName: 'Bina Beta',
        email: 'bina@beta.edu',
        phone: '9000000002',
        roleId: 'rol_beta_accountant',
        status: 'ACTIVE',
        userId: 'usr_shared_b',
        assignments: [],
      },
    );
    db.users.push(
      {
        id: 'usr_shared_a',
        tenantId: 'ten_alpha',
        name: 'Asha Alpha',
        email: 'asha@alpha.edu',
        phone: '9000000001',
        passwordHash: sharedHash,
        roleId: 'rol_alpha_teacher',
        roleKey: 'TEACHER',
        roleName: 'Teacher',
        status: 'ACTIVE',
        mustChangePassword: false,
        linkedStaffId: 'stf_shared_a',
        createdAt: new Date(),
      },
      {
        id: 'usr_shared_b',
        tenantId: 'ten_beta',
        name: 'Bina Beta',
        email: 'bina@beta.edu',
        phone: '9000000002',
        passwordHash: sharedHash,
        roleId: 'rol_beta_accountant',
        roleKey: 'ACCOUNTANT',
        roleName: 'Accountant',
        status: 'ACTIVE',
        mustChangePassword: false,
        linkedStaffId: 'stf_shared_b',
        createdAt: new Date(),
      },
    );

    // Without schoolId -> rejects ambiguous login
    await expect(
      authController.teacherLogin({
        identifier: 'EMP-SHARED',
        password: 'SharedPass@99',
      }),
    ).rejects.toThrow(/Multiple schools/i);

    // With explicit schoolId: 'ten_beta' -> logs strictly into ten_beta as ACCOUNTANT
    const betaRes = await authController.teacherLogin({
      identifier: 'EMP-SHARED',
      password: 'SharedPass@99',
      schoolId: 'ten_beta',
    });
    expect(betaRes.user.id).toBe('usr_shared_b');
    expect(betaRes.user.schoolId).toBe('ten_beta');
    expect(betaRes.user.roleKey).toBe('ACCOUNTANT');
    expect(betaRes.user.linkedStaffId).toBe('stf_shared_b');

    // Pre-existing unlinked staff -> inviteUser links bidirectionally and resetStaffPassword honors non-TEACHER role
    const unlinkedStaff = await staffService.createStaff('ten_alpha', {
      employeeCode: 'EMP-ALP-UNL',
      firstName: 'Kiran',
      lastName: 'Accounts',
      gender: 'FEMALE',
      dob: '1991-01-01',
      email: 'kiran.accounts@alpha.edu',
      phone: '9000000088',
      designation: 'Accountant',
      department: 'Finance',
      joiningDate: '2026-04-01',
      roleId: 'rol_alpha_accountant',
      createLogin: false,
      assignments: [],
    });
    expect(unlinkedStaff.userId).toBeNull();

    const invited = await usersService.inviteUser('ten_alpha', {
      name: 'Kiran Accounts',
      email: 'kiran.accounts@alpha.edu',
      phone: '9000000088',
      roleId: 'rol_alpha_accountant',
    });
    expect(invited.user.linkedStaffId).toBe(unlinkedStaff.id);
    expect(db.staff.find((s) => s.id === unlinkedStaff.id)?.userId).toBe(invited.user.id);

    // Admin resets password for INVITED user -> activates user & preserves ACCOUNTANT role
    const resetRes = await staffService.resetStaffPassword(
      'ten_alpha',
      { userId: 'usr_alpha_admin', roleKey: 'ADMIN' },
      unlinkedStaff.id,
    );
    expect(resetRes.reset).toBe(true);
    const kiranUser = db.users.find((u) => u.id === invited.user.id);
    expect(kiranUser.status).toBe('ACTIVE');
    expect(kiranUser.roleKey).toBe('ACCOUNTANT');

    const kiranLogin = await authController.login({
      identifier: 'EMP-ALP-UNL',
      password: resetRes.temporaryPassword,
      schoolId: 'ten_alpha',
    });
    expect(kiranLogin.user.roleKey).toBe('ACCOUNTANT');
    expect(kiranLogin.user.linkedStaffId).toBe(unlinkedStaff.id);

    // Non-teacher employee (ACCOUNTANT) can still access /staff/me/profile & /attendance/staff/me
    const accProfileUser = assertRouteAllowed(StaffController, 'getMyProfile', kiranLogin.accessToken);
    const accProfile = await staffController.getMyProfile(accProfileUser);
    expect(accProfile.empId).toBe('EMP-ALP-UNL');
    const accAttUser = assertRouteAllowed(AttendanceController, 'getMyStaffAttendance', kiranLogin.accessToken);
    const accAtt = await attendanceController.getMyStaffAttendance(accAttUser);
    expect(accAtt.staffId).toBe(unlinkedStaff.id);
  });
});
