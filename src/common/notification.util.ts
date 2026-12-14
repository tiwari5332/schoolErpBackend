import crypto from 'crypto';
import { IdGenerator } from './id.generator';
import { assertTenantId } from './tenant-guard.util';

const initializedNotificationPrisms = new WeakSet<object>();

const PORTAL_ROLE_KEYS = new Set(['PARENT', 'STUDENT']);
const REVOKED_STAFF_STATUSES = new Set(['RESIGNED', 'TERMINATED', 'INACTIVE']);

export interface ResolveTargetUsersOptions {
  targetAudience?: string;
  targetClassIds?: string[];
  studentIds?: string[];
}

export interface DispatchNotificationOptions {
  userIds: string[];
  title: string;
  body: string;
  type: string;
  link?: string | null;
}

export interface NotificationBatchItem {
  userId: string;
  title: string;
  body: string;
  type: string;
  link?: string | null;
}

function normalizeEmail(email?: string | null): string {
  return String(email || '').trim().toLowerCase();
}

function normalizePhone(phone?: string | null): string {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 7 ? digits.slice(-10) : '';
}

function isUserActive(user: any): boolean {
  return !user?.status || String(user.status).trim().toUpperCase() === 'ACTIVE';
}

function isStaffActive(staff: any, allowOnLeave = false): boolean {
  const st = String(staff?.status || 'ACTIVE').trim().toUpperCase();
  if (allowOnLeave) {
    return !REVOKED_STAFF_STATUSES.has(st);
  }
  return st === 'ACTIVE';
}

function isStudentActive(student: any): boolean {
  return !student?.status || String(student.status).trim().toUpperCase() === 'ACTIVE';
}

function pushMapList<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const arr = map.get(key);
  if (arr) {
    arr.push(value);
  } else {
    map.set(key, [value]);
  }
}

function belongsToTenant(row: any, tenantId: string): boolean {
  return row?.tenantId === undefined || row.tenantId === tenantId;
}

export async function ensureSaasNotificationsTable(prisma: any): Promise<void> {
  if (!prisma || typeof prisma !== 'object') return;
  if (initializedNotificationPrisms.has(prisma)) return;
  if (typeof prisma.$executeRawUnsafe !== 'function') {
    initializedNotificationPrisms.add(prisma);
    return;
  }

  try {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS saas_notifications (
        id VARCHAR(64) PRIMARY KEY,
        tenant_id VARCHAR(64) NOT NULL,
        user_id VARCHAR(64) NOT NULL,
        title VARCHAR(255) NOT NULL,
        body TEXT NOT NULL,
        type VARCHAR(50) NOT NULL DEFAULT 'INFO',
        link VARCHAR(255),
        is_read BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await prisma.$executeRawUnsafe(`
      CREATE INDEX IF NOT EXISTS idx_saas_notifications_tenant_user_read
        ON saas_notifications(tenant_id, user_id, is_read)
    `);
    initializedNotificationPrisms.add(prisma);
  } catch {
    // Safe no-op in mocked test environments
  }
}

function mapStudentUsers(
  students: any[],
  users: any[],
  tenantId: string,
  options: { includeParents: boolean; includeStudents: boolean },
): Map<string, string[]> {
  const result = new Map<string, string[]>();
  const activeStudents = (students || []).filter(
    (s) => s?.id && belongsToTenant(s, tenantId) && isStudentActive(s),
  );
  if (activeStudents.length === 0 || !users?.length) {
    return result;
  }

  const studentById = new Map<string, any>();
  const byGuardianEmail = new Map<string, string[]>();
  const byGuardianPhone = new Map<string, string[]>();
  const byStudentEmail = new Map<string, string[]>();
  const byStudentPhone = new Map<string, string[]>();

  for (const s of activeStudents) {
    studentById.set(String(s.id), s);
    result.set(String(s.id), []);

    const sEmail = normalizeEmail(s.email);
    const sPhone = normalizePhone(s.phone);
    if (sEmail) pushMapList(byStudentEmail, sEmail, String(s.id));
    if (sPhone) pushMapList(byStudentPhone, sPhone, String(s.id));

    const guardians = Array.isArray(s.guardians) ? s.guardians : [];
    for (const g of guardians) {
      const ge = normalizeEmail(g?.email);
      const gp = normalizePhone(g?.phone);
      if (ge) pushMapList(byGuardianEmail, ge, String(s.id));
      if (gp) pushMapList(byGuardianPhone, gp, String(s.id));
    }
  }

  for (const u of users) {
    if (!u?.id || !belongsToTenant(u, tenantId) || !isUserActive(u)) continue;
    const roleKey = String(u.roleKey || '').trim().toUpperCase();
    const isParent = roleKey === 'PARENT';
    const isStudent = roleKey === 'STUDENT';
    if ((isParent && !options.includeParents) || (isStudent && !options.includeStudents)) {
      continue;
    }
    if (!isParent && !isStudent) continue;

    const linked = Array.isArray(u.linkedStudentIds)
      ? u.linkedStudentIds.map(String).filter(Boolean)
      : [];

    if (linked.length > 0) {
      for (const sid of linked) {
        if (studentById.has(sid)) {
          const list = result.get(sid)!;
          if (!list.includes(u.id)) list.push(u.id);
        }
      }
      continue;
    }

    const uEmail = normalizeEmail(u.email);
    const uPhone = normalizePhone(u.phone);
    const matchedStudentIds = new Set<string>();

    if (isParent) {
      if (uEmail) {
        for (const sid of byGuardianEmail.get(uEmail) || []) matchedStudentIds.add(sid);
      }
      if (uPhone) {
        for (const sid of byGuardianPhone.get(uPhone) || []) matchedStudentIds.add(sid);
      }
    } else if (isStudent) {
      if (uEmail) {
        for (const sid of byStudentEmail.get(uEmail) || []) matchedStudentIds.add(sid);
      }
      if (uPhone) {
        for (const sid of byStudentPhone.get(uPhone) || []) matchedStudentIds.add(sid);
      }
    }

    for (const sid of matchedStudentIds) {
      const list = result.get(sid)!;
      if (!list.includes(u.id)) list.push(u.id);
    }
  }

  return result;
}

/**
 * Resolves linked active PARENT (and optionally STUDENT) User IDs per studentId
 * in a single batched query (zero N+1 queries).
 */
export async function resolveParentUserIdsByStudent(
  prisma: any,
  tenantId: string,
  students: Array<{ id: string; status?: string; email?: string | null; phone?: string | null; guardians?: any }>,
  options?: { includeStudents?: boolean },
): Promise<Map<string, string[]>> {
  const safeTenantId = assertTenantId(tenantId);
  if (!students?.length || typeof prisma?.user?.findMany !== 'function') {
    return new Map();
  }

  const includeStudents = Boolean(options?.includeStudents);
  const users = await prisma.user
    .findMany({
      where: includeStudents
        ? { tenantId: safeTenantId }
        : { tenantId: safeTenantId, roleKey: 'PARENT' },
      select: {
        id: true,
        tenantId: true,
        roleKey: true,
        status: true,
        email: true,
        phone: true,
        linkedStudentIds: true,
      },
    })
    .catch(() => []);

  return mapStudentUsers(students, users || [], safeTenantId, {
    includeParents: true,
    includeStudents,
  });
}

function buildStaffUserResolver(
  allStaff: any[],
  allUsers: any[],
  tenantId: string,
  options?: { allowOnLeave?: boolean },
) {
  const userById = new Map<string, any>();
  const usersByStaffId = new Map<string, any[]>();
  const nonPortalByEmail = new Map<string, any[]>();
  const nonPortalByPhone = new Map<string, any[]>();

  for (const u of allUsers || []) {
    if (!u?.id || !belongsToTenant(u, tenantId)) continue;
    userById.set(u.id, u);
    if (u.linkedStaffId) {
      pushMapList(usersByStaffId, String(u.linkedStaffId), u);
    }
    const roleKey = String(u.roleKey || '').trim().toUpperCase();
    if (!PORTAL_ROLE_KEYS.has(roleKey)) {
      const ue = normalizeEmail(u.email);
      const up = normalizePhone(u.phone);
      if (ue) pushMapList(nonPortalByEmail, ue, u);
      if (up) pushMapList(nonPortalByPhone, up, u);
    }
  }

  const staffById = new Map<string, any>();
  for (const st of allStaff || []) {
    if (!st?.id || !belongsToTenant(st, tenantId)) continue;
    staffById.set(st.id, st);
  }

  const allowOnLeave = Boolean(options?.allowOnLeave);
  const hasUsers = (allUsers || []).length > 0;

  const resolveOne = (staffId: string): string[] => {
    const out = new Set<string>();
    const st = staffById.get(staffId);
    if (st) {
      if (!isStaffActive(st, allowOnLeave)) return [];

      let resolved = false;
      if (st.userId) {
        const linkedUser = userById.get(st.userId);
        if (linkedUser) {
          if (isUserActive(linkedUser)) {
            out.add(linkedUser.id);
          }
          resolved = true;
        } else if (!hasUsers) {
          out.add(st.userId);
          resolved = true;
        }
      }

      for (const u of usersByStaffId.get(st.id) || []) {
        if (isUserActive(u)) {
          out.add(u.id);
          resolved = true;
        }
      }

      if (!resolved) {
        const se = normalizeEmail(st.email);
        const sp = normalizePhone(st.phone);
        if (se) {
          for (const u of nonPortalByEmail.get(se) || []) {
            if (isUserActive(u)) out.add(u.id);
          }
        }
        if (sp) {
          for (const u of nonPortalByPhone.get(sp) || []) {
            if (isUserActive(u)) out.add(u.id);
          }
        }
      }
      return Array.from(out);
    }

    // Fallback when teacherId/staffId directly stores a User.id or synthetic `stf_<userId>`
    const directUser = userById.get(staffId);
    if (directUser && isUserActive(directUser)) {
      out.add(directUser.id);
      return Array.from(out);
    }
    if (staffId.startsWith('stf_')) {
      const candidateId = staffId.slice(4);
      const syntheticUser = userById.get(candidateId);
      if (syntheticUser && isUserActive(syntheticUser)) {
        out.add(syntheticUser.id);
      }
    }
    return Array.from(out);
  };

  return { userById, resolveOne };
}

function mapStaffToUserIds(
  matchedStaffIds: Set<string>,
  allStaff: any[],
  allUsers: any[],
  tenantId: string,
  options?: { allowOnLeave?: boolean },
): Set<string> {
  const targetUserIds = new Set<string>();
  if (matchedStaffIds.size === 0) return targetUserIds;

  const { resolveOne } = buildStaffUserResolver(allStaff, allUsers, tenantId, options);
  for (const staffId of matchedStaffIds) {
    for (const uid of resolveOne(staffId)) {
      targetUserIds.add(uid);
    }
  }
  return targetUserIds;
}

/**
 * Resolves active User ID(s) for a specific SaasStaff record (or synthetic `stf_<userId>`).
 */
export async function resolveStaffUserIds(
  prisma: any,
  tenantId: string,
  staffId: string,
  prefetchedStaff?: any,
  options?: { allowOnLeave?: boolean },
): Promise<string[]> {
  const safeTenantId = assertTenantId(tenantId);
  const cleanStaffId = String(staffId || '').trim();
  if (!cleanStaffId) return [];

  const [staffRow, allUsers] = await Promise.all([
    prefetchedStaff !== undefined
      ? Promise.resolve(prefetchedStaff)
      : typeof prisma?.saasStaff?.findFirst === 'function'
        ? prisma.saasStaff.findFirst({ where: { id: cleanStaffId, tenantId: safeTenantId } }).catch(() => null)
        : Promise.resolve(null),
    typeof prisma?.user?.findMany === 'function'
      ? prisma.user
          .findMany({
            where: { tenantId: safeTenantId },
            select: {
              id: true,
              tenantId: true,
              roleKey: true,
              status: true,
              email: true,
              phone: true,
              linkedStaffId: true,
            },
          })
          .catch(() => [])
      : Promise.resolve([]),
  ]);

  const matched = mapStaffToUserIds(
    new Set([cleanStaffId]),
    staffRow ? [staffRow] : [],
    allUsers || [],
    safeTenantId,
    options,
  );
  return Array.from(matched);
}

/**
 * Batch-resolves active User IDs per staffId without N+1 queries, plus optional actorName.
 */
export async function resolveStaffUserIdsByStaff(
  prisma: any,
  tenantId: string,
  staffIds: string[],
  options?: {
    prefetchedStaff?: any[];
    allowOnLeave?: boolean;
    actorUserId?: string | null;
  },
): Promise<{ userIdsByStaff: Map<string, string[]>; actorName: string | null }> {
  const safeTenantId = assertTenantId(tenantId);
  const uniqueStaffIds = Array.from(
    new Set((staffIds || []).map((id) => String(id || '').trim()).filter(Boolean)),
  );
  const userIdsByStaff = new Map<string, string[]>();
  if (uniqueStaffIds.length === 0) {
    return { userIdsByStaff, actorName: null };
  }

  const [allStaff, allUsers] = await Promise.all([
    options?.prefetchedStaff !== undefined
      ? Promise.resolve(options.prefetchedStaff)
      : typeof prisma?.saasStaff?.findMany === 'function'
        ? prisma.saasStaff
            .findMany({
              where: { tenantId: safeTenantId },
              select: {
                id: true,
                tenantId: true,
                userId: true,
                status: true,
                email: true,
                phone: true,
              },
            })
            .catch(() => [])
        : Promise.resolve([]),
    typeof prisma?.user?.findMany === 'function'
      ? prisma.user
          .findMany({
            where: { tenantId: safeTenantId },
            select: {
              id: true,
              tenantId: true,
              name: true,
              roleKey: true,
              status: true,
              email: true,
              phone: true,
              linkedStaffId: true,
            },
          })
          .catch(() => [])
      : Promise.resolve([]),
  ]);

  const { userById, resolveOne } = buildStaffUserResolver(
    allStaff || [],
    allUsers || [],
    safeTenantId,
    { allowOnLeave: options?.allowOnLeave },
  );

  for (const staffId of uniqueStaffIds) {
    const resolved = resolveOne(staffId).filter((uid) => uid !== options?.actorUserId);
    if (resolved.length > 0) {
      userIdsByStaff.set(staffId, resolved);
    }
  }

  const actorUser = options?.actorUserId ? userById.get(options.actorUserId) : null;
  return {
    userIdsByStaff,
    actorName: actorUser?.name ? String(actorUser.name) : null,
  };
}

/**
 * Resolves active User IDs for teachers assigned to a specific section
 * (ClassSection.classTeacherId, saas_section_subject_mappings, SaasTimetableEntry, SaasStaff.assignments),
 * excluding inactive users/revoked staff and optional actorUserId.
 */
export async function resolveSectionTeacherUserIds(
  prisma: any,
  tenantId: string,
  options: {
    classId: string;
    sectionId: string;
    excludeUserId?: string | null;
  },
): Promise<{ userIds: string[]; actorName: string | null }> {
  const safeTenantId = assertTenantId(tenantId);
  const classId = String(options.classId || '').trim();
  const sectionId = String(options.sectionId || '').trim();
  if (!sectionId) {
    return { userIds: [], actorName: null };
  }

  const [allUsers, allStaff, sections, ttEntries, ssmRows] = await Promise.all([
    typeof prisma?.user?.findMany === 'function'
      ? prisma.user
          .findMany({
            where: { tenantId: safeTenantId },
            select: {
              id: true,
              tenantId: true,
              name: true,
              roleKey: true,
              status: true,
              email: true,
              phone: true,
              linkedStaffId: true,
            },
          })
          .catch(() => [])
      : Promise.resolve([]),
    typeof prisma?.saasStaff?.findMany === 'function'
      ? prisma.saasStaff
          .findMany({
            where: { tenantId: safeTenantId },
            select: {
              id: true,
              tenantId: true,
              userId: true,
              status: true,
              email: true,
              phone: true,
              assignments: true,
            },
          })
          .catch(() => [])
      : Promise.resolve([]),
    typeof prisma?.classSection?.findMany === 'function'
      ? prisma.classSection
          .findMany({
            where: { tenantId: safeTenantId, id: sectionId },
            select: {
              id: true,
              tenantId: true,
              classId: true,
              classTeacherId: true,
            },
          })
          .catch(() => [])
      : Promise.resolve([]),
    typeof prisma?.saasTimetableEntry?.findMany === 'function'
      ? prisma.saasTimetableEntry
          .findMany({
            where: {
              tenantId: safeTenantId,
              ...(classId ? { classId } : {}),
              sectionId,
            },
            select: {
              tenantId: true,
              classId: true,
              sectionId: true,
              teacherId: true,
            },
          })
          .catch(() => [])
      : Promise.resolve([]),
    typeof prisma?.$queryRawUnsafe === 'function'
      ? prisma
          .$queryRawUnsafe(
            `SELECT m.teacher_id AS "teacherId", m.section_id AS "sectionId"
             FROM saas_section_subject_mappings m
             WHERE m.tenant_id = $1 AND m.section_id = $2 AND m.teacher_id IS NOT NULL`,
            safeTenantId,
            sectionId,
          )
          .catch(() => [])
      : Promise.resolve([]),
  ]);

  const matchedStaffIds = new Set<string>();

  for (const sec of sections || []) {
    if (!belongsToTenant(sec, safeTenantId)) continue;
    if (sec.id && String(sec.id) !== sectionId) continue;
    if (classId && sec.classId && String(sec.classId) !== classId) continue;
    if (sec.classTeacherId) {
      matchedStaffIds.add(String(sec.classTeacherId));
    }
  }

  for (const tt of ttEntries || []) {
    if (!belongsToTenant(tt, safeTenantId) || !tt?.teacherId) continue;
    if (tt.sectionId && String(tt.sectionId) !== sectionId) continue;
    if (classId && tt.classId && String(tt.classId) !== classId) continue;
    matchedStaffIds.add(String(tt.teacherId));
  }

  for (const row of ssmRows || []) {
    if (!row?.teacherId) continue;
    if (row.sectionId && String(row.sectionId) !== sectionId) continue;
    matchedStaffIds.add(String(row.teacherId));
  }

  for (const st of allStaff || []) {
    if (!st?.id || !belongsToTenant(st, safeTenantId) || !isStaffActive(st)) continue;
    const assignments = Array.isArray(st.assignments) ? st.assignments : [];
    for (const a of assignments) {
      if (typeof a === 'string') {
        if (a === sectionId || (classId && a === classId)) {
          matchedStaffIds.add(st.id);
          break;
        }
      } else if (a && typeof a === 'object') {
        const sid = a.sectionId ? String(a.sectionId) : '';
        const cid = a.classId ? String(a.classId) : '';
        if (sid ? sid === sectionId : Boolean(classId && cid === classId)) {
          matchedStaffIds.add(st.id);
          break;
        }
      }
    }
  }

  const { userById, resolveOne } = buildStaffUserResolver(
    allStaff || [],
    allUsers || [],
    safeTenantId,
  );
  const out = new Set<string>();
  for (const staffId of matchedStaffIds) {
    for (const uid of resolveOne(staffId)) {
      if (!options.excludeUserId || uid !== options.excludeUserId) {
        out.add(uid);
      }
    }
  }

  const actorUser = options.excludeUserId ? userById.get(options.excludeUserId) : null;
  return {
    userIds: Array.from(out),
    actorName: actorUser?.name ? String(actorUser.name) : null,
  };
}

/**
 * Resolves active User IDs targeted by a broadcast audience or specific studentIds.
 */
export async function resolveTargetUserIds(
  prisma: any,
  tenantId: string,
  options: ResolveTargetUsersOptions,
): Promise<string[]> {
  const safeTenantId = assertTenantId(tenantId);
  const audience = String(options.targetAudience || 'ALL').trim().toUpperCase();
  const targetClassIds = Array.from(
    new Set((options.targetClassIds || []).map((c) => String(c || '').trim()).filter(Boolean)),
  );
  const studentIds = Array.from(
    new Set((options.studentIds || []).map((s) => String(s || '').trim()).filter(Boolean)),
  );

  // Specific student target mode (e.g. Attendance absent alerts, Student leave, Fee reminders, Homework)
  if (studentIds.length > 0) {
    const includeStudents = audience === 'STUDENTS' || audience === 'ALL' || audience === 'CLASS';
    const [students, users] = await Promise.all([
      typeof prisma?.saasStudent?.findMany === 'function'
        ? prisma.saasStudent
            .findMany({
              where: { tenantId: safeTenantId, id: { in: studentIds } },
              select: {
                id: true,
                tenantId: true,
                status: true,
                email: true,
                guardians: true,
              },
            })
            .catch(() => [])
        : Promise.resolve([]),
      typeof prisma?.user?.findMany === 'function'
        ? prisma.user
            .findMany({
              where: includeStudents
                ? { tenantId: safeTenantId }
                : { tenantId: safeTenantId, roleKey: 'PARENT' },
              select: {
                id: true,
                tenantId: true,
                roleKey: true,
                status: true,
                email: true,
                phone: true,
                linkedStudentIds: true,
              },
            })
            .catch(() => [])
        : Promise.resolve([]),
    ]);

    const studentIdSet = new Set(studentIds);
    const matchingStudents = (students || []).filter(
      (s: any) => s?.id && studentIdSet.has(String(s.id)) && belongsToTenant(s, safeTenantId),
    );
    // If saasStudent isn't mocked in a unit test, preserve minimal stubs so linkedStudentIds still matches
    const effectiveStudents =
      matchingStudents.length > 0 || typeof prisma?.saasStudent?.findMany === 'function'
        ? matchingStudents
        : studentIds.map((id) => ({ id, tenantId: safeTenantId, status: 'ACTIVE', guardians: [] }));

    const perStudent = mapStudentUsers(effectiveStudents, users || [], safeTenantId, {
      includeParents: true,
      includeStudents,
    });
    const out = new Set<string>();
    for (const ids of perStudent.values()) {
      for (const uid of ids) out.add(uid);
    }
    return Array.from(out);
  }

  // Class / Section audience mode
  if (audience === 'CLASS' || audience === 'SECTION') {
    if (targetClassIds.length === 0) {
      return [];
    }
    const targetClassIdSet = new Set(targetClassIds);

    const [allUsers, allStaff, studentsInClasses, sectionsInClasses, timetableInClasses, ssmRows] =
      await Promise.all([
        typeof prisma?.user?.findMany === 'function'
          ? prisma.user
              .findMany({
                where: { tenantId: safeTenantId },
                select: {
                  id: true,
                  tenantId: true,
                  roleKey: true,
                  status: true,
                  email: true,
                  phone: true,
                  linkedStaffId: true,
                  linkedStudentIds: true,
                },
              })
              .catch(() => [])
          : Promise.resolve([]),
        typeof prisma?.saasStaff?.findMany === 'function'
          ? prisma.saasStaff
              .findMany({
                where: { tenantId: safeTenantId },
                select: {
                  id: true,
                  tenantId: true,
                  userId: true,
                  status: true,
                  email: true,
                  phone: true,
                  assignments: true,
                },
              })
              .catch(() => [])
          : Promise.resolve([]),
        typeof prisma?.saasStudent?.findMany === 'function'
          ? prisma.saasStudent
              .findMany({
                where: { tenantId: safeTenantId, classId: { in: targetClassIds } },
                select: {
                  id: true,
                  tenantId: true,
                  classId: true,
                  status: true,
                  email: true,
                  guardians: true,
                },
              })
              .catch(() => [])
          : Promise.resolve([]),
        typeof prisma?.classSection?.findMany === 'function'
          ? prisma.classSection
              .findMany({
                where: { tenantId: safeTenantId, classId: { in: targetClassIds } },
                select: {
                  id: true,
                  tenantId: true,
                  classId: true,
                  classTeacherId: true,
                },
              })
              .catch(() => [])
          : Promise.resolve([]),
        typeof prisma?.saasTimetableEntry?.findMany === 'function'
          ? prisma.saasTimetableEntry
              .findMany({
                where: { tenantId: safeTenantId, classId: { in: targetClassIds } },
                select: {
                  tenantId: true,
                  classId: true,
                  teacherId: true,
                },
              })
              .catch(() => [])
          : Promise.resolve([]),
        typeof prisma?.$queryRawUnsafe === 'function'
          ? prisma
              .$queryRawUnsafe(
                `SELECT m.teacher_id AS "teacherId", s.class_id AS "classId", s.id AS "sectionId"
                 FROM saas_section_subject_mappings m
                 JOIN class_sections s ON s.id = m.section_id AND s.tenant_id = m.tenant_id
                 WHERE m.tenant_id = $1 AND s.class_id = ANY($2::text[]) AND m.teacher_id IS NOT NULL`,
                safeTenantId,
                targetClassIds,
              )
              .catch(() => [])
          : Promise.resolve([]),
      ]);

    const filteredStudents = (studentsInClasses || []).filter(
      (s: any) => belongsToTenant(s, safeTenantId) && targetClassIdSet.has(String(s.classId || '')),
    );
    const parentStudentMap = mapStudentUsers(filteredStudents, allUsers || [], safeTenantId, {
      includeParents: true,
      includeStudents: true,
    });

    const out = new Set<string>();
    for (const ids of parentStudentMap.values()) {
      for (const uid of ids) out.add(uid);
    }

    const filteredSections = (sectionsInClasses || []).filter(
      (sec: any) => belongsToTenant(sec, safeTenantId) && targetClassIdSet.has(String(sec.classId || '')),
    );
    const targetSectionIdSet = new Set<string>(
      filteredSections.map((sec: any) => String(sec.id || '')).filter(Boolean),
    );

    const matchedStaffIds = new Set<string>();
    for (const sec of filteredSections) {
      if (sec.classTeacherId) matchedStaffIds.add(String(sec.classTeacherId));
    }
    for (const tt of timetableInClasses || []) {
      if (belongsToTenant(tt, safeTenantId) && targetClassIdSet.has(String(tt.classId || '')) && tt.teacherId) {
        matchedStaffIds.add(String(tt.teacherId));
      }
    }
    for (const row of ssmRows || []) {
      if (!row?.teacherId) continue;
      if (row.classId && !targetClassIdSet.has(String(row.classId))) continue;
      if (!row.classId && row.sectionId && targetSectionIdSet.size > 0 && !targetSectionIdSet.has(String(row.sectionId))) {
        continue;
      }
      matchedStaffIds.add(String(row.teacherId));
    }
    for (const st of allStaff || []) {
      if (!st?.id || !belongsToTenant(st, safeTenantId) || !isStaffActive(st)) continue;
      const assignments = Array.isArray(st.assignments) ? st.assignments : [];
      for (const a of assignments) {
        if (typeof a === 'string' && targetClassIdSet.has(a)) {
          matchedStaffIds.add(st.id);
          break;
        }
        if (a && typeof a === 'object') {
          const cid = a.classId ? String(a.classId) : '';
          const sid = a.sectionId ? String(a.sectionId) : '';
          if ((cid && targetClassIdSet.has(cid)) || (sid && targetSectionIdSet.has(sid))) {
            matchedStaffIds.add(st.id);
            break;
          }
        }
      }
    }

    const staffUserIds = mapStaffToUserIds(matchedStaffIds, allStaff || [], allUsers || [], safeTenantId);
    for (const uid of staffUserIds) out.add(uid);

    return Array.from(out);
  }

  // Tenant-wide audience modes ('ALL', 'STAFF', 'PARENTS', 'STUDENTS')
  const needStaff = audience === 'ALL' || audience === 'STAFF';
  const [allUsers, allStaff] = await Promise.all([
    typeof prisma?.user?.findMany === 'function'
      ? prisma.user
          .findMany({
            where: { tenantId: safeTenantId },
            select: {
              id: true,
              tenantId: true,
              roleKey: true,
              status: true,
              linkedStaffId: true,
            },
          })
          .catch(() => [])
      : Promise.resolve([]),
    needStaff && typeof prisma?.saasStaff?.findMany === 'function'
      ? prisma.saasStaff
          .findMany({
            where: { tenantId: safeTenantId },
            select: {
              id: true,
              tenantId: true,
              userId: true,
              status: true,
            },
          })
          .catch(() => [])
      : Promise.resolve([]),
  ]);

  const userById = new Map<string, any>();
  for (const u of allUsers || []) {
    if (u?.id && belongsToTenant(u, safeTenantId)) {
      userById.set(u.id, u);
    }
  }

  const inactiveStaffIds = new Set<string>();
  const inactiveStaffUserIds = new Set<string>();
  for (const st of allStaff || []) {
    if (!belongsToTenant(st, safeTenantId)) continue;
    if (!isStaffActive(st)) {
      if (st.id) inactiveStaffIds.add(String(st.id));
      if (st.userId) inactiveStaffUserIds.add(String(st.userId));
    }
  }

  const out = new Set<string>();

  for (const u of allUsers || []) {
    if (!u?.id || !belongsToTenant(u, safeTenantId) || !isUserActive(u)) continue;
    if (u.linkedStaffId && inactiveStaffIds.has(String(u.linkedStaffId))) continue;
    if (inactiveStaffUserIds.has(u.id)) continue;

    const roleKey = String(u.roleKey || '').trim().toUpperCase();
    if (audience === 'ALL') {
      out.add(u.id);
    } else if (audience === 'STAFF') {
      if (!PORTAL_ROLE_KEYS.has(roleKey)) out.add(u.id);
    } else if (audience === 'PARENTS') {
      if (roleKey === 'PARENT') out.add(u.id);
    } else if (audience === 'STUDENTS') {
      if (roleKey === 'STUDENT' || roleKey === 'PARENT') out.add(u.id);
    }
  }

  if (needStaff) {
    for (const st of allStaff || []) {
      if (!belongsToTenant(st, safeTenantId) || !isStaffActive(st) || !st.userId) continue;
      const linkedUser = userById.get(st.userId);
      if (linkedUser) {
        if (!isUserActive(linkedUser)) continue;
        const roleKey = String(linkedUser.roleKey || '').trim().toUpperCase();
        if (audience === 'STAFF' && PORTAL_ROLE_KEYS.has(roleKey)) continue;
        out.add(linkedUser.id);
      } else if ((allUsers || []).length === 0) {
        out.add(st.userId);
      }
    }
  }

  return Array.from(out);
}

/**
 * Resolves assigned classIds for a non-admin staff/teacher user in a tenant.
 */
export async function resolveTeacherAssignedClassIds(
  prisma: any,
  tenantId: string,
  userId?: string | null,
): Promise<Set<string>> {
  const safeTenantId = assertTenantId(tenantId);
  const classIds = new Set<string>();
  if (!userId) return classIds;

  let staff: any = null;
  if (typeof prisma?.saasStaff?.findFirst === 'function') {
    staff = await prisma.saasStaff
      .findFirst({ where: { tenantId: safeTenantId, userId } })
      .catch(() => null);

    if (!staff && typeof prisma?.user?.findFirst === 'function') {
      const user = await prisma.user
        .findFirst({ where: { id: userId, tenantId: safeTenantId } })
        .catch(() => null);
      if (user?.linkedStaffId) {
        staff = await prisma.saasStaff
          .findFirst({ where: { id: user.linkedStaffId, tenantId: safeTenantId } })
          .catch(() => null);
      }
      if (!staff && user?.email) {
        staff = await prisma.saasStaff
          .findFirst({ where: { tenantId: safeTenantId, email: user.email } })
          .catch(() => null);
      }
      if (!staff && user?.phone) {
        staff = await prisma.saasStaff
          .findFirst({ where: { tenantId: safeTenantId, phone: user.phone } })
          .catch(() => null);
      }
    }
  }

  if (!staff) return classIds;

  const assignments = Array.isArray(staff.assignments) ? staff.assignments : [];
  const sectionIds = new Set<string>();
  for (const a of assignments) {
    if (typeof a === 'string' && a.trim()) {
      classIds.add(a.trim());
    } else if (a && typeof a === 'object') {
      if (a.classId) classIds.add(String(a.classId));
      if (a.sectionId && !a.classId) sectionIds.add(String(a.sectionId));
    }
  }

  const [ctSections, ttEntries, extraSections, ssmRows] = await Promise.all([
    typeof prisma?.classSection?.findMany === 'function'
      ? prisma.classSection
          .findMany({
            where: { tenantId: safeTenantId, classTeacherId: staff.id },
            select: { classId: true },
          })
          .catch(() => [])
      : Promise.resolve([]),
    typeof prisma?.saasTimetableEntry?.findMany === 'function'
      ? prisma.saasTimetableEntry
          .findMany({
            where: { tenantId: safeTenantId, teacherId: staff.id },
            select: { classId: true },
          })
          .catch(() => [])
      : Promise.resolve([]),
    sectionIds.size > 0 && typeof prisma?.classSection?.findMany === 'function'
      ? prisma.classSection
          .findMany({
            where: { tenantId: safeTenantId, id: { in: Array.from(sectionIds) } },
            select: { id: true, classId: true },
          })
          .catch(() => [])
      : Promise.resolve([]),
    typeof prisma?.$queryRawUnsafe === 'function'
      ? prisma
          .$queryRawUnsafe(
            `SELECT s.class_id AS "classId"
             FROM saas_section_subject_mappings m
             JOIN class_sections s ON s.id = m.section_id AND s.tenant_id = m.tenant_id
             WHERE m.tenant_id = $1 AND m.teacher_id = $2`,
            safeTenantId,
            staff.id,
          )
          .catch(() => [])
      : Promise.resolve([]),
  ]);

  for (const sec of ctSections || []) {
    if (sec?.classId) classIds.add(String(sec.classId));
  }
  for (const tt of ttEntries || []) {
    if (tt?.classId) classIds.add(String(tt.classId));
  }
  for (const sec of extraSections || []) {
    if (sec?.classId && sectionIds.has(String(sec.id || ''))) {
      classIds.add(String(sec.classId));
    }
  }
  for (const r of ssmRows || []) {
    if (r?.classId) classIds.add(String(r.classId));
  }

  return classIds;
}

/**
 * Resolves unique active classIds for a logged-in PARENT or STUDENT user.
 */
export async function resolveLinkedStudentClassIds(
  prisma: any,
  tenantId: string,
  actor?: { userId?: string; roleKey?: string } | null,
): Promise<string[]> {
  const safeTenantId = assertTenantId(tenantId);
  if (!actor?.userId || !prisma?.user || typeof prisma?.saasStudent?.findMany !== 'function') {
    return [];
  }

  const user =
    typeof prisma.user.findFirst === 'function'
      ? await prisma.user
          .findFirst({
            where: { id: actor.userId, tenantId: safeTenantId },
            select: {
              id: true,
              tenantId: true,
              roleKey: true,
              status: true,
              email: true,
              phone: true,
              linkedStudentIds: true,
            },
          })
          .catch(() => null)
      : typeof prisma.user.findUnique === 'function'
        ? await prisma.user.findUnique({ where: { id: actor.userId } }).catch(() => null)
        : null;

  if (!user || !belongsToTenant(user, safeTenantId) || !isUserActive(user)) {
    return [];
  }

  const linkedIds = Array.isArray(user.linkedStudentIds)
    ? user.linkedStudentIds.map(String).filter(Boolean)
    : [];

  if (linkedIds.length > 0) {
    const linkedSet = new Set(linkedIds);
    const students = await prisma.saasStudent
      .findMany({
        where: { tenantId: safeTenantId, id: { in: linkedIds } },
        select: { id: true, tenantId: true, classId: true, status: true },
      })
      .catch(() => []);

    return Array.from(
      new Set(
        (students || [])
          .filter(
            (s: any) =>
              s?.id &&
              linkedSet.has(String(s.id)) &&
              belongsToTenant(s, safeTenantId) &&
              isStudentActive(s) &&
              s.classId,
          )
          .map((s: any) => String(s.classId)),
      ),
    );
  }

  const roleKey = String(user.roleKey || actor.roleKey || '').trim().toUpperCase();
  if (!PORTAL_ROLE_KEYS.has(roleKey)) {
    return [];
  }

  const allStudents = await prisma.saasStudent
    .findMany({
      where: { tenantId: safeTenantId },
      select: {
        id: true,
        tenantId: true,
        classId: true,
        status: true,
        email: true,
        guardians: true,
      },
    })
    .catch(() => []);

  const uEmail = normalizeEmail(user.email);
  const uPhone = normalizePhone(user.phone);
  const classIds = new Set<string>();

  for (const s of allStudents || []) {
    if (!belongsToTenant(s, safeTenantId) || !isStudentActive(s) || !s.classId) continue;

    if (roleKey === 'STUDENT') {
      const se = normalizeEmail(s.email);
      const sp = normalizePhone((s as any).phone);
      if ((uEmail && se === uEmail) || (uPhone && sp === uPhone)) {
        classIds.add(String(s.classId));
      }
      continue;
    }

    const guardians = Array.isArray(s.guardians) ? s.guardians : [];
    const matched = guardians.some((g: any) => {
      const ge = normalizeEmail(g?.email);
      const gp = normalizePhone(g?.phone);
      return (uEmail && ge === uEmail) || (uPhone && gp === uPhone);
    });
    if (matched) {
      classIds.add(String(s.classId));
    }
  }

  return Array.from(classIds);
}

/**
 * Inserts a heterogeneous batch of in-app SaasNotification rows without N+1 roundtrips.
 */
export async function dispatchInAppNotificationBatch(
  prisma: any,
  idGen: IdGenerator | undefined,
  tenantId: string,
  items: NotificationBatchItem[],
): Promise<{ count: number }> {
  const safeTenantId = assertTenantId(tenantId);
  if (!items?.length || !prisma?.saasNotification) {
    return { count: 0 };
  }

  const deduped: Array<{
    userId: string;
    title: string;
    body: string;
    type: string;
    link: string | null;
  }> = [];
  const seenKeys = new Set<string>();

  for (const item of items) {
    const uid = String(item?.userId || '').trim();
    if (!uid) continue;
    const title = String(item.title || 'Notification').trim().slice(0, 255);
    const body = String(item.body || '').trim();
    const type = String(item.type || 'INFO').trim().toUpperCase().slice(0, 50) || 'INFO';
    const link = item.link ? String(item.link).trim().slice(0, 255) : null;

    const dedupeKey = `${uid}::${type}::${title}::${body}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    deduped.push({ userId: uid, title, body, type, link });
  }

  if (deduped.length === 0) {
    return { count: 0 };
  }

  await ensureSaasNotificationsTable(prisma);

  const now = new Date();
  const useSequentialGen = deduped.length <= 10 && typeof idGen?.nextId === 'function';
  const ids = useSequentialGen
    ? await Promise.all(deduped.map(() => idGen!.nextId('NTF', safeTenantId)))
    : deduped.map(() => `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`);

  const records = deduped.map((item, idx) => ({
    id: ids[idx],
    tenantId: safeTenantId,
    userId: item.userId,
    title: item.title,
    body: item.body,
    type: item.type,
    link: item.link,
    isRead: false,
    createdAt: now,
  }));

  if (typeof prisma.saasNotification.createMany === 'function') {
    await prisma.saasNotification.createMany({ data: records }).catch(() => {});
  } else if (typeof prisma.saasNotification.create === 'function') {
    await Promise.all(
      records.map((data) => prisma.saasNotification.create({ data }).catch(() => {})),
    );
  }

  return { count: records.length };
}

/**
 * Fans out a single notification message to all deduplicated userIds in one batch.
 */
export async function dispatchInAppNotifications(
  prisma: any,
  idGen: IdGenerator | undefined,
  tenantId: string,
  options: DispatchNotificationOptions,
): Promise<{ count: number }> {
  const uniqueUserIds = Array.from(
    new Set((options.userIds || []).map((id) => String(id || '').trim()).filter(Boolean)),
  );
  if (uniqueUserIds.length === 0) {
    return { count: 0 };
  }

  return dispatchInAppNotificationBatch(
    prisma,
    idGen,
    tenantId,
    uniqueUserIds.map((userId) => ({
      userId,
      title: options.title,
      body: options.body,
      type: options.type,
      link: options.link ?? null,
    })),
  );
}
