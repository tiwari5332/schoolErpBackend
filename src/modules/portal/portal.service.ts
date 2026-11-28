import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../infra/db/prisma.service';
import { Clock } from '../../common/clock';
import { IdGenerator } from '../../common/id.generator';
import { DomainError } from '../../common/domain.error';
import { PortalLeaveApplyDto, PortalAttendanceQueryDto } from './dto/portal.dto';

@Injectable()
export class PortalService {
  private readonly logger = new Logger(PortalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly idGen: IdGenerator,
  ) {}

  private getTodayString(): string {
    return this.clock.now().toISOString().split('T')[0];
  }

  private getCurrentMonthString(): string {
    return this.clock.now().toISOString().substring(0, 7);
  }

  // ----------------------------------------------------
  // CHILDREN
  // ----------------------------------------------------

  async getChildren(tenantId: string, parentUserId: string) {
    // Look up students for tenant.
    // In real mode, parentUserId could be matched in student.guardians JSON.
    const students = await this.prisma.saasStudent.findMany({
      where: {
        tenantId,
        status: 'ACTIVE',
      },
      take: 10,
    });

    const items = students.map(s => ({
      id: s.id,
      name: s.fullName,
      classId: s.classId,
      sectionId: s.sectionId,
      className: s.className,
      sectionName: s.sectionName,
      admissionNo: s.admissionNo,
      photoUrl: s.photoUrl ?? null,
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

    // Latest exam result
    const latestMarks = await this.prisma.saasExamMarks.findFirst({
      where: { tenantId, studentId, isAbsent: false },
      orderBy: { createdAt: 'desc' },
    });

    let latestResult: { examName: string; percentage: number } | null = null;
    if (latestMarks) {
      const exam = await this.prisma.saasExam.findFirst({
        where: { id: latestMarks.examId, tenantId },
      });
      latestResult = {
        examName: exam ? exam.name : 'Latest Exam',
        percentage: Number((latestMarks as any).percentage ?? latestMarks.marks ?? 0),
      };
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

    // Notices
    const noticesList = await this.prisma.saasNotice.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: 5,
    });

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

    const items: Array<{
      examId: string;
      examName: string;
      percentage: number;
      grade: string;
      publishedAt: string;
    }> = [];

    for (const exam of publishedExams) {
      const marks = await this.prisma.saasExamMarks.findFirst({
        where: { tenantId, studentId, examId: exam.id },
      });

      if (marks) {
        items.push({
          examId: exam.id,
          examName: exam.name,
          percentage: Number((marks as any).percentage ?? marks.marks ?? 0),
          grade: marks.grade || '',
          publishedAt: exam.updatedAt.toISOString(),
        });
      }
    }

    return { items };
  }

  // ----------------------------------------------------
  // LEAVE APPLY
  // ----------------------------------------------------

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

    const leave = await this.prisma.saasStudentLeave.create({
      data: {
        id: leaveId,
        tenantId,
        studentId,
        appliedBy: parentUserId,
        fromDate: dto.fromDate,
        toDate: dto.toDate,
        reason: dto.reason,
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
        description: `${dto.fromDate} to ${dto.toDate}: ${dto.reason}`,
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
