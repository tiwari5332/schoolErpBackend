import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../../infra/db/prisma.service';
import { IdGenerator } from '../../common/id.generator';
import { Clock } from '../../common/clock';
import { DomainError } from '../../common/domain.error';
import { createPaginationMeta } from '../../common/pagination.util';
import { assertLinkedStudentAccess, assertTenantId } from '../../common/tenant-guard.util';
import {
  dispatchInAppNotifications,
  resolveParentUserIdsByStudent,
} from '../../common/notification.util';
import {
  ALLOWED_HOMEWORK_MIME_TYPES,
  decodeAndValidateHomeworkAttachment,
  extensionFromMime,
  HomeworkGradeSubmissionDto,
  HomeworkListQueryDto,
  HomeworkUpdateDto,
  HomeworkUpsertDto,
  normalizeMimeType,
  PortalHomeworkSubmitDto,
} from './dto/homework.dto';

const ADMIN_ROLE_KEYS = new Set([
  'PLATFORM_OWNER',
  'SUPER_ADMIN',
  'ADMIN',
  'SCHOOL_ADMIN',
  'PRINCIPAL',
]);

export interface HomeworkActor {
  userId?: string;
  roleKey?: string;
  permissions?: string[];
  isPlatformOwner?: boolean;
}

@Injectable()
export class HomeworkService {
  private tablesEnsured = false;
  private tablesPromise: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly idGen: IdGenerator,
    @Optional() private readonly clock?: Clock,
  ) {}

  private getTodayIso(): string {
    return this.clock ? this.clock.today() : new Date().toISOString().slice(0, 10);
  }

  private toIsoString(val: unknown): string {
    if (!val) return '';
    if (val instanceof Date) return val.toISOString();
    return String(val);
  }

  async assertStudentAccess(
    tenantId: string,
    actor: { userId?: string; roleKey?: string } | undefined,
    studentId: string,
  ) {
    const safeTenantId = assertTenantId(tenantId);
    return assertLinkedStudentAccess(this.prisma, safeTenantId, actor, studentId);
  }

  async assertHomeworkAttachmentAccess(
    tenantId: string,
    actor: HomeworkActor | undefined,
    homeworkId: string,
  ): Promise<void> {
    const safeTenantId = assertTenantId(tenantId);
    await this.ensureTables();

    const hwRows = await this.prisma.$queryRawUnsafe<any[]>(
      `SELECT id, class_id, section_id FROM saas_homeworks WHERE id = $1 AND tenant_id = $2`,
      homeworkId,
      safeTenantId,
    );
    const hw = hwRows?.[0];
    if (!hw) {
      throw new DomainError('NOT_FOUND', 'Homework not found');
    }

    if (!actor?.userId || !actor?.roleKey) {
      throw new DomainError('FORBIDDEN', 'You are not authorized to access this homework attachment');
    }

    const roleKey = String(actor.roleKey || '').toUpperCase();
    if (roleKey !== 'PARENT' && roleKey !== 'STUDENT') {
      return;
    }

    const user = await this.findUserInTenant(safeTenantId, actor.userId);
    if (!user) {
      throw new DomainError('FORBIDDEN', 'You are not authorized to access this homework attachment');
    }

    const linkedIds = Array.isArray(user.linkedStudentIds)
      ? user.linkedStudentIds.map((x: unknown) => String(x))
      : [];

    if (linkedIds.length > 0 && this.prisma.saasStudent?.findMany) {
      const matched = await this.prisma.saasStudent
        .findMany({
          where: {
            tenantId: safeTenantId,
            id: { in: linkedIds },
            status: 'ACTIVE',
            classId: hw.class_id,
            ...(hw.section_id ? { sectionId: hw.section_id } : {}),
          },
          select: { id: true },
        })
        .catch(() => []);
      if (matched.length > 0) {
        return;
      }
    }

    // Fallback when linkedStudentIds is not explicitly populated
    if (linkedIds.length === 0 && this.prisma.saasStudent?.findMany) {
      const classStudents = await this.prisma.saasStudent
        .findMany({
          where: {
            tenantId: safeTenantId,
            status: 'ACTIVE',
            classId: hw.class_id,
            ...(hw.section_id ? { sectionId: hw.section_id } : {}),
          },
          select: { id: true, email: true, guardians: true },
        })
        .catch(() => []);
      const uEmail = String(user.email || '').trim().toLowerCase();
      const uPhone = String(user.phone || '').replace(/\D/g, '').slice(-10);

      for (const stu of classStudents as any[]) {
        if (roleKey === 'STUDENT') {
          const sEmail = String(stu?.email || '').trim().toLowerCase();
          if (uEmail && sEmail && sEmail === uEmail) return;
        }
        const guardians = Array.isArray(stu?.guardians) ? stu.guardians : [];
        const gMatch = guardians.some((g: any) => {
          const ge = String(g?.email || '').trim().toLowerCase();
          const gp = String(g?.phone || '').replace(/\D/g, '').slice(-10);
          return (uEmail && ge && ge === uEmail) || (uPhone && gp && gp === uPhone);
        });
        if (gMatch) return;
      }
    }

    throw new DomainError(
      'FORBIDDEN',
      'You are not authorized to access attachments for this class or section',
    );
  }

  async ensureTables(): Promise<void> {
    if (this.tablesEnsured) return;
    if (typeof this.prisma.$executeRawUnsafe !== 'function') return;
    if (this.tablesPromise) return this.tablesPromise;

    this.tablesPromise = (async () => {
      try {
        if (typeof this.prisma.$queryRawUnsafe === 'function') {
          const check = await this.prisma.$queryRawUnsafe<Array<{ ready?: boolean }>>(
            `SELECT (
              to_regclass('public.saas_homeworks') IS NOT NULL AND
              to_regclass('public.saas_homework_submissions') IS NOT NULL AND
              to_regclass('public.saas_homework_files') IS NOT NULL AND
              EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = current_schema()
                  AND table_name = 'saas_homework_submissions'
                  AND column_name = 'graded_at'
              )
            ) AS ready`,
          ).catch(() => []);
          if (Array.isArray(check) && check[0]?.ready === true) {
            this.tablesEnsured = true;
            return;
          }
        }

        await Promise.all([
          this.prisma.$executeRawUnsafe(`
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
              submission_type TEXT NOT NULL DEFAULT 'FILE_OR_NOTE',
              max_marks INT,
              allow_late BOOLEAN NOT NULL DEFAULT true,
              attachment_name TEXT,
              attachment_url TEXT,
              attachment_mime_type TEXT,
              attachment_size_bytes INT DEFAULT 0,
              teacher_id TEXT,
              teacher_name TEXT NOT NULL,
              total_students INT NOT NULL DEFAULT 0,
              created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
          `),
          this.prisma.$executeRawUnsafe(`
            CREATE TABLE IF NOT EXISTS saas_homework_submissions (
              id TEXT PRIMARY KEY,
              tenant_id TEXT NOT NULL,
              homework_id TEXT NOT NULL,
              student_id TEXT NOT NULL,
              status TEXT NOT NULL DEFAULT 'submitted',
              grade TEXT,
              score NUMERIC,
              teacher_feedback TEXT,
              attachment_name TEXT,
              attachment_mime_type TEXT,
              attachment_size_bytes INT DEFAULT 0,
              note TEXT,
              graded_by TEXT,
              graded_at TIMESTAMPTZ,
              submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              UNIQUE (tenant_id, homework_id, student_id)
            )
          `),
          this.prisma.$executeRawUnsafe(`
            CREATE TABLE IF NOT EXISTS saas_homework_files (
              id TEXT PRIMARY KEY,
              tenant_id TEXT NOT NULL,
              homework_id TEXT NOT NULL,
              student_id TEXT,
              name TEXT NOT NULL,
              mime_type TEXT NOT NULL,
              size_bytes INT NOT NULL DEFAULT 0,
              content_base64 TEXT NOT NULL,
              uploaded_by TEXT,
              created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
          `),
        ]);

        await Promise.all([
          this.prisma.$executeRawUnsafe(`
            ALTER TABLE saas_homeworks
              ADD COLUMN IF NOT EXISTS submission_type TEXT NOT NULL DEFAULT 'FILE_OR_NOTE',
              ADD COLUMN IF NOT EXISTS max_marks INT,
              ADD COLUMN IF NOT EXISTS allow_late BOOLEAN NOT NULL DEFAULT true,
              ADD COLUMN IF NOT EXISTS attachment_mime_type TEXT,
              ADD COLUMN IF NOT EXISTS attachment_size_bytes INT DEFAULT 0,
              ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          `),
          this.prisma.$executeRawUnsafe(`
            ALTER TABLE saas_homework_submissions
              ADD COLUMN IF NOT EXISTS score NUMERIC,
              ADD COLUMN IF NOT EXISTS teacher_feedback TEXT,
              ADD COLUMN IF NOT EXISTS attachment_mime_type TEXT,
              ADD COLUMN IF NOT EXISTS attachment_size_bytes INT DEFAULT 0,
              ADD COLUMN IF NOT EXISTS graded_by TEXT,
              ADD COLUMN IF NOT EXISTS graded_at TIMESTAMPTZ
          `),
          this.prisma.$executeRawUnsafe(
            `CREATE INDEX IF NOT EXISTS idx_saas_hw_files_scope ON saas_homework_files (tenant_id, homework_id, student_id)`,
          ),
          this.prisma.$executeRawUnsafe(
            `CREATE INDEX IF NOT EXISTS idx_saas_homeworks_tenant_class ON saas_homeworks (tenant_id, class_id, section_id)`,
          ),
          this.prisma.$executeRawUnsafe(
            `CREATE INDEX IF NOT EXISTS idx_saas_hw_sub_tenant_hw ON saas_homework_submissions (tenant_id, homework_id)`,
          ),
        ]);

        this.tablesEnsured = true;
      } finally {
        this.tablesPromise = null;
      }
    })();

    return this.tablesPromise;
  }

  private async findUserInTenant(tenantId: string, userId: string): Promise<any | null> {
    if (!this.prisma.user) return null;
    if (typeof this.prisma.user.findFirst === 'function') {
      const found = await this.prisma.user.findFirst({ where: { id: userId, tenantId } }).catch(() => null);
      if (found) return found;
    }
    if (typeof this.prisma.user.findUnique === 'function') {
      const found = await this.prisma.user.findUnique({ where: { id: userId } }).catch(() => null);
      if (found && (!found.tenantId || found.tenantId === tenantId)) return found;
    }
    return null;
  }

  private async resolveStaffForActor(tenantId: string, userId: string): Promise<any | null> {
    if (!this.prisma.saasStaff?.findFirst) return null;
    let staff = await this.prisma.saasStaff.findFirst({ where: { tenantId, userId } }).catch(() => null);
    if (!staff) {
      const user = await this.findUserInTenant(tenantId, userId);
      if (user?.linkedStaffId) {
        staff = await this.prisma.saasStaff
          .findFirst({ where: { id: user.linkedStaffId, tenantId } })
          .catch(() => null);
      }
      if (!staff && user?.email) {
        staff = await this.prisma.saasStaff
          .findFirst({ where: { tenantId, email: user.email } })
          .catch(() => null);
      }
      if (!staff && user?.phone) {
        staff = await this.prisma.saasStaff
          .findFirst({ where: { tenantId, phone: user.phone } })
          .catch(() => null);
      }
    }
    return staff;
  }

  private async resolveAssignedClassSectionScope(
    tenantId: string,
    userId: string,
  ): Promise<{
    staffId: string | null;
    classIds: Set<string>;
    sectionIds: Set<string>;
    wholeClassIds: Set<string>;
  }> {
    const staff = await this.resolveStaffForActor(tenantId, userId);
    const classIds = new Set<string>();
    const sectionIds = new Set<string>();
    const wholeClassIds = new Set<string>();

    if (!staff) {
      return { staffId: null, classIds, sectionIds, wholeClassIds };
    }

    const assignments = Array.isArray(staff.assignments) ? (staff.assignments as any[]) : [];
    for (const a of assignments) {
      if (a?.classId) {
        const cId = String(a.classId);
        classIds.add(cId);
        if (a?.sectionId) {
          sectionIds.add(String(a.sectionId));
        } else {
          wholeClassIds.add(cId);
        }
      } else if (a?.sectionId) {
        sectionIds.add(String(a.sectionId));
      }
    }

    const [ctSections, ttEntries] = await Promise.all([
      this.prisma.classSection?.findMany
        ? this.prisma.classSection
            .findMany({
              where: { tenantId, classTeacherId: staff.id },
              select: { id: true, classId: true },
            })
            .catch(() => [])
        : Promise.resolve([]),
      this.prisma.saasTimetableEntry?.findMany
        ? this.prisma.saasTimetableEntry
            .findMany({
              where: { tenantId, teacherId: staff.id },
              select: { classId: true, sectionId: true },
            })
            .catch(() => [])
        : Promise.resolve([]),
    ]);

    for (const sec of ctSections as any[]) {
      if (sec?.classId) classIds.add(String(sec.classId));
      if (sec?.id) sectionIds.add(String(sec.id));
    }
    for (const tt of ttEntries as any[]) {
      if (tt?.classId) classIds.add(String(tt.classId));
      if (tt?.sectionId) sectionIds.add(String(tt.sectionId));
    }

    if (typeof this.prisma.$queryRawUnsafe === 'function') {
      try {
        const ssmRows = await this.prisma.$queryRawUnsafe<any[]>(
          `SELECT s.id as "sectionId", s.class_id as "classId"
           FROM saas_section_subject_mappings m
           JOIN class_sections s ON s.id = m.section_id AND s.tenant_id = m.tenant_id
           WHERE m.tenant_id = $1 AND m.teacher_id = $2`,
          tenantId,
          staff.id,
        );
        for (const r of ssmRows || []) {
          if (r?.classId) classIds.add(String(r.classId));
          if (r?.sectionId) sectionIds.add(String(r.sectionId));
        }
      } catch {
        // ignore if mapping table is absent in isolated unit tests
      }
    }

    return { staffId: staff.id, classIds, sectionIds, wholeClassIds };
  }

  private formatHomeworkRow(r: any) {
    return {
      id: r.id,
      classId: r.class_id,
      sectionId: r.section_id || null,
      className: r.class_name,
      subject: r.subject,
      title: r.title,
      description: r.description || '',
      dueDate: r.due_date,
      submissionType: r.submission_type || 'FILE_OR_NOTE',
      maxMarks: r.max_marks !== null && r.max_marks !== undefined ? Number(r.max_marks) : null,
      allowLate: r.allow_late !== false,
      attachment: r.attachment_name || null,
      attachmentUrl: r.attachment_url || null,
      attachmentMimeType: r.attachment_mime_type || null,
      attachmentSizeBytes: Number(r.attachment_size_bytes || 0),
      hasAttachment: Boolean(r.file_id),
      teacherId: r.teacher_id || null,
      teacherName: r.teacher_name,
      submitted: Number(r.submitted_count || 0),
      gradedCount: Number(r.graded_count || 0),
      total: Number(r.total_students ?? 0),
      createdAt: this.toIsoString(r.created_at),
      updatedAt: this.toIsoString(r.updated_at || r.created_at),
    };
  }

  private async getHomeworkItemById(tenantId: string, homeworkId: string) {
    const rows = await this.prisma.$queryRawUnsafe<any[]>(
      `SELECT h.*,
              COALESCE(sub_stats.submitted_count, 0)::int AS submitted_count,
              COALESCE(sub_stats.graded_count, 0)::int AS graded_count,
              f.id AS file_id
       FROM saas_homeworks h
       LEFT JOIN (
         SELECT homework_id,
                COUNT(*)::int AS submitted_count,
                SUM(CASE WHEN UPPER(status) = 'GRADED' THEN 1 ELSE 0 END)::int AS graded_count
         FROM saas_homework_submissions
         WHERE tenant_id = $1 AND homework_id = $2
         GROUP BY homework_id
       ) sub_stats ON sub_stats.homework_id = h.id
       LEFT JOIN saas_homework_files f
         ON f.tenant_id = h.tenant_id AND f.homework_id = h.id AND f.student_id IS NULL
       WHERE h.tenant_id = $1 AND h.id = $2`,
      tenantId,
      homeworkId,
    );
    return rows?.[0] ? this.formatHomeworkRow(rows[0]) : null;
  }

  private async notifyParentsForStudents(
    tenantId: string,
    students: Array<{ id: string; fullName?: string; guardians?: any }>,
    title: string,
    body: string,
  ): Promise<void> {
    if (!students.length || !this.prisma.user?.findMany || !this.prisma.saasNotification) {
      return;
    }

    const parentMap = await resolveParentUserIdsByStudent(this.prisma, tenantId, students);
    const targetParentIds: string[] = [];
    for (const ids of parentMap.values()) {
      for (const uid of ids) targetParentIds.push(uid);
    }

    if (targetParentIds.length === 0) return;

    await dispatchInAppNotifications(this.prisma, this.idGen, tenantId, {
      userIds: targetParentIds,
      title,
      body,
      type: 'HOMEWORK',
      link: '/homework',
    });
  }

  private async assertCanModifyHomework(
    tenantId: string,
    existing: { teacher_id?: string | null },
    actor?: HomeworkActor,
  ): Promise<void> {
    if (!actor) return;
    const roleKey = String(actor.roleKey || '').toUpperCase();
    if (ADMIN_ROLE_KEYS.has(roleKey)) {
      return;
    }
    if (!actor.userId) {
      throw new DomainError('FORBIDDEN', 'Only the creator or school administrators can modify this homework');
    }
    const staff = await this.resolveStaffForActor(tenantId, actor.userId);
    const isCreator =
      existing.teacher_id === actor.userId || (staff && existing.teacher_id === staff.id);
    if (!isCreator) {
      throw new DomainError(
        'FORBIDDEN',
        'Only the creator or school administrators can modify this homework',
      );
    }
  }

  async listTeacherHomeworks(
    tenantId: string,
    query: HomeworkListQueryDto = { page: 1, pageSize: 100 },
    actor?: HomeworkActor,
  ) {
    const safeTenantId = assertTenantId(tenantId);
    await this.ensureTables();

    const conditions: string[] = ['h.tenant_id = $1'];
    const params: any[] = [safeTenantId];

    if (query.classId) {
      params.push(query.classId);
      conditions.push(`h.class_id = $${params.length}`);
    }
    if (query.sectionId) {
      params.push(query.sectionId);
      conditions.push(`h.section_id = $${params.length}`);
    }
    if (query.subject) {
      params.push(query.subject);
      conditions.push(`LOWER(h.subject) = LOWER($${params.length})`);
    }

    const roleKey = String(actor?.roleKey || '').toUpperCase();
    const isAdmin = ADMIN_ROLE_KEYS.has(roleKey);
    const effectiveAssignedOnly =
      !isAdmin && Boolean(actor?.userId)
        ? query.assignedOnly !== undefined
          ? query.assignedOnly
          : roleKey === 'TEACHER'
        : false;

    if (effectiveAssignedOnly && actor?.userId) {
      const scope = await this.resolveAssignedClassSectionScope(safeTenantId, actor.userId);
      const creatorIds = Array.from(
        new Set([actor.userId, ...(scope.staffId ? [scope.staffId] : [])]),
      );
      params.push(creatorIds);
      const creatorParam = `$${params.length}`;

      const classIdList = Array.from(scope.classIds);
      if (classIdList.length === 0) {
        conditions.push(`h.teacher_id = ANY(${creatorParam}::text[])`);
      } else {
        const sectionIdList = Array.from(scope.sectionIds);
        const wholeClassList = Array.from(scope.wholeClassIds);
        params.push(classIdList);
        const clsParam = `$${params.length}`;
        params.push(sectionIdList);
        const secParam = `$${params.length}`;
        params.push(wholeClassList);
        const wholeParam = `$${params.length}`;
        conditions.push(
          `(h.teacher_id = ANY(${creatorParam}::text[]) OR (h.class_id = ANY(${clsParam}::text[]) AND (h.section_id IS NULL OR h.section_id = ANY(${secParam}::text[]) OR h.class_id = ANY(${wholeParam}::text[]))))`,
        );
      }
    }

    const subCountExpr = 'COALESCE(sub_stats.submitted_count, 0)';
    const today = this.getTodayIso();
    if (query.status === 'COMPLETED') {
      conditions.push(`(h.total_students > 0 AND ${subCountExpr} >= h.total_students)`);
    } else if (query.status === 'OVERDUE') {
      params.push(today);
      conditions.push(
        `(h.due_date <> '' AND h.due_date < $${params.length} AND NOT (h.total_students > 0 AND ${subCountExpr} >= h.total_students))`,
      );
    } else if (query.status === 'ACTIVE') {
      params.push(today);
      conditions.push(
        `((h.due_date = '' OR h.due_date >= $${params.length}) AND NOT (h.total_students > 0 AND ${subCountExpr} >= h.total_students))`,
      );
    }

    const whereClause = conditions.join(' AND ');
    const page = Math.max(1, Number(query.page || 1));
    const pageSize = Math.min(200, Math.max(1, Number(query.pageSize || 100)));
    const offset = (page - 1) * pageSize;

    const fromClause = `
      FROM saas_homeworks h
      LEFT JOIN (
        SELECT homework_id,
               COUNT(*)::int AS submitted_count,
               SUM(CASE WHEN UPPER(status) = 'GRADED' THEN 1 ELSE 0 END)::int AS graded_count
        FROM saas_homework_submissions
        WHERE tenant_id = $1
        GROUP BY homework_id
      ) sub_stats ON sub_stats.homework_id = h.id
      LEFT JOIN saas_homework_files f
        ON f.tenant_id = h.tenant_id AND f.homework_id = h.id AND f.student_id IS NULL
      WHERE ${whereClause}
    `;

    const limitIdx = params.length + 1;
    const offsetIdx = params.length + 2;

    const [countRows, rows] = await Promise.all([
      this.prisma.$queryRawUnsafe<any[]>(`SELECT COUNT(*)::int AS total ${fromClause}`, ...params),
      this.prisma.$queryRawUnsafe<any[]>(
        `SELECT h.*,
                COALESCE(sub_stats.submitted_count, 0)::int AS submitted_count,
                COALESCE(sub_stats.graded_count, 0)::int AS graded_count,
                f.id AS file_id
         ${fromClause}
         ORDER BY h.created_at DESC
         LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        ...params,
        pageSize,
        offset,
      ),
    ]);

    const items = (rows || []).map((r) => this.formatHomeworkRow(r));
    const total = Number(countRows?.[0]?.total ?? items.length);

    return {
      items,
      meta: createPaginationMeta(total, page, pageSize),
    };
  }

  async createHomework(tenantId: string, userId: string, dto: HomeworkUpsertDto) {
    const safeTenantId = assertTenantId(tenantId);
    await this.ensureTables();

    const schoolClass = await this.prisma.schoolClass.findFirst({
      where: { id: dto.classId, tenantId: safeTenantId },
    });
    if (!schoolClass) {
      throw new DomainError('NOT_FOUND', 'Class not found in this school');
    }

    let section: any = null;
    if (dto.sectionId) {
      section = await this.prisma.classSection.findFirst({
        where: { id: dto.sectionId, tenantId: safeTenantId },
      });
      if (!section) {
        throw new DomainError('NOT_FOUND', 'Section not found in this school');
      }
      if (section.classId !== schoolClass.id) {
        throw new DomainError(
          'VALIDATION_ERROR',
          'Section does not belong to the specified class',
          [{ field: 'sectionId', message: 'Section does not belong to the specified class' }],
        );
      }
    }

    const [staff, user, activeStudents] = await Promise.all([
      this.resolveStaffForActor(safeTenantId, userId),
      this.findUserInTenant(safeTenantId, userId),
      this.prisma.saasStudent.findMany({
        where: {
          tenantId: safeTenantId,
          status: 'ACTIVE',
          classId: schoolClass.id,
          ...(section ? { sectionId: section.id } : {}),
        },
        select: { id: true, fullName: true, guardians: true },
      }),
    ]);

    const teacherName = staff?.fullName || user?.name || '';
    const teacherId = staff?.id || userId;
    const className =
      dto.className?.trim() ||
      `${schoolClass.name}${section?.name ? ` - ${section.name}` : ''}`.trim();

    const id = await this.idGen.nextId('HWK', safeTenantId);

    let attachmentName = dto.attachmentName?.trim() || dto.attachment?.trim() || null;
    let attachmentMimeType: string | null = dto.attachmentMimeType
      ? normalizeMimeType(dto.attachmentMimeType)
      : null;
    let attachmentSizeBytes = Number(dto.attachmentSizeBytes || 0);

    let decodedFile: ReturnType<typeof decodeAndValidateHomeworkAttachment> | null = null;
    if (dto.attachmentData) {
      decodedFile = decodeAndValidateHomeworkAttachment({
        attachmentData: dto.attachmentData,
        attachmentMimeType: dto.attachmentMimeType,
        attachmentSizeBytes: dto.attachmentSizeBytes,
        attachmentName,
      });
      attachmentMimeType = decodedFile.mimeType;
      attachmentSizeBytes = decodedFile.sizeBytes;
      if (!attachmentName) {
        attachmentName = `homework_attachment.${extensionFromMime(decodedFile.mimeType)}`;
      }
    }

    await this.prisma.$executeRawUnsafe(
      `INSERT INTO saas_homeworks (
         id, tenant_id, class_id, section_id, class_name, subject, title, description,
         due_date, submission_type, max_marks, allow_late,
         attachment_name, attachment_url, attachment_mime_type, attachment_size_bytes,
         teacher_id, teacher_name, total_students, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,NOW())`,
      id,
      safeTenantId,
      schoolClass.id,
      section ? section.id : null,
      className,
      dto.subject.trim(),
      dto.title.trim(),
      dto.description?.trim() || '',
      dto.dueDate.trim(),
      dto.submissionType || 'FILE_OR_NOTE',
      dto.maxMarks ?? null,
      dto.allowLate !== false,
      attachmentName,
      dto.attachmentUrl ?? null,
      attachmentMimeType,
      attachmentSizeBytes,
      teacherId,
      teacherName,
      activeStudents.length,
    );

    if (decodedFile && attachmentName) {
      const fileId = await this.idGen.nextId('HWF', safeTenantId);
      await this.prisma.$executeRawUnsafe(
        `INSERT INTO saas_homework_files (
           id, tenant_id, homework_id, student_id, name, mime_type, size_bytes, content_base64, uploaded_by
         ) VALUES ($1, $2, $3, NULL, $4, $5, $6, $7, $8)`,
        fileId,
        safeTenantId,
        id,
        attachmentName,
        decodedFile.mimeType,
        decodedFile.sizeBytes,
        decodedFile.base64,
        userId,
      );
    }

    if (dto.notifyParents !== false && activeStudents.length > 0) {
      await this.notifyParentsForStudents(
        safeTenantId,
        activeStudents as any[],
        `New ${dto.subject.trim()} Homework: ${dto.title.trim()}`,
        `Assigned to ${className} • Due ${dto.dueDate}${teacherName ? ` by ${teacherName}` : ''}`,
      );
    }

    return (await this.getHomeworkItemById(safeTenantId, id)) || { id };
  }

  async updateHomework(
    tenantId: string,
    homeworkId: string,
    dto: HomeworkUpdateDto,
    actor?: HomeworkActor,
  ) {
    const safeTenantId = assertTenantId(tenantId);
    await this.ensureTables();

    const existingRows = await this.prisma.$queryRawUnsafe<any[]>(
      `SELECT * FROM saas_homeworks WHERE id = $1 AND tenant_id = $2`,
      homeworkId,
      safeTenantId,
    );
    const existing = existingRows?.[0];
    if (!existing) {
      throw new DomainError('NOT_FOUND', 'Homework not found');
    }

    await this.assertCanModifyHomework(safeTenantId, existing, actor);

    const targetClassId = dto.classId ?? existing.class_id;
    const classChanged = Boolean(dto.classId && dto.classId !== existing.class_id);
    const targetSectionId =
      dto.sectionId !== undefined
        ? dto.sectionId
        : classChanged
          ? null
          : existing.section_id || null;

    let className = existing.class_name;
    let totalStudents = Number(existing.total_students ?? 0);

    if (
      dto.classId !== undefined ||
      dto.sectionId !== undefined ||
      dto.className !== undefined
    ) {
      const schoolClass = await this.prisma.schoolClass.findFirst({
        where: { id: targetClassId, tenantId: safeTenantId },
      });
      if (!schoolClass) {
        throw new DomainError('NOT_FOUND', 'Class not found in this school');
      }

      let section: any = null;
      if (targetSectionId) {
        section = await this.prisma.classSection.findFirst({
          where: { id: targetSectionId, tenantId: safeTenantId },
        });
        if (!section) {
          throw new DomainError('NOT_FOUND', 'Section not found in this school');
        }
        if (section.classId !== schoolClass.id) {
          throw new DomainError(
            'VALIDATION_ERROR',
            'Section does not belong to the specified class',
            [{ field: 'sectionId', message: 'Section does not belong to the specified class' }],
          );
        }
      }

      if (dto.className !== undefined && dto.className.trim()) {
        className = dto.className.trim();
      } else if (dto.classId !== undefined || dto.sectionId !== undefined) {
        className = `${schoolClass.name}${section?.name ? ` - ${section.name}` : ''}`.trim();
      }

      totalStudents = await this.prisma.saasStudent.count({
        where: {
          tenantId: safeTenantId,
          status: 'ACTIVE',
          classId: schoolClass.id,
          ...(section ? { sectionId: section.id } : {}),
        },
      });
    }

    let attachmentName: string | null = existing.attachment_name ?? null;
    let attachmentMimeType: string | null = existing.attachment_mime_type ?? null;
    let attachmentSizeBytes: number = Number(existing.attachment_size_bytes || 0);

    if (dto.removeAttachment === true) {
      await this.prisma.$executeRawUnsafe(
        `DELETE FROM saas_homework_files WHERE tenant_id = $1 AND homework_id = $2 AND student_id IS NULL`,
        safeTenantId,
        homeworkId,
      );
      attachmentName = null;
      attachmentMimeType = null;
      attachmentSizeBytes = 0;
    }

    if (dto.attachmentData) {
      const requestedName =
        dto.attachmentName?.trim() ||
        dto.attachment?.trim() ||
        (dto.removeAttachment ? null : existing.attachment_name) ||
        null;
      const decodedFile = decodeAndValidateHomeworkAttachment({
        attachmentData: dto.attachmentData,
        attachmentMimeType: dto.attachmentMimeType,
        attachmentSizeBytes: dto.attachmentSizeBytes,
        attachmentName: requestedName,
      });
      const finalFileName =
        requestedName || `homework_attachment.${extensionFromMime(decodedFile.mimeType)}`;

      await this.prisma.$executeRawUnsafe(
        `DELETE FROM saas_homework_files WHERE tenant_id = $1 AND homework_id = $2 AND student_id IS NULL`,
        safeTenantId,
        homeworkId,
      );
      const fileId = await this.idGen.nextId('HWF', safeTenantId);
      await this.prisma.$executeRawUnsafe(
        `INSERT INTO saas_homework_files (
           id, tenant_id, homework_id, student_id, name, mime_type, size_bytes, content_base64, uploaded_by
         ) VALUES ($1, $2, $3, NULL, $4, $5, $6, $7, $8)`,
        fileId,
        safeTenantId,
        homeworkId,
        finalFileName,
        decodedFile.mimeType,
        decodedFile.sizeBytes,
        decodedFile.base64,
        actor?.userId || existing.teacher_id || null,
      );

      attachmentName = finalFileName;
      attachmentMimeType = decodedFile.mimeType;
      attachmentSizeBytes = decodedFile.sizeBytes;
    } else if (dto.removeAttachment !== true) {
      if (dto.attachmentName !== undefined) {
        attachmentName = dto.attachmentName ? dto.attachmentName.trim() : null;
      } else if (dto.attachment !== undefined) {
        attachmentName = dto.attachment ? dto.attachment.trim() : null;
      }
    }

    const attachmentUrl =
      dto.attachmentUrl !== undefined ? dto.attachmentUrl : (existing.attachment_url ?? null);

    await this.prisma.$executeRawUnsafe(
      `UPDATE saas_homeworks
       SET class_id = $3,
           section_id = $4,
           class_name = $5,
           subject = $6,
           title = $7,
           description = $8,
           due_date = $9,
           submission_type = $10,
           max_marks = $11,
           allow_late = $12,
           attachment_name = $13,
           attachment_url = $14,
           attachment_mime_type = $15,
           attachment_size_bytes = $16,
           total_students = $17,
           updated_at = NOW()
       WHERE id = $1 AND tenant_id = $2`,
      homeworkId,
      safeTenantId,
      targetClassId,
      targetSectionId,
      className,
      dto.subject !== undefined ? dto.subject.trim() : existing.subject,
      dto.title !== undefined ? dto.title.trim() : existing.title,
      dto.description !== undefined ? dto.description.trim() : (existing.description || ''),
      dto.dueDate !== undefined ? dto.dueDate.trim() : existing.due_date,
      dto.submissionType ?? existing.submission_type ?? 'FILE_OR_NOTE',
      dto.maxMarks !== undefined ? dto.maxMarks : (existing.max_marks ?? null),
      dto.allowLate !== undefined ? dto.allowLate : existing.allow_late !== false,
      attachmentName,
      attachmentUrl,
      attachmentMimeType,
      attachmentSizeBytes,
      totalStudents,
    );

    return (await this.getHomeworkItemById(safeTenantId, homeworkId)) || { id: homeworkId };
  }

  async deleteHomework(
    tenantId: string,
    homeworkId: string,
    actor?: HomeworkActor,
  ): Promise<void> {
    const safeTenantId = assertTenantId(tenantId);
    await this.ensureTables();

    const existingRows = await this.prisma.$queryRawUnsafe<any[]>(
      `SELECT id, teacher_id FROM saas_homeworks WHERE id = $1 AND tenant_id = $2`,
      homeworkId,
      safeTenantId,
    );
    const existing = existingRows?.[0];
    if (!existing) {
      throw new DomainError('NOT_FOUND', 'Homework not found');
    }

    await this.assertCanModifyHomework(safeTenantId, existing, actor);

    await this.prisma.$executeRawUnsafe(
      `DELETE FROM saas_homework_files WHERE tenant_id = $1 AND homework_id = $2`,
      safeTenantId,
      homeworkId,
    );
    await this.prisma.$executeRawUnsafe(
      `DELETE FROM saas_homework_submissions WHERE tenant_id = $1 AND homework_id = $2`,
      safeTenantId,
      homeworkId,
    );
    await this.prisma.$executeRawUnsafe(
      `DELETE FROM saas_homeworks WHERE tenant_id = $1 AND id = $2`,
      safeTenantId,
      homeworkId,
    );
  }

  async getHomeworkAttachment(tenantId: string, homeworkId: string) {
    const safeTenantId = assertTenantId(tenantId);
    await this.ensureTables();

    const rows = await this.prisma.$queryRawUnsafe<any[]>(
      `SELECT name, mime_type, content_base64
       FROM saas_homework_files
       WHERE tenant_id = $1 AND homework_id = $2 AND student_id IS NULL
       ORDER BY created_at DESC
       LIMIT 1`,
      safeTenantId,
      homeworkId,
    );
    const file = rows?.[0];
    if (!file) {
      throw new DomainError('NOT_FOUND', 'Homework attachment not found');
    }

    const mime = normalizeMimeType(file.mime_type);
    return {
      fileName: String(file.name || 'attachment'),
      mimeType: ALLOWED_HOMEWORK_MIME_TYPES.has(mime) ? mime : 'application/octet-stream',
      buffer: Buffer.from(String(file.content_base64 || ''), 'base64'),
    };
  }

  async getHomeworkSubmissions(
    tenantId: string,
    homeworkId: string,
    statusFilter?: string,
  ) {
    const safeTenantId = assertTenantId(tenantId);
    await this.ensureTables();

    const homework = await this.getHomeworkItemById(safeTenantId, homeworkId);
    if (!homework) {
      throw new DomainError('NOT_FOUND', 'Homework not found');
    }

    const [students, subRows, fileRows] = await Promise.all([
      this.prisma.saasStudent.findMany({
        where: {
          tenantId: safeTenantId,
          status: 'ACTIVE',
          classId: homework.classId,
          ...(homework.sectionId ? { sectionId: homework.sectionId } : {}),
        },
        orderBy: [{ rollNo: 'asc' }, { fullName: 'asc' }],
      }),
      this.prisma.$queryRawUnsafe<any[]>(
        `SELECT * FROM saas_homework_submissions WHERE tenant_id = $1 AND homework_id = $2`,
        safeTenantId,
        homeworkId,
      ),
      this.prisma.$queryRawUnsafe<any[]>(
        `SELECT student_id, name, mime_type, size_bytes
         FROM saas_homework_files
         WHERE tenant_id = $1 AND homework_id = $2 AND student_id IS NOT NULL`,
        safeTenantId,
        homeworkId,
      ),
    ]);

    const subMap = new Map<string, any>();
    for (const s of subRows || []) {
      subMap.set(String(s.student_id), s);
    }

    const fileMap = new Map<string, any>();
    for (const f of fileRows || []) {
      fileMap.set(String(f.student_id), f);
    }

    const allItems = (students as any[]).map((stu) => {
      const sub = subMap.get(stu.id);
      const file = fileMap.get(stu.id);
      const normalizedStatus = sub
        ? String(sub.status || 'SUBMITTED').toUpperCase()
        : 'PENDING';

      return {
        studentId: stu.id,
        admissionNo: stu.admissionNo || '',
        rollNo: stu.rollNo || '',
        studentName: stu.fullName,
        status: normalizedStatus,
        submittedAt: sub?.submitted_at ? this.toIsoString(sub.submitted_at) : null,
        note: sub?.note || null,
        attachmentName: file?.name || sub?.attachment_name || null,
        attachmentMimeType: file?.mime_type || sub?.attachment_mime_type || null,
        attachmentSizeBytes: file
          ? Number(file.size_bytes || 0)
          : Number(sub?.attachment_size_bytes || 0),
        hasAttachment: Boolean(file),
        grade: sub?.grade || null,
        score: sub?.score !== null && sub?.score !== undefined ? Number(sub.score) : null,
        teacherFeedback: sub?.teacher_feedback || null,
        gradedAt: sub?.graded_at ? this.toIsoString(sub.graded_at) : null,
      };
    });

    const summary = {
      total: allItems.length,
      submitted: allItems.filter((i) => i.status !== 'PENDING').length,
      graded: allItems.filter((i) => i.status === 'GRADED').length,
      returned: allItems.filter((i) => i.status === 'RETURNED').length,
      pending: allItems.filter((i) => i.status === 'PENDING').length,
    };

    const normalizedFilter = statusFilter ? statusFilter.trim().toUpperCase() : 'ALL';
    const items =
      normalizedFilter && normalizedFilter !== 'ALL'
        ? allItems.filter((i) => i.status === normalizedFilter)
        : allItems;

    return {
      homework,
      summary,
      items,
    };
  }

  async gradeSubmission(
    tenantId: string,
    homeworkId: string,
    studentId: string,
    graderUserId: string,
    dto: HomeworkGradeSubmissionDto,
  ) {
    const safeTenantId = assertTenantId(tenantId);
    await this.ensureTables();

    const [hwRows, student] = await Promise.all([
      this.prisma.$queryRawUnsafe<any[]>(
        `SELECT * FROM saas_homeworks WHERE id = $1 AND tenant_id = $2`,
        homeworkId,
        safeTenantId,
      ),
      this.prisma.saasStudent.findFirst({
        where: { id: studentId, tenantId: safeTenantId },
      }),
    ]);

    const hw = hwRows?.[0];
    if (!hw) {
      throw new DomainError('NOT_FOUND', 'Homework not found');
    }
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }
    if (
      student.classId !== hw.class_id ||
      (hw.section_id && student.sectionId !== hw.section_id)
    ) {
      throw new DomainError(
        'VALIDATION_ERROR',
        'Student does not belong to the target class or section for this homework',
      );
    }

    if (
      dto.score !== null &&
      dto.score !== undefined &&
      hw.max_marks !== null &&
      hw.max_marks !== undefined &&
      Number(dto.score) > Number(hw.max_marks)
    ) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `Score (${dto.score}) cannot exceed maxMarks (${hw.max_marks})`,
        [{ field: 'score', message: `Score must be <= ${hw.max_marks}` }],
      );
    }

    const subId = await this.idGen.nextId('HWS', safeTenantId);
    const nextStatus = dto.status || 'GRADED';
    const nextGrade = dto.grade !== undefined ? dto.grade : null;
    const nextScore = dto.score !== undefined ? dto.score : null;
    const nextFeedback = dto.teacherFeedback !== undefined ? dto.teacherFeedback : null;

    const upsertedRows = await this.prisma.$queryRawUnsafe<any[]>(
      `INSERT INTO saas_homework_submissions (
         id, tenant_id, homework_id, student_id, status, grade, score, teacher_feedback, graded_by, graded_at, submitted_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())
       ON CONFLICT (tenant_id, homework_id, student_id)
       DO UPDATE SET
         status = $5,
         grade = $6,
         score = $7,
         teacher_feedback = $8,
         graded_by = $9,
         graded_at = NOW()
       RETURNING *`,
      subId,
      safeTenantId,
      homeworkId,
      studentId,
      nextStatus,
      nextGrade,
      nextScore,
      nextFeedback,
      graderUserId,
    );

    const fileRows = await this.prisma.$queryRawUnsafe<any[]>(
      `SELECT name, mime_type, size_bytes
       FROM saas_homework_files
       WHERE tenant_id = $1 AND homework_id = $2 AND student_id = $3
       LIMIT 1`,
      safeTenantId,
      homeworkId,
      studentId,
    );
    const sub = upsertedRows?.[0];
    const file = fileRows?.[0];

    if (dto.notifyParent !== false) {
      const parts: string[] = [];
      if (nextGrade) parts.push(`Grade: ${nextGrade}`);
      if (nextScore !== null && nextScore !== undefined) {
        parts.push(
          hw.max_marks !== null && hw.max_marks !== undefined
            ? `Score: ${nextScore}/${hw.max_marks}`
            : `Score: ${nextScore}`,
        );
      }
      if (nextFeedback) parts.push(`Feedback: ${nextFeedback}`);
      const verb = nextStatus === 'RETURNED' ? 'Returned' : 'Graded';
      await this.notifyParentsForStudents(
        safeTenantId,
        [{ id: student.id, fullName: student.fullName, guardians: (student as any).guardians }],
        `Homework ${verb}: ${hw.title}`,
        `${student.fullName} (${hw.subject})${parts.length ? ` • ${parts.join(' • ')}` : ''}`,
      );
    }

    return {
      studentId: student.id,
      admissionNo: student.admissionNo || '',
      rollNo: student.rollNo || '',
      studentName: student.fullName,
      status: String(sub?.status || nextStatus).toUpperCase(),
      submittedAt: sub?.submitted_at ? this.toIsoString(sub.submitted_at) : null,
      note: sub?.note || null,
      attachmentName: file?.name || sub?.attachment_name || null,
      attachmentMimeType: file?.mime_type || sub?.attachment_mime_type || null,
      attachmentSizeBytes: file
        ? Number(file.size_bytes || 0)
        : Number(sub?.attachment_size_bytes || 0),
      hasAttachment: Boolean(file),
      grade: sub?.grade ?? nextGrade,
      score:
        sub?.score !== null && sub?.score !== undefined
          ? Number(sub.score)
          : nextScore,
      teacherFeedback: sub?.teacher_feedback ?? nextFeedback,
      gradedAt: sub?.graded_at ? this.toIsoString(sub.graded_at) : new Date().toISOString(),
    };
  }

  async getSubmissionAttachment(
    tenantId: string,
    homeworkId: string,
    studentId: string,
  ) {
    const safeTenantId = assertTenantId(tenantId);
    await this.ensureTables();

    const [hwRows, student] = await Promise.all([
      this.prisma.$queryRawUnsafe<any[]>(
        `SELECT id FROM saas_homeworks WHERE id = $1 AND tenant_id = $2`,
        homeworkId,
        safeTenantId,
      ),
      this.prisma.saasStudent.findFirst({
        where: { id: studentId, tenantId: safeTenantId },
        select: { id: true },
      }),
    ]);

    if (!hwRows?.[0]) {
      throw new DomainError('NOT_FOUND', 'Homework not found');
    }
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const rows = await this.prisma.$queryRawUnsafe<any[]>(
      `SELECT name, mime_type, content_base64
       FROM saas_homework_files
       WHERE tenant_id = $1 AND homework_id = $2 AND student_id = $3
       ORDER BY created_at DESC
       LIMIT 1`,
      safeTenantId,
      homeworkId,
      studentId,
    );
    const file = rows?.[0];
    if (!file) {
      throw new DomainError('NOT_FOUND', 'Submission attachment not found');
    }

    const mime = normalizeMimeType(file.mime_type);
    return {
      fileName: String(file.name || 'submission'),
      mimeType: ALLOWED_HOMEWORK_MIME_TYPES.has(mime) ? mime : 'application/octet-stream',
      buffer: Buffer.from(String(file.content_base64 || ''), 'base64'),
    };
  }

  async getChildHomeworks(tenantId: string, studentId: string, statusFilter?: string) {
    const safeTenantId = assertTenantId(tenantId);
    await this.ensureTables();

    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId: safeTenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const hwRows = await this.prisma.$queryRawUnsafe<any[]>(
      `SELECT h.*,
              s.status AS sub_status,
              s.grade AS sub_grade,
              s.score AS sub_score,
              s.teacher_feedback AS sub_teacher_feedback,
              s.attachment_name AS sub_attachment,
              s.note AS sub_note,
              s.submitted_at AS sub_submitted_at,
              s.graded_at AS sub_graded_at,
              tf.id AS teacher_file_id,
              tf.name AS teacher_file_name,
              sf.id AS sub_file_id,
              sf.name AS sub_file_name
       FROM saas_homeworks h
       LEFT JOIN saas_homework_submissions s
         ON s.tenant_id = h.tenant_id AND s.homework_id = h.id AND s.student_id = $2
       LEFT JOIN saas_homework_files tf
         ON tf.tenant_id = h.tenant_id AND tf.homework_id = h.id AND tf.student_id IS NULL
       LEFT JOIN saas_homework_files sf
         ON sf.tenant_id = h.tenant_id AND sf.homework_id = h.id AND sf.student_id = $2
       WHERE h.tenant_id = $1
         AND h.class_id = $3
         AND (h.section_id IS NULL OR h.section_id = $4)
       ORDER BY h.created_at DESC`,
      safeTenantId,
      studentId,
      student.classId,
      student.sectionId || null,
    );

    let items = (hwRows || []).map((r) => {
      const teacherAttachment = r.teacher_file_name || r.attachment_name || null;
      const submissionAttachment = r.sub_file_name || r.sub_attachment || null;
      return {
        id: r.id,
        classId: r.class_id,
        sectionId: r.section_id || null,
        subject: r.subject,
        title: r.title,
        description: r.description || '',
        dueDate: r.due_date,
        teacher: r.teacher_name,
        submissionType: r.submission_type || 'FILE_OR_NOTE',
        maxMarks: r.max_marks !== null && r.max_marks !== undefined ? Number(r.max_marks) : null,
        allowLate: r.allow_late !== false,
        teacherAttachment,
        teacherAttachmentUrl: r.attachment_url || null,
        hasTeacherAttachment: Boolean(r.teacher_file_id),
        status: String(r.sub_status || 'pending').toLowerCase(),
        grade: r.sub_grade || null,
        score: r.sub_score !== null && r.sub_score !== undefined ? Number(r.sub_score) : null,
        teacherFeedback: r.sub_teacher_feedback || null,
        note: r.sub_note || null,
        submissionAttachment,
        hasSubmissionAttachment: Boolean(r.sub_file_id),
        attachment: submissionAttachment || teacherAttachment || null,
        submittedAt: r.sub_submitted_at ? this.toIsoString(r.sub_submitted_at) : null,
        gradedAt: r.sub_graded_at ? this.toIsoString(r.sub_graded_at) : null,
      };
    });

    const normalizedFilter = statusFilter ? statusFilter.trim().toLowerCase() : 'all';
    if (normalizedFilter && normalizedFilter !== 'all') {
      items = items.filter((item) => item.status === normalizedFilter);
    }

    return { items };
  }

  async submitChildHomework(
    tenantId: string,
    studentId: string,
    homeworkId: string,
    dto: PortalHomeworkSubmitDto,
    actorUserId?: string,
  ) {
    const safeTenantId = assertTenantId(tenantId);
    await this.ensureTables();

    const [student, hwRows] = await Promise.all([
      this.prisma.saasStudent.findFirst({
        where: { id: studentId, tenantId: safeTenantId },
      }),
      this.prisma.$queryRawUnsafe<any[]>(
        `SELECT * FROM saas_homeworks WHERE id = $1 AND tenant_id = $2`,
        homeworkId,
        safeTenantId,
      ),
    ]);

    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const hw = hwRows?.[0];
    if (
      !hw ||
      hw.class_id !== student.classId ||
      (hw.section_id && hw.section_id !== student.sectionId)
    ) {
      throw new DomainError('NOT_FOUND', 'Homework not found for this student');
    }

    const submissionType = String(hw.submission_type || 'FILE_OR_NOTE');
    if (submissionType === 'NO_SUBMISSION') {
      throw new DomainError(
        'VALIDATION_ERROR',
        'Online submission is not enabled for this assignment',
      );
    }

    const today = this.getTodayIso();
    if (hw.allow_late === false && hw.due_date && today > String(hw.due_date)) {
      throw new DomainError(
        'VALIDATION_ERROR',
        'Late submissions are closed for this homework assignment',
        [{ field: 'dueDate', message: `Submission closed after ${hw.due_date}` }],
      );
    }

    if (submissionType === 'FILE_ONLY' && !dto.attachmentData) {
      throw new DomainError(
        'VALIDATION_ERROR',
        'A file attachment upload is required for this homework',
        [{ field: 'attachmentData', message: 'File upload is required' }],
      );
    }

    let attachmentName: string | null = dto.attachmentName?.trim() || null;
    let attachmentMimeType: string | null = dto.attachmentMimeType
      ? normalizeMimeType(dto.attachmentMimeType)
      : null;
    let attachmentSizeBytes: number = Number(dto.attachmentSizeBytes || 0);
    let hasUploadedFile = false;

    if (dto.attachmentData) {
      const decodedFile = decodeAndValidateHomeworkAttachment({
        attachmentData: dto.attachmentData,
        attachmentMimeType: dto.attachmentMimeType,
        attachmentSizeBytes: dto.attachmentSizeBytes,
        attachmentName,
      });
      if (!attachmentName) {
        attachmentName = `submission.${extensionFromMime(decodedFile.mimeType)}`;
      }
      attachmentMimeType = decodedFile.mimeType;
      attachmentSizeBytes = decodedFile.sizeBytes;
      hasUploadedFile = true;

      await this.prisma.$executeRawUnsafe(
        `DELETE FROM saas_homework_files WHERE tenant_id = $1 AND homework_id = $2 AND student_id = $3`,
        safeTenantId,
        homeworkId,
        studentId,
      );
      const fileId = await this.idGen.nextId('HWF', safeTenantId);
      await this.prisma.$executeRawUnsafe(
        `INSERT INTO saas_homework_files (
           id, tenant_id, homework_id, student_id, name, mime_type, size_bytes, content_base64, uploaded_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        fileId,
        safeTenantId,
        homeworkId,
        studentId,
        attachmentName,
        decodedFile.mimeType,
        decodedFile.sizeBytes,
        decodedFile.base64,
        actorUserId || studentId,
      );
    }

    const subId = await this.idGen.nextId('HWS', safeTenantId);
    const upsertedRows = await this.prisma.$queryRawUnsafe<any[]>(
      `INSERT INTO saas_homework_submissions (
         id, tenant_id, homework_id, student_id, status,
         attachment_name, attachment_mime_type, attachment_size_bytes, note, submitted_at
       ) VALUES ($1, $2, $3, $4, 'submitted', $5, $6, $7, $8, NOW())
       ON CONFLICT (tenant_id, homework_id, student_id)
       DO UPDATE SET
         status = 'submitted',
         attachment_name = COALESCE($5, saas_homework_submissions.attachment_name),
         attachment_mime_type = COALESCE($6, saas_homework_submissions.attachment_mime_type),
         attachment_size_bytes = CASE WHEN $5::text IS NOT NULL THEN $7 ELSE saas_homework_submissions.attachment_size_bytes END,
         note = $8,
         submitted_at = NOW()
       RETURNING *`,
      subId,
      safeTenantId,
      homeworkId,
      studentId,
      attachmentName,
      attachmentMimeType,
      attachmentSizeBytes,
      dto.note ?? null,
    );

    const sub = upsertedRows?.[0];
    if (!hasUploadedFile) {
      const existingFile = await this.prisma.$queryRawUnsafe<any[]>(
        `SELECT id, name FROM saas_homework_files WHERE tenant_id = $1 AND homework_id = $2 AND student_id = $3 LIMIT 1`,
        safeTenantId,
        homeworkId,
        studentId,
      );
      if (existingFile?.[0]) {
        hasUploadedFile = true;
        if (!attachmentName) attachmentName = existingFile[0].name;
      }
    }

    const finalAttachment = sub?.attachment_name ?? attachmentName ?? null;
    return {
      homeworkId,
      studentId,
      status: 'submitted',
      attachment: finalAttachment,
      hasSubmissionAttachment: hasUploadedFile,
      note: sub?.note ?? (dto.note ?? null),
      submittedAt: sub?.submitted_at
        ? this.toIsoString(sub.submitted_at)
        : new Date().toISOString(),
    };
  }
}
