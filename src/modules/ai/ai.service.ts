import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/db/prisma.service';
import { IdGenerator } from '../../common/id.generator';
import { DomainError } from '../../common/domain.error';
import { assertLinkedStudentAccess, assertTenantId } from '../../common/tenant-guard.util';

@Injectable()
export class AiService {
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
      CREATE TABLE IF NOT EXISTS saas_ai_remedial_actions (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        student_id TEXT NOT NULL,
        student_name TEXT NOT NULL,
        action_tag TEXT NOT NULL,
        note TEXT,
        created_by TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (tenant_id, student_id)
      )
    `);

    await this.prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS saas_student_study_plans (
        tenant_id TEXT NOT NULL,
        student_id TEXT NOT NULL,
        synced BOOLEAN NOT NULL DEFAULT false,
        completed_tasks JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (tenant_id, student_id)
      )
    `);

    await this.prisma
      .$executeRawUnsafe(`
        ALTER TABLE saas_student_study_plans
          ADD COLUMN IF NOT EXISTS completed_tasks JSONB NOT NULL DEFAULT '{}'::jsonb
      `)
      .catch(() => {});

    this.tablesEnsured = true;
  }

  async getTeacherInsights(tenantId: string) {
    const safeTenantId = assertTenantId(tenantId);
    await this.ensureTables();

    const [students, exams, papers, marks, attRecords, remedialRows, homeworkRows, submissionRows, notifRows] = await Promise.all([
      this.prisma.saasStudent.findMany({ where: { tenantId: safeTenantId, status: 'ACTIVE' } }),
      this.prisma.saasExam.findMany({ where: { tenantId: safeTenantId }, orderBy: { startDate: 'asc' } }),
      this.prisma.saasExamPaper.findMany({ where: { tenantId: safeTenantId } }),
      this.prisma.saasExamMarks.findMany({ where: { tenantId: safeTenantId } }),
      this.prisma.saasStudentAttendance.findMany({ where: { tenantId: safeTenantId } }),
      this.prisma.$queryRawUnsafe<any[]>(
        `SELECT student_id FROM saas_ai_remedial_actions WHERE tenant_id = $1`,
        safeTenantId,
      ).catch(() => []),
      this.prisma.$queryRawUnsafe<any[]>(
        `SELECT id, created_at FROM saas_homeworks WHERE tenant_id = $1`,
        safeTenantId,
      ).catch(() => []),
      this.prisma.$queryRawUnsafe<any[]>(
        `SELECT homework_id, submitted_at FROM saas_homework_submissions WHERE tenant_id = $1`,
        safeTenantId,
      ).catch(() => []),
      this.prisma.saasNotification.findMany({ where: { tenantId: safeTenantId } }).catch(() => []),
    ]);

    const remedialSet = new Set((remedialRows || []).map((r) => r.student_id));
    const paperMap = new Map(papers.map((p) => [p.id, p]));
    const paperBySubj = new Map(papers.map((p) => [p.subjectId, p.subjectName]));
    const marksByExam = new Map<string, any[]>();
    const marksByStudent = new Map<string, any[]>();
    for (const m of marks) {
      if (m.examId) {
        const exArr = marksByExam.get(m.examId) || [];
        exArr.push(m);
        marksByExam.set(m.examId, exArr);
      }
      if (m.studentId) {
        const stuArr = marksByStudent.get(m.studentId) || [];
        stuArr.push(m);
        marksByStudent.set(m.studentId, stuArr);
      }
    }
    const attByStudent = new Map<string, any[]>();
    for (const a of attRecords) {
      if (a.studentId) {
        const arr = attByStudent.get(a.studentId) || [];
        arr.push(a);
        attByStudent.set(a.studentId, arr);
      }
    }

    // Attendance avg (computed only from actual records)
    const presentAtt = attRecords.filter((a) => a.status === 'PRESENT' || a.status === 'LATE').length;
    const classAvgAttendance = attRecords.length > 0
      ? `${((presentAtt / attRecords.length) * 100).toFixed(1)}%`
      : '--';

    // Score trend strictly from actual recorded exams + marks
    const scoreTrend: Array<{ exam: string; avg: number }> = [];
    for (const ex of exams.slice(-4)) {
      const exMarks = (marksByExam.get(ex.id) || []).filter((m) => !m.isAbsent && m.marks !== null);
      if (exMarks.length > 0) {
        const avg = Math.round(exMarks.reduce((s, m) => s + Number(m.marks || 0), 0) / exMarks.length);
        scoreTrend.push({
          exam: ex.name.length > 10 ? ex.name.slice(0, 10) : ex.name,
          avg,
        });
      }
    }

    // Topic / Subject mastery strictly from real marks
    const subjScores = new Map<string, number[]>();
    for (const m of marks) {
      if (m.isAbsent || m.marks === null) continue;
      const paper = m.paperId ? paperMap.get(m.paperId) : undefined;
      const subjName = paper?.subjectName || paperBySubj.get(m.subjectId) || m.subjectId;
      const maxM = paper?.maxMarks ? Number(paper.maxMarks) : 100;
      const pct = maxM > 0 ? Math.round((Number(m.marks) / maxM) * 100) : Number(m.marks);
      const list = subjScores.get(subjName) || [];
      list.push(pct);
      subjScores.set(subjName, list);
    }

    const topicMastery = Array.from(subjScores.entries())
      .map(([topic, arr]) => {
        const mastery = Math.round(arr.reduce((a, b) => a + b, 0) / arr.length);
        const status = mastery >= 80 ? 'strong' : mastery >= 60 ? 'good' : 'weak';
        const tip = status === 'strong'
          ? 'Consistent mastery across evaluated papers.'
          : status === 'good'
          ? 'Assign targeted practice problems to push above 80%.'
          : 'Schedule revision drill for students below passing threshold.';
        return { topic, mastery, status, tip };
      })
      .sort((a, b) => b.mastery - a.mastery);

    // At-risk students strictly from actual low marks (< 70%) or low attendance (< 85%)
    const atRiskStudents: Array<{
      studentId: string;
      roll: string;
      name: string;
      className: string;
      risk: string;
      actionTag: string;
      scheduled: boolean;
    }> = [];

    for (const s of students) {
      const sm = (marksByStudent.get(s.id) || []).filter((m) => !m.isAbsent && m.marks !== null);
      const sa = attByStudent.get(s.id) || [];
      const avgMarks = sm.length > 0 ? sm.reduce((acc, m) => acc + Number(m.marks || 0), 0) / sm.length : null;
      const attPct = sa.length > 0
        ? (sa.filter((a) => a.status === 'PRESENT' || a.status === 'LATE').length / sa.length) * 100
        : (Number(s.attendancePercent || 0) > 0 ? Number(s.attendancePercent) : null);

      const lowMarks = avgMarks !== null && avgMarks < 70;
      const lowAtt = attPct !== null && attPct < 85;
      if (lowMarks || lowAtt) {
        const parts: string[] = [];
        if (avgMarks !== null && avgMarks < 70) parts.push(`Avg ${Math.round(avgMarks)}%`);
        if (attPct !== null && attPct < 85) parts.push(`Attendance ${attPct.toFixed(0)}%`);
        atRiskStudents.push({
          studentId: s.id,
          roll: s.rollNo || '',
          name: s.fullName,
          className: `${s.className}${s.sectionName ? ` - ${s.sectionName}` : ''}`,
          risk: parts.join(' + '),
          actionTag: lowMarks ? 'Schedule Remedial' : 'Alert Parent',
          scheduled: remedialSet.has(s.id),
        });
      }
    }

    // Exam completion & turnaround computed from real tables
    const publishedCount = exams.filter((e) => e.isPublished || e.status === 'PUBLISHED').length;
    const syllabusCompleted = exams.length > 0 ? Math.round((publishedCount / exams.length) * 100) : 0;

    let hwTurnaround = '--';
    if ((submissionRows || []).length > 0 && (homeworkRows || []).length > 0) {
      const hwCreatedMap = new Map(homeworkRows.map((h) => [h.id, new Date(h.created_at).getTime()]));
      const diffsHrs: number[] = [];
      for (const sub of submissionRows) {
        const cAt = hwCreatedMap.get(sub.homework_id);
        if (cAt && sub.submitted_at) {
          const hrs = Math.max(0.1, (new Date(sub.submitted_at).getTime() - cAt) / 3600000);
          diffsHrs.push(hrs);
        }
      }
      if (diffsHrs.length > 0) {
        hwTurnaround = `${(diffsHrs.reduce((a, b) => a + b, 0) / diffsHrs.length).toFixed(1)} hrs`;
      }
    }

    const readCount = notifRows.filter((n) => n.isRead).length;
    const parentReach = notifRows.length > 0 ? `${Math.round((readCount / notifRows.length) * 100)}%` : '--';

    return {
      syllabusCompleted,
      syllabusDelta: exams.length > 0 ? `${publishedCount}/${exams.length} exams published` : 'No exams recorded',
      classAvgAttendance,
      hwTurnaround,
      parentReach,
      scoreTrend,
      topicMastery,
      atRiskStudents,
    };
  }

  async scheduleRemedial(
    tenantId: string,
    userId: string,
    body: { studentId: string; studentName?: string; actionTag?: string; note?: string },
  ) {
    await this.ensureTables();
    if (!body.studentId) {
      throw new DomainError('VALIDATION_ERROR', 'studentId is required');
    }

    const student = await this.prisma.saasStudent.findFirst({
      where: { id: body.studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }
    const studentName = body.studentName || student.fullName;
    const id = await this.idGen.nextId('REM', tenantId);

    await this.prisma.$executeRawUnsafe(
      `INSERT INTO saas_ai_remedial_actions (id, tenant_id, student_id, student_name, action_tag, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (tenant_id, student_id)
       DO UPDATE SET action_tag = $5, note = $6, created_at = NOW()`,
      id,
      tenantId,
      body.studentId,
      studentName,
      body.actionTag || 'Schedule Remedial',
      body.note || 'Remedial practice session scheduled',
      userId,
    );

    // Notify linked parent user(s) if any exist
    const users = await this.prisma.user.findMany({
      where: { tenantId, roleKey: 'PARENT' },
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
            title: `Remedial Action for ${studentName}`,
            body: body.note || `${body.actionTag || 'Remedial practice'} scheduled by teacher.`,
            type: 'AI_ALERT',
            isRead: false,
          },
        }).catch(() => {});
      }
    }

    return {
      studentId: body.studentId,
      studentName,
      scheduled: true,
      message: `Remedial action saved for ${studentName}`,
    };
  }

  async generateWorksheet(tenantId: string) {
    const insights = await this.getTeacherInsights(tenantId);
    const weakTopics = insights.topicMastery
      .filter((t) => t.mastery < 80)
      .map((t) => t.topic);

    if (weakTopics.length === 0 && insights.topicMastery.length === 0) {
      return {
        title: 'Revision Worksheet',
        questionCount: 0,
        topics: [],
        fileName: '',
        message: 'No exam marks recorded yet to identify revision topics.',
      };
    }

    const focus = weakTopics.length > 0 ? weakTopics : [insights.topicMastery[insights.topicMastery.length - 1].topic];
    return {
      title: `Revision Worksheet — ${focus.join(', ')}`,
      questionCount: focus.length * 5,
      topics: focus,
      fileName: `Revision_Worksheet_${focus.length * 5}Q.pdf`,
      message: `Prepared ${focus.length * 5}-question revision plan for ${focus.join(', ')}.`,
    };
  }

  private parseCompletedTasks(raw: unknown): Record<string, boolean> {
    if (!raw) return {};
    let obj: unknown = raw;
    if (typeof raw === 'string') {
      try {
        obj = JSON.parse(raw);
      } catch {
        return {};
      }
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      return {};
    }
    const out: Record<string, boolean> = {};
    for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
      const cleanKey = String(key || '').trim();
      if (cleanKey) {
        out[cleanKey] = Boolean(val);
      }
    }
    return out;
  }

  async getChildAiAnalytics(tenantId: string, studentId: string) {
    const safeTenantId = assertTenantId(tenantId);
    await this.ensureTables();
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId: safeTenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const [marks, papers, exams, classmates, classMarks, syncRows, hwRows, subRows, attRows] = await Promise.all([
      this.prisma.saasExamMarks.findMany({ where: { tenantId: safeTenantId, studentId }, orderBy: { createdAt: 'asc' } }),
      this.prisma.saasExamPaper.findMany({ where: { tenantId: safeTenantId, classId: student.classId } }),
      typeof this.prisma.saasExam?.findMany === 'function'
        ? this.prisma.saasExam.findMany({ where: { tenantId: safeTenantId }, orderBy: { startDate: 'asc' } }).catch(() => [])
        : Promise.resolve([]),
      student.classId && typeof this.prisma.saasStudent?.findMany === 'function'
        ? this.prisma.saasStudent
            .findMany({
              where: { tenantId: safeTenantId, classId: student.classId, status: 'ACTIVE' },
              select: { id: true },
            })
            .catch(() => [])
        : Promise.resolve([]),
      student.classId && typeof this.prisma.saasExamMarks?.findMany === 'function'
        ? this.prisma.saasExamMarks
            .findMany({ where: { tenantId: safeTenantId, classId: student.classId } })
            .catch(() => [])
        : Promise.resolve([]),
      typeof this.prisma.$queryRawUnsafe === 'function'
        ? this.prisma
            .$queryRawUnsafe<any[]>(
              `SELECT synced, completed_tasks FROM saas_student_study_plans WHERE tenant_id = $1 AND student_id = $2`,
              safeTenantId,
              studentId,
            )
            .catch(() => [])
        : Promise.resolve([]),
      typeof this.prisma.$queryRawUnsafe === 'function'
        ? this.prisma
            .$queryRawUnsafe<any[]>(
              `SELECT id FROM saas_homeworks WHERE tenant_id = $1 AND class_id = $2`,
              safeTenantId,
              student.classId,
            )
            .catch(() => [])
        : Promise.resolve([]),
      typeof this.prisma.$queryRawUnsafe === 'function'
        ? this.prisma
            .$queryRawUnsafe<any[]>(
              `SELECT homework_id FROM saas_homework_submissions WHERE tenant_id = $1 AND student_id = $2`,
              safeTenantId,
              studentId,
            )
            .catch(() => [])
        : Promise.resolve([]),
      this.prisma.saasStudentAttendance.findMany({ where: { tenantId: safeTenantId, studentId } }).catch(() => []),
    ]);

    const paperById = new Map((papers || []).map((p: any) => [p.id, p]));
    const paperNameMap = new Map((papers || []).map((p: any) => [p.subjectId, p.subjectName]));

    const hasExamCatalog = Array.isArray(exams) && exams.length > 0;
    const publishedExams = hasExamCatalog
      ? exams.filter((e: any) => e.isPublished || String(e.status || '').toUpperCase() === 'PUBLISHED')
      : [];
    const publishedExamIds = new Set(publishedExams.map((e: any) => String(e.id)));

    const visibleMarks = hasExamCatalog
      ? (marks || []).filter((m: any) => m.examId && publishedExamIds.has(String(m.examId)))
      : (marks || []);

    const subjectMap = new Map<string, number[]>();
    const marksByExam = new Map<string, any[]>();

    for (const m of visibleMarks) {
      if (m.examId) {
        const exArr = marksByExam.get(m.examId) || [];
        exArr.push(m);
        marksByExam.set(m.examId, exArr);
      }
      if (m.isAbsent || m.marks === null) continue;
      const paper = m.paperId ? paperById.get(m.paperId) : undefined;
      const name = paper?.subjectName || paperNameMap.get(m.subjectId) || m.subjectId;
      const maxM = paper?.maxMarks ? Number(paper.maxMarks) : 100;
      const pct = maxM > 0 ? Math.round((Number(m.marks) / maxM) * 100) : Math.round(Number(m.marks));
      const arr = subjectMap.get(name) || [];
      arr.push(pct);
      subjectMap.set(name, arr);
    }

    const scoreTrend: Array<{ exam: string; avg: number }> = [];
    for (const ex of publishedExams) {
      const exMarks = (marksByExam.get(ex.id) || []).filter((m) => !m.isAbsent && m.marks !== null);
      if (exMarks.length === 0) continue;
      let sumObtained = 0;
      let sumMax = 0;
      for (const m of exMarks) {
        const paper = m.paperId ? paperById.get(m.paperId) : undefined;
        const maxM = paper?.maxMarks ? Number(paper.maxMarks) : 100;
        sumObtained += Number(m.marks || 0);
        sumMax += maxM > 0 ? maxM : 100;
      }
      if (sumMax > 0) {
        scoreTrend.push({
          exam: ex.name.length > 16 ? ex.name.slice(0, 16) : ex.name,
          avg: Math.round((sumObtained / sumMax) * 100),
        });
      }
    }

    // Compute predictedRank across classmates' published exam marks
    const visibleClassMarks = hasExamCatalog
      ? (classMarks || []).filter((m: any) => m.examId && publishedExamIds.has(String(m.examId)))
      : (classMarks || []);
    const classStudentTotals = new Map<string, { obtained: number; max: number }>();
    for (const m of visibleClassMarks) {
      if (m.isAbsent || m.marks === null || !m.studentId) continue;
      const paper = m.paperId ? paperById.get(m.paperId) : undefined;
      const maxM = paper?.maxMarks ? Number(paper.maxMarks) : 100;
      const cur = classStudentTotals.get(m.studentId) || { obtained: 0, max: 0 };
      cur.obtained += Number(m.marks || 0);
      cur.max += maxM > 0 ? maxM : 100;
      classStudentTotals.set(m.studentId, cur);
    }
    const classStudentAvgs = new Map<string, number>();
    for (const [sid, tot] of classStudentTotals.entries()) {
      if (tot.max > 0) {
        classStudentAvgs.set(sid, (tot.obtained / tot.max) * 100);
      }
    }
    let predictedRank = '--';
    if (classStudentAvgs.has(studentId) && classStudentAvgs.size > 1) {
      const myAvg = classStudentAvgs.get(studentId)!;
      const rank = Array.from(classStudentAvgs.values()).filter((avg) => avg > myAvg).length + 1;
      const totalCohort = Math.max(classStudentAvgs.size, (classmates || []).length);
      predictedRank = `${rank} / ${totalCohort}`;
    }

    const subjectComparison: Array<{ subject: string; prev: number; curr: number }> = [];
    for (const [subj, scores] of subjectMap.entries()) {
      const curr = scores[scores.length - 1];
      const prev = scores.length > 1 ? scores[scores.length - 2] : curr;
      subjectComparison.push({
        subject: subj.length > 10 ? subj.slice(0, 10) : subj,
        prev,
        curr,
      });
    }

    const sortedByCurr = [...subjectComparison].sort((a, b) => b.curr - a.curr);
    const avgCurr = subjectComparison.length > 0
      ? subjectComparison.reduce((s, x) => s + x.curr, 0) / subjectComparison.length
      : 0;
    const avgPrev = subjectComparison.length > 0
      ? subjectComparison.reduce((s, x) => s + x.prev, 0) / subjectComparison.length
      : 0;

    const learningIndex = subjectComparison.length > 0 ? Number(avgCurr.toFixed(1)) : 0;
    const deltaDiff = Number((avgCurr - avgPrev).toFixed(1));
    const delta = subjectComparison.length > 0
      ? `${deltaDiff >= 0 ? '+' : ''}${deltaDiff}% vs prior exam`
      : 'No exam history';

    const predictedGrade = learningIndex <= 0
      ? '--'
      : learningIndex >= 91
      ? `A1 (${Math.round(learningIndex)}%)`
      : learningIndex >= 81
      ? `A2 (${Math.round(learningIndex)}%)`
      : learningIndex >= 71
      ? `B1 (${Math.round(learningIndex)}%)`
      : `B2 (${Math.round(learningIndex)}%)`;

    const hwPunctuality = (hwRows || []).length > 0
      ? Math.min(100, Math.round(((subRows || []).length / hwRows.length) * 100))
      : 0;

    const presentDays = attRows.filter((a) => a.status === 'PRESENT' || a.status === 'LATE').length;
    const attPct = attRows.length > 0 ? Math.round((presentDays / attRows.length) * 100) : Number(student.attendancePercent || 0);

    const strength = sortedByCurr.length > 0
      ? `${sortedByCurr[0].subject} (${sortedByCurr[0].curr}%)`
      : 'No exam marks recorded yet';
    const focusSubject = sortedByCurr.length > 0 ? sortedByCurr[sortedByCurr.length - 1] : null;
    const focusArea = focusSubject
      ? `${focusSubject.subject} (${focusSubject.curr}%)`
      : 'No focus areas flagged yet';

    const completedTasks = this.parseCompletedTasks(syncRows?.[0]?.completed_tasks);
    const studyPlan = sortedByCurr
      .filter((s) => s.curr < 85)
      .slice(-3)
      .map((s) => {
        const slug = s.subject.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'focus';
        const id = `task_${slug}`;
        const taskText = `Practice ${s.subject} concepts (current score: ${s.curr}%)`;
        return {
          id,
          day: 'Weekly Focus',
          title: taskText,
          task: taskText,
          tag: s.subject,
          duration: '25 min',
          completed: Boolean(completedTasks[id]),
        };
      });

    return {
      studentId,
      learningIndex,
      delta,
      predictedGrade,
      predictedRank,
      attendanceRate: attPct,
      hwPunctuality,
      participation: attRows.length > 0 ? `${attPct}% Attendance` : 'No attendance recorded',
      strength,
      focusArea,
      attendanceCorrelation: attRows.length > 0
        ? `${presentDays} of ${attRows.length} marked days present (${attPct}%).`
        : 'Attendance has not been marked yet.',
      subjectComparison,
      scoreTrend,
      studyPlan,
      studyPlanSynced: Boolean(syncRows?.[0]?.synced),
    };
  }

  async syncStudyPlan(
    tenantId: string,
    studentId: string,
    dto?: { taskId?: string; completed?: boolean },
  ) {
    const safeTenantId = assertTenantId(tenantId);
    await this.ensureTables();
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId: safeTenantId },
      select: { id: true },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const existingRows = typeof this.prisma.$queryRawUnsafe === 'function'
      ? await this.prisma
          .$queryRawUnsafe<any[]>(
            `SELECT completed_tasks FROM saas_student_study_plans WHERE tenant_id = $1 AND student_id = $2`,
            safeTenantId,
            studentId,
          )
          .catch(() => [])
      : [];
    const nextCompletedTasks = this.parseCompletedTasks(existingRows?.[0]?.completed_tasks);
    if (dto?.taskId) {
      nextCompletedTasks[dto.taskId] =
        dto.completed !== undefined ? dto.completed : !Boolean(nextCompletedTasks[dto.taskId]);
    }

    if (typeof this.prisma.$executeRawUnsafe === 'function') {
      await this.prisma.$executeRawUnsafe(
        `INSERT INTO saas_student_study_plans (tenant_id, student_id, synced, completed_tasks, updated_at)
         VALUES ($1, $2, true, $3::jsonb, NOW())
         ON CONFLICT (tenant_id, student_id)
         DO UPDATE SET synced = true, completed_tasks = $3::jsonb, updated_at = NOW()`,
        safeTenantId,
        studentId,
        JSON.stringify(nextCompletedTasks),
      );
    }

    const analytics = await this.getChildAiAnalytics(safeTenantId, studentId);
    return {
      studentId,
      synced: true,
      tasks: analytics.studyPlan,
      completedTasks: nextCompletedTasks,
      message: dto?.taskId
        ? 'Study plan task status updated.'
        : 'Study plan sync preference saved.',
    };
  }
}
