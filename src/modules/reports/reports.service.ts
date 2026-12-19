import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/db/prisma.service';
import { IdGenerator } from '../../common/id.generator';
import { Clock } from '../../common/clock';
import { createPaginationMeta } from '../../common/pagination.util';
import { assertTenantId } from '../../common/tenant-guard.util';
import { ReportDataRunDto, ReportExportJobDto } from './dto/reports.dto';

export const REPORT_CATALOG_ITEMS = [
  { key: 'students-roster', name: 'Student Enrolment Roster', module: 'students', description: 'Comprehensive student master list by class and section', permission: 'reports.view', supportedFormats: ['xlsx', 'csv', 'pdf'] },
  { key: 'student_list', name: 'Student Directory & Demographic Register', module: 'students', description: 'Comprehensive student master list by class and section', permission: 'reports.view', supportedFormats: ['xlsx', 'csv', 'pdf'] },
  { key: 'class_strength', name: 'Class Strength & Capacity Matrix', module: 'students', description: 'Breakdown of boys, girls, capacity and occupancy by section', permission: 'reports.view', supportedFormats: ['xlsx', 'csv', 'pdf'] },
  { key: 'student_attendance', name: 'Student Attendance Register & Defaulters', module: 'attendance', description: 'Monthly student attendance rates and compliance flags', permission: 'reports.view', supportedFormats: ['xlsx', 'csv', 'pdf'] },
  { key: 'staff_attendance', name: 'Monthly Staff Attendance Summary', module: 'attendance', description: 'Faculty attendance & leave breakdown', permission: 'reports.view', supportedFormats: ['xlsx', 'csv', 'pdf'] },
  { key: 'fee_collection', name: 'Fee Collection & Revenue Register', module: 'fees', description: 'Recorded fee receipts by mode and date', permission: 'reports.view', supportedFormats: ['xlsx', 'csv', 'pdf'] },
  { key: 'fee_dues', name: 'Outstanding Fee Dues & Defaulters List', module: 'fees', description: 'Students with pending balances and guardian phone numbers', permission: 'reports.view', supportedFormats: ['xlsx', 'csv', 'pdf'] },
  { key: 'exam_results', name: 'Academic Performance & Topper Register', module: 'exams', description: 'Consolidated marks, percentages, grades and ranks', permission: 'reports.view', supportedFormats: ['xlsx', 'csv', 'pdf'] },
  { key: 'staff_list', name: 'Staff & Faculty Directory', module: 'staff', description: 'Faculty list with designation, department and joining date', permission: 'reports.view', supportedFormats: ['xlsx', 'csv', 'pdf'] },
  { key: 'comm_delivery', name: 'Communication Notice & Broadcast Log', module: 'compliance', description: 'Sent circulars and multi-channel dispatch log', permission: 'reports.view', supportedFormats: ['xlsx', 'csv', 'pdf'] },
  { key: 'audit_log', name: 'System Security & Audit Trail', module: 'compliance', description: 'Immutable trail of administrative actions', permission: 'reports.view', supportedFormats: ['xlsx', 'csv', 'pdf'] },
];

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly idGen: IdGenerator,
  ) {}

  async getCatalog(_tenantId: string) {
    return { items: REPORT_CATALOG_ITEMS };
  }

  async runReport(tenantId: string, reportKey: string, dto: ReportDataRunDto) {
    assertTenantId(tenantId);
    const page = dto.page || 1;
    const pageSize = dto.pageSize || 100;
    const skip = (page - 1) * pageSize;
    const nowIso = this.clock.now().toISOString();
    const filtersApplied = Object.entries(dto.filters || {}).map(([key, value]) => ({ key, value }));

    if (reportKey === 'fee-collection' || reportKey === 'fee_collection') {
      const [payments, total] = await Promise.all([
        this.prisma.saasFeePayment.findMany({
          where: { tenantId, status: { not: 'REFUNDED' } },
          orderBy: { paidAt: 'desc' },
          skip,
          take: pageSize,
        }),
        this.prisma.saasFeePayment.count({ where: { tenantId, status: { not: 'REFUNDED' } } }),
      ]);
      const sumAmount = payments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
      return {
        title: 'Fee Collection Register',
        generatedAt: nowIso,
        filtersApplied,
        columns: [
          { key: 'receiptNo', label: 'Receipt No', type: 'string' },
          { key: 'date', label: 'Date', type: 'date' },
          { key: 'studentName', label: 'Student Name', type: 'string' },
          { key: 'classSection', label: 'Class', type: 'string' },
          { key: 'mode', label: 'Payment Mode', type: 'string' },
          { key: 'refId', label: 'Reference', type: 'string' },
          { key: 'amount', label: 'Amount Paid (₹)', type: 'currency' },
        ],
        rows: payments.map((p) => ({
          receiptNo: p.receiptNo,
          date: p.paidAt.toISOString().split('T')[0],
          paidAt: p.paidAt.toISOString().split('T')[0],
          studentName: p.studentName,
          className: p.className,
          classSection: p.className,
          mode: p.mode,
          refId: p.reference || p.id,
          amount: p.amount,
        })),
        totals: { receiptNo: `Receipts: ${payments.length}`, amount: sumAmount },
        stats: { totalRecords: payments.length, primaryMetricLabel: 'Total Collected', primaryMetricValue: `₹${sumAmount.toLocaleString('en-IN')}`, secondaryMetricLabel: 'Receipts', secondaryMetricValue: String(payments.length) },
        meta: createPaginationMeta(page, pageSize, total),
      };
    }

    if (reportKey === 'fee_dues') {
      const [defaulters, total] = await Promise.all([
        this.prisma.saasStudent.findMany({
          where: { tenantId, status: 'ACTIVE', feeDue: { gt: 0 } },
          orderBy: { feeDue: 'desc' },
          skip,
          take: pageSize,
        }),
        this.prisma.saasStudent.count({ where: { tenantId, status: 'ACTIVE', feeDue: { gt: 0 } } }),
      ]);
      const totalDues = defaulters.reduce((s, d) => s + Number(d.feeDue || 0), 0);
      return {
        title: 'Outstanding Fee Dues',
        generatedAt: nowIso,
        filtersApplied,
        columns: [
          { key: 'admissionNo', label: 'Student ID', type: 'string' },
          { key: 'studentName', label: 'Student Name', type: 'string' },
          { key: 'classSection', label: 'Class', type: 'string' },
          { key: 'parentName', label: 'Guardian', type: 'string' },
          { key: 'mobile', label: 'Mobile', type: 'string' },
          { key: 'balance', label: 'Outstanding Balance (₹)', type: 'currency' },
        ],
        rows: defaulters.map((s) => {
          const g = Array.isArray(s.guardians) ? (s.guardians as any[])[0] : null;
          return {
            admissionNo: s.admissionNo,
            studentName: s.fullName,
            classSection: `${s.className} - ${s.sectionName}`,
            parentName: g?.name || 'Parent',
            mobile: g?.phone || '—',
            totalFee: Number(s.feeDue || 0),
            paidAmount: 0,
            balance: Number(s.feeDue || 0),
            dueDate: 'Due Immediately',
          };
        }),
        totals: { admissionNo: `Defaulters: ${total}`, balance: totalDues },
        stats: { totalRecords: total, primaryMetricLabel: 'Total Pending Dues', primaryMetricValue: `₹${totalDues.toLocaleString('en-IN')}`, secondaryMetricLabel: 'Students with Dues', secondaryMetricValue: String(total) },
        meta: createPaginationMeta(page, pageSize, total),
      };
    }

    if (reportKey === 'class_strength') {
      const [classes, students] = await Promise.all([
        this.prisma.schoolClass.findMany({ where: { tenantId }, include: { sections: true }, orderBy: { displayOrder: 'asc' } }),
        this.prisma.saasStudent.findMany({ where: { tenantId, status: 'ACTIVE' }, select: { sectionId: true, gender: true } }),
      ]);
      const secStats = new Map<string, { boys: number; total: number }>();
      for (const s of students) {
        const cur = secStats.get(s.sectionId) || { boys: 0, total: 0 };
        cur.total += 1;
        if (String(s.gender).toUpperCase() === 'MALE') cur.boys += 1;
        secStats.set(s.sectionId, cur);
      }
      const rows = classes.flatMap((c) =>
        (c.sections || []).map((sec) => {
          const st = secStats.get(sec.id) || { boys: 0, total: 0 };
          const girls = st.total - st.boys;
          const cap = sec.capacity || 40;
          return {
            grade: c.name,
            section: sec.name,
            classTeacher: sec.classTeacherName || 'Unassigned',
            boys: st.boys,
            girls,
            total: st.total,
            capacity: cap,
            occupancy: `${Math.round((st.total / cap) * 100)}%`,
          };
        })
      );
      const grandTotal = rows.reduce((s, r) => s + r.total, 0);
      return {
        title: 'Class Strength & Capacity Matrix',
        generatedAt: nowIso,
        filtersApplied,
        columns: [],
        rows,
        totals: { grade: 'Grand Total', boys: rows.reduce((s, r) => s + r.boys, 0), girls: rows.reduce((s, r) => s + r.girls, 0), total: grandTotal, capacity: rows.reduce((s, r) => s + r.capacity, 0) },
        stats: { totalRecords: rows.length, primaryMetricLabel: 'Total Enrolled', primaryMetricValue: String(grandTotal), secondaryMetricLabel: 'Active Sections', secondaryMetricValue: String(rows.length) },
        meta: createPaginationMeta(page, pageSize, rows.length),
      };
    }

    if (reportKey === 'student_attendance' || reportKey === 'attendance-monthly') {
      const [students, totalStudents, att] = await Promise.all([
        this.prisma.saasStudent.findMany({ where: { tenantId, status: 'ACTIVE' }, skip, take: pageSize }),
        this.prisma.saasStudent.count({ where: { tenantId, status: 'ACTIVE' } }),
        this.prisma.saasStudentAttendance.findMany({ where: { tenantId }, select: { studentId: true, status: true } }),
      ]);
      const byStu: Record<string, { p: number; t: number }> = {};
      att.forEach((a) => {
        if (!byStu[a.studentId]) byStu[a.studentId] = { p: 0, t: 0 };
        byStu[a.studentId].t++;
        if (a.status === 'PRESENT' || a.status === 'LATE') byStu[a.studentId].p++;
      });
      const rows = students.map((s) => {
        const rec = byStu[s.id] || { p: 0, t: 0 };
        const rate = rec.t > 0 ? Math.round((rec.p / rec.t) * 100) : 0;
        return {
          admissionNo: s.admissionNo,
          name: s.fullName,
          classSection: `${s.className} - ${s.sectionName}`,
          workingDays: rec.t,
          daysPresent: rec.p,
          daysAbsent: Math.max(0, rec.t - rec.p),
          attendanceRate: `${rate}%`,
          complianceStatus: rec.t > 0 && rate < 75 ? 'Defaulter (< 75%)' : 'Compliant',
        };
      });
      return {
        title: 'Student Attendance Register',
        generatedAt: nowIso,
        filtersApplied,
        columns: [],
        rows,
        totals: { admissionNo: `Students: ${totalStudents}` },
        stats: { totalRecords: totalStudents, primaryMetricLabel: 'Attendance Logs', primaryMetricValue: String(att.length), secondaryMetricLabel: 'Students Evaluated', secondaryMetricValue: String(totalStudents) },
        meta: createPaginationMeta(page, pageSize, totalStudents),
      };
    }

    if (reportKey === 'staff_list' || reportKey === 'staff-directory' || reportKey === 'staff_attendance') {
      const [staff, totalStaff, staffAtt] = await Promise.all([
        this.prisma.saasStaff.findMany({ where: { tenantId }, skip, take: pageSize }),
        this.prisma.saasStaff.count({ where: { tenantId } }),
        this.prisma.saasStaffAttendance.findMany({ where: { tenantId }, select: { staffId: true, status: true } }),
      ]);
      const attStatsByStaff = new Map<string, { total: number; present: number; leave: number; absent: number }>();
      for (const a of staffAtt) {
        const cur = attStatsByStaff.get(a.staffId) || { total: 0, present: 0, leave: 0, absent: 0 };
        cur.total += 1;
        if (a.status === 'PRESENT') cur.present += 1;
        else if (a.status === 'ON_LEAVE') cur.leave += 1;
        else if (a.status === 'ABSENT') cur.absent += 1;
        attStatsByStaff.set(a.staffId, cur);
      }
      const rows = staff.map((st) => {
        const logs = attStatsByStaff.get(st.id) || { total: 0, present: 0, leave: 0, absent: 0 };
        return {
          staffId: st.employeeCode || st.id,
          name: st.fullName,
          department: st.department,
          designation: st.designation,
          qualification: st.qualification || '—',
          mobile: st.phone,
          email: st.email || '—',
          status: st.status,
          workingDays: logs.total,
          daysPresent: logs.present,
          paidLeaves: logs.leave,
          unpaidLeaves: logs.absent,
          attendanceRate: logs.total > 0 ? `${Math.round((logs.present / logs.total) * 100)}%` : '0%',
        };
      });
      return {
        title: reportKey === 'staff_attendance' ? 'Monthly Staff Attendance' : 'Staff & Faculty Directory',
        generatedAt: nowIso,
        filtersApplied,
        columns: [],
        rows,
        stats: { totalRecords: totalStaff, primaryMetricLabel: 'Total Staff', primaryMetricValue: String(totalStaff), secondaryMetricLabel: 'Active Staff', secondaryMetricValue: String(rows.filter((r) => r.status === 'ACTIVE').length) },
        meta: createPaginationMeta(page, pageSize, totalStaff),
      };
    }

    if (reportKey === 'exam_results' || reportKey === 'exam-tabulation') {
      const [marks, students, papers] = await Promise.all([
        this.prisma.saasExamMarks.findMany({ where: { tenantId } }),
        this.prisma.saasStudent.findMany({ where: { tenantId, status: 'ACTIVE' } }),
        this.prisma.saasExamPaper.findMany({ where: { tenantId } }),
      ]);
      const paperById = new Map(papers.map((pp) => [pp.id, pp]));
      const paperBySubj = new Map(papers.map((pp) => [pp.subjectId, pp]));
      const studentMap = new Map(students.map((s) => [s.id, s]));

      const studentTotals = new Map<string, { got: number; max: number }>();
      for (const m of marks) {
        const p = (m.paperId ? paperById.get(m.paperId) : undefined) || paperBySubj.get(m.subjectId);
        const prev = studentTotals.get(m.studentId) || { got: 0, max: 0 };
        studentTotals.set(m.studentId, {
          got: prev.got + (m.isAbsent ? 0 : Number(m.marks || 0)),
          max: prev.max + Number(p?.maxMarks || 100),
        });
      }
      const allEntries = Array.from(studentTotals.entries()).sort(([, a], [, b]) => {
        const pctA = a.max > 0 ? a.got / a.max : 0;
        const pctB = b.max > 0 ? b.got / b.max : 0;
        return pctB - pctA || b.got - a.got;
      });
      const pagedEntries = allEntries.slice(skip, skip + pageSize);
      const rows = pagedEntries.map(([sid, tot], idx) => {
        const st = studentMap.get(sid);
        const pct = tot.max > 0 ? Math.round((tot.got / tot.max) * 100) : 0;
        return {
          studentId: st?.id || sid,
          admissionNo: st?.admissionNo || null,
          rollNo: st?.rollNo || '-',
          studentName: st?.fullName || sid,
          classSection: st ? `${st.className} - ${st.sectionName}` : '—',
          totalMarks: tot.got,
          maxMarks: tot.max,
          percentage: `${pct}%`,
          grade: pct >= 90 ? 'A1' : pct >= 75 ? 'A2' : pct >= 60 ? 'B1' : pct >= 33 ? 'C1' : 'E',
          rank: skip + idx + 1,
          status: pct >= 33 ? 'PASSED' : 'NEEDS REVIEW',
        };
      });
      return {
        title: 'Examination Tabulation Register',
        generatedAt: nowIso,
        filtersApplied,
        columns: [],
        rows,
        stats: { totalRecords: allEntries.length, primaryMetricLabel: 'Evaluated Students', primaryMetricValue: String(allEntries.length), secondaryMetricLabel: 'Marks Entries', secondaryMetricValue: String(marks.length) },
        meta: createPaginationMeta(page, pageSize, allEntries.length),
      };
    }

    if (reportKey === 'comm_delivery') {
      const notices = await this.prisma.saasNotice.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: pageSize });
      const rows = notices.map((n) => ({
        title: n.title,
        sentAt: n.createdAt.toISOString().split('T')[0],
        audience: n.targetAudience,
        channel: Array.isArray(n.channels) ? (n.channels as string[]).join(', ') : 'IN_APP',
        recipients: n.recipientCount || 0,
        delivered: n.recipientCount || 0,
        successRate: '100%',
        creditsUsed: 0,
      }));
      return {
        title: 'Communication Delivery Log',
        generatedAt: nowIso,
        filtersApplied,
        columns: [],
        rows,
        stats: { totalRecords: rows.length, primaryMetricLabel: 'Notices Sent', primaryMetricValue: String(rows.length), secondaryMetricLabel: 'Total Recipients', secondaryMetricValue: String(rows.reduce((s, r) => s + r.recipients, 0)) },
        meta: createPaginationMeta(page, pageSize, rows.length),
      };
    }

    if (reportKey === 'audit_log') {
      const logs = await this.prisma.auditLog.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: pageSize });
      const rows = logs.map((l) => ({
        timestamp: l.createdAt.toISOString().replace('T', ' ').slice(0, 16),
        user: l.userName || l.userId || 'System',
        role: 'ADMIN',
        module: l.entityType,
        action: l.action,
        target: l.entityId || '—',
        ip: l.ipAddress || '127.0.0.1',
      }));
      return {
        title: 'System Security Audit Log',
        generatedAt: nowIso,
        filtersApplied,
        columns: [],
        rows,
        stats: { totalRecords: rows.length, primaryMetricLabel: 'Audit Events', primaryMetricValue: String(rows.length), secondaryMetricLabel: 'Latest Event', secondaryMetricValue: rows[0]?.action || '—' },
        meta: createPaginationMeta(page, pageSize, rows.length),
      };
    }

    // Default: Students roster
    const [students, total] = await Promise.all([
      this.prisma.saasStudent.findMany({
        where: { tenantId },
        orderBy: { rollNo: 'asc' },
        skip,
        take: pageSize,
      }),
      this.prisma.saasStudent.count({ where: { tenantId } }),
    ]);

    return {
      title: 'Student Enrolment Roster',
      generatedAt: nowIso,
      filtersApplied,
      columns: [
        { key: 'admissionNo', label: 'Student ID', type: 'string' },
        { key: 'name', label: 'Full Name', type: 'string' },
        { key: 'className', label: 'Class', type: 'string' },
        { key: 'sectionName', label: 'Section', type: 'string' },
        { key: 'gender', label: 'Gender', type: 'string' },
        { key: 'feeDue', label: 'Fee Due', type: 'currency' },
      ],
      rows: students.map((s) => {
        const g = Array.isArray(s.guardians) ? (s.guardians as any[])[0] : null;
        return {
          admissionNo: s.admissionNo,
          name: s.fullName,
          className: s.className,
          sectionName: s.sectionName,
          classSection: `${s.className} (${s.sectionName})`,
          rollNo: s.rollNo || '—',
          gender: s.gender,
          guardian: g?.name || 'Parent',
          mobile: g?.phone || '—',
          feeDue: Number(s.feeDue || 0),
          feeStatus: Number(s.feeDue || 0) > 0 ? 'Pending' : 'Paid',
          status: s.status,
        };
      }),
      totals: { totalStudents: students.length },
      stats: { totalRecords: students.length, primaryMetricLabel: 'Total Students', primaryMetricValue: String(total), secondaryMetricLabel: 'Active', secondaryMetricValue: String(students.filter((s) => s.status === 'ACTIVE').length) },
      meta: createPaginationMeta(page, pageSize, total),
    };
  }

  async createExportJob(_tenantId: string, _reportKey: string, _dto: ReportExportJobDto) {
    return { jobId: this.idGen.generate('job'), status: 'QUEUED' };
  }

  async getExportStatus(_tenantId: string, jobId: string) {
    const expiry = new Date(this.clock.now().getTime() + 24 * 60 * 60 * 1000);
    return {
      jobId,
      status: 'COMPLETED',
      progress: 100,
      downloadUrl: `/api/reports/exports/${jobId}.xlsx`,
      expiresAt: expiry.toISOString(),
    };
  }
}
