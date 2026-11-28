import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../infra/db/prisma.service';
import { MailService } from '../../infra/mail/mail.service';
import { IdGenerator } from '../../common/id.generator';
import { Clock } from '../../common/clock';
import { DomainError } from '../../common/domain.error';
import { createPaginationMeta } from '../../common/pagination.util';
import {
  StudentsQueryDto,
  StudentCreateDto,
  StudentUpdateDto,
  StudentStatusDto,
  StudentDocumentUploadDto,
  StudentPromoteDto,
  StudentTcGenerateDto,
  StudentIdCardsDto,
} from './dto/students.dto';

@Injectable()
export class StudentsService {
  private readonly logger = new Logger(StudentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly idGen: IdGenerator,
    @Optional() private readonly mailService?: MailService,
  ) {}

  private formatStudent(s: any) {
    return {
      id: s.id,
      admissionNo: s.admissionNo,
      rollNo: s.rollNo || null,
      firstName: s.firstName,
      lastName: s.lastName,
      fullName: s.fullName,
      gender: s.gender,
      dob: s.dob,
      bloodGroup: s.bloodGroup || null,
      classId: s.classId,
      className: s.className,
      sectionId: s.sectionId,
      sectionName: s.sectionName,
      admissionDate: s.admissionDate,
      status: s.status,
      photoUrl: s.photoUrl || null,
      address: s.address || null,
      category: s.category || 'GENERAL',
      guardians: Array.isArray(s.guardians) ? s.guardians : [],
      attendancePercent: Number(s.attendancePercent || 0),
      feeDue: Number(s.feeDue || 0),
      createdAt: s.createdAt ? (s.createdAt instanceof Date ? s.createdAt.toISOString() : String(s.createdAt)) : new Date().toISOString(),
    };
  }

  async getStudents(tenantId: string, query: StudentsQueryDto) {
    const { page, pageSize, q, classId, sectionId, status, gender, feeDue, sortBy, sortOrder } = query;
    const skip = (page - 1) * pageSize;

    const where: any = { tenantId };
    if (classId) where.classId = classId;
    if (sectionId) where.sectionId = sectionId;
    if (status) where.status = status;
    if (gender) where.gender = gender;
    if (feeDue) where.feeDue = { gt: 0 };
    if (q) {
      where.OR = [
        { fullName: { contains: q, mode: 'insensitive' } },
        { admissionNo: { contains: q, mode: 'insensitive' } },
        { rollNo: { contains: q, mode: 'insensitive' } },
      ];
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
    // 1. Check duplicate admissionNo
    const existing = await this.prisma.saasStudent.findFirst({
      where: { tenantId, admissionNo: dto.admissionNo },
    });
    if (existing) {
      throw new DomainError('DUPLICATE_ENTRY', `Student with admissionNo '${dto.admissionNo}' already exists`);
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

    // 3. Resolve class and section names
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

    const fullName = `${dto.firstName} ${dto.lastName}`.trim();
    const studentId = await this.idGen.nextId('STD', tenantId);

    const student = await this.prisma.saasStudent.create({
      data: {
        id: studentId,
        tenantId,
        admissionNo: dto.admissionNo,
        rollNo: dto.rollNo || null,
        firstName: dto.firstName,
        lastName: dto.lastName,
        fullName,
        gender: dto.gender,
        dob: dto.dob,
        bloodGroup: dto.bloodGroup || null,
        classId: dto.classId,
        className,
        sectionId: dto.sectionId,
        sectionName,
        admissionDate: dto.admissionDate,
        status: 'ACTIVE',
        address: (dto.address as any) ?? undefined,
        category: dto.category || 'GENERAL',
        guardians: dto.guardians || [],
        attendancePercent: 0,
        feeDue: 0,
        documents: [],
      },
    });

    if (this.mailService) {
      const guardians = Array.isArray(student.guardians) ? (student.guardians as any[]) : [];
      const emails = Array.from(
        new Set(guardians.map((g) => g?.email).filter((e) => typeof e === 'string' && e.includes('@'))),
      );
      if (emails.length > 0) {
        const tenant = await (this.prisma.tenant?.findFirst({ where: { id: tenantId }, select: { name: true } }) ??
          Promise.resolve(null));
        await Promise.allSettled(
          emails.map((to) =>
            this.mailService!.sendNotificationEmail({
              tenantId,
              to,
              schoolName: tenant?.name,
              badgeText: 'Admission Confirmed',
              subject: `Admission Confirmation: ${student.fullName} (${student.admissionNo})`,
              heading: `Welcome to ${tenant?.name || 'Our School'}`,
              body: `Dear Parent / Guardian,\n\nWe are pleased to confirm the enrollment of ${student.fullName} in ${className} (${sectionName}).\n\nAdmission Number: ${student.admissionNo}\nEnrollment Date: ${student.admissionDate}`,
            }),
          ),
        );
      }
    }

    return this.formatStudent(student);
  }

  async getStudentById(tenantId: string, studentId: string) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const [attRecords, feeLines, payments, marks, exams] = await Promise.all([
      this.prisma.saasStudentAttendance?.findMany({
        where: { tenantId, studentId },
        select: { status: true },
      }) ?? Promise.resolve([]),
      this.prisma.saasStudentFeeLine?.findMany({
        where: { tenantId, studentId },
        select: { balance: true, paid: true },
      }) ?? Promise.resolve([]),
      this.prisma.saasFeePayment?.findMany({
        where: { tenantId, studentId, status: { not: 'REFUNDED' } },
        select: { amount: true },
      }) ?? Promise.resolve([]),
      this.prisma.saasExamMarks?.findMany({
        where: { tenantId, studentId },
        take: 10,
      }) ?? Promise.resolve([]),
      this.prisma.saasExam?.findMany({
        where: { tenantId },
        select: { id: true, name: true },
      }) ?? Promise.resolve([]),
    ]);

    const present = attRecords.filter((a) => a.status === 'PRESENT').length;
    const absent = attRecords.filter((a) => a.status === 'ABSENT').length;
    const late = attRecords.filter((a) => a.status === 'LATE' || a.status === 'HALF_DAY').length;
    const totalAtt = attRecords.length;
    const attPct = totalAtt > 0 ? Math.round(((present + late) / totalAtt) * 1000) / 10 : Number(student.attendancePercent) || 0;

    const lineDue = feeLines.reduce((sum, l) => sum + Number(l.balance || 0), 0);
    const totalDue = lineDue > 0 ? lineDue : Number(student.feeDue) || 0;
    const totalPaidFromPayments = payments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
    const totalPaidFromLines = feeLines.reduce((sum, l) => sum + Number(l.paid || 0), 0);
    const totalPaid = totalPaidFromPayments || totalPaidFromLines;

    const examNameMap = new Map(exams.map((e) => [e.id, e.name]));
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
      recentResults,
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
    if (dto.firstName) updateData.firstName = dto.firstName;
    if (dto.lastName) updateData.lastName = dto.lastName;
    if (dto.firstName || dto.lastName) {
      const f = dto.firstName || existing.firstName;
      const l = dto.lastName || existing.lastName;
      updateData.fullName = `${f} ${l}`.trim();
    }
    if (dto.gender) updateData.gender = dto.gender;
    if (dto.dob) updateData.dob = dto.dob;
    if (dto.bloodGroup !== undefined) updateData.bloodGroup = dto.bloodGroup;
    if (dto.rollNo !== undefined) updateData.rollNo = dto.rollNo;
    if (dto.address) updateData.address = dto.address;
    if (dto.guardians) updateData.guardians = dto.guardians;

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

    const updated = await this.prisma.saasStudent.update({
      where: { id: studentId },
      data: updateData,
    });

    return this.formatStudent(updated);
  }

  async updateStatus(tenantId: string, studentId: string, dto: StudentStatusDto) {
    const existing = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!existing) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const updated = await this.prisma.saasStudent.update({
      where: { id: studentId },
      data: { status: dto.status },
    });

    return this.formatStudent(updated);
  }

  async deleteStudent(tenantId: string, studentId: string) {
    const existing = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!existing) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    await this.prisma.saasStudent.delete({
      where: { id: studentId },
    });
  }

  async uploadDocument(tenantId: string, studentId: string, dto: StudentDocumentUploadDto) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const docId = await this.idGen.nextId('DOC', tenantId);
    const doc = {
      id: docId,
      name: dto.name,
      type: dto.type,
      url: `/api/students/${studentId}/documents/${docId}`,
      uploadedAt: new Date().toISOString(),
    };

    const currentDocs = Array.isArray(student.documents) ? student.documents : [];
    await this.prisma.saasStudent.update({
      where: { id: studentId },
      data: { documents: [...currentDocs, doc] },
    });

    return doc;
  }

  async deleteStudentDocument(tenantId: string, studentId: string, docId: string) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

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
    let succeeded = 0;
    let failed = 0;
    const errors: any[] = [];

    const targetClass = await this.prisma.schoolClass.findFirst({
      where: { id: dto.toClassId, tenantId },
    });
    const targetSec = await this.prisma.classSection.findFirst({
      where: { id: dto.toSectionId, tenantId },
    });

    for (const studentId of dto.studentIds) {
      try {
        const student = await this.prisma.saasStudent.findFirst({
          where: { id: studentId, tenantId },
        });
        if (student) {
          if (dto.action === 'PROMOTE' && targetClass && targetSec) {
            await this.prisma.saasStudent.update({
              where: { id: studentId },
              data: {
                classId: targetClass.id,
                className: targetClass.name,
                sectionId: targetSec.id,
                sectionName: targetSec.name,
              },
            });
          }
          succeeded++;
        } else {
          failed++;
          errors.push({ studentId, error: 'Student not found' });
        }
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
    };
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
    const tcNumber = `TC-${year}-${Math.floor(100 + Math.random() * 900)}`;

    await this.prisma.saasStudent.update({
      where: { id: studentId },
      data: { status: 'TRANSFERRED' },
    });

    return {
      tcNumber,
      pdfUrl: `/api/students/${studentId}/tc/${tcNumber}`,
    };
  }

  async generateIdCards(tenantId: string, dto: StudentIdCardsDto) {
    const id = await this.idGen.nextId('STD', tenantId);
    return {
      pdfUrl: `/api/students/id-cards/${id}`,
    };
  }

  async getNextAdmissionNo(tenantId: string) {
    const [count, tenant] = await Promise.all([
      this.prisma.saasStudent.count({ where: { tenantId } }),
      this.prisma.tenant?.findFirst({ where: { id: tenantId }, select: { slug: true, name: true } }) ?? Promise.resolve(null),
    ]);
    const schoolCode = IdGenerator.schoolCodeFromSlug(tenant?.slug || tenant?.name || tenantId);
    const year = new Date().getFullYear();
    const nextSeq = String(count + 1).padStart(4, '0');
    return {
      admissionNo: `ADM-${schoolCode}-${year}-${nextSeq}`,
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

    return {
      enquiryId,
      student: createdStudent,
      admissionNo,
    };
  }
}
