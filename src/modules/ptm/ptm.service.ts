import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/db/prisma.service';
import { IdGenerator } from '../../common/id.generator';
import { DomainError } from '../../common/domain.error';
import { assertLinkedStudentAccess, assertTenantId } from '../../common/tenant-guard.util';
import {
  dispatchInAppNotifications,
  resolveStaffUserIds,
  resolveTargetUserIds,
} from '../../common/notification.util';

const DEFAULT_PTM_SLOTS = [
  { id: 'slot_1000', label: '10:00 AM – 10:15 AM', time: '10:00 AM – 10:15 AM' },
  { id: 'slot_1030', label: '10:30 AM – 10:45 AM', time: '10:30 AM – 10:45 AM' },
  { id: 'slot_1100', label: '11:00 AM – 11:15 AM', time: '11:00 AM – 11:15 AM' },
  { id: 'slot_1130', label: '11:30 AM – 11:45 AM', time: '11:30 AM – 11:45 AM' },
];

@Injectable()
export class PtmService {
  private tablesEnsured = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly idGen: IdGenerator,
  ) {}

  async assertStudentAccess(
    tenantId: string,
    actor: { userId?: string; roleKey?: string } | undefined,
    studentId: string,
  ) {
    return assertLinkedStudentAccess(this.prisma, tenantId, actor, studentId);
  }

  async ensureTables(): Promise<void> {
    if (this.tablesEnsured) return;
    if (typeof this.prisma.$executeRawUnsafe !== 'function') return;

    await this.prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS saas_student_remarks (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        student_id TEXT NOT NULL,
        student_name TEXT NOT NULL,
        roll_no TEXT,
        remark TEXT NOT NULL,
        notified_at TIMESTAMPTZ,
        created_by TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (tenant_id, student_id)
      )
    `);

    await this.prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS saas_ptm_slots (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        student_id TEXT NOT NULL,
        teacher_name TEXT NOT NULL,
        slot_label TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'Booked',
        meeting_mode TEXT NOT NULL DEFAULT 'IN_PERSON',
        topic_note TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (tenant_id, student_id)
      )
    `);

    await this.prisma
      .$executeRawUnsafe(`
        ALTER TABLE saas_ptm_slots
          ADD COLUMN IF NOT EXISTS meeting_mode TEXT NOT NULL DEFAULT 'IN_PERSON'
      `)
      .catch(() => {});

    await this.prisma
      .$executeRawUnsafe(`
        ALTER TABLE saas_ptm_slots
          ADD COLUMN IF NOT EXISTS topic_note TEXT
      `)
      .catch(() => {});

    this.tablesEnsured = true;
  }

  private async resolveClassTeacher(
    tenantId: string,
    sectionId?: string | null,
    fallbackCustom?: any,
    preferredTeacherName?: string | null,
  ): Promise<{ staffId: string | null; staff: any; name: string }> {
    const safeTenantId = assertTenantId(tenantId);
    let staff: any = null;
    if (sectionId && typeof this.prisma.classSection?.findFirst === 'function') {
      const section = await this.prisma.classSection
        .findFirst({ where: { id: sectionId, tenantId: safeTenantId } })
        .catch(() => null);
      if (section?.classTeacherId && typeof this.prisma.saasStaff?.findFirst === 'function') {
        staff = await this.prisma.saasStaff
          .findFirst({ where: { id: section.classTeacherId, tenantId: safeTenantId } })
          .catch(() => null);
      }
    }

    const nameFromStaff = staff?.fullName ? String(staff.fullName) : '';
    const fallbackName = String(fallbackCustom?.classTeacher || '');
    const resolvedName = preferredTeacherName?.trim() || nameFromStaff || fallbackName;

    if (
      preferredTeacherName?.trim() &&
      preferredTeacherName.trim().toLowerCase() !== nameFromStaff.toLowerCase() &&
      typeof this.prisma.saasStaff?.findFirst === 'function'
    ) {
      const byName = await this.prisma.saasStaff
        .findFirst({ where: { tenantId: safeTenantId, fullName: preferredTeacherName.trim() } })
        .catch(() => null);
      if (byName) {
        staff = byName;
      }
    }

    return {
      staffId: staff?.id ? String(staff.id) : null,
      staff,
      name: resolvedName,
    };
  }

  async getTeacherRemarks(tenantId: string) {
    await this.ensureTables();

    const students = await this.prisma.saasStudent.findMany({
      where: { tenantId, status: 'ACTIVE' },
      orderBy: { rollNo: 'asc' },
      take: 50,
    });

    const remarksRows = await this.prisma.$queryRawUnsafe<any[]>(
      `SELECT * FROM saas_student_remarks WHERE tenant_id = $1`,
      tenantId,
    ).catch(() => []);

    const ptmCountRows = await this.prisma.$queryRawUnsafe<any[]>(
      `SELECT COUNT(*)::int AS cnt FROM saas_ptm_slots WHERE tenant_id = $1`,
      tenantId,
    ).catch(() => [{ cnt: 0 }]);

    const remarkMap = new Map((remarksRows || []).map((r) => [r.student_id, r]));

    const items = students.map((s) => {
      const existing = remarkMap.get(s.id);
      return {
        studentId: s.id,
        rollNo: s.rollNo || '',
        studentName: s.fullName,
        className: `${s.className}${s.sectionName ? ` - ${s.sectionName}` : ''}`,
        remark: existing?.remark || '',
        notifiedAt: existing?.notified_at ? String(existing.notified_at) : null,
      };
    });

    const bookedCount = Number(ptmCountRows?.[0]?.cnt || 0);

    return {
      ptmSchedule: {
        title: 'PTM Slot Bookings',
        dateLabel: '',
        bookedCount,
        totalParents: students.length,
      },
      items,
    };
  }

  async saveAndNotifyRemark(
    tenantId: string,
    userId: string,
    studentId: string,
    body: { remark?: string; notifyParent?: boolean },
  ) {
    await this.ensureTables();
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const remark = body.remark?.trim() || '';
    if (!remark) {
      throw new DomainError('VALIDATION_ERROR', 'Remark cannot be empty');
    }

    const id = await this.idGen.nextId('RMK', tenantId);
    await this.prisma.$executeRawUnsafe(
      `INSERT INTO saas_student_remarks (id, tenant_id, student_id, student_name, roll_no, remark, notified_at, created_by, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
       ON CONFLICT (tenant_id, student_id)
       DO UPDATE SET remark = $6, notified_at = COALESCE($7, saas_student_remarks.notified_at), created_by = COALESCE($8, saas_student_remarks.created_by), updated_at = NOW()`,
      id,
      tenantId,
      studentId,
      student.fullName,
      student.rollNo || '',
      remark,
      body.notifyParent !== false ? new Date() : null,
      userId,
    );

    if (body.notifyParent !== false) {
      const parentUserIds = await resolveTargetUserIds(this.prisma, assertTenantId(tenantId), {
        targetAudience: 'PARENTS',
        studentIds: [student.id],
      }).catch(() => []);
      if (parentUserIds.length > 0) {
        await dispatchInAppNotifications(this.prisma, this.idGen, assertTenantId(tenantId), {
          userIds: parentUserIds,
          title: `Teacher Remark for ${student.fullName}`,
          body: remark,
          type: 'REMARK',
          link: '/ptm',
        }).catch(() => {});
      }
    }

    return {
      studentId,
      studentName: student.fullName,
      remark,
      notified: body.notifyParent !== false,
    };
  }

  private toIsoStringOrNull(value: unknown): string | null {
    if (!value) return null;
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? null : value.toISOString();
    }
    const parsed = new Date(String(value));
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
    const raw = String(value).trim();
    return raw || null;
  }

  async getChildRemarks(tenantId: string, studentId: string) {
    const safeTenantId = assertTenantId(tenantId);
    await this.ensureTables();

    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId: safeTenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const rows =
      typeof this.prisma.$queryRawUnsafe === 'function'
        ? await this.prisma
            .$queryRawUnsafe<any[]>(
              `SELECT id, tenant_id, student_id, student_name, roll_no, remark, notified_at, created_by, updated_at
               FROM saas_student_remarks
               WHERE tenant_id = $1 AND student_id = $2
               ORDER BY COALESCE(notified_at, updated_at) DESC, updated_at DESC`,
              safeTenantId,
              studentId,
            )
            .catch(() => [])
        : [];

    const validRows = (rows || []).filter(
      (r: any) =>
        r &&
        (!r.tenant_id || r.tenant_id === safeTenantId) &&
        (!r.student_id || r.student_id === studentId) &&
        Boolean(String(r.remark || '').trim()),
    );

    if (validRows.length === 0) {
      return {
        studentId: student.id,
        studentName: student.fullName,
        items: [],
      };
    }

    const custom =
      (student as any).extendedProfile && typeof (student as any).extendedProfile === 'object'
        ? (student as any).extendedProfile
        : {};
    const creatorIds = Array.from(
      new Set(validRows.map((r: any) => String(r.created_by || '').trim()).filter(Boolean)),
    );

    const [classTeacher, userRows] = await Promise.all([
      this.resolveClassTeacher(safeTenantId, student.sectionId, custom),
      creatorIds.length > 0 && typeof this.prisma.user?.findMany === 'function'
        ? this.prisma.user
            .findMany({
              where: { tenantId: safeTenantId, id: { in: creatorIds } },
              select: { id: true, tenantId: true, name: true, linkedStaffId: true },
            })
            .catch(() => [])
        : creatorIds.length > 0 && typeof this.prisma.user?.findUnique === 'function'
          ? Promise.all(
              creatorIds.map((uid) =>
                this.prisma.user.findUnique({ where: { id: uid } }).catch(() => null),
              ),
            )
          : Promise.resolve([]),
    ]);

    const userById = new Map<string, any>();
    const linkedStaffIds: string[] = [];
    for (const u of userRows || []) {
      if (!u?.id) continue;
      if (u.tenantId && u.tenantId !== safeTenantId) continue;
      userById.set(String(u.id), u);
      if (u.linkedStaffId) linkedStaffIds.push(String(u.linkedStaffId));
    }

    const staffLookupIds = Array.from(new Set([...linkedStaffIds, ...creatorIds]));
    const staffRows =
      (creatorIds.length > 0 || linkedStaffIds.length > 0) &&
      typeof this.prisma.saasStaff?.findMany === 'function'
        ? await this.prisma.saasStaff
            .findMany({
              where: {
                tenantId: safeTenantId,
                OR: [
                  ...(creatorIds.length > 0 ? [{ userId: { in: creatorIds } }] : []),
                  ...(staffLookupIds.length > 0 ? [{ id: { in: staffLookupIds } }] : []),
                ],
              },
              select: {
                id: true,
                tenantId: true,
                userId: true,
                fullName: true,
                firstName: true,
                lastName: true,
              },
            })
            .catch(() => [])
        : [];

    const staffById = new Map<string, any>();
    const staffByUserId = new Map<string, any>();
    for (const st of staffRows || []) {
      if (!st?.id) continue;
      if (st.tenantId && st.tenantId !== safeTenantId) continue;
      staffById.set(String(st.id), st);
      if (st.userId) staffByUserId.set(String(st.userId), st);
    }

    const items = validRows.map((r: any, idx: number) => {
      const creatorId = String(r.created_by || '').trim();
      const creatorUser = creatorId ? userById.get(creatorId) : undefined;
      const creatorStaff =
        (creatorUser?.linkedStaffId ? staffById.get(String(creatorUser.linkedStaffId)) : undefined) ||
        (creatorId ? staffByUserId.get(creatorId) || staffById.get(creatorId) : undefined);

      const staffName = creatorStaff
        ? String(
            creatorStaff.fullName ||
              `${creatorStaff.firstName || ''} ${creatorStaff.lastName || ''}`.trim(),
          ).trim()
        : '';
      const userName = creatorUser?.name ? String(creatorUser.name).trim() : '';
      const teacherName = staffName || userName || classTeacher.name || 'Class Teacher';

      const notifiedAt = this.toIsoStringOrNull(r.notified_at);
      const updatedAt = this.toIsoStringOrNull(r.updated_at) || notifiedAt || new Date().toISOString();

      return {
        id: String(r.id || `rmk_${student.id}_${idx + 1}`),
        remark: String(r.remark || ''),
        teacherName,
        notifiedAt,
        updatedAt,
      };
    });

    return {
      studentId: student.id,
      studentName: student.fullName,
      items,
    };
  }

  private isConflictingSlotRow(
    row: any,
    sectionStudentIds: Set<string>,
    teacherName: string,
  ): boolean {
    if (!row || String(row.status || '').toUpperCase() === 'CANCELLED') {
      return false;
    }
    if (sectionStudentIds.has(String(row.student_id || ''))) {
      return true;
    }
    const cleanTeacher = teacherName.trim().toLowerCase();
    const rowTeacher = String(row.teacher_name || '').trim().toLowerCase();
    return Boolean(cleanTeacher && rowTeacher && rowTeacher === cleanTeacher);
  }

  async getChildPtm(tenantId: string, studentId: string) {
    const safeTenantId = assertTenantId(tenantId);
    await this.ensureTables();
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId: safeTenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const custom =
      (student as any).extendedProfile && typeof (student as any).extendedProfile === 'object'
        ? (student as any).extendedProfile
        : {};

    const [classTeacher, classmates, allSlots] = await Promise.all([
      this.resolveClassTeacher(safeTenantId, student.sectionId, custom),
      student.sectionId && typeof this.prisma.saasStudent?.findMany === 'function'
        ? this.prisma.saasStudent
            .findMany({
              where: { tenantId: safeTenantId, sectionId: student.sectionId, status: 'ACTIVE' },
              select: { id: true },
            })
            .catch(() => [])
        : Promise.resolve([]),
      typeof this.prisma.$queryRawUnsafe === 'function'
        ? this.prisma
            .$queryRawUnsafe<any[]>(
              `SELECT * FROM saas_ptm_slots WHERE tenant_id = $1`,
              safeTenantId,
            )
            .catch(() => [])
        : Promise.resolve([]),
    ]);

    const sectionStudentIds = new Set<string>(
      (classmates || []).map((c: any) => String(c.id || '')).filter(Boolean),
    );
    sectionStudentIds.add(studentId);

    const mySlot = (allSlots || []).find((r: any) => String(r.student_id || '') === studentId);
    const effectiveTeacherName = String(mySlot?.teacher_name || classTeacher.name || '');

    const bookedByLabel = new Map<string, any>();
    for (const row of allSlots || []) {
      if (!this.isConflictingSlotRow(row, sectionStudentIds, effectiveTeacherName)) continue;
      const lbl = String(row.slot_label || '').trim();
      if (!lbl) continue;
      if (!bookedByLabel.has(lbl) || String(row.student_id) === studentId) {
        bookedByLabel.set(lbl, row);
      }
    }

    const availableSlots = DEFAULT_PTM_SLOTS.map((s) => {
      const occupant = bookedByLabel.get(s.label);
      const bookedBySelf = Boolean(occupant && String(occupant.student_id) === studentId);
      const booked = Boolean(occupant);
      return {
        id: s.id,
        label: s.label,
        time: s.time,
        teacherName: effectiveTeacherName,
        booked,
        bookedBySelf,
      };
    });

    return {
      bookedSlot: mySlot?.slot_label || '',
      teacherName: effectiveTeacherName,
      status: mySlot?.status || 'Not Booked',
      meetingMode: mySlot?.meeting_mode || 'IN_PERSON',
      topicNote: mySlot?.topic_note || '',
      availableSlots,
    };
  }

  async bookChildPtm(
    tenantId: string,
    studentId: string,
    body: { slotLabel: string; teacherName?: string; meetingMode?: 'IN_PERSON' | 'VIDEO'; topicNote?: string },
  ) {
    const safeTenantId = assertTenantId(tenantId);
    await this.ensureTables();
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId: safeTenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const custom =
      (student as any).extendedProfile && typeof (student as any).extendedProfile === 'object'
        ? (student as any).extendedProfile
        : {};
    const teacherInfo = await this.resolveClassTeacher(
      safeTenantId,
      student.sectionId,
      custom,
      body.teacherName,
    );
    const teacherName = teacherInfo.name;
    const meetingMode = body.meetingMode || 'IN_PERSON';
    const topicNote = body.topicNote?.trim() || null;

    const [classmates, allSlots] = await Promise.all([
      student.sectionId && typeof this.prisma.saasStudent?.findMany === 'function'
        ? this.prisma.saasStudent
            .findMany({
              where: { tenantId: safeTenantId, sectionId: student.sectionId, status: 'ACTIVE' },
              select: { id: true },
            })
            .catch(() => [])
        : Promise.resolve([]),
      typeof this.prisma.$queryRawUnsafe === 'function'
        ? this.prisma
            .$queryRawUnsafe<any[]>(
              `SELECT * FROM saas_ptm_slots WHERE tenant_id = $1`,
              safeTenantId,
            )
            .catch(() => [])
        : Promise.resolve([]),
    ]);

    const sectionStudentIds = new Set<string>(
      (classmates || []).map((c: any) => String(c.id || '')).filter(Boolean),
    );
    sectionStudentIds.add(studentId);

    const conflict = (allSlots || []).find(
      (row: any) =>
        String(row.student_id || '') !== studentId &&
        String(row.slot_label || '').trim() === body.slotLabel.trim() &&
        this.isConflictingSlotRow(row, sectionStudentIds, teacherName),
    );
    if (conflict) {
      throw new DomainError(
        'CONFLICT',
        `PTM slot "${body.slotLabel}" is already booked by another parent`,
      );
    }

    const id = await this.idGen.nextId('PTM', safeTenantId);
    await this.prisma.$executeRawUnsafe(
      `INSERT INTO saas_ptm_slots (id, tenant_id, student_id, teacher_name, slot_label, status, meeting_mode, topic_note, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'Booked', $6, $7, NOW())
       ON CONFLICT (tenant_id, student_id)
       DO UPDATE SET slot_label = $5, teacher_name = $4, status = 'Booked', meeting_mode = $6, topic_note = $7, updated_at = NOW()`,
      id,
      safeTenantId,
      studentId,
      teacherName,
      body.slotLabel,
      meetingMode,
      topicNote,
    );

    if (teacherInfo.staffId) {
      const teacherUserIds = await resolveStaffUserIds(
        this.prisma,
        safeTenantId,
        teacherInfo.staffId,
        teacherInfo.staff,
      ).catch(() => []);
      if (teacherUserIds.length > 0) {
        const modeLabel = meetingMode === 'VIDEO' ? 'Video Call' : 'In Person';
        const noteSuffix = topicNote ? ` — Topic: ${topicNote}` : '';
        await dispatchInAppNotifications(this.prisma, this.idGen, safeTenantId, {
          userIds: teacherUserIds,
          title: `PTM Slot Booked: ${student.fullName}`,
          body: `Parent of ${student.fullName} (${student.className}${student.sectionName ? `-${student.sectionName}` : ''}) booked ${body.slotLabel} (${modeLabel})${noteSuffix}.`,
          type: 'PTM',
          link: '/ptm',
        }).catch(() => {});
      }
    }

    return this.getChildPtm(safeTenantId, studentId);
  }

  async cancelChildPtm(tenantId: string, studentId: string) {
    const safeTenantId = assertTenantId(tenantId);
    await this.ensureTables();
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId: safeTenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const existingRows = typeof this.prisma.$queryRawUnsafe === 'function'
      ? await this.prisma
          .$queryRawUnsafe<any[]>(
            `SELECT * FROM saas_ptm_slots WHERE tenant_id = $1 AND student_id = $2`,
            safeTenantId,
            studentId,
          )
          .catch(() => [])
      : [];
    const existing = existingRows?.[0];
    if (!existing) {
      throw new DomainError('NOT_FOUND', 'No PTM booking found to cancel');
    }

    if (typeof this.prisma.$executeRawUnsafe === 'function') {
      await this.prisma.$executeRawUnsafe(
        `DELETE FROM saas_ptm_slots WHERE tenant_id = $1 AND student_id = $2`,
        safeTenantId,
        studentId,
      );
    }

    const custom =
      (student as any).extendedProfile && typeof (student as any).extendedProfile === 'object'
        ? (student as any).extendedProfile
        : {};
    const teacherInfo = await this.resolveClassTeacher(
      safeTenantId,
      student.sectionId,
      custom,
      existing.teacher_name,
    );
    if (teacherInfo.staffId) {
      const teacherUserIds = await resolveStaffUserIds(
        this.prisma,
        safeTenantId,
        teacherInfo.staffId,
        teacherInfo.staff,
      ).catch(() => []);
      if (teacherUserIds.length > 0) {
        await dispatchInAppNotifications(this.prisma, this.idGen, safeTenantId, {
          userIds: teacherUserIds,
          title: `PTM Slot Cancelled: ${student.fullName}`,
          body: `Parent of ${student.fullName} cancelled PTM slot ${existing.slot_label}.`,
          type: 'PTM',
          link: '/ptm',
        }).catch(() => {});
      }
    }

    return this.getChildPtm(safeTenantId, studentId);
  }
}
