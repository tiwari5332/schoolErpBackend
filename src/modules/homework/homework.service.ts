import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/db/prisma.service';
import { IdGenerator } from '../../common/id.generator';
import { DomainError } from '../../common/domain.error';
import { assertLinkedStudentAccess, assertTenantId } from '../../common/tenant-guard.util';

@Injectable()
export class HomeworkService {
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
      CREATE TABLE IF NOT EXISTS saas_homeworks (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        class_id TEXT NOT NULL,
        section_id TEXT,
        class_name TEXT NOT NULL,
        subject TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT DEFAULT '',
        due_date TEXT NOT NULL,
        attachment_name TEXT,
        attachment_url TEXT,
        teacher_id TEXT,
        teacher_name TEXT NOT NULL,
        total_students INT NOT NULL DEFAULT 34,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    await this.prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS saas_homework_submissions (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        homework_id TEXT NOT NULL,
        student_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'submitted',
        grade TEXT,
        attachment_name TEXT,
        note TEXT,
        submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (tenant_id, homework_id, student_id)
      )
    `);

    this.tablesEnsured = true;
  }

  async listTeacherHomeworks(tenantId: string) {
    await this.ensureTables();
    const rows = await this.prisma.$queryRawUnsafe<any[]>(
      `SELECT h.*,
              COALESCE((
                SELECT COUNT(*)::int FROM saas_homework_submissions s
                WHERE s.tenant_id = h.tenant_id AND s.homework_id = h.id
              ), 0) AS submitted_count
       FROM saas_homeworks h
       WHERE h.tenant_id = $1
       ORDER BY h.created_at DESC`,
      tenantId,
    );

    return {
      items: (rows || []).map((r) => ({
        id: r.id,
        classId: r.class_id,
        sectionId: r.section_id || null,
        className: r.class_name,
        subject: r.subject,
        title: r.title,
        description: r.description || '',
        dueDate: r.due_date,
        attachment: r.attachment_name || null,
        attachmentUrl: r.attachment_url || null,
        teacherName: r.teacher_name,
        submitted: Number(r.submitted_count || 0),
        total: Number(r.total_students ?? 0),
        createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
      })),
    };
  }

  async createHomework(
    tenantId: string,
    userId: string,
    body: {
      classId?: string;
      sectionId?: string;
      className?: string;
      subject: string;
      title: string;
      description?: string;
      dueDate: string;
      attachment?: string;
      attachmentUrl?: string;
    },
  ) {
    await this.ensureTables();
    if (!body.title?.trim() || !body.subject?.trim()) {
      throw new DomainError('VALIDATION_ERROR', 'Subject and title are required');
    }

    const staff = await this.prisma.saasStaff.findFirst({
      where: { tenantId, userId },
    });
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    const teacherName = staff?.fullName || user?.name || '';

    let classId = body.classId || '';
    const sectionId = body.sectionId || '';
    let className = body.className?.trim() || '';

    if (!classId) {
      const cls = await this.prisma.schoolClass.findFirst({
        where: { tenantId },
        orderBy: { name: 'asc' },
      });
      if (!cls) {
        throw new DomainError('VALIDATION_ERROR', 'No classes configured for this school yet');
      }
      classId = cls.id;
      if (!className) className = cls.name;
    } else if (!className) {
      const cls = await this.prisma.schoolClass.findFirst({ where: { id: classId, tenantId } });
      const sec = sectionId
        ? await this.prisma.classSection.findFirst({ where: { id: sectionId, tenantId } })
        : null;
      className = `${cls?.name || ''}${sec?.name ? ` - ${sec.name}` : ''}`.trim();
    }

    const stuCount = await this.prisma.saasStudent.count({
      where: {
        tenantId,
        status: 'ACTIVE',
        ...(classId ? { classId } : {}),
        ...(sectionId ? { sectionId } : {}),
      },
    });

    const id = await this.idGen.nextId('HWK', tenantId);
    await this.prisma.$executeRawUnsafe(
      `INSERT INTO saas_homeworks (
         id, tenant_id, class_id, section_id, class_name, subject, title, description,
         due_date, attachment_name, attachment_url, teacher_id, teacher_name, total_students
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      id,
      tenantId,
      classId,
      sectionId || null,
      className,
      body.subject.trim(),
      body.title.trim(),
      body.description?.trim() || '',
      body.dueDate?.trim() || '',
      body.attachment || null,
      body.attachmentUrl || null,
      staff?.id || userId,
      teacherName,
      stuCount,
    );

    const list = await this.listTeacherHomeworks(tenantId);
    return list.items.find((x) => x.id === id) || { id };
  }

  async deleteHomework(tenantId: string, homeworkId: string) {
    await this.ensureTables();
    await this.prisma.$executeRawUnsafe(
      `DELETE FROM saas_homework_submissions WHERE tenant_id = $1 AND homework_id = $2`,
      tenantId,
      homeworkId,
    );
    await this.prisma.$executeRawUnsafe(
      `DELETE FROM saas_homeworks WHERE tenant_id = $1 AND id = $2`,
      tenantId,
      homeworkId,
    );
  }

  async getChildHomeworks(tenantId: string, studentId: string, statusFilter?: string) {
    await this.ensureTables();
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const hwRows = await this.prisma.$queryRawUnsafe<any[]>(
      `SELECT h.*,
              s.status AS sub_status,
              s.grade AS sub_grade,
              s.attachment_name AS sub_attachment,
              s.submitted_at AS sub_submitted_at
       FROM saas_homeworks h
       LEFT JOIN saas_homework_submissions s
         ON s.tenant_id = h.tenant_id AND s.homework_id = h.id AND s.student_id = $2
       WHERE h.tenant_id = $1
         AND (h.class_id = $3 OR h.class_name ILIKE $4)
       ORDER BY h.created_at DESC`,
      tenantId,
      studentId,
      student.classId,
      `%${student.className}%`,
    );

    let items = (hwRows || []).map((r) => ({
      id: r.id,
      subject: r.subject,
      title: r.title,
      description: r.description || '',
      dueDate: r.due_date,
      teacher: r.teacher_name,
      status: r.sub_status || 'pending',
      grade: r.sub_grade || null,
      attachment: r.sub_attachment || r.attachment_name || null,
      submittedAt: r.sub_submitted_at ? String(r.sub_submitted_at) : null,
    }));

    if (statusFilter && statusFilter !== 'all') {
      items = items.filter((item) => item.status === statusFilter);
    }

    return { items };
  }

  async submitChildHomework(
    tenantId: string,
    studentId: string,
    homeworkId: string,
    body: { attachmentName?: string; note?: string },
  ) {
    await this.ensureTables();
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const firstName = student.fullName.split(' ')[0] || 'Student';
    const fileName = body.attachmentName?.trim() || `${firstName}_Completed_Work.pdf`;
    const subId = await this.idGen.nextId('HWS', tenantId);

    await this.prisma.$executeRawUnsafe(
      `INSERT INTO saas_homework_submissions (
         id, tenant_id, homework_id, student_id, status, attachment_name, note, submitted_at
       ) VALUES ($1, $2, $3, $4, 'submitted', $5, $6, NOW())
       ON CONFLICT (tenant_id, homework_id, student_id)
       DO UPDATE SET status = 'submitted', attachment_name = $5, note = $6, submitted_at = NOW()`,
      subId,
      tenantId,
      homeworkId,
      studentId,
      fileName,
      body.note || null,
    );

    return {
      homeworkId,
      studentId,
      status: 'submitted',
      attachment: fileName,
    };
  }
}
