import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/db/prisma.service';
import { Clock } from '../../common/clock';
import { IdGenerator } from '../../common/id.generator';
import { DomainError } from '../../common/domain.error';
import { assertLinkedStudentAccess, assertTenantId } from '../../common/tenant-guard.util';
import { PortalLeaveApplyDto, PortalAttendanceQueryDto } from './dto/portal.dto';

@Injectable()
export class PortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly idGen: IdGenerator,
  ) {}

  async assertStudentAccess(
    tenantId: string,
    actor: { userId?: string; roleKey?: string } | undefined,
    studentId: string,
  ) {
    return assertLinkedStudentAccess(this.prisma, tenantId, actor, studentId);
  }

  private getTodayString(): string {
    return this.clock.now().toISOString().split('T')[0];
  }

  private getCurrentMonthString(): string {
    return this.clock.now().toISOString().substring(0, 7);
  }

  // ----------------------------------------------------
  // CHILDREN
  // ----------------------------------------------------

  private async resolveSectionTeacher(tenantId: string, sectionId?: string | null) {
    if (!sectionId || !this.prisma.classSection?.findFirst) return null;
    const sec = await this.prisma.classSection.findFirst({
      where: { id: sectionId, tenantId },
    }).catch(() => null);
    if (!sec?.classTeacherId || !this.prisma.saasStaff?.findFirst) return null;
    return this.prisma.saasStaff.findFirst({
      where: { id: sec.classTeacherId, tenantId },
    }).catch(() => null);
  }

  async getChildren(tenantId: string, parentUserId: string) {
    let linkedIds: string[] = [];
    let parentUser: any = null;
    if (this.prisma.user?.findUnique) {
      parentUser = await this.prisma.user.findUnique({ where: { id: parentUserId } }).catch(() => null);
      if (Array.isArray(parentUser?.linkedStudentIds) && parentUser.linkedStudentIds.length > 0) {
        linkedIds = parentUser.linkedStudentIds.map((id: any) => String(id));
      }
    }

    let students = await this.prisma.saasStudent.findMany({
      where: {
        tenantId,
        status: 'ACTIVE',
        ...(linkedIds.length > 0 ? { id: { in: linkedIds } } : {}),
      },
      take: 50,
    });

    // If a live parent user has no linkedStudentIds array, match via guardian email/phone instead of exposing all school students
    if (parentUser && linkedIds.length === 0 && String(parentUser.roleKey || '').toUpperCase() === 'PARENT') {
      const pEmail = String(parentUser.email || '').trim().toLowerCase();
      const pPhone = String(parentUser.phone || '').replace(/\D/g, '').slice(-10);
      students = students.filter((s) => {
        const gs = Array.isArray((s as any).guardians) ? ((s as any).guardians as any[]) : [];
        return gs.some((g) => {
          const ge = String(g?.email || '').trim().toLowerCase();
          const gp = String(g?.phone || '').replace(/\D/g, '').slice(-10);
          return (pEmail && ge && ge === pEmail) || (pPhone && gp && gp === pPhone);
        });
      });
    }

    const today = this.getTodayString();
    const sectionIds = Array.from(
      new Set(students.map((s) => s.sectionId).filter((id): id is string => Boolean(id))),
    );
    const sections =
      sectionIds.length > 0 && typeof this.prisma.classSection?.findMany === 'function'
        ? await this.prisma.classSection.findMany({
            where: { tenantId, id: { in: sectionIds } },
          }).catch(() => [])
        : [];
    const teacherIds = Array.from(
      new Set(sections.map((sec: any) => sec.classTeacherId).filter((id): id is string => Boolean(id))),
    );
    const teachers =
      teacherIds.length > 0 && typeof this.prisma.saasStaff?.findMany === 'function'
        ? await this.prisma.saasStaff.findMany({
            where: { tenantId, id: { in: teacherIds } },
          }).catch(() => [])
        : [];
    const teacherById = new Map(teachers.map((t: any) => [t.id, t]));
    const sectionTeacherMap = new Map<string, any>();
    for (const sec of sections as any[]) {
      if (sec.classTeacherId && teacherById.has(sec.classTeacherId)) {
        sectionTeacherMap.set(sec.id, teacherById.get(sec.classTeacherId));
      }
    }

    const items = await Promise.all(students.map(async (s) => {
      const [allAtt, teacher] = await Promise.all([
        this.prisma.saasStudentAttendance?.findMany
          ? this.prisma.saasStudentAttendance.findMany({ where: { tenantId, studentId: s.id } }).catch(() => [])
          : Promise.resolve([]),
        s.sectionId && sectionTeacherMap.has(s.sectionId)
          ? Promise.resolve(sectionTeacherMap.get(s.sectionId))
          : sections.length === 0
          ? this.resolveSectionTeacher(tenantId, s.sectionId)
          : Promise.resolve(null),
      ]);
      const todayAtt = allAtt.find((a) => a.date === today) || null;

      const totalDays = allAtt.length;
      const presentDays = allAtt.filter((a) => a.status === 'PRESENT' || a.status === 'LATE').length;
      const absentDays = allAtt.filter((a) => a.status === 'ABSENT').length;
      const leaveDays = allAtt.filter((a) => a.status === 'HALF_DAY' || a.status === 'ON_LEAVE').length;
      const computedPct = totalDays > 0
        ? Number(((presentDays / totalDays) * 100).toFixed(1))
        : Number(s.attendancePercent || 0);

      const custom = (s as any).extendedProfile && typeof (s as any).extendedProfile === 'object' ? (s as any).extendedProfile : {};
      const todayStatus = todayAtt
        ? (todayAtt.status === 'ABSENT'
            ? 'Absent'
            : todayAtt.status === 'LATE'
            ? 'Late'
            : todayAtt.status === 'HALF_DAY'
            ? 'Half Day'
            : 'Present')
        : 'Not Marked';

      return {
        id: s.id,
        name: s.fullName,
        classId: s.classId,
        sectionId: s.sectionId,
        className: s.className,
        sectionName: s.sectionName,
        rollNo: s.rollNo || '',
        admissionNo: s.admissionNo,
        photoUrl: s.photoUrl ?? null,
        dob: s.dob || '',
        bloodGroup: s.bloodGroup || '',
        house: String(custom.house || ''),
        classTeacher: teacher?.fullName || String(custom.classTeacher || ''),
        teacherPhone: teacher?.phone || String(custom.teacherPhone || ''),
        busRoute: String(custom.busRoute || ''),
        busStatus: String(custom.busStatus || ''),
        checkInTime: String(custom.checkInTime || (todayAtt?.markedAt ? `Marked at ${todayAtt.markedAt.toISOString().slice(11, 16)}` : '')),
        todayStatus,
        attendancePct: computedPct,
        presentDays,
        totalDays,
        absentDays,
        leaveDays,
      };
    }));

    return { items };
  }

  // ----------------------------------------------------
  // OVERVIEW
  // ----------------------------------------------------

  async getOverview(tenantId: string, studentId: string) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });

    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const today = this.getTodayString();

    // Today's attendance
    const todayAtt = await this.prisma.saasStudentAttendance.findFirst({
      where: { tenantId, studentId, date: today },
    });

    // Unpaid fee lines
    const unpaidLines = await this.prisma.saasStudentFeeLine.findMany({
      where: { tenantId, studentId, status: { not: 'PAID' } },
      orderBy: { dueDate: 'asc' },
    });

    let nextDueDate = unpaidLines.length > 0 ? unpaidLines[0].dueDate : '';
    let nextDueAmount = unpaidLines.length > 0 ? Number(unpaidLines[0].amount) - Number(unpaidLines[0].paid) : 0;

    assertTenantId(tenantId);
    // Latest published exam result (never expose unpublished exam marks to parent/student)
    const publishedExams = await this.prisma.saasExam.findMany({
      where: { tenantId, status: 'PUBLISHED' },
      orderBy: { startDate: 'desc' },
      take: 5,
    });

    let latestResult: { examName: string; percentage: number } | null = null;
    for (const exam of publishedExams) {
      const latestMarks = await this.prisma.saasExamMarks.findFirst({
        where: { tenantId, studentId, examId: exam.id, isAbsent: false },
        orderBy: { createdAt: 'desc' },
      });
      if (latestMarks) {
        latestResult = {
          examName: exam.name || 'Latest Exam',
          percentage: Number((latestMarks as any).percentage ?? latestMarks.marks ?? 0),
        };
        break;
      }
    }

    // Timetable today from Postgres (graceful empty check for partial test doubles)
    const dayJs = this.clock.now().getDay();
    const dayOfWeek = dayJs === 0 ? 7 : dayJs;
    const [periods, entries] = await Promise.all([
      this.prisma.saasPeriod?.findMany({ where: { tenantId }, orderBy: { order: 'asc' } }) ?? Promise.resolve([]),
      this.prisma.saasTimetableEntry?.findMany({
        where: { tenantId, classId: student.classId, sectionId: student.sectionId, dayOfWeek },
      }) ?? Promise.resolve([]),
    ]);
    const periodMap = new Map((periods as any[]).map((p) => [p.id, p]));
    const timetableToday = (entries as any[]).map((e) => ({
      period: periodMap.get(e.periodId)?.name || e.periodId,
      subject: e.subjectName,
      teacher: e.teacherName,
    }));

    // Notices (only parent/student/all/matching-class visible circulars, never STAFF-only notices)
    const [generalNotices, classNotices] = await Promise.all([
      this.prisma.saasNotice.findMany({
        where: { tenantId, targetAudience: { in: ['ALL', 'STUDENTS', 'PARENTS'] } },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
      student.classId
        ? this.prisma.saasNotice.findMany({
            where: { tenantId, targetAudience: 'CLASS' },
            orderBy: { createdAt: 'desc' },
            take: 25,
          })
        : Promise.resolve([]),
    ]);

    const noticeMap = new Map<string, any>();
    for (const n of generalNotices || []) {
      if (String((n as any).status || 'PUBLISHED').trim().toUpperCase() === 'DRAFT') continue;
      const aud = String(n.targetAudience || 'ALL').toUpperCase();
      if (['ALL', 'STUDENTS', 'PARENTS'].includes(aud)) {
        noticeMap.set(n.id, n);
      }
    }
    for (const n of classNotices || []) {
      if (String((n as any).status || 'PUBLISHED').trim().toUpperCase() === 'DRAFT') continue;
      const aud = String(n.targetAudience || '').toUpperCase();
      if (aud === 'CLASS') {
        const classIds = Array.isArray(n.targetClassIds) ? n.targetClassIds.map(String) : [];
        if (student.classId && classIds.includes(String(student.classId))) {
          noticeMap.set(n.id, n);
        }
      }
    }

    const noticesList = Array.from(noticeMap.values())
      .sort((a, b) => {
        const ta = new Date(a.publishedAt || a.createdAt || 0).getTime();
        const tb = new Date(b.publishedAt || b.createdAt || 0).getTime();
        return tb - ta;
      })
      .slice(0, 5);

    const notices = noticesList.map((n) => ({
      id: n.id,
      title: n.title,
      body: n.body,
      sentAt: n.publishedAt ? n.publishedAt.toISOString() : n.createdAt.toISOString(),
    }));

    return {
      student: {
        id: student.id,
        name: student.fullName,
        classId: student.classId,
        sectionId: student.sectionId,
        className: student.className,
        sectionName: student.sectionName,
      },
      attendance: {
        monthPercent: Number(student.attendancePercent || 0),
        todayStatus: todayAtt ? todayAtt.status : 'NOT_MARKED',
      },
      fees: {
        totalDue: Number(student.feeDue || 0),
        nextDueDate,
        nextDueAmount,
      },
      latestResult: latestResult || { examName: 'No published exam yet', percentage: 0 },
      timetableToday,
      notices,
    };
  }

  // ----------------------------------------------------
  // ATTENDANCE
  // ----------------------------------------------------

  async getAttendance(tenantId: string, studentId: string, query: PortalAttendanceQueryDto) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });

    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const month = query.month || this.getCurrentMonthString();

    const records = await this.prisma.saasStudentAttendance.findMany({
      where: {
        tenantId,
        studentId,
        date: { startsWith: month },
      },
      orderBy: { date: 'asc' },
    });

    const marks: Record<string, string> = {};
    for (const rec of records) {
      marks[rec.date] = rec.status;
    }

    const totalMarked = records.length;
    const presentCount = records.filter((r) => r.status === 'PRESENT' || r.status === 'LATE' || r.status === 'HALF_DAY').length;
    const computedPercent =
      totalMarked > 0
        ? Math.round((presentCount / totalMarked) * 1000) / 10
        : Number(student.attendancePercent || 0);

    return {
      month,
      marks,
      percent: computedPercent,
    };
  }

  // ----------------------------------------------------
  // FEES
  // ----------------------------------------------------

  async getFees(tenantId: string, studentId: string) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });

    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const lines = await this.prisma.saasStudentFeeLine.findMany({
      where: { tenantId, studentId },
      orderBy: { dueDate: 'asc' },
    });

    const payments = await this.prisma.saasFeePayment.findMany({
      where: { tenantId, studentId },
      orderBy: { paidAt: 'desc' },
    });

    const mappedLines = lines.map(l => ({
      id: l.id,
      title: l.categoryName,
      category: l.categoryName,
      amount: Number(l.amount),
      paidAmount: Number(l.paid),
      balance: Number(l.amount) - Number(l.paid),
      dueDate: l.dueDate,
      status: l.status,
    }));

    const mappedPayments = payments.map(p => ({
      id: p.id,
      receiptNo: p.receiptNo,
      amount: Number(p.amount),
      paymentMode: p.mode,
      paymentDate: p.paidAt.toISOString().split('T')[0],
      referenceNo: p.reference ?? '',
      status: p.status,
    }));

    return {
      totalDue: Number(student.feeDue || 0),
      lines: mappedLines,
      payments: mappedPayments,
    };
  }

  // ----------------------------------------------------
  // RESULTS
  // ----------------------------------------------------

  async getResults(tenantId: string, studentId: string) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });

    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const publishedExams = await this.prisma.saasExam.findMany({
      where: { tenantId, status: 'PUBLISHED' },
      orderBy: { startDate: 'desc' },
    });

    const examMarksPairs = await Promise.all(
      publishedExams.map(async (exam) => ({
        exam,
        marks: await this.prisma.saasExamMarks.findFirst({
          where: { tenantId, studentId, examId: exam.id },
        }),
      })),
    );

    const items = examMarksPairs
      .filter((pair) => Boolean(pair.marks))
      .map(({ exam, marks }) => ({
        examId: exam.id,
        examName: exam.name,
        percentage: Number((marks as any).percentage ?? marks!.marks ?? 0),
        grade: marks!.grade || '',
        publishedAt: exam.updatedAt.toISOString(),
      }));

    let reportCard: any = null;
    const latestExam = publishedExams[0];
    if (latestExam) {
      const [papers, allMarks] = await Promise.all([
        this.prisma.saasExamPaper?.findMany?.({
          where: { tenantId, examId: latestExam.id, classId: student.classId },
        }) ?? Promise.resolve([]),
        this.prisma.saasExamMarks?.findMany?.({
          where: { tenantId, examId: latestExam.id, studentId },
        }) ?? Promise.resolve([]),
      ]);

      const subjects: Array<{ name: string; marks: number; max: number; grade: string }> = [];
      let totalMarks = 0;
      let maxTotal = 0;

      for (const m of allMarks) {
        const paper = (papers as any[]).find((p) => p.subjectId === m.subjectId);
        const max = paper ? Number(paper.maxMarks || 100) : 100;
        const val = m.isAbsent ? 0 : Number(m.marks ?? 0);
        const pct = max > 0 ? (val / max) * 100 : 0;
        const grade = m.isAbsent ? 'AB' : (m.grade || (pct >= 91 ? 'A1' : pct >= 81 ? 'A2' : pct >= 71 ? 'B1' : pct >= 61 ? 'B2' : 'C1'));
        subjects.push({
          name: paper?.subjectName || m.subjectId,
          marks: val,
          max,
          grade,
        });
        totalMarks += val;
        maxTotal += max;
      }

      const overallPct = maxTotal > 0 ? Number(((totalMarks / maxTotal) * 100).toFixed(1)) : 0;
      const overallGrade = maxTotal === 0
        ? '--'
        : overallPct >= 91
        ? 'A1'
        : overallPct >= 81
        ? 'A2'
        : overallPct >= 71
        ? 'B1'
        : 'B2';

      const remarkRows = this.prisma.$queryRawUnsafe
        ? await this.prisma.$queryRawUnsafe<any[]>(
            `SELECT remark FROM saas_student_remarks WHERE tenant_id = $1 AND student_id = $2 LIMIT 1`,
            tenantId,
            studentId,
          ).catch(() => [])
        : [];

      reportCard = subjects.length > 0
        ? {
            examId: latestExam.id,
            examName: latestExam.name,
            overallPct,
            overallGrade,
            rank: '',
            teacherRemark: String(remarkRows?.[0]?.remark || ''),
            subjects,
          }
        : null;
    }

    return { items, reportCard };
  }

  // ----------------------------------------------------
  // LEAVE APPLY & LIST
  // ----------------------------------------------------

  async getLeaves(tenantId: string, studentId: string) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const [leaves, teacher] = await Promise.all([
      this.prisma.saasStudentLeave.findMany({
        where: { tenantId, studentId },
        orderBy: { createdAt: 'desc' },
      }),
      this.resolveSectionTeacher(tenantId, student.sectionId),
    ]);

    const custom = (student as any).extendedProfile && typeof (student as any).extendedProfile === 'object' ? (student as any).extendedProfile : {};
    const classTeacher = teacher?.fullName || String(custom.classTeacher || '');

    return {
      items: leaves.map((l) => {
        const parts = String(l.reason || '').split(' | ');
        const category = parts.length > 1 ? parts[0] : 'Leave Request';
        const note = parts.length > 1 ? parts.slice(1).join(' | ') : l.reason;
        return {
          id: l.id,
          studentId: l.studentId,
          childName: student.fullName,
          fromDate: l.fromDate,
          toDate: l.toDate,
          dates: l.fromDate === l.toDate ? l.fromDate : `${l.fromDate} to ${l.toDate}`,
          category,
          note,
          status: l.status === 'APPROVED' && classTeacher ? `Approved by ${classTeacher}` : l.status,
        };
      }),
    };
  }

  async getProfile(tenantId: string, studentId: string) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }
    const teacher = await this.resolveSectionTeacher(tenantId, student.sectionId);
    const custom = (student as any).extendedProfile && typeof (student as any).extendedProfile === 'object' ? (student as any).extendedProfile : {};
    return {
      id: student.id,
      name: student.fullName,
      className: student.className,
      sectionName: student.sectionName,
      rollNo: student.rollNo || '',
      admissionNo: student.admissionNo,
      dob: student.dob || '',
      bloodGroup: student.bloodGroup || '',
      house: String(custom.house || ''),
      busRoute: String(custom.busRoute || ''),
      classTeacher: teacher?.fullName || String(custom.classTeacher || ''),
      teacherPhone: teacher?.phone || String(custom.teacherPhone || ''),
    };
  }

  async applyLeave(
    tenantId: string,
    studentId: string,
    parentUserId: string,
    dto: PortalLeaveApplyDto,
  ) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });

    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const leaveId = await this.idGen.nextId('SLE', tenantId);
    const fullReason = dto.category ? `${dto.category} | ${dto.reason}` : dto.reason;

    const leave = await this.prisma.saasStudentLeave.create({
      data: {
        id: leaveId,
        tenantId,
        studentId,
        appliedBy: parentUserId,
        fromDate: dto.fromDate,
        toDate: dto.toDate,
        reason: fullReason,
        status: 'PENDING',
      },
    });

    // Create a pending approval record as well
    const approvalId = await this.idGen.nextId('APR', tenantId);
    await this.prisma.saasApproval.create({
      data: {
        id: approvalId,
        tenantId,
        type: 'STUDENT_LEAVE',
        title: `Student leave request: ${student.fullName}`,
        description: `${dto.fromDate} to ${dto.toDate}: ${fullReason}`,
        requesterId: parentUserId,
        requesterName: 'Parent Guardian',
        status: 'PENDING',
      },
    });

    return {
      id: leave.id,
      status: leave.status,
    };
  }
}
