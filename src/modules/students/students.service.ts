import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import * as crypto from 'crypto';
import * as argon2 from 'argon2';
import PDFDocument from 'pdfkit';
import { PrismaService } from '../../infra/db/prisma.service';
import { MailService } from '../../infra/mail/mail.service';
import { IdGenerator } from '../../common/id.generator';
import { Clock } from '../../common/clock';
import { DomainError } from '../../common/domain.error';
import { createPaginationMeta } from '../../common/pagination.util';
import { assertLinkedStudentAccess, assertTenantId } from '../../common/tenant-guard.util';
import { dispatchInAppNotifications, resolveTargetUserIds } from '../../common/notification.util';
import { syncStudentLeaveApproval } from '../../common/student-leave.util';
import { provisionPortalUserAccount } from '../../common/portal-account.util';
import {
  StudentsQueryDto,
  StudentCreateDto,
  StudentUpdateDto,
  StudentStatusDto,
  StudentBulkStatusDto,
  StudentDocumentUploadDto,
  StudentPromoteDto,
  StudentTcGenerateDto,
  StudentIdCardsDto,
  StudentAutoRollDto,
  StudentLeaveDecisionDto,
} from './dto/students.dto';

@Injectable()
export class StudentsService implements OnModuleInit {
  private readonly logger = new Logger(StudentsService.name);
  private readonly idCardBatchCache = new Map<string, { tenantId: string; buffer: Buffer; fileName: string; createdAt: number }>();

  constructor(
    private readonly prisma: PrismaService,
    _clock: Clock,
    private readonly idGen: IdGenerator,
    @Optional() private readonly mailService?: MailService,
  ) {}

  private tablesEnsured = false;
  private tablesPromise: Promise<void> | null = null;

  async onModuleInit() {
    if (process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL)) {
      void this.ensureStudentTables();
      return;
    }
    await this.ensureStudentTables();
  }

  async assertStudentAccess(
    tenantId: string,
    actor: { userId?: string; roleKey?: string } | undefined,
    studentId: string,
  ) {
    return assertLinkedStudentAccess(this.prisma, assertTenantId(tenantId), actor, studentId);
  }

  private async ensureStudentTables() {
    if (this.tablesEnsured || !this.prisma?.$executeRawUnsafe) return;
    if (this.tablesPromise) return this.tablesPromise;
    this.tablesPromise = (async () => {
      try {
        if (typeof this.prisma.$queryRawUnsafe === 'function') {
          const check = await this.prisma.$queryRawUnsafe<Array<{ ready?: boolean }>>(
            `SELECT (
              to_regclass('public.saas_student_leaves') IS NOT NULL AND
              to_regclass('public.saas_student_enrollments') IS NOT NULL AND
              to_regclass('public.saas_student_files') IS NOT NULL AND
              EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = current_schema()
                  AND table_name = 'saas_student_files'
                  AND column_name = 'content_base64'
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
            CREATE TABLE IF NOT EXISTS saas_student_leaves (
              id VARCHAR(64) PRIMARY KEY,
              tenant_id VARCHAR(64) NOT NULL,
              student_id VARCHAR(64) NOT NULL,
              applied_by VARCHAR(64) NOT NULL,
              from_date VARCHAR(20) NOT NULL,
              to_date VARCHAR(20) NOT NULL,
              reason TEXT NOT NULL,
              status VARCHAR(50) NOT NULL DEFAULT 'PENDING',
              decided_by VARCHAR(64),
              decided_at TIMESTAMP(3),
              decision_note TEXT,
              created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
          `),
          this.prisma.$executeRawUnsafe(`
            CREATE TABLE IF NOT EXISTS saas_student_enrollments (
              id VARCHAR(64) PRIMARY KEY,
              tenant_id VARCHAR(64) NOT NULL,
              student_id VARCHAR(64) NOT NULL,
              session_id VARCHAR(64) NOT NULL,
              session_name VARCHAR(100) NOT NULL,
              class_id VARCHAR(64) NOT NULL,
              class_name VARCHAR(100) NOT NULL,
              section_id VARCHAR(64) NOT NULL,
              section_name VARCHAR(50) NOT NULL,
              roll_no VARCHAR(20),
              status VARCHAR(50) NOT NULL DEFAULT 'ACTIVE',
              promoted_at TIMESTAMP(3),
              created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
          `),
          this.prisma.$executeRawUnsafe(`
            CREATE TABLE IF NOT EXISTS saas_student_files (
              id VARCHAR(64) PRIMARY KEY,
              tenant_id VARCHAR(64) NOT NULL,
              student_id VARCHAR(64) NOT NULL,
              name VARCHAR(255) NOT NULL,
              mime_type VARCHAR(120) NOT NULL,
              size_bytes INTEGER NOT NULL DEFAULT 0,
              content_base64 TEXT NOT NULL,
              uploaded_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
          `),
        ]);
        await this.prisma.$executeRawUnsafe(`
          ALTER TABLE saas_student_files
            ADD COLUMN IF NOT EXISTS mime_type VARCHAR(120) NOT NULL DEFAULT 'application/octet-stream',
            ADD COLUMN IF NOT EXISTS size_bytes INTEGER NOT NULL DEFAULT 0,
            ADD COLUMN IF NOT EXISTS content_base64 TEXT NOT NULL DEFAULT '',
            ADD COLUMN IF NOT EXISTS uploaded_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
        `);
        await this.prisma.$executeRawUnsafe(`
          DO $$
          BEGIN
            IF EXISTS (
              SELECT 1 FROM information_schema.columns
              WHERE table_schema = current_schema() AND table_name = 'saas_student_files' AND column_name = 'type'
            ) THEN
              ALTER TABLE saas_student_files ALTER COLUMN type DROP NOT NULL;
            END IF;
            IF EXISTS (
              SELECT 1 FROM information_schema.columns
              WHERE table_schema = current_schema() AND table_name = 'saas_student_files' AND column_name = 'url'
            ) THEN
              ALTER TABLE saas_student_files ALTER COLUMN url DROP NOT NULL;
            END IF;
          END $$;
        `);
        await Promise.all([
          this.prisma.$executeRawUnsafe(`
            CREATE INDEX IF NOT EXISTS idx_saas_student_leaves_tenant_student ON saas_student_leaves(tenant_id, student_id);
          `),
          this.prisma.$executeRawUnsafe(`
            CREATE INDEX IF NOT EXISTS idx_saas_student_enrollments_tenant_student ON saas_student_enrollments(tenant_id, student_id);
          `),
          this.prisma.$executeRawUnsafe(`
            CREATE INDEX IF NOT EXISTS idx_saas_student_files_tenant_student ON saas_student_files(tenant_id, student_id);
          `),
        ]);
        this.tablesEnsured = true;
      } catch {
        // Ignore in mocked/unreachable DB environments
      } finally {
        this.tablesPromise = null;
      }
    })();
    return this.tablesPromise;
  }

  private formatStudent(s: any) {
    const ext = (s.extendedProfile && typeof s.extendedProfile === 'object') ? (s.extendedProfile as Record<string, any>) : {};
    const guardians = Array.isArray(s.guardians) ? s.guardians : [];
    const primaryGuardian = guardians.find((g: any) => g?.isPrimary) || guardians[0];
    return {
      id: s.id,
      studentId: s.admissionNo,
      admissionNo: s.admissionNo,
      rollNo: s.rollNo || null,
      firstName: s.firstName,
      lastName: s.lastName,
      fullName: s.fullName,
      email: s.email || null,
      gender: s.gender,
      dob: s.dob,
      bloodGroup: s.bloodGroup || null,
      classId: s.classId,
      className: s.className,
      sectionId: s.sectionId,
      sectionName: s.sectionName,
      sessionId: s.sessionId || null,
      isPromoted: Boolean(s.isPromoted),
      admissionDate: s.admissionDate,
      status: s.status,
      photoUrl: s.photoUrl || null,
      address: s.address || null,
      category: s.category || 'GENERAL',
      guardians,
      primaryGuardianPhone: primaryGuardian?.phone || null,
      primaryGuardianName: primaryGuardian?.name || null,
      extendedProfile: ext,
      medical: ext.medical || null,
      attendancePercent: Number(s.attendancePercent || 0),
      feeDue: Number(s.feeDue || 0),
      documents: Array.isArray(s.documents) ? s.documents : [],
      createdAt: s.createdAt ? (s.createdAt instanceof Date ? s.createdAt.toISOString() : String(s.createdAt)) : new Date().toISOString(),
    };
  }

  private async resolveCurrentSession(tenantId: string, preferredSessionId?: string) {
    try {
      if (preferredSessionId) {
        const found = await this.prisma.saasAcademicSession?.findFirst({
          where: { tenantId, OR: [{ id: preferredSessionId }, { name: preferredSessionId }] },
        });
        if (found) return found;
      }
      const current = await this.prisma.saasAcademicSession?.findFirst({
        where: { tenantId, isActive: true },
      });
      if (current) return current;
      const first = await this.prisma.saasAcademicSession?.findFirst({
        where: { tenantId },
        orderBy: { createdAt: 'desc' },
      });
      return first || null;
    } catch {
      return null;
    }
  }

  private async upsertEnrollmentRecord(
    tenantId: string,
    payload: {
      studentId: string;
      sessionId: string;
      sessionName: string;
      classId: string;
      className: string;
      sectionId: string;
      sectionName: string;
      rollNo?: string | null;
      status: string;
      promotedAt?: Date | null;
    },
  ) {
    try {
      if (!this.prisma.saasStudentEnrollment) return;
      const existing = await this.prisma.saasStudentEnrollment.findFirst({
        where: { tenantId, studentId: payload.studentId, sessionId: payload.sessionId },
      });
      if (existing) {
        await this.prisma.saasStudentEnrollment.update({
          where: { id: existing.id },
          data: {
            classId: payload.classId,
            className: payload.className,
            sectionId: payload.sectionId,
            sectionName: payload.sectionName,
            rollNo: payload.rollNo ?? existing.rollNo,
            status: payload.status,
            promotedAt: payload.promotedAt ?? existing.promotedAt,
          },
        });
        return;
      }
      const enrId = await this.idGen.nextId('ENR', tenantId);
      await this.prisma.saasStudentEnrollment.create({
        data: {
          id: enrId,
          tenantId,
          ...payload,
          rollNo: payload.rollNo || null,
          promotedAt: payload.promotedAt || null,
        },
      });
    } catch {
      // safe no-op for unit tests with mocked Prisma
    }
  }

  private decodeBase64File(fileData?: string, fallbackText = ''): { buffer: Buffer; mimeType?: string } {
    if (!fileData) {
      return { buffer: Buffer.from(fallbackText, 'utf8') };
    }
    const match = /^data:([^;]+);base64,(.+)$/s.exec(fileData);
    if (match) {
      return {
        mimeType: match[1],
        buffer: Buffer.from(match[2], 'base64'),
      };
    }
    try {
      return { buffer: Buffer.from(fileData, 'base64') };
    } catch {
      return { buffer: Buffer.from(fileData, 'utf8') };
    }
  }

  private async saveStudentDocumentInternal(
    tenantId: string,
    studentId: string,
    docId: string,
    input: { name: string; type: string; mimeType?: string; sizeBytes?: number; fileData?: string },
  ) {
    await this.ensureStudentTables();
    const decoded = this.decodeBase64File(
      input.fileData,
      `Document: ${input.name}\nStudent ID: ${studentId}\nUploaded: ${new Date().toISOString()}\n`,
    );
    const mimeType = input.mimeType || decoded.mimeType || (input.type.includes('/') ? input.type : 'application/pdf');
    const sizeBytes = input.sizeBytes ?? decoded.buffer.length;

    if (this.prisma.saasStudentFile?.create) {
      try {
        await this.prisma.saasStudentFile.create({
          data: {
            id: docId,
            tenantId,
            studentId,
            name: input.name,
            mimeType,
            sizeBytes,
            contentBase64: decoded.buffer.toString('base64'),
          },
        });
      } catch (err: any) {
        this.logger.error(
          `Failed to persist student file '${input.name}' (${docId}) for student ${studentId}: ${err?.message || err}`,
        );
        throw err;
      }
    }

    return {
      id: docId,
      name: input.name,
      type: mimeType,
      sizeBytes,
      hasFile: Boolean(input.fileData),
      url: `/api/students/${studentId}/documents/${docId}`,
      uploadedAt: new Date().toISOString(),
    };
  }

  private async saveInitialDocuments(
    tenantId: string,
    studentId: string,
    initialDocuments?: Array<{ name: string; type: string; mimeType?: string; sizeBytes?: number; fileData?: string }>,
  ) {
    const docsMeta: any[] = [];
    if (!Array.isArray(initialDocuments) || initialDocuments.length === 0) {
      return docsMeta;
    }
    for (const docInput of initialDocuments) {
      const docId = await this.idGen.nextId('DOC', tenantId);
      const saved = await this.saveStudentDocumentInternal(tenantId, studentId, docId, docInput);
      docsMeta.push(saved);
    }
    return docsMeta;
  }

  private async provisionStudentAndGuardianLogins(
    tenantId: string,
    opts: {
      studentId: string;
      studentName: string;
      admissionNo: string;
      studentEmail: string | null;
      guardiansRaw: any[];
      extendedProfile?: Record<string, any> | null;
      createGuardianLogin?: boolean;
      createStudentLogin?: boolean;
      defaultGuardianOnValidEmail: boolean;
      schoolName?: string | null;
      schoolSlug?: string | null;
    },
  ) {
    const guardians = this.resolveGuardianLoginCandidates(opts.guardiansRaw, opts.extendedProfile);
    const warnings: string[] = [];
    let guardianAccountCreated = false;
    let guardianEmailSent = false;
    let studentAccountCreated = false;
    const portalEmailedSet = new Set<string>();

    const tasks: Array<{ role: 'PARENT' | 'STUDENT'; email: string; promise: Promise<any> }> = [];
    const seenPortalEmails = new Set<string>();
    let guardianEmailCandidates = 0;

    for (const g of guardians) {
      const hasValidEmail = Boolean(g?.email && String(g.email).includes('@'));
      if (hasValidEmail) guardianEmailCandidates++;
      const shouldCreateGuardian =
        hasValidEmail &&
        (g?.createLogin === true ||
          opts.createGuardianLogin === true ||
          (opts.defaultGuardianOnValidEmail && opts.createGuardianLogin !== false && g?.createLogin !== false));
      if (shouldCreateGuardian) {
        const cleanAddr = String(g.email).trim().toLowerCase();
        if (!seenPortalEmails.has(cleanAddr)) {
          seenPortalEmails.add(cleanAddr);
          tasks.push({
            role: 'PARENT',
            email: cleanAddr,
            promise: this.provisionPortalAccount(tenantId, {
              studentId: opts.studentId,
              studentName: opts.studentName,
              admissionNo: opts.admissionNo,
              email: cleanAddr,
              name: g.name || 'Parent / Guardian',
              phone: g.phone,
              rolePreference: 'PARENT',
              schoolName: opts.schoolName || undefined,
              schoolSlug: opts.schoolSlug || undefined,
            }),
          });
        }
      }
    }

    const guardianLoginExplicitlyRequested =
      opts.createGuardianLogin === true || guardians.some((g: any) => g?.createLogin === true);
    if (guardianLoginExplicitlyRequested && guardianEmailCandidates === 0) {
      warnings.push('Guardian portal login requested, but no valid guardian email address was provided.');
    }

    if (opts.createStudentLogin) {
      if (opts.studentEmail && opts.studentEmail.includes('@')) {
        const cleanStudentEmail = opts.studentEmail.trim().toLowerCase();
        tasks.push({
          role: 'STUDENT',
          email: cleanStudentEmail,
          promise: this.provisionPortalAccount(tenantId, {
            studentId: opts.studentId,
            studentName: opts.studentName,
            admissionNo: opts.admissionNo,
            email: cleanStudentEmail,
            name: opts.studentName,
            rolePreference: 'STUDENT',
            schoolName: opts.schoolName || undefined,
            schoolSlug: opts.schoolSlug || undefined,
          }),
        });
      } else {
        warnings.push('Student portal login requested, but no valid student email address was provided.');
      }
    }

    if (tasks.length > 0) {
      const settled = await Promise.allSettled(tasks.map((t) => t.promise));
      settled.forEach((res, idx) => {
        const task = tasks[idx];
        if (res.status === 'fulfilled' && res.value) {
          const val = res.value;
          if (task.role === 'PARENT') {
            if (val.created) guardianAccountCreated = true;
            if (val.emailSent) {
              guardianEmailSent = true;
              portalEmailedSet.add(String(val.email || task.email).toLowerCase());
            } else {
              warnings.push(
                `Guardian portal account ${val.created ? 'created' : 'linked'} for ${task.email}, but credentials email was not delivered (check SMTP settings).`,
              );
            }
          } else {
            if (val.created) studentAccountCreated = true;
            if (val.emailSent) {
              portalEmailedSet.add(String(val.email || task.email).toLowerCase());
            } else {
              warnings.push(
                `Student portal account ${val.created ? 'created' : 'linked'} for ${task.email}, but credentials email was not delivered (check SMTP settings).`,
              );
            }
          }
        } else {
          warnings.push(
            `Failed to provision ${task.role === 'PARENT' ? 'guardian' : 'student'} portal account for ${task.email}.`,
          );
        }
      });
    }

    return {
      guardians,
      portalEmailedSet,
      portalProvisioning: {
        guardianAccountCreated,
        guardianEmailSent,
        studentAccountCreated,
        warnings,
      },
    };
  }

  private async autoAssignClassFeeLines(tenantId: string, studentId: string, classId: string) {
    try {
      const allStructures = await this.prisma.saasFeeStructure?.findMany({
        where: { tenantId },
      });
      const matching = (allStructures || []).filter(
        (st: any) =>
          st.autoGenerateOnAdmission !== false &&
          (st.classId === classId ||
            st.classId === 'ALL' ||
            (Array.isArray(st.applicableClassIds) && st.applicableClassIds.includes(classId))),
      );
      const structures = matching.length > 0 ? [matching.find((m: any) => m.isDefault) || matching[0]] : [];
      if (structures.length === 0) return 0;

      let totalAssigned = 0;
      const now = new Date();
      const currentPeriod = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

      let feeDueDay = 10;
      try {
        const prefRows = await this.prisma.$queryRawUnsafe<any[]>(
          `SELECT data FROM saas_tenant_preferences WHERE tenant_id = $1`,
          tenantId,
        );
        if (prefRows && prefRows.length > 0 && prefRows[0]?.data?.feeDueDay !== undefined) {
          const parsed = Number(prefRows[0].data.feeDueDay);
          if (Number.isFinite(parsed)) {
            feeDueDay = Math.min(28, Math.max(1, Math.trunc(parsed)));
          }
        }
      } catch {
        // fallback to default 10th
      }
      const dueDate = `${currentPeriod}-${String(feeDueDay).padStart(2, '0')}`;

      const pendingLines: Array<{
        tenantId: string;
        studentId: string;
        structureId: string;
        categoryName: string;
        period: string;
        dueDate: string;
        amount: number;
        concession: number;
        lateFee: number;
        paid: number;
        balance: number;
        status: string;
      }> = [];

      for (const structure of structures) {
        const heads = Array.isArray(structure.heads) ? (structure.heads as any[]) : [];
        for (const h of heads) {
          const amount = Number(h?.amount || 0);
          if (amount <= 0) continue;
          pendingLines.push({
            tenantId,
            studentId,
            structureId: structure.id,
            categoryName: h.categoryName || 'Tuition Fee',
            period: currentPeriod,
            dueDate,
            amount,
            concession: 0,
            lateFee: 0,
            paid: 0,
            balance: amount,
            status: 'PENDING',
          });
          totalAssigned += amount;
        }
      }

      if (pendingLines.length > 0) {
        const linesWithIds = await Promise.all(
          pendingLines.map(async (line) => ({
            id: await this.idGen.nextId('FLN', tenantId),
            ...line,
          })),
        );
        if (typeof (this.prisma.saasStudentFeeLine as any).createMany === 'function') {
          await (this.prisma.saasStudentFeeLine as any).createMany({ data: linesWithIds });
        } else {
          await Promise.all(
            linesWithIds.map((data) => this.prisma.saasStudentFeeLine.create({ data })),
          );
        }
      }

      if (totalAssigned > 0) {
        await this.prisma.saasStudent.update({
          where: { id: studentId },
          data: { feeDue: totalAssigned },
        });
      }
      return totalAssigned;
    } catch {
      return 0;
    }
  }

  private async provisionPortalAccount(
    tenantId: string,
    opts: {
      studentId: string;
      studentName: string;
      admissionNo?: string;
      email: string;
      name: string;
      phone?: string;
      rolePreference: 'PARENT' | 'STUDENT';
      schoolName?: string;
      schoolSlug?: string;
    },
  ) {
    return provisionPortalUserAccount(
      {
        prisma: this.prisma,
        idGen: this.idGen,
        mailService: this.mailService,
        logger: this.logger,
      },
      {
        tenantId,
        studentId: opts.studentId,
        studentName: opts.studentName,
        admissionNo: opts.admissionNo,
        email: opts.email,
        name: opts.name,
        phone: opts.phone,
        rolePreference: opts.rolePreference,
        schoolName: opts.schoolName,
        schoolSlug: opts.schoolSlug,
      },
    );
  }

  private resolveGuardianLoginCandidates(guardians: any[], extendedProfile?: Record<string, any> | null) {
    const ext = extendedProfile && typeof extendedProfile === 'object' ? extendedProfile : {};
    const normalized = (Array.isArray(guardians) ? guardians : []).map((g) => {
      if (!g || typeof g !== 'object') return g;
      const rel = String(g.relation || '').toUpperCase();
      let email = typeof g.email === 'string' ? g.email.trim() : '';
      if (!email && rel === 'FATHER' && typeof ext.father?.email === 'string') {
        email = ext.father.email.trim();
      } else if (!email && rel === 'MOTHER' && typeof ext.mother?.email === 'string') {
        email = ext.mother.email.trim();
      }
      return { ...g, email };
    });

    const hasAnyEmail = normalized.some((g) => g?.email && String(g.email).includes('@'));
    if (!hasAnyEmail) {
      if (typeof ext.father?.email === 'string' && ext.father.email.includes('@')) {
        normalized.push({
          name: ext.father.name || 'Father / Guardian',
          relation: 'FATHER',
          phone: ext.father.phone || '',
          email: ext.father.email.trim(),
          isPrimary: true,
        });
      }
      if (typeof ext.mother?.email === 'string' && ext.mother.email.includes('@')) {
        normalized.push({
          name: ext.mother.name || 'Mother / Guardian',
          relation: 'MOTHER',
          phone: ext.mother.phone || '',
          email: ext.mother.email.trim(),
          isPrimary: normalized.length === 0,
        });
      }
    }
    return normalized;
  }

  private async resolveAssignedStudentScopes(
    tenantId: string,
    userId: string,
  ): Promise<{ classIds: string[]; sectionIds: string[] }> {
    let staff = this.prisma.saasStaff?.findFirst
      ? await this.prisma.saasStaff.findFirst({ where: { tenantId, userId } })
      : null;

    if (!staff && this.prisma.user) {
      let user: any = null;
      if (typeof this.prisma.user.findUnique === 'function') {
        const found = await this.prisma.user.findUnique({ where: { id: userId } }).catch(() => null);
        if (found && (!found.tenantId || found.tenantId === tenantId)) user = found;
      } else if (typeof this.prisma.user.findFirst === 'function') {
        user = await this.prisma.user.findFirst({ where: { id: userId, tenantId } }).catch(() => null);
      }
      if (user?.linkedStaffId && this.prisma.saasStaff?.findFirst) {
        staff = await this.prisma.saasStaff.findFirst({ where: { id: user.linkedStaffId, tenantId } });
      }
      if (!staff && user?.email && this.prisma.saasStaff?.findFirst) {
        staff = await this.prisma.saasStaff.findFirst({ where: { tenantId, email: user.email } });
      }
    }

    if (!staff) return { classIds: [], sectionIds: [] };

    const classIds = new Set<string>();
    const sectionIds = new Set<string>();
    const assignments = Array.isArray(staff.assignments) ? (staff.assignments as any[]) : [];
    for (const a of assignments) {
      if (a?.sectionId) sectionIds.add(String(a.sectionId));
      else if (a?.classId) classIds.add(String(a.classId));
    }

    const [ctSections, ttEntries] = await Promise.all([
      this.prisma.classSection?.findMany
        ? this.prisma.classSection.findMany({
            where: { tenantId, classTeacherId: staff.id },
            select: { id: true },
          })
        : Promise.resolve([]),
      this.prisma.saasTimetableEntry?.findMany
        ? this.prisma.saasTimetableEntry.findMany({
            where: { tenantId, teacherId: staff.id },
            select: { sectionId: true },
          })
        : Promise.resolve([]),
    ]);

    for (const sec of ctSections as any[]) {
      if (sec?.id) sectionIds.add(String(sec.id));
    }
    for (const tt of ttEntries as any[]) {
      if (tt?.sectionId) sectionIds.add(String(tt.sectionId));
    }

    if (typeof this.prisma.$queryRawUnsafe === 'function') {
      try {
        const ssmRows = await this.prisma.$queryRawUnsafe<any[]>(
          `SELECT section_id as "sectionId" FROM saas_section_subject_mappings WHERE tenant_id = $1 AND teacher_id = $2`,
          tenantId,
          staff.id,
        );
        for (const r of ssmRows || []) {
          if (r?.sectionId) sectionIds.add(String(r.sectionId));
        }
      } catch {
        // ignore in mocked tests
      }
    }

    return {
      classIds: Array.from(classIds),
      sectionIds: Array.from(sectionIds),
    };
  }

  async getStudents(
    tenantId: string,
    query: StudentsQueryDto,
    actor?: { userId?: string; roleKey?: string },
  ) {
    assertTenantId(tenantId);
    const { page, pageSize, q, classId, sectionId, sessionId, status, isPromoted, gender, feeDue, assignedOnly, sortBy, sortOrder } = query;
    const skip = (page - 1) * pageSize;

    const where: any = { tenantId };
    if (classId) where.classId = classId;
    if (sectionId) where.sectionId = sectionId;
    if (sessionId) where.sessionId = sessionId;
    if (status) where.status = status;
    if (isPromoted !== undefined) where.isPromoted = isPromoted;
    if (gender) where.gender = gender;
    if (feeDue) where.feeDue = { gt: 0 };

    const roleKey = String(actor?.roleKey || '').toUpperCase();
    if (roleKey === 'PARENT' && actor?.userId && this.prisma.user) {
      const parentUser = typeof this.prisma.user.findUnique === 'function'
        ? await this.prisma.user.findUnique({ where: { id: actor.userId } }).catch(() => null)
        : await this.prisma.user.findFirst({ where: { id: actor.userId, tenantId } }).catch(() => null);
      const linkedIds = Array.isArray(parentUser?.linkedStudentIds) ? (parentUser.linkedStudentIds as string[]) : [];
      if (!parentUser || (parentUser.tenantId && parentUser.tenantId !== tenantId) || linkedIds.length === 0) {
        return {
          items: [],
          meta: createPaginationMeta(page, pageSize, 0),
        };
      }
      where.id = { in: linkedIds };
    } else if (assignedOnly && actor?.userId) {
      const isAdmin = ['PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'SCHOOL_ADMIN', 'PRINCIPAL'].includes(roleKey);
      if (!isAdmin) {
        const scope = await this.resolveAssignedStudentScopes(tenantId, actor.userId);
        if (scope.sectionIds.length === 0 && scope.classIds.length === 0) {
          return {
            items: [],
            meta: createPaginationMeta(page, pageSize, 0),
          };
        }
        const scopeOr: any[] = [];
        if (scope.sectionIds.length > 0) scopeOr.push({ sectionId: { in: scope.sectionIds } });
        if (scope.classIds.length > 0) scopeOr.push({ classId: { in: scope.classIds } });
        where.AND = [...(Array.isArray(where.AND) ? where.AND : []), { OR: scopeOr }];
      }
    }

    if (q) {
      const searchCond = {
        OR: [
          { fullName: { contains: q, mode: 'insensitive' } },
          { admissionNo: { contains: q, mode: 'insensitive' } },
          { rollNo: { contains: q, mode: 'insensitive' } },
          { email: { contains: q, mode: 'insensitive' } },
        ],
      };
      where.AND = [...(Array.isArray(where.AND) ? where.AND : []), searchCond];
    }

    const orderBy: any = {};
    if (sortBy === 'fullName' || sortBy === 'admissionNo' || sortBy === 'rollNo') {
      orderBy[sortBy] = sortOrder || 'asc';
    } else {
      orderBy.createdAt = 'desc';
    }

    const [students, total] = await Promise.all([
      this.prisma.saasStudent.findMany({
        where,
        orderBy,
        skip,
        take: pageSize,
      }),
      this.prisma.saasStudent.count({ where }),
    ]);

    return {
      items: students.map((s) => this.formatStudent(s)),
      meta: createPaginationMeta(page, pageSize, total),
    };
  }

  async createStudent(tenantId: string, dto: StudentCreateDto) {
    let admissionNo = String(dto.admissionNo || '').trim();
    if (!admissionNo || admissionNo.toUpperCase() === 'AUTO') {
      const next = await this.getNextAdmissionNo(tenantId);
      admissionNo = next.admissionNo;
    }

    // 1. Check duplicate admissionNo
    const existing = await this.prisma.saasStudent.findFirst({
      where: { tenantId, admissionNo },
    });
    if (existing) {
      throw new DomainError('DUPLICATE_ENTRY', `Student with Student ID '${admissionNo}' already exists`);
    }

    // 2. Check subscription limits
    const sub = await this.prisma.subscription.findFirst({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });
    if (sub && sub.limits) {
      const limits = sub.limits as any;
      if (limits.students) {
        const count = await this.prisma.saasStudent.count({ where: { tenantId } });
        if (count >= limits.students) {
          throw new DomainError('PLAN_LIMIT_REACHED', 'Student limit for current plan reached');
        }
      }
    }

    // 3. Resolve class, section, and session
    let className = 'Class';
    let sectionName = 'A';

    const cls = await this.prisma.schoolClass.findFirst({
      where: { id: dto.classId, tenantId },
      include: { sections: true },
    });
    if (cls) {
      className = cls.name;
      const sec = Array.isArray(cls.sections) ? cls.sections.find((s: any) => s.id === dto.sectionId) : undefined;
      if (sec) sectionName = sec.name;
    }

    const activeSession = await this.resolveCurrentSession(tenantId, dto.sessionId);
    const fullName = `${dto.firstName} ${dto.lastName || ''}`.trim();
    const studentId = await this.idGen.nextId('STD', tenantId);
    const cleanEmail = dto.email && dto.email.trim() ? dto.email.trim() : null;
    const resolvedPhoto = dto.photoUrl || dto.photoFileId || null;

    // Upload initial step-5 KYC documents if provided
    const initialDocsMeta = await this.saveInitialDocuments(tenantId, studentId, dto.initialDocuments);

    const student = await this.prisma.saasStudent.create({
      data: {
        id: studentId,
        tenantId,
        admissionNo,
        rollNo: dto.rollNo || null,
        firstName: dto.firstName,
        lastName: dto.lastName || '',
        fullName,
        email: cleanEmail,
        gender: dto.gender,
        dob: dto.dob,
        bloodGroup: dto.bloodGroup || null,
        classId: dto.classId,
        className,
        sectionId: dto.sectionId,
        sectionName,
        sessionId: activeSession?.id || dto.sessionId || null,
        isPromoted: false,
        admissionDate: dto.admissionDate,
        status: dto.status || 'ACTIVE',
        photoUrl: resolvedPhoto,
        address: (dto.address as any) ?? undefined,
        category: dto.category || 'GENERAL',
        guardians: dto.guardians || [],
        extendedProfile: (dto.extendedProfile as any) ?? undefined,
        attendancePercent: 0,
        feeDue: 0,
        documents: initialDocsMeta,
      },
    });

    if (activeSession) {
      await this.upsertEnrollmentRecord(tenantId, {
        studentId,
        sessionId: activeSession.id,
        sessionName: activeSession.name,
        classId: dto.classId,
        className,
        sectionId: dto.sectionId,
        sectionName,
        rollNo: dto.rollNo || null,
        status: 'ACTIVE',
      });
    }

    // 4. Optional automatic fee line assignment from class fee structure
    let assignedFeeTotal = 0;
    if (dto.autoAssignFees) {
      assignedFeeTotal = await this.autoAssignClassFeeLines(tenantId, studentId, dto.classId);
    }

    const tenant = await (this.prisma.tenant?.findFirst({ where: { id: tenantId }, select: { name: true, slug: true } }) ??
      Promise.resolve(null));

    // 5. Parent / Student portal account provisioning (defaults ON when valid email is present unless explicitly disabled)
    const { guardians, portalEmailedSet, portalProvisioning } = await this.provisionStudentAndGuardianLogins(tenantId, {
      studentId,
      studentName: fullName,
      admissionNo,
      studentEmail: cleanEmail,
      guardiansRaw: Array.isArray(student.guardians) ? (student.guardians as any[]) : [],
      extendedProfile: dto.extendedProfile as any,
      createGuardianLogin: dto.createGuardianLogin,
      createStudentLogin: dto.createStudentLogin,
      defaultGuardianOnValidEmail: true,
      schoolName: tenant?.name,
      schoolSlug: tenant?.slug,
    });

    if (this.mailService) {
      const emails = Array.from(
        new Set(
          guardians
            .map((g) => (g?.email ? String(g.email).trim().toLowerCase() : ''))
            .filter((e) => e.includes('@') && !portalEmailedSet.has(e)),
        ),
      );
      if (emails.length > 0) {
        await Promise.allSettled(
          emails.map((to) =>
            this.mailService!.sendNotificationEmail({
              tenantId,
              to,
              schoolName: tenant?.name,
              badgeText: 'Admission Confirmed',
              subject: `Admission Confirmation: ${student.fullName} (${student.admissionNo})`,
              heading: `Welcome to ${tenant?.name || 'Our School'}`,
              body: `Dear Parent / Guardian,\n\nWe are pleased to confirm the enrollment of ${student.fullName} in ${className} (${sectionName}).\n\nStudent ID: ${student.admissionNo}\nEnrollment Date: ${student.admissionDate}`,
            }),
          ),
        );
      }
    }

    const formatted = this.formatStudent({ ...student, feeDue: assignedFeeTotal > 0 ? assignedFeeTotal : student.feeDue });
    return {
      ...formatted,
      portalProvisioning,
    };
  }

  async getStudentById(tenantId: string, studentId: string) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const [attRecords, feeLines, payments, marks, exams, incidents, enrollments, leaves] = await Promise.all([
      this.prisma.saasStudentAttendance?.findMany({
        where: { tenantId, studentId },
        select: { date: true, status: true },
        orderBy: { date: 'desc' },
      }) ?? Promise.resolve([]),
      this.prisma.saasStudentFeeLine?.findMany({
        where: { tenantId, studentId },
        orderBy: { dueDate: 'asc' },
      }) ?? Promise.resolve([]),
      this.prisma.saasFeePayment?.findMany({
        where: { tenantId, studentId, status: { not: 'REFUNDED' } },
        orderBy: { paidAt: 'desc' },
      }) ?? Promise.resolve([]),
      this.prisma.saasExamMarks?.findMany({
        where: { tenantId, studentId },
        take: 15,
      }) ?? Promise.resolve([]),
      this.prisma.saasExam?.findMany({
        where: { tenantId },
        select: { id: true, name: true },
      }) ?? Promise.resolve([]),
      this.getStudentIncidents(tenantId, studentId).then((r) => r.items).catch(() => []),
      this.prisma.saasStudentEnrollment?.findMany({
        where: { tenantId, studentId },
        orderBy: { createdAt: 'desc' },
      })?.catch(() => []) ?? Promise.resolve([]),
      this.prisma.saasStudentLeave?.findMany({
        where: { tenantId, studentId },
        orderBy: { createdAt: 'desc' },
      })?.catch(() => []) ?? Promise.resolve([]),
    ]);

    const present = attRecords.filter((a: any) => a.status === 'PRESENT').length;
    const absent = attRecords.filter((a: any) => a.status === 'ABSENT').length;
    const late = attRecords.filter((a: any) => a.status === 'LATE' || a.status === 'HALF_DAY').length;
    const totalAtt = attRecords.length;
    const attPct = totalAtt > 0 ? Math.round(((present + late) / totalAtt) * 1000) / 10 : Number(student.attendancePercent) || 0;

    const lineDue = feeLines.reduce((sum: number, l: any) => sum + Number(l.balance || 0), 0);
    const totalDue = lineDue > 0 ? lineDue : Number(student.feeDue) || 0;
    const totalPaidFromPayments = payments.reduce((sum: number, p: any) => sum + Number(p.amount || 0), 0);
    const totalPaidFromLines = feeLines.reduce((sum: number, l: any) => sum + Number(l.paid || 0), 0);
    const totalPaid = totalPaidFromPayments || totalPaidFromLines;

    const examNameMap = new Map(exams.map((e: any) => [e.id, e.name]));
    const marksByExam = new Map<string, { sum: number; count: number }>();
    for (const m of marks) {
      if (m.isAbsent || m.marks == null) continue;
      const prev = marksByExam.get(m.examId) || { sum: 0, count: 0 };
      marksByExam.set(m.examId, { sum: prev.sum + Number(m.marks), count: prev.count + 1 });
    }
    const recentResults = Array.from(marksByExam.entries()).map(([examId, agg]) => ({
      examId,
      examName: examNameMap.get(examId) || 'Examination',
      percentage: agg.count > 0 ? Math.round(agg.sum / agg.count) : 0,
    }));

    const documents = Array.isArray(student.documents) ? student.documents : [];

    // Detect potential siblings sharing primary guardian phone/email
    const guardians = Array.isArray(student.guardians) ? (student.guardians as any[]) : [];
    const guardianPhones = new Set(guardians.map((g) => String(g?.phone || '').replace(/\D/g, '')).filter((p) => p.length >= 6));
    const guardianEmails = new Set(guardians.map((g) => String(g?.email || '').trim().toLowerCase()).filter((e) => e.includes('@')));
    let siblings: any[] = [];
    if (guardianPhones.size > 0 || guardianEmails.size > 0) {
      const peers = await (this.prisma.saasStudent.findMany({
        where: { tenantId, id: { not: studentId } },
        select: { id: true, fullName: true, admissionNo: true, className: true, sectionName: true, guardians: true, status: true },
        take: 250,
      }) ?? Promise.resolve([]));
      siblings = (peers || [])
        .filter((peer: any) => {
          const pGuardians = Array.isArray(peer.guardians) ? peer.guardians : [];
          return pGuardians.some((pg: any) => {
            const ph = String(pg?.phone || '').replace(/\D/g, '');
            const em = String(pg?.email || '').trim().toLowerCase();
            return (ph.length >= 6 && guardianPhones.has(ph)) || (em.includes('@') && guardianEmails.has(em));
          });
        })
        .map((peer: any) => ({
          id: peer.id,
          fullName: peer.fullName,
          admissionNo: peer.admissionNo,
          className: peer.className,
          sectionName: peer.sectionName,
          status: peer.status,
        }));
    }

    // Build chronological student activity timeline from live records
    const recentActivities: Array<{ id: string; category: string; title: string; time: string; status: 'good' | 'warning' | 'info'; badge?: string }> = [];
    for (const r of recentResults) {
      recentActivities.push({
        id: `exam-${r.examId}`,
        category: 'ACADEMICS',
        title: `Completed ${r.examName} assessment`,
        time: 'Published Result',
        status: r.percentage >= 75 ? 'good' : r.percentage >= 50 ? 'info' : 'warning',
        badge: `${r.percentage}%`,
      });
    }
    for (const inc of (incidents || []).slice(0, 4)) {
      recentActivities.push({
        id: `inc-${inc.id}`,
        category: 'BEHAVIOR',
        title: `${inc.type}: ${inc.title}`,
        time: inc.date,
        status: inc.type === 'Merit' ? 'good' : 'warning',
        badge: `${inc.points > 0 ? '+' : ''}${inc.points} pts`,
      });
    }
    for (const pay of (payments || []).slice(0, 4)) {
      recentActivities.push({
        id: `pay-${pay.id}`,
        category: 'FEES',
        title: `Fee receipt ${pay.receiptNo} recorded (${pay.mode})`,
        time: pay.paidAt ? new Date(pay.paidAt).toISOString().split('T')[0] : '',
        status: 'good',
        badge: `₹${Number(pay.amount || 0).toLocaleString()}`,
      });
    }
    for (const lv of (leaves || []).slice(0, 3)) {
      recentActivities.push({
        id: `lv-${lv.id}`,
        category: 'LEAVE',
        title: `Leave request (${lv.fromDate} → ${lv.toDate}): ${lv.reason}`,
        time: lv.status,
        status: lv.status === 'APPROVED' ? 'good' : lv.status === 'REJECTED' ? 'warning' : 'info',
        badge: lv.status,
      });
    }
    if (student.admissionDate) {
      recentActivities.push({
        id: `adm-${student.id}`,
        category: 'ENROLLMENT',
        title: `Admitted to ${student.className} - ${student.sectionName} (${student.admissionNo})`,
        time: student.admissionDate,
        status: 'info',
        badge: student.status,
      });
    }

    return {
      student: this.formatStudent(student),
      attendanceSummary: {
        present,
        absent,
        late,
        percent: attPct,
      },
      feeSummary: {
        totalDue,
        totalPaid,
      },
      feeLines: feeLines.map((l: any) => ({
        id: l.id,
        categoryName: l.categoryName,
        period: l.period,
        dueDate: l.dueDate,
        amount: Number(l.amount || 0),
        concession: Number(l.concession || 0),
        paid: Number(l.paid || 0),
        balance: Number(l.balance || 0),
        status: l.status,
      })),
      recentPayments: payments.slice(0, 10).map((p: any) => ({
        id: p.id,
        receiptNo: p.receiptNo,
        amount: Number(p.amount || 0),
        mode: p.mode,
        paidAt: p.paidAt,
      })),
      recentResults,
      recentActivities,
      enrollmentHistory: enrollments,
      leaveRequests: leaves,
      siblings,
      documents,
    };
  }

  async updateStudent(tenantId: string, studentId: string, dto: StudentUpdateDto) {
    const existing = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!existing) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const updateData: any = {};
    if (dto.admissionNo !== undefined && dto.admissionNo.trim()) updateData.admissionNo = dto.admissionNo.trim();
    if (dto.firstName) updateData.firstName = dto.firstName;
    if (dto.lastName !== undefined) updateData.lastName = dto.lastName;
    if (dto.firstName || dto.lastName !== undefined) {
      const f = dto.firstName || existing.firstName;
      const l = dto.lastName !== undefined ? dto.lastName : existing.lastName;
      updateData.fullName = `${f} ${l}`.trim();
    }
    if (dto.email !== undefined) updateData.email = dto.email && dto.email.trim() ? dto.email.trim() : null;
    if (dto.gender) updateData.gender = dto.gender;
    if (dto.dob) updateData.dob = dto.dob;
    if (dto.bloodGroup !== undefined) updateData.bloodGroup = dto.bloodGroup;
    if (dto.rollNo !== undefined) updateData.rollNo = dto.rollNo;
    if (dto.category) updateData.category = dto.category;
    if (dto.admissionDate) updateData.admissionDate = dto.admissionDate;
    if (dto.status) updateData.status = dto.status;
    if (dto.sessionId !== undefined) updateData.sessionId = dto.sessionId;
    if (dto.photoUrl !== undefined || dto.photoFileId !== undefined) {
      updateData.photoUrl = dto.photoUrl ?? dto.photoFileId ?? null;
    }
    if (dto.address) updateData.address = dto.address;
    if (dto.guardians) updateData.guardians = dto.guardians;
    if (dto.extendedProfile) {
      const currentExt = (existing.extendedProfile && typeof existing.extendedProfile === 'object')
        ? (existing.extendedProfile as Record<string, any>)
        : {};
      updateData.extendedProfile = {
        ...currentExt,
        ...dto.extendedProfile,
      };
    }

    if (dto.classId && dto.classId !== existing.classId) {
      const cls = await this.prisma.schoolClass.findFirst({
        where: { id: dto.classId, tenantId },
      });
      if (cls) {
        updateData.classId = cls.id;
        updateData.className = cls.name;
      }
    }

    if (dto.sectionId && dto.sectionId !== existing.sectionId) {
      const sec = await this.prisma.classSection.findFirst({
        where: { id: dto.sectionId, tenantId },
      });
      if (sec) {
        updateData.sectionId = sec.id;
        updateData.sectionName = sec.name;
      }
    }

    if (Array.isArray(dto.initialDocuments) && dto.initialDocuments.length > 0) {
      const existingDocs = Array.isArray(existing.documents) ? existing.documents : [];
      const addedDocs = await this.saveInitialDocuments(tenantId, studentId, dto.initialDocuments);
      updateData.documents = [...existingDocs, ...addedDocs];
    }

    const updated = await this.prisma.saasStudent.update({
      where: { id: studentId },
      data: updateData,
    });

    if (updated.sessionId && (dto.classId || dto.sectionId || dto.rollNo !== undefined)) {
      await this.upsertEnrollmentRecord(tenantId, {
        studentId,
        sessionId: updated.sessionId,
        sessionName: updated.sessionId,
        classId: updated.classId,
        className: updated.className,
        sectionId: updated.sectionId,
        sectionName: updated.sectionName,
        rollNo: updated.rollNo,
        status: updated.status,
      });
    }

    let portalProvisioning = {
      guardianAccountCreated: false,
      guardianEmailSent: false,
      studentAccountCreated: false,
      warnings: [] as string[],
    };

    if (
      dto.createGuardianLogin === true ||
      dto.createStudentLogin === true ||
      (Array.isArray(dto.guardians) && dto.guardians.some((g: any) => g?.createLogin === true))
    ) {
      const tenant = await (this.prisma.tenant?.findFirst({
        where: { id: tenantId },
        select: { name: true, slug: true },
      }) ?? Promise.resolve(null));
      const provisioned = await this.provisionStudentAndGuardianLogins(tenantId, {
        studentId,
        studentName: updated.fullName,
        admissionNo: updated.admissionNo,
        studentEmail: updated.email || null,
        guardiansRaw: Array.isArray(updated.guardians) ? (updated.guardians as any[]) : [],
        extendedProfile: updated.extendedProfile as any,
        createGuardianLogin: dto.createGuardianLogin,
        createStudentLogin: dto.createStudentLogin,
        defaultGuardianOnValidEmail: false,
        schoolName: tenant?.name,
        schoolSlug: tenant?.slug,
      });
      portalProvisioning = provisioned.portalProvisioning;
    }

    return {
      ...this.formatStudent(updated),
      portalProvisioning,
    };
  }

  async updateStatus(tenantId: string, studentId: string, dto: StudentStatusDto) {
    const existing = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!existing) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const currentExt = (existing.extendedProfile && typeof existing.extendedProfile === 'object')
      ? (existing.extendedProfile as Record<string, any>)
      : {};
    const updated = await this.prisma.saasStudent.update({
      where: { id: studentId },
      data: {
        status: dto.status,
        extendedProfile: {
          ...currentExt,
          statusMeta: {
            reason: dto.reason || null,
            effectiveDate: dto.effectiveDate || new Date().toISOString().split('T')[0],
            updatedAt: new Date().toISOString(),
          },
        },
      },
    });

    return this.formatStudent(updated);
  }

  async bulkUpdateStatus(tenantId: string, dto: StudentBulkStatusDto) {
    const result = await this.prisma.saasStudent.updateMany({
      where: { tenantId, id: { in: dto.studentIds } },
      data: { status: dto.status },
    });
    return {
      updatedCount: result?.count ?? dto.studentIds.length,
      status: dto.status,
    };
  }

  async deleteStudent(tenantId: string, studentId: string, permanent = true) {
    const existing = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!existing) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    if (!permanent) {
      await this.prisma.saasStudent.update({
        where: { id: studentId },
        data: { status: 'INACTIVE' },
      });
      return { archived: true };
    }

    await Promise.allSettled([
      this.prisma.saasStudentFile?.deleteMany({ where: { tenantId, studentId } }) ?? Promise.resolve(),
      this.prisma.saasStudentEnrollment?.deleteMany({ where: { tenantId, studentId } }) ?? Promise.resolve(),
    ]);

    await this.prisma.saasStudent.delete({
      where: { id: studentId },
    });
    return { deleted: true };
  }

  async uploadDocument(tenantId: string, studentId: string, dto: StudentDocumentUploadDto) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const docId = await this.idGen.nextId('DOC', tenantId);
    const fileData = dto.fileData || (typeof dto.file === 'string' ? dto.file : undefined);
    const doc = await this.saveStudentDocumentInternal(tenantId, studentId, docId, {
      name: dto.name,
      type: dto.type,
      mimeType: dto.mimeType,
      sizeBytes: dto.sizeBytes,
      fileData,
    });

    const currentDocs = Array.isArray(student.documents) ? student.documents : [];
    await this.prisma.saasStudent.update({
      where: { id: studentId },
      data: { documents: [...currentDocs, doc] },
    });

    return doc;
  }

  async downloadStudentDocument(tenantId: string, studentId: string, docId: string) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const stored = await (this.prisma.saasStudentFile?.findFirst({
      where: { id: docId, studentId, tenantId },
    }) ?? Promise.resolve(null));

    if (stored) {
      return {
        fileName: stored.name.replace(/[^a-zA-Z0-9._-]/g, '_'),
        mimeType: stored.mimeType || 'application/octet-stream',
        buffer: Buffer.from(stored.contentBase64, 'base64'),
      };
    }

    const docs = Array.isArray(student.documents) ? (student.documents as any[]) : [];
    const meta = docs.find((d) => String(d?.id) === String(docId));
    if (!meta) {
      throw new DomainError('NOT_FOUND', 'Document not found');
    }

    return {
      fileName: String(meta.name || 'document.txt').replace(/[^a-zA-Z0-9._-]/g, '_'),
      mimeType: 'text/plain; charset=utf-8',
      buffer: Buffer.from(`Student: ${student.fullName} (${student.admissionNo})\nDocument: ${meta.name}\nUploaded: ${meta.uploadedAt || '-'}\n`, 'utf8'),
    };
  }

  async deleteStudentDocument(tenantId: string, studentId: string, docId: string) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    await (this.prisma.saasStudentFile?.deleteMany({
      where: { id: docId, studentId, tenantId },
    }) ?? Promise.resolve());

    const currentDocs = Array.isArray(student.documents) ? student.documents : [];
    const filtered = currentDocs.filter((d: any) => String(d?.id) !== String(docId));
    await this.prisma.saasStudent.update({
      where: { id: studentId },
      data: { documents: filtered },
    });
    return { success: true };
  }

  private async ensureIncidentsTable() {
    try {
      await this.prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS saas_student_incidents (
          id VARCHAR(64) PRIMARY KEY,
          tenant_id VARCHAR(64) NOT NULL,
          student_id VARCHAR(64) NOT NULL,
          title VARCHAR(255) NOT NULL,
          description TEXT DEFAULT '',
          type VARCHAR(30) DEFAULT 'Merit',
          points INT DEFAULT 0,
          reported_by VARCHAR(150) DEFAULT 'Admin',
          date VARCHAR(30) NOT NULL,
          created_at TIMESTAMP DEFAULT NOW()
        );
      `);
    } catch {
      // safe no-op in mocked unit tests
    }
  }

  async getStudentIncidents(tenantId: string, studentId: string) {
    await this.ensureIncidentsTable();
    const rows = await this.prisma.$queryRawUnsafe<any[]>(
      `SELECT id, student_id as "studentId", title, description, type, points,
              reported_by as "reportedBy", date, created_at as "createdAt"
       FROM saas_student_incidents
       WHERE tenant_id = $1 AND student_id = $2
       ORDER BY date DESC, created_at DESC`,
      tenantId,
      studentId,
    ).catch(() => []);
    return { items: rows || [] };
  }

  async createStudentIncident(tenantId: string, studentId: string, reportedBy: string, body: any) {
    assertTenantId(tenantId);
    if (this.prisma.saasStudent?.findFirst) {
      const student = await this.prisma.saasStudent.findFirst({
        where: { id: studentId, tenantId },
        select: { id: true },
      });
      if (!student) {
        throw new DomainError('NOT_FOUND', 'Student not found');
      }
    }
    await this.ensureIncidentsTable();
    const id = await this.idGen.nextId('INC', tenantId);
    const type = body.type === 'Demerit' ? 'Demerit' : 'Merit';
    const rawPts = Math.abs(Number(body.points || (type === 'Merit' ? 5 : 5)));
    const points = type === 'Demerit' ? -rawPts : rawPts;
    const date = body.date || new Date().toISOString().split('T')[0];

    await this.prisma.$executeRawUnsafe(
      `INSERT INTO saas_student_incidents (id, tenant_id, student_id, title, description, type, points, reported_by, date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      id,
      tenantId,
      studentId,
      String(body.title || 'Behavioral Note').trim(),
      String(body.description || '').trim(),
      type,
      points,
      String(body.reportedBy || reportedBy || 'Admin'),
      date,
    );

    return { id, studentId, title: body.title, description: body.description || '', type, points, reportedBy: body.reportedBy || reportedBy || 'Admin', date };
  }

  async deleteStudentIncident(tenantId: string, studentId: string, incidentId: string) {
    assertTenantId(tenantId);
    if (this.prisma.saasStudent?.findFirst) {
      const student = await this.prisma.saasStudent.findFirst({
        where: { id: studentId, tenantId },
        select: { id: true },
      });
      if (!student) {
        throw new DomainError('NOT_FOUND', 'Student not found');
      }
    }
    await this.ensureIncidentsTable();
    await this.prisma.$executeRawUnsafe(
      `DELETE FROM saas_student_incidents WHERE id = $1 AND student_id = $2 AND tenant_id = $3`,
      incidentId,
      studentId,
      tenantId,
    );
    return { success: true };
  }

  async promoteStudents(tenantId: string, dto: StudentPromoteDto) {
    assertTenantId(tenantId);
    let succeeded = 0;
    let failed = 0;
    const errors: any[] = [];
    let carriedForwardStudents = 0;
    let carriedForwardTotal = 0;
    let priorDuesExcludedStudents = 0;
    let priorDuesExcludedTotal = 0;

    const isGraduateAction =
      dto.action === 'GRADUATE' ||
      String(dto.toClassId || '').toUpperCase() === 'GRADUATED' ||
      String(dto.toClassId || '').toUpperCase() === 'ALUMNI';

    const targetSession = await this.resolveCurrentSession(tenantId, dto.toSessionId);
    const resolvedToSessionId = targetSession?.id || dto.toSessionId;
    const resolvedToSessionName = targetSession?.name || dto.toSessionId;

    const openLinesByStudent = new Map<string, any[]>();
    if (dto.carryForwardDues !== undefined && typeof this.prisma.saasStudentFeeLine?.findMany === 'function') {
      const feeLines = await this.prisma.saasStudentFeeLine
        .findMany({
          where: {
            tenantId,
            studentId: dto.studentIds.length === 1 ? dto.studentIds[0] : ({ in: dto.studentIds } as any),
            balance: { gt: 0 },
          },
        })
        .catch(() => []);
      for (const line of feeLines || []) {
        if (line?.tenantId && line.tenantId !== tenantId) continue;
        if (!dto.studentIds.includes(line?.studentId)) continue;
        if (Number(line?.balance || 0) <= 0) continue;
        const arr = openLinesByStudent.get(line.studentId) || [];
        arr.push(line);
        openLinesByStudent.set(line.studentId, arr);
      }
    }

    const resolvePromotionDuePatch = async (student: any, graduateMode: boolean): Promise<Record<string, any>> => {
      if (dto.carryForwardDues === undefined) return {};
      const studentOpenLines = openLinesByStudent.get(student.id) || [];
      const openLinesBalance = studentOpenLines.reduce((sum, l) => sum + Number(l.balance || 0), 0);
      const effectiveDue = openLinesBalance > 0 ? openLinesBalance : Math.max(0, Number(student.feeDue || 0));
      const currentExt =
        student.extendedProfile && typeof student.extendedProfile === 'object'
          ? (student.extendedProfile as Record<string, any>)
          : {};
      const nowIso = new Date().toISOString();

      if (dto.carryForwardDues === true) {
        if (effectiveDue <= 0) return {};
        carriedForwardStudents++;
        carriedForwardTotal += effectiveDue;

        const linkedLineIds = studentOpenLines.map((l) => l.id);
        if (studentOpenLines.length === 0 && typeof this.prisma.saasStudentFeeLine?.create === 'function') {
          const lineId = await this.idGen.nextId('FLN', tenantId);
          await this.prisma.saasStudentFeeLine.create({
            data: {
              id: lineId,
              tenantId,
              studentId: student.id,
              structureId: null,
              categoryName: 'Carried Forward Dues',
              period: resolvedToSessionName,
              dueDate: nowIso.split('T')[0],
              amount: effectiveDue,
              concession: 0,
              lateFee: 0,
              paid: 0,
              balance: effectiveDue,
              status: 'PENDING',
            },
          });
          linkedLineIds.push(lineId);
        }

        return {
          feeDue: effectiveDue,
          extendedProfile: {
            ...currentExt,
            carriedForwardDues: {
              fromSessionId: student.sessionId || dto.fromSessionId || null,
              toSessionId: resolvedToSessionId,
              toSessionName: resolvedToSessionName,
              amount: effectiveDue,
              lineIds: linkedLineIds,
              carriedAt: nowIso,
            },
          },
        };
      }

      if (!graduateMode && (effectiveDue > 0 || studentOpenLines.length > 0)) {
        priorDuesExcludedStudents++;
        priorDuesExcludedTotal += effectiveDue;
        if (studentOpenLines.length > 0) {
          if (typeof (this.prisma.saasStudentFeeLine as any).updateMany === 'function') {
            await (this.prisma.saasStudentFeeLine as any).updateMany({
              where: { tenantId, studentId: student.id, balance: { gt: 0 } },
              data: { status: 'PRIOR_SESSION', balance: 0 },
            });
          } else if (typeof (this.prisma.saasStudentFeeLine as any).update === 'function') {
            await Promise.all(
              studentOpenLines.map((line) =>
                (this.prisma.saasStudentFeeLine as any).update({
                  where: { id: line.id },
                  data: { status: 'PRIOR_SESSION', balance: 0 },
                }),
              ),
            );
          }
        }
        return {
          feeDue: 0,
          extendedProfile: {
            ...currentExt,
            priorSessionDues: {
              fromSessionId: student.sessionId || dto.fromSessionId || null,
              toSessionId: resolvedToSessionId,
              toSessionName: resolvedToSessionName,
              excludedAmount: effectiveDue,
              lineIds: studentOpenLines.map((l) => l.id),
              excludedAt: nowIso,
            },
          },
        };
      }

      return {};
    };

    const targetClass = !isGraduateAction
      ? await this.prisma.schoolClass.findFirst({
          where: { id: dto.toClassId, tenantId },
          include: { sections: true },
        })
      : null;

    const explicitTargetSec = !isGraduateAction && dto.toSectionId
      ? await this.prisma.classSection.findFirst({
          where: { id: dto.toSectionId, tenantId },
        })
      : null;

    // Pre-calculate existing roll numbers in target class/section if reassigning roll numbers
    const nextRollCounterBySection = new Map<string, number>();

    for (const studentId of dto.studentIds) {
      try {
        const student = await this.prisma.saasStudent.findFirst({
          where: { id: studentId, tenantId },
        });
        if (!student) {
          failed++;
          errors.push({ studentId, error: 'Student not found' });
          continue;
        }

        if (isGraduateAction) {
          const duePatch = await resolvePromotionDuePatch(student, true);
          await this.prisma.saasStudent.update({
            where: { id: studentId },
            data: {
              status: 'ALUMNI',
              isPromoted: true,
              sessionId: resolvedToSessionId,
              ...duePatch,
            },
          });
          await this.upsertEnrollmentRecord(tenantId, {
            studentId,
            sessionId: student.sessionId || dto.fromSessionId || 'PREVIOUS',
            sessionName: dto.fromSessionId || student.sessionId || 'Previous',
            classId: student.classId,
            className: student.className,
            sectionId: student.sectionId,
            sectionName: student.sectionName,
            rollNo: student.rollNo,
            status: 'ALUMNI',
            promotedAt: new Date(),
          });
          succeeded++;
          continue;
        }

        if (dto.action === 'RETAIN') {
          const duePatch = await resolvePromotionDuePatch(student, false);
          await this.prisma.saasStudent.update({
            where: { id: studentId },
            data: {
              sessionId: resolvedToSessionId,
              isPromoted: false,
              ...duePatch,
            },
          });
          await this.upsertEnrollmentRecord(tenantId, {
            studentId,
            sessionId: resolvedToSessionId,
            sessionName: resolvedToSessionName,
            classId: student.classId,
            className: student.className,
            sectionId: student.sectionId,
            sectionName: student.sectionName,
            rollNo: student.rollNo,
            status: 'RETAINED',
          });
          succeeded++;
          continue;
        }

        if (targetClass) {
          let targetSec = explicitTargetSec;
          if (!targetSec) {
            const classSections = Array.isArray((targetClass as any).sections) ? (targetClass as any).sections : [];
            if (dto.allotSameSection !== false) {
              targetSec =
                classSections.find(
                  (sec: any) => String(sec.name).toLowerCase() === String(student.sectionName).toLowerCase(),
                ) || classSections[0] || null;
            } else {
              targetSec = classSections[0] || null;
            }
          }

          const resolvedSectionId = targetSec?.id || student.sectionId;
          const resolvedSectionName = targetSec?.name || student.sectionName;

          let nextRollNo = student.rollNo;
          if (dto.allotSameRoll === false) {
            const secKey = `${targetClass.id}:${resolvedSectionId}`;
            if (!nextRollCounterBySection.has(secKey)) {
              const existingCount = await this.prisma.saasStudent.count({
                where: { tenantId, classId: targetClass.id, sectionId: resolvedSectionId },
              });
              nextRollCounterBySection.set(secKey, existingCount + 1);
            }
            const rollNum = nextRollCounterBySection.get(secKey)!;
            nextRollCounterBySection.set(secKey, rollNum + 1);
            nextRollNo = String(rollNum).padStart(2, '0');
          }

          // Mark previous session enrollment as PROMOTED
          if (student.sessionId || dto.fromSessionId) {
            await this.upsertEnrollmentRecord(tenantId, {
              studentId,
              sessionId: student.sessionId || dto.fromSessionId!,
              sessionName: dto.fromSessionId || student.sessionId!,
              classId: student.classId,
              className: student.className,
              sectionId: student.sectionId,
              sectionName: student.sectionName,
              rollNo: student.rollNo,
              status: 'PROMOTED',
              promotedAt: new Date(),
            });
          }

          const duePatch = await resolvePromotionDuePatch(student, false);
          await this.prisma.saasStudent.update({
            where: { id: studentId },
            data: {
              classId: targetClass.id,
              className: targetClass.name,
              sectionId: resolvedSectionId,
              sectionName: resolvedSectionName,
              sessionId: resolvedToSessionId,
              isPromoted: true,
              rollNo: nextRollNo,
              ...duePatch,
            },
          });

          await this.upsertEnrollmentRecord(tenantId, {
            studentId,
            sessionId: resolvedToSessionId,
            sessionName: resolvedToSessionName,
            classId: targetClass.id,
            className: targetClass.name,
            sectionId: resolvedSectionId,
            sectionName: resolvedSectionName,
            rollNo: nextRollNo,
            status: 'ACTIVE',
          });
        }
        succeeded++;
      } catch (err: any) {
        failed++;
        errors.push({ studentId, error: err.message });
      }
    }

    return {
      total: dto.studentIds.length,
      succeeded,
      failed,
      errors,
      ...(dto.carryForwardDues !== undefined
        ? {
            carryForwardDues: dto.carryForwardDues,
            carriedForwardStudents,
            carriedForwardTotal,
            priorDuesExcludedStudents,
            priorDuesExcludedTotal,
          }
        : {}),
    };
  }

  async autoAssignRollNumbers(tenantId: string, dto: StudentAutoRollDto) {
    const where: any = { tenantId, classId: dto.classId, status: 'ACTIVE' };
    if (dto.sectionId) where.sectionId = dto.sectionId;

    const students = await this.prisma.saasStudent.findMany({
      where,
      orderBy: dto.sortBy === 'ADMISSION_NO' ? { admissionNo: 'asc' } : { fullName: 'asc' },
    });

    let counter = dto.startFrom ?? 1;
    const updates = students.map((s) => {
      const numPart = String(counter).padStart(dto.padDigits ?? 2, '0');
      const rollNo = dto.prefix ? `${dto.prefix}${numPart}` : numPart;
      counter++;
      return { studentId: s.id, fullName: s.fullName, rollNo };
    });

    await Promise.all(
      updates.map((u) =>
        this.prisma.saasStudent.update({
          where: { id: u.studentId },
          data: { rollNo: u.rollNo },
        }),
      ),
    );

    return {
      updatedCount: updates.length,
      items: updates,
    };
  }

  async decideStudentLeave(
    tenantId: string,
    studentId: string,
    leaveId: string,
    decidedBy: string,
    dto: StudentLeaveDecisionDto,
  ) {
    const safeTenantId = assertTenantId(tenantId);
    const existing = await this.prisma.saasStudentLeave?.findFirst({
      where: { id: leaveId, studentId, tenantId: safeTenantId },
    });
    if (!existing) {
      throw new DomainError('NOT_FOUND', 'Student leave request not found');
    }

    const updated = await this.prisma.saasStudentLeave.update({
      where: { id: leaveId },
      data: {
        status: dto.status,
        decidedBy,
        decidedAt: new Date(),
        decisionNote: dto.decisionNote || null,
      },
    });

    await syncStudentLeaveApproval(
      this.prisma,
      safeTenantId,
      existing,
      dto.status,
      decidedBy,
      dto.decisionNote || null,
    );

    const [student, resolvedParentIds] = await Promise.all([
      this.prisma.saasStudent?.findFirst
        ? this.prisma.saasStudent
            .findFirst({ where: { id: studentId, tenantId: safeTenantId }, select: { id: true, fullName: true } })
            .catch(() => null)
        : Promise.resolve(null),
      resolveTargetUserIds(this.prisma, safeTenantId, {
        targetAudience: 'PARENTS',
        studentIds: [studentId],
      }).catch(() => []),
    ]);

    const targetParentIds = [...resolvedParentIds];
    if (targetParentIds.length === 0 && existing.appliedBy && this.prisma.user?.findFirst) {
      const applicant = await this.prisma.user
        .findFirst({ where: { id: existing.appliedBy, tenantId: safeTenantId } })
        .catch(() => null);
      if (
        applicant &&
        String(applicant.roleKey || '').toUpperCase() === 'PARENT' &&
        (!applicant.status || String(applicant.status).toUpperCase() === 'ACTIVE')
      ) {
        targetParentIds.push(applicant.id);
      }
    }

    if (targetParentIds.length > 0) {
      const studentName = student?.fullName || 'your child';
      const noteText = dto.decisionNote ? ` Note: ${dto.decisionNote}` : '';
      await dispatchInAppNotifications(this.prisma, this.idGen, safeTenantId, {
        userIds: targetParentIds,
        title: `Student Leave ${dto.status}`,
        body: `Leave request for ${studentName} (${existing.fromDate} to ${existing.toDate}) was ${dto.status}.${noteText}`,
        type: 'LEAVE',
        link: '/leaves',
      }).catch(() => {});
    }

    return updated;
  }

  async generateTc(tenantId: string, studentId: string, dto: StudentTcGenerateDto) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    if (Number(student.feeDue) > 0 && !dto.overrideDues) {
      throw new DomainError('CONFLICT', 'Cannot generate Transfer Certificate with pending fee dues');
    }

    const year = new Date().getFullYear();
    const seqId = await this.idGen.nextId('TC', tenantId);
    const seqSuffix = seqId.split('-').pop() || '0001';
    const tcNumber = `TC-${year}-${seqSuffix}`;

    const currentExt = (student.extendedProfile && typeof student.extendedProfile === 'object')
      ? (student.extendedProfile as Record<string, any>)
      : {};

    await this.prisma.saasStudent.update({
      where: { id: studentId },
      data: {
        status: 'TRANSFERRED',
        extendedProfile: {
          ...currentExt,
          tcDetails: {
            tcNumber,
            leavingDate: dto.leavingDate,
            reason: dto.reason,
            conduct: dto.conduct || 'GOOD',
            issuedAt: new Date().toISOString(),
          },
        },
      },
    });

    return {
      tcNumber,
      pdfUrl: `/api/documents/pdf/tc/${studentId}?tcNumber=${encodeURIComponent(tcNumber)}&reason=${encodeURIComponent(dto.reason)}`,
    };
  }

  private renderBatchIdCardsBuffer(
    schoolName: string,
    students: any[],
    accentColor = '#4F46E5',
  ): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ size: 'A4', margin: 32, autoFirstPage: false });
      const chunks: Buffer[] = [];
      doc.on('data', (c: Buffer) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const nowYear = new Date().getFullYear();
      const sessionLabel = `Session ${nowYear}-${String(nowYear + 1).slice(-2)}`;
      const cardW = 248;
      const cardH = 345;
      const cols = 2;
      const gapX = 32;
      const gapY = 28;
      const startX = (595.28 - (cols * cardW + gapX)) / 2;
      const startY = 48;

      students.forEach((student, idx) => {
        const slot = idx % 4;
        if (slot === 0) doc.addPage();
        const col = slot % 2;
        const row = Math.floor(slot / 2);
        const cardX = startX + col * (cardW + gapX);
        const cardY = startY + row * (cardH + gapY);

        doc.roundedRect(cardX, cardY, cardW, cardH, 10).lineWidth(1.2).strokeColor(accentColor).fillAndStroke('#FFFFFF', accentColor);
        doc.save();
        doc.roundedRect(cardX, cardY, cardW, 60, 10).fill(accentColor);
        doc.rect(cardX, cardY + 46, cardW, 14).fill(accentColor);
        doc.restore();

        doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(10.5).text(schoolName.toUpperCase(), cardX + 10, cardY + 13, {
          width: cardW - 20,
          align: 'center',
        });
        doc.fillColor('#E0E7FF').font('Helvetica').fontSize(7.5).text(`STUDENT IDENTITY CARD • ${sessionLabel}`, cardX + 10, cardY + 34, {
          width: cardW - 20,
          align: 'center',
        });

        const photoSize = 62;
        const photoX = cardX + (cardW - photoSize) / 2;
        const photoY = cardY + 72;
        doc.roundedRect(photoX, photoY, photoSize, photoSize, 8).lineWidth(1).strokeColor(accentColor).fillAndStroke('#F8FAFC', accentColor);
        doc.fillColor('#94A3B8').font('Helvetica-Bold').fontSize(7).text('PHOTO', photoX, photoY + 26, { width: photoSize, align: 'center' });

        doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(11.5).text(String(student.fullName || 'Student').toUpperCase(), cardX + 12, photoY + photoSize + 10, {
          width: cardW - 24,
          align: 'center',
        });
        doc.fillColor(accentColor).font('Helvetica-Bold').fontSize(8.5).text(`${student.className || '-'} • Sec ${student.sectionName || '-'}`, cardX + 12, photoY + photoSize + 28, {
          width: cardW - 24,
          align: 'center',
        });

        const guardians = Array.isArray(student.guardians) ? (student.guardians as any[]) : [];
        const primaryPhone = guardians[0]?.phone || '-';
        const primaryName = guardians[0]?.name || '-';
        let rowY = photoY + photoSize + 48;
        const fields = [
          ['Student ID', student.admissionNo || student.id],
          ['DOB', student.dob || '-'],
          ['Blood Group', student.bloodGroup || '-'],
          ['Guardian', primaryName],
          ['Emergency', primaryPhone],
        ];
        for (const [label, val] of fields) {
          doc.fillColor('#64748B').font('Helvetica-Bold').fontSize(7.5).text(`${label}:`, cardX + 18, rowY, { width: 72 });
          doc.fillColor('#0F172A').font('Helvetica').fontSize(8).text(String(val), cardX + 92, rowY, { width: cardW - 108 });
          rowY += 16;
        }

        doc.fillColor('#64748B').font('Helvetica').fontSize(6.5).text('If found, kindly return to school office.', cardX + 10, cardY + cardH - 18, {
          width: cardW - 20,
          align: 'center',
        });
      });

      if (students.length === 0) doc.addPage();
      doc.end();
    });
  }

  async generateBatchIdCardsPdf(tenantId: string, dto: StudentIdCardsDto) {
    const [students, tenant] = await Promise.all([
      this.prisma.saasStudent.findMany({
        where: { tenantId, id: { in: dto.studentIds } },
        orderBy: [{ className: 'asc' }, { rollNo: 'asc' }, { fullName: 'asc' }],
      }),
      this.prisma.tenant?.findFirst({ where: { id: tenantId }, select: { name: true } }) ?? Promise.resolve(null),
    ]);
    if (!students || students.length === 0) {
      throw new DomainError('NOT_FOUND', 'No matching students found for ID card generation');
    }

    const schoolName = tenant?.name || 'School Administration';
    const buffer = await this.renderBatchIdCardsBuffer(schoolName, students);
    const fileName = `Student_ID_Cards_${students.length}_Students.pdf`;
    return { buffer, fileName, count: students.length };
  }

  async generateIdCards(tenantId: string, dto: StudentIdCardsDto) {
    assertTenantId(tenantId);
    const batchId = await this.idGen.nextId('IDC', tenantId);
    const { buffer, fileName, count } = await this.generateBatchIdCardsPdf(tenantId, dto);
    // Clean stale entries older than 30 min and cap cache size to prevent memory growth
    const cutoff = Date.now() - 30 * 60 * 1000;
    for (const [k, v] of this.idCardBatchCache.entries()) {
      if (v.createdAt < cutoff) this.idCardBatchCache.delete(k);
    }
    while (this.idCardBatchCache.size >= 100) {
      const oldestKey = this.idCardBatchCache.keys().next().value;
      if (!oldestKey) break;
      this.idCardBatchCache.delete(oldestKey);
    }
    this.idCardBatchCache.set(batchId, { tenantId, buffer, fileName, createdAt: Date.now() });
    return {
      batchId,
      count,
      pdfUrl: `/api/students/id-cards/${batchId}`,
    };
  }

  async getIdCardBatchPdf(tenantId: string, batchId: string) {
    const cached = this.idCardBatchCache.get(batchId);
    if (!cached || cached.tenantId !== tenantId) {
      throw new DomainError('NOT_FOUND', 'Generated ID card batch expired or not found');
    }
    return { buffer: cached.buffer, fileName: cached.fileName };
  }

  async getNextAdmissionNo(tenantId: string) {
    const [count, tenant] = await Promise.all([
      this.prisma.saasStudent.count({ where: { tenantId } }),
      this.prisma.tenant?.findFirst({ where: { id: tenantId }, select: { slug: true, name: true } }) ?? Promise.resolve(null),
    ]);
    const schoolCode = IdGenerator.schoolCodeFromSlug(tenant?.name || tenant?.slug || tenantId);
    let seqNum = count + 1;
    let candidate = `${schoolCode}-${String(seqNum).padStart(4, '0')}`;
    for (let attempt = 0; attempt < 20; attempt++) {
      const clash = await this.prisma.saasStudent.findFirst({
        where: { tenantId, admissionNo: candidate },
        select: { id: true },
      });
      if (!clash) break;
      seqNum += 1;
      candidate = `${schoolCode}-${String(seqNum).padStart(4, '0')}`;
    }
    return {
      studentId: candidate,
      admissionNo: candidate,
    };
  }

  async getStudentClearance(tenantId: string, studentId: string) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const unpaidLines = await this.prisma.saasStudentFeeLine.count({
      where: { tenantId, studentId, balance: { gt: 0 } },
    });

    const feeDue = Number(student.feeDue) || 0;
    return {
      studentId: student.id,
      fullName: student.fullName,
      admissionNo: student.admissionNo,
      className: student.className,
      sectionName: student.sectionName,
      feeDue,
      unpaidLinesCount: unpaidLines,
      cleared: feeDue <= 0 && unpaidLines === 0,
      attendancePercent: Number(student.attendancePercent) || 0,
      admissionDate: student.admissionDate,
      guardians: student.guardians,
    };
  }

  // ----------------------------------------------------
  // ADMISSIONS ENQUIRY PIPELINE
  // ----------------------------------------------------

  private async ensureAdmissionsTable() {
    try {
      await this.prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS saas_admission_enquiries (
          id VARCHAR(64) PRIMARY KEY,
          tenant_id VARCHAR(64) NOT NULL,
          student_name VARCHAR(255) NOT NULL,
          parent_name VARCHAR(255) NOT NULL,
          phone VARCHAR(50) NOT NULL,
          email VARCHAR(255) DEFAULT '',
          target_class_id VARCHAR(64) NOT NULL,
          target_class_name VARCHAR(100) DEFAULT '',
          stage VARCHAR(50) DEFAULT 'ENQUIRY',
          test_score VARCHAR(50) DEFAULT '',
          notes TEXT DEFAULT '',
          converted_student_id VARCHAR(64),
          created_at TIMESTAMP DEFAULT NOW(),
          updated_at TIMESTAMP DEFAULT NOW()
        );
      `);
    } catch {
      // safe no-op in mocked tests
    }
  }

  async getAdmissionEnquiries(tenantId: string) {
    await this.ensureAdmissionsTable();
    const [enquiries, classes, students] = await Promise.all([
      this.prisma.$queryRawUnsafe<any[]>(
        `SELECT id, student_name as "studentName", parent_name as "parentName", phone, email,
                target_class_id as "targetClassId", target_class_name as "targetClassName",
                stage, test_score as "testScore", notes, converted_student_id as "convertedStudentId",
                created_at as "createdAt"
         FROM saas_admission_enquiries
         WHERE tenant_id = $1
         ORDER BY created_at DESC`,
        tenantId,
      ).catch(() => []),
      this.prisma.schoolClass.findMany({
        where: { tenantId },
        include: { sections: true },
        orderBy: { displayOrder: 'asc' },
      }),
      this.prisma.saasStudent.findMany({
        where: { tenantId, status: 'ACTIVE' },
        select: { classId: true },
      }),
    ]);

    const enrolledByClass: Record<string, number> = {};
    students.forEach((s) => {
      enrolledByClass[s.classId] = (enrolledByClass[s.classId] || 0) + 1;
    });

    const seatAvailability = classes.map((c) => {
      const totalCapacity = (c.sections || []).reduce((sum, sec) => sum + (sec.capacity || 40), 0);
      const enrolled = enrolledByClass[c.id] || 0;
      return {
        classId: c.id,
        className: c.name,
        capacity: totalCapacity,
        enrolled,
        available: Math.max(0, totalCapacity - enrolled),
      };
    });

    return {
      items: enquiries || [],
      seatAvailability,
    };
  }

  async createAdmissionEnquiry(tenantId: string, dto: any) {
    await this.ensureAdmissionsTable();
    if (!dto?.studentName || !dto?.parentName || !dto?.phone || !dto?.targetClassId) {
      throw new DomainError('VALIDATION_ERROR', 'studentName, parentName, phone, and targetClassId are required');
    }

    const cls = await this.prisma.schoolClass.findFirst({
      where: { id: dto.targetClassId, tenantId },
    });
    const id = await this.idGen.nextId('ENQ', tenantId);
    const targetClassName = cls?.name || dto.targetClassName || '';

    await this.prisma.$executeRawUnsafe(
      `INSERT INTO saas_admission_enquiries (id, tenant_id, student_name, parent_name, phone, email, target_class_id, target_class_name, stage, test_score, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      id,
      tenantId,
      String(dto.studentName).trim(),
      String(dto.parentName).trim(),
      String(dto.phone).trim(),
      String(dto.email || '').trim(),
      dto.targetClassId,
      targetClassName,
      dto.stage || 'ENQUIRY',
      String(dto.testScore || ''),
      String(dto.notes || ''),
    );

    return {
      id,
      studentName: dto.studentName,
      parentName: dto.parentName,
      phone: dto.phone,
      email: dto.email || '',
      targetClassId: dto.targetClassId,
      targetClassName,
      stage: dto.stage || 'ENQUIRY',
      testScore: dto.testScore || '',
      notes: dto.notes || '',
    };
  }

  async updateAdmissionEnquiry(tenantId: string, enquiryId: string, dto: any) {
    await this.ensureAdmissionsTable();
    await this.prisma.$executeRawUnsafe(
      `UPDATE saas_admission_enquiries
       SET stage = COALESCE($1, stage),
           test_score = COALESCE($2, test_score),
           notes = COALESCE($3, notes),
           updated_at = NOW()
       WHERE tenant_id = $4 AND id = $5`,
      dto.stage ?? null,
      dto.testScore ?? null,
      dto.notes ?? null,
      tenantId,
      enquiryId,
    );
    return { id: enquiryId, ...dto };
  }

  async convertAdmissionEnquiry(tenantId: string, enquiryId: string, dto: { sectionId?: string }) {
    await this.ensureAdmissionsTable();
    const rows = await this.prisma.$queryRawUnsafe<any[]>(
      `SELECT id, student_name as "studentName", parent_name as "parentName", phone, email,
              target_class_id as "targetClassId", target_class_name as "targetClassName"
       FROM saas_admission_enquiries WHERE tenant_id = $1 AND id = $2`,
      tenantId,
      enquiryId,
    );
    if (!rows || rows.length === 0) {
      throw new DomainError('NOT_FOUND', 'Admission enquiry not found');
    }

    const enq = rows[0];
    const targetSection = dto.sectionId
      ? await this.prisma.classSection.findFirst({ where: { id: dto.sectionId, tenantId } })
      : await this.prisma.classSection.findFirst({ where: { classId: enq.targetClassId, tenantId } });

    const { admissionNo } = await this.getNextAdmissionNo(tenantId);
    const parts = String(enq.studentName).trim().split(/\s+/);
    const firstName = parts[0] || enq.studentName;
    const lastName = parts.slice(1).join(' ') || '-';
    const studentId = await this.idGen.nextId('STD', tenantId);
    const today = new Date().toISOString().split('T')[0];

    const createdStudent = await this.prisma.saasStudent.create({
      data: {
        id: studentId,
        tenantId,
        admissionNo,
        firstName,
        lastName,
        fullName: enq.studentName,
        gender: 'MALE',
        dob: '2015-01-01',
        classId: enq.targetClassId,
        className: enq.targetClassName || 'Class',
        sectionId: targetSection?.id || '',
        sectionName: targetSection?.name || '',
        admissionDate: today,
        status: 'ACTIVE',
        guardians: [
          {
            name: enq.parentName,
            relation: 'GUARDIAN',
            phone: enq.phone,
            email: enq.email || '',
            isPrimary: true,
          },
        ],
      },
    });

    await this.prisma.$executeRawUnsafe(
      `UPDATE saas_admission_enquiries
       SET stage = 'ENROLLED', converted_student_id = $1, updated_at = NOW()
       WHERE tenant_id = $2 AND id = $3`,
      studentId,
      tenantId,
      enquiryId,
    );

    if (enq.email && String(enq.email).includes('@')) {
      const tenant = await (this.prisma.tenant?.findFirst({
        where: { id: tenantId },
        select: { name: true, slug: true },
      }) ?? Promise.resolve(null));
      await this.provisionPortalAccount(tenantId, {
        studentId,
        studentName: enq.studentName,
        admissionNo,
        email: String(enq.email).trim(),
        name: enq.parentName || 'Parent / Guardian',
        phone: enq.phone,
        rolePreference: 'PARENT',
        schoolName: tenant?.name,
        schoolSlug: tenant?.slug,
      });
    }

    return {
      enquiryId,
      student: createdStudent,
      admissionNo,
    };
  }
}
