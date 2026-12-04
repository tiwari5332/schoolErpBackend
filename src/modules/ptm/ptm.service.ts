import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/db/prisma.service';
import { IdGenerator } from '../../common/id.generator';
import { DomainError } from '../../common/domain.error';
import { assertLinkedStudentAccess, assertTenantId } from '../../common/tenant-guard.util';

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
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (tenant_id, student_id)
      )
    `);

    this.tablesEnsured = true;
  }

  private async resolveClassTeacherName(tenantId: string, sectionId: string, fallbackCustom?: any): Promise<string> {
    if (sectionId) {
      const section = await this.prisma.classSection.findFirst({
        where: { id: sectionId, tenantId },
      }).catch(() => null);
      if (section?.classTeacherId) {
        const teacher = await this.prisma.saasStaff.findFirst({
          where: { id: section.classTeacherId, tenantId },
        }).catch(() => null);
        if (teacher?.fullName) return teacher.fullName;
      }
    }
    return String(fallbackCustom?.classTeacher || '');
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
       DO UPDATE SET remark = $6, notified_at = COALESCE($7, saas_student_remarks.notified_at), updated_at = NOW()`,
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
      const users = await this.prisma.user.findMany({
        where: { tenantId: assertTenantId(tenantId), roleKey: 'PARENT' },
        select: { id: true, linkedStudentIds: true },
      }).catch(() => []);
      for (const u of users) {
        const linked = Array.isArray(u.linkedStudentIds) ? u.linkedStudentIds.map(String) : [];
        if (linked.includes(student.id)) {
          const notifId = await this.idGen.nextId('NTF', tenantId);
          await this.prisma.saasNotification.create({
            data: {
              id: notifId,
              tenantId,
              userId: u.id,
              title: `Teacher Remark for ${student.fullName}`,
              body: remark,
              type: 'REMARK',
              isRead: false,
            },
          }).catch(() => {});
        }
      }
    }

    return {
      studentId,
      studentName: student.fullName,
      remark,
      notified: body.notifyParent !== false,
    };
  }

  async getChildPtm(tenantId: string, studentId: string) {
    await this.ensureTables();
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const custom = (student as any).extendedProfile && typeof (student as any).extendedProfile === 'object'
      ? (student as any).extendedProfile
      : {};
    const classTeacher = await this.resolveClassTeacherName(tenantId, student.sectionId, custom);

    const rows = await this.prisma.$queryRawUnsafe<any[]>(
      `SELECT * FROM saas_ptm_slots WHERE tenant_id = $1 AND student_id = $2`,
      tenantId,
      studentId,
    ).catch(() => []);

    const slot = rows?.[0];
    return {
      bookedSlot: slot?.slot_label || '',
      teacherName: slot?.teacher_name || classTeacher,
      status: slot?.status || 'Not Booked',
      availableSlots: [
        '10:00 AM – 10:15 AM',
        '10:30 AM – 10:45 AM',
        '11:00 AM – 11:15 AM',
        '11:30 AM – 11:45 AM',
      ],
    };
  }

  async bookChildPtm(
    tenantId: string,
    studentId: string,
    body: { slotLabel: string; teacherName?: string },
  ) {
    await this.ensureTables();
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const custom = (student as any).extendedProfile && typeof (student as any).extendedProfile === 'object'
      ? (student as any).extendedProfile
      : {};
    const teacherName = body.teacherName?.trim() || await this.resolveClassTeacherName(tenantId, student.sectionId, custom);

    const id = await this.idGen.nextId('PTM', tenantId);
    await this.prisma.$executeRawUnsafe(
      `INSERT INTO saas_ptm_slots (id, tenant_id, student_id, teacher_name, slot_label, status, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'Booked', NOW())
       ON CONFLICT (tenant_id, student_id)
       DO UPDATE SET slot_label = $5, teacher_name = $4, status = 'Booked', updated_at = NOW()`,
      id,
      tenantId,
      studentId,
      teacherName,
      body.slotLabel,
    );

    return this.getChildPtm(tenantId, studentId);
  }
}
