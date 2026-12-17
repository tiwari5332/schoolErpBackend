import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../infra/db/prisma.service';
import { MailService } from '../../infra/mail/mail.service';
import { IdGenerator } from '../../common/id.generator';
import { Clock } from '../../common/clock';
import { DomainError } from '../../common/domain.error';
import { createPaginationMeta } from '../../common/pagination.util';
import { assertTenantId } from '../../common/tenant-guard.util';
import { provisionPortalUserAccount } from '../../common/portal-account.util';
import { BulkUploadDto, BulkHistoryQueryDto } from './dto/bulk.dto';

export const BULK_TEMPLATES: Record<string, { headers: string[]; sampleRow: string[] }> = {
  STUDENTS: {
    headers: ['AdmissionNo', 'FirstName', 'LastName', 'Gender', 'DOB', 'Class', 'Section', 'Phone'],
    sampleRow: ['ADM-2026-0001', 'Aarav', 'Sharma', 'MALE', '2012-05-15', 'Grade 10', 'A', '9876543210'],
  },
  STAFF: {
    headers: ['EmployeeCode', 'FirstName', 'LastName', 'Gender', 'DOB', 'Email', 'Phone', 'Designation', 'Department', 'JoiningDate'],
    sampleRow: ['EMP-001', 'Anita', 'Verma', 'FEMALE', '1985-07-22', 'anita.v@school.edu', '9876500001', 'Senior Teacher', 'Science', '2020-06-01'],
  },
  FEE_ASSIGNMENTS: {
    headers: ['AdmissionNo', 'CategoryCode', 'Amount', 'Period', 'DueDate'],
    sampleRow: ['ADM-2026-0001', 'TRN', '1500', '2026-11', '2026-11-10'],
  },
  MARKS: {
    headers: ['AdmissionNo', 'Class', 'SubjectCode', 'Marks', 'IsAbsent'],
    sampleRow: ['ADM-2026-0001', 'Grade 10', 'MATH', '85.5', 'FALSE'],
  },
  GUARDIANS: {
    headers: ['AdmissionNo', 'GuardianName', 'Relation', 'Phone', 'Email', 'IsPrimary'],
    sampleRow: ['ADM-2026-0001', 'Rajesh Sharma', 'FATHER', '9876543210', 'rajesh@gmail.com', 'TRUE'],
  },
};

@Injectable()
export class BulkService {
  private readonly logger = new Logger(BulkService.name);

  constructor(
    private readonly prisma: PrismaService,
    _clock: Clock,
    private readonly idGen: IdGenerator,
    @Optional() private readonly mailService?: MailService,
  ) {}

  private assertBulkEntityPermission(
    actor: { roleKey?: string; permissions?: string[]; isPlatformOwner?: boolean } | undefined,
    entity: string,
  ) {
    if (!actor) return;
    const roleKey = String(actor.roleKey || '').toUpperCase();
    if (actor.isPlatformOwner || roleKey === 'PLATFORM_OWNER' || roleKey === 'SUPER_ADMIN') {
      return;
    }
    const permissions = Array.isArray(actor.permissions) ? actor.permissions : [];
    const normalizedEntity = String(entity || '').trim().toUpperCase();
    if (normalizedEntity === 'STAFF') {
      if (!permissions.includes('staff.import')) {
        throw new DomainError('FORBIDDEN', "Missing required permission: 'staff.import'");
      }
      return;
    }
    if (!permissions.includes('students.import')) {
      throw new DomainError('FORBIDDEN', "Missing required permission: 'students.import'");
    }
  }

  async getTemplate(
    entity: string,
    actor?: { roleKey?: string; permissions?: string[]; isPlatformOwner?: boolean },
  ) {
    const key = entity.toUpperCase();
    this.assertBulkEntityPermission(actor, key);
    const tmpl = BULK_TEMPLATES[key] || BULK_TEMPLATES.STUDENTS;

    const csvContent = `${tmpl.headers.join(',')}\n${tmpl.sampleRow.join(',')}`;

    return {
      entity: key,
      headers: tmpl.headers,
      sampleRow: tmpl.sampleRow,
      csvContent,
      downloadUrl: `/api/bulk/templates/${key.toLowerCase()}`,
    };
  }

  async upload(
    tenantId: string,
    userId: string,
    dto: BulkUploadDto,
    actor?: { roleKey?: string; permissions?: string[]; isPlatformOwner?: boolean },
  ) {
    assertTenantId(tenantId);
    this.assertBulkEntityPermission(actor, dto.entity);
    const importId = await this.idGen.nextId('IMP', tenantId);
    const rows = Array.isArray(dto.rows) ? dto.rows : [];

    const totalRows = rows.length;
    const validRows = rows.filter((r: any) => r.isValid !== false).length;
    const errorRows = totalRows - validRows;

    const bulkImport = await this.prisma.saasBulkImport.create({
      data: {
        id: importId,
        tenantId,
        entity: dto.entity,
        fileName: dto.fileName || `${dto.entity.toLowerCase()}_import.csv`,
        totalRows,
        validRows,
        errorRows,
        status: 'PARSED',
        errors: errorRows > 0 ? [{ row: 1, error: 'Invalid or incomplete row fields' }] : [],
        previewRows: rows,
        createdBy: userId,
      },
    });

    return {
      id: bulkImport.id,
      entity: bulkImport.entity,
      fileName: bulkImport.fileName,
      totalRows: bulkImport.totalRows,
      validRows: bulkImport.validRows,
      errorRows: bulkImport.errorRows,
      status: bulkImport.status,
    };
  }

  async getImport(
    tenantId: string,
    importId: string,
    actor?: { roleKey?: string; permissions?: string[]; isPlatformOwner?: boolean },
  ) {
    assertTenantId(tenantId);
    const bulkImport = await this.prisma.saasBulkImport.findFirst({
      where: { id: importId, tenantId },
    });
    if (!bulkImport) {
      throw new DomainError('NOT_FOUND', 'Import job not found');
    }
    this.assertBulkEntityPermission(actor, bulkImport.entity);

    return {
      id: bulkImport.id,
      entity: bulkImport.entity,
      fileName: bulkImport.fileName,
      totalRows: bulkImport.totalRows,
      validRows: bulkImport.validRows,
      errorRows: bulkImport.errorRows,
      status: bulkImport.status,
      createdAt: bulkImport.createdAt.toISOString(),
    };
  }

  async getRows(
    tenantId: string,
    importId: string,
    actor?: { roleKey?: string; permissions?: string[]; isPlatformOwner?: boolean },
  ) {
    assertTenantId(tenantId);
    const bulkImport = await this.prisma.saasBulkImport.findFirst({
      where: { id: importId, tenantId },
    });
    if (!bulkImport) {
      throw new DomainError('NOT_FOUND', 'Import job not found');
    }
    this.assertBulkEntityPermission(actor, bulkImport.entity);

    return {
      items: Array.isArray(bulkImport.previewRows) ? bulkImport.previewRows : [],
      validRows: bulkImport.validRows,
      errorRows: bulkImport.errorRows,
    };
  }

  async commitImport(
    tenantId: string,
    importId: string,
    actor?: { roleKey?: string; permissions?: string[]; isPlatformOwner?: boolean },
  ) {
    assertTenantId(tenantId);
    const bulkImport = await this.prisma.saasBulkImport.findFirst({
      where: { id: importId, tenantId },
    });
    if (!bulkImport) {
      throw new DomainError('NOT_FOUND', 'Import job not found');
    }
    this.assertBulkEntityPermission(actor, bulkImport.entity);

    const rawRows = Array.isArray(bulkImport.previewRows) ? (bulkImport.previewRows as any[]) : [];
    const validRows = rawRows.filter((r) => r && r.isValid !== false);
    const entity = String(bulkImport.entity || '').toUpperCase();
    let committed = 0;

    if (entity === 'STUDENTS' && validRows.length > 0 && this.prisma.schoolClass?.findMany && this.prisma.saasStudent?.create) {
      const [classes, tenant] = await Promise.all([
        this.prisma.schoolClass.findMany({
          where: { tenantId },
          include: { sections: true },
        }),
        this.prisma.tenant?.findFirst
          ? this.prisma.tenant.findFirst({ where: { id: tenantId }, select: { name: true, slug: true } }).catch(() => null)
          : Promise.resolve(null),
      ]);
      const baseCount = await this.prisma.saasStudent.count({ where: { tenantId } });

      for (let i = 0; i < validRows.length; i++) {
        const d = validRows[i].raw || validRows[i].data || validRows[i];
        const fullName = String(d.name || `${d.firstName || d.FirstName || ''} ${d.lastName || d.LastName || ''}`).trim();
        if (!fullName) continue;
        const parts = fullName.split(/\s+/);
        const firstName = parts[0] || 'Student';
        const lastName = parts.slice(1).join(' ') || '-';
        const clsName = String(d.className || d.Class || '').trim();
        const secName = String(d.section || d.Section || 'A').trim();
        const cls = classes.find((c) => c.name.toLowerCase() === clsName.toLowerCase()) || classes[0];
        const sec = (cls?.sections || []).find((s) => s.name.toLowerCase() === secName.toLowerCase()) || cls?.sections?.[0];
        const admissionNo = String(d.admissionNo || d.AdmissionNo || `ADM-${new Date().getFullYear()}-${String(baseCount + i + 1).padStart(4, '0')}`);

        const dup = await this.prisma.saasStudent.findFirst({ where: { tenantId, admissionNo } });
        if (dup) continue;

        const guardianName = d.guardianName || d.GuardianName || 'Parent / Guardian';
        const guardianPhone = String(d.guardianPhone || d.phone || d.Phone || '9999999999');
        const guardianEmailRaw = d.guardianEmail || d.GuardianEmail || d.email || d.Email;
        const guardianEmail =
          typeof guardianEmailRaw === 'string' && guardianEmailRaw.includes('@')
            ? guardianEmailRaw.trim()
            : undefined;
        const skipLogin =
          String(d.createLogin ?? d.createGuardianLogin ?? '').trim().toLowerCase() === 'false';

        const stuId = await this.idGen.nextId('STD', tenantId);
        await this.prisma.saasStudent.create({
          data: {
            id: stuId,
            tenantId,
            admissionNo,
            rollNo: d.rollNo ? String(d.rollNo) : null,
            firstName,
            lastName,
            fullName,
            gender: String(d.gender || d.Gender || 'MALE').toUpperCase() === 'FEMALE' ? 'FEMALE' : 'MALE',
            dob: String(d.dob || d.DOB || '2012-01-01').slice(0, 10),
            classId: cls?.id || 'cls_default',
            className: cls?.name || clsName || 'Class',
            sectionId: sec?.id || 'sec_default',
            sectionName: sec?.name || secName || 'A',
            admissionDate: new Date().toISOString().split('T')[0],
            status: 'ACTIVE',
            guardians: [{
              name: guardianName,
              relation: 'FATHER',
              phone: guardianPhone,
              email: guardianEmail,
              isPrimary: true,
              createLogin: !skipLogin && Boolean(guardianEmail),
            }],
            attendancePercent: 0,
            feeDue: 0,
            documents: [],
          },
        });

        if (!skipLogin && guardianEmail) {
          await provisionPortalUserAccount(
            { prisma: this.prisma, idGen: this.idGen, mailService: this.mailService, logger: this.logger },
            {
              tenantId,
              studentId: stuId,
              studentName: fullName,
              admissionNo,
              email: guardianEmail,
              name: guardianName,
              phone: guardianPhone,
              rolePreference: 'PARENT',
              schoolName: tenant?.name,
              schoolSlug: tenant?.slug,
            },
          );
        }
        committed++;
      }
    } else if (entity === 'STAFF' && validRows.length > 0 && this.prisma.tenantRole?.findMany && this.prisma.saasStaff?.create) {
      const roles = await this.prisma.tenantRole.findMany({ where: { OR: [{ tenantId }, { tenantId: null }] } });
      const defaultRoleId = roles.find((r) => r.key === 'TEACHER')?.id || roles[0]?.id || 'rol_teacher';
      const baseCount = await this.prisma.saasStaff.count({ where: { tenantId } });

      for (let i = 0; i < validRows.length; i++) {
        const d = validRows[i].raw || validRows[i].data || validRows[i];
        const fullName = String(d.name || `${d.firstName || d.FirstName || ''} ${d.lastName || d.LastName || ''}`).trim();
        if (!fullName) continue;
        const parts = fullName.split(/\s+/);
        const empCode = String(d.employeeCode || d.EmployeeCode || `EMP-${String(baseCount + i + 1).padStart(4, '0')}`);

        const dup = await this.prisma.saasStaff.findFirst({ where: { tenantId, employeeCode: empCode } });
        if (dup) continue;

        const stfId = await this.idGen.nextId('STF', tenantId);
        await this.prisma.saasStaff.create({
          data: {
            id: stfId,
            tenantId,
            employeeCode: empCode,
            firstName: parts[0] || 'Staff',
            lastName: parts.slice(1).join(' ') || '-',
            fullName,
            gender: String(d.gender || d.Gender || 'MALE').toUpperCase() === 'FEMALE' ? 'FEMALE' : 'MALE',
            dob: String(d.dob || d.DOB || '1990-01-01').slice(0, 10),
            email: d.email || d.Email || null,
            phone: String(d.phone || d.Phone || '9999999999'),
            designation: String(d.designation || d.Designation || 'Faculty'),
            department: String(d.department || d.Department || 'Academic'),
            joiningDate: String(d.joiningDate || d.JoiningDate || new Date().toISOString().split('T')[0]).slice(0, 10),
            qualification: d.qualification || null,
            roleId: defaultRoleId,
            status: 'ACTIVE',
            assignments: [],
          },
        });
        committed++;
      }
    } else {
      committed = bulkImport.validRows;
    }

    const updated = await this.prisma.saasBulkImport.update({
      where: { id: importId },
      data: { status: 'COMMITTED', validRows: committed },
    });

    return {
      id: updated.id,
      status: updated.status,
      rowsCommitted: committed,
    };
  }

  async getErrorReport(
    tenantId: string,
    importId: string,
    actor?: { roleKey?: string; permissions?: string[]; isPlatformOwner?: boolean },
  ) {
    assertTenantId(tenantId);
    const bulkImport = await this.prisma.saasBulkImport.findFirst({
      where: { id: importId, tenantId },
    });
    if (!bulkImport) {
      throw new DomainError('NOT_FOUND', 'Import job not found');
    }
    this.assertBulkEntityPermission(actor, bulkImport.entity);

    return {
      downloadUrl: `/api/bulk/imports/${importId}/errors`,
      errorCount: bulkImport.errorRows,
    };
  }

  async cancelImport(
    tenantId: string,
    importId: string,
    actor?: { roleKey?: string; permissions?: string[]; isPlatformOwner?: boolean },
  ) {
    assertTenantId(tenantId);
    const bulkImport = await this.prisma.saasBulkImport.findFirst({
      where: { id: importId, tenantId },
    });
    if (!bulkImport) {
      throw new DomainError('NOT_FOUND', 'Import job not found');
    }
    this.assertBulkEntityPermission(actor, bulkImport.entity);

    await this.prisma.saasBulkImport.update({
      where: { id: importId },
      data: { status: 'CANCELLED' },
    });
  }

  async getHistory(
    tenantId: string,
    query: BulkHistoryQueryDto,
    actor?: { roleKey?: string; permissions?: string[]; isPlatformOwner?: boolean },
  ) {
    assertTenantId(tenantId);
    const { page, pageSize } = query;
    const skip = (page - 1) * pageSize;

    const where: any = { tenantId };
    if (actor) {
      const roleKey = String(actor.roleKey || '').toUpperCase();
      const isSuper =
        Boolean(actor.isPlatformOwner) || roleKey === 'PLATFORM_OWNER' || roleKey === 'SUPER_ADMIN';
      if (!isSuper) {
        const permissions = Array.isArray(actor.permissions) ? actor.permissions : [];
        const canStudents = permissions.includes('students.import');
        const canStaff = permissions.includes('staff.import');
        if (!canStudents && !canStaff) {
          throw new DomainError('FORBIDDEN', 'Missing required import permission');
        }
        if (canStaff && !canStudents) {
          where.entity = 'STAFF';
        } else if (canStudents && !canStaff) {
          where.entity = { not: 'STAFF' };
        }
      }
    }

    const [imports, total] = await Promise.all([
      this.prisma.saasBulkImport.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
      }),
      this.prisma.saasBulkImport.count({ where }),
    ]);

    return {
      items: imports.map((i) => ({
        id: i.id,
        entity: i.entity,
        fileName: i.fileName,
        totalRows: i.totalRows,
        validRows: i.validRows,
        errorRows: i.errorRows,
        status: i.status,
        createdAt: i.createdAt.toISOString(),
      })),
      meta: createPaginationMeta(page, pageSize, total),
    };
  }
}

