import { describe, it, expect, beforeEach, vi } from 'vitest';
import { StudentsService } from '../src/modules/students/students.service';
import { Clock } from '../src/common/clock';
import { IdGenerator } from '../src/common/id.generator';

describe('Students Module Extended Lifecycle & Fixes Suite', () => {
  const clock = new Clock();
  const idGen = new IdGenerator();
  const tenantId = 'ten_stu_ext';

  let mockStudents: any[] = [];
  let mockFiles: any[] = [];
  let mockEnrollments: any[] = [];
  let mockUsers: any[] = [];
  let mockFeeLines: any[] = [];
  let mockLeaves: any[] = [];

  const mockClasses = [
    { id: 'cls_5', tenantId, name: 'Grade 5', numericOrder: 5 },
    { id: 'cls_6', tenantId, name: 'Grade 6', numericOrder: 6 },
  ];
  const mockSections = [
    { id: 'sec_5a', tenantId, classId: 'cls_5', name: 'A', capacity: 40 },
    { id: 'sec_6a', tenantId, classId: 'cls_6', name: 'A', capacity: 40 },
  ];

  const createMockPrisma = () => ({
    saasStudent: {
      findMany: vi.fn(async ({ where }: any) => {
        return mockStudents.filter((s) => {
          if (s.tenantId !== where.tenantId) return false;
          if (where.classId && s.classId !== where.classId) return false;
          if (where.sectionId && s.sectionId !== where.sectionId) return false;
          if (where.status && s.status !== where.status) return false;
          if (where.id?.in && !where.id.in.includes(s.id)) return false;
          if (where.id?.not && s.id === where.id.not) return false;
          return true;
        });
      }),
      count: vi.fn(async ({ where }: any) => mockStudents.filter((s) => s.tenantId === where.tenantId).length),
      findFirst: vi.fn(async ({ where }: any) =>
        mockStudents.find((s) => {
          if (where.id && s.id !== where.id) return false;
          if (where.tenantId && s.tenantId !== where.tenantId) return false;
          if (where.admissionNo && s.admissionNo !== where.admissionNo) return false;
          return true;
        }) || null,
      ),
      create: vi.fn(async ({ data }: any) => {
        const s = { ...data, createdAt: new Date(), updatedAt: new Date() };
        mockStudents.push(s);
        return s;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const idx = mockStudents.findIndex((s) => s.id === where.id);
        if (idx === -1) return null;
        mockStudents[idx] = { ...mockStudents[idx], ...data };
        return mockStudents[idx];
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        mockStudents.forEach((s, i) => {
          if (s.tenantId === where.tenantId && where.id.in.includes(s.id)) {
            mockStudents[i] = { ...s, ...data };
            count++;
          }
        });
        return { count };
      }),
      delete: vi.fn(async ({ where }: any) => {
        mockStudents = mockStudents.filter((s) => s.id !== where.id);
      }),
    },
    saasStudentFile: {
      create: vi.fn(async ({ data }: any) => {
        mockFiles.push(data);
        return data;
      }),
      findFirst: vi.fn(async ({ where }: any) =>
        mockFiles.find((f) => f.id === where.id && f.studentId === where.studentId && f.tenantId === where.tenantId) || null,
      ),
      deleteMany: vi.fn(async ({ where }: any) => {
        mockFiles = mockFiles.filter((f) => !(f.studentId === where.studentId && (!where.id || f.id === where.id)));
      }),
    },
    saasStudentEnrollment: {
      findFirst: vi.fn(async ({ where }: any) =>
        mockEnrollments.find((e) => e.tenantId === where.tenantId && e.studentId === where.studentId && e.sessionId === where.sessionId) || null,
      ),
      findMany: vi.fn(async ({ where }: any) =>
        mockEnrollments.filter((e) => e.tenantId === where.tenantId && e.studentId === where.studentId),
      ),
      create: vi.fn(async ({ data }: any) => {
        mockEnrollments.push(data);
        return data;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const idx = mockEnrollments.findIndex((e) => e.id === where.id);
        if (idx !== -1) mockEnrollments[idx] = { ...mockEnrollments[idx], ...data };
        return mockEnrollments[idx];
      }),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    saasAcademicSession: {
      findFirst: vi.fn(async ({ where }: any) => {
        if (where?.isActive) return { id: 'ses_2025', tenantId, name: '2025-2026', isActive: true };
        if (where?.OR) return { id: 'ses_2026', tenantId, name: '2026-2027', isActive: false };
        return null;
      }),
    },
    saasFeeStructure: {
      findMany: vi.fn(async ({ where }: any) =>
        !where?.classId || where.classId === 'cls_5'
          ? [{ id: 'fstr_1', tenantId, classId: 'cls_5', dueDate: '2026-04-10', autoGenerateOnAdmission: true, heads: [{ categoryName: 'Tuition', amount: 15000 }] }]
          : [],
      ),
    },
    saasStudentFeeLine: {
      create: vi.fn(async ({ data }: any) => {
        mockFeeLines.push(data);
        return data;
      }),
      findMany: vi.fn(async ({ where }: any) => mockFeeLines.filter((l) => l.studentId === where.studentId)),
      count: vi.fn(async () => 0),
    },
    saasStudentLeave: {
      findFirst: vi.fn(async ({ where }: any) =>
        mockLeaves.find((l) => l.id === where.id && l.studentId === where.studentId && l.tenantId === where.tenantId) || null,
      ),
      findMany: vi.fn(async ({ where }: any) => mockLeaves.filter((l) => l.studentId === where.studentId)),
      update: vi.fn(async ({ where, data }: any) => {
        const idx = mockLeaves.findIndex((l) => l.id === where.id);
        if (idx !== -1) mockLeaves[idx] = { ...mockLeaves[idx], ...data };
        return mockLeaves[idx];
      }),
    },
    tenantRole: {
      findFirst: vi.fn(async ({ where }: any) => ({ id: 'rol_parent', key: where.key || 'PARENT', name: 'Parent' })),
    },
    user: {
      findFirst: vi.fn(async ({ where }: any) => mockUsers.find((u) => u.email === where.email) || null),
      create: vi.fn(async ({ data }: any) => {
        mockUsers.push(data);
        return data;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const idx = mockUsers.findIndex((u) => u.id === where.id);
        if (idx !== -1) mockUsers[idx] = { ...mockUsers[idx], ...data };
        return mockUsers[idx];
      }),
    },
    subscription: { findFirst: vi.fn(async () => null) },
    schoolClass: {
      findFirst: vi.fn(async ({ where }: any) => {
        const c = mockClasses.find((cls) => cls.id === where.id);
        return c ? { ...c, sections: mockSections.filter((s) => s.classId === c.id) } : null;
      }),
    },
    classSection: { findFirst: vi.fn(async ({ where }: any) => mockSections.find((s) => s.id === where.id) || null) },
    tenant: { findFirst: vi.fn(async () => ({ id: tenantId, slug: 'kps', name: 'Kendriya School' })) },
  });

  let service: StudentsService;

  beforeEach(() => {
    mockStudents = [];
    mockFiles = [];
    mockEnrollments = [];
    mockUsers = [];
    mockFeeLines = [];
    mockLeaves = [];
    service = new StudentsService(createMockPrisma() as any, clock, idGen);
  });

  it('persists extendedProfile, medical info, photoUrl, auto-assigns fees, and provisions parent & student portal logins', async () => {
    const created = await service.createStudent(tenantId, {
      admissionNo: 'AUTO',
      firstName: 'Ananya',
      lastName: 'Rao',
      email: 'ananya@student.edu',
      gender: 'FEMALE',
      dob: '2014-06-20',
      classId: 'cls_5',
      sectionId: 'sec_5a',
      admissionDate: '2026-04-01',
      photoUrl: 'data:image/png;base64,iVBORw0KGgo=',
      extendedProfile: {
        aadhaarNumber: '1234 5678 9012',
        medical: { allergies: 'Peanuts' },
      },
      guardians: [
        { name: 'Ramesh Rao', relation: 'FATHER', phone: '9876543210', email: 'ramesh@parent.com', isPrimary: true, createLogin: true },
      ],
      createStudentLogin: true,
      autoAssignFees: true,
    });

    expect(created.admissionNo).toMatch(/^[A-Z]{2,4}-\d{4}$/);
    expect(created.email).toBe('ananya@student.edu');
    expect(created.photoUrl).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(created.medical?.allergies).toBe('Peanuts');
    expect(created.feeDue).toBe(15000);
    expect(mockFeeLines.length).toBe(1);
    expect(mockEnrollments.length).toBe(1);
    expect(mockUsers.length).toBe(2);
  });

  it('stores and serves binary documents for download', async () => {
    const s = await service.createStudent(tenantId, {
      admissionNo: 'ADM-DOC-1',
      firstName: 'Kabir',
      lastName: 'Sen',
      gender: 'MALE',
      dob: '2014-01-10',
      classId: 'cls_5',
      sectionId: 'sec_5a',
      admissionDate: '2026-04-01',
    });

    const content = Buffer.from('Hello TC PDF').toString('base64');
    const uploaded = await service.uploadDocument(tenantId, s.id, {
      name: 'Birth Certificate.pdf',
      type: 'application/pdf',
      fileData: `data:application/pdf;base64,${content}`,
    });

    const file = await service.downloadStudentDocument(tenantId, s.id, uploaded.id);
    expect(file.mimeType).toBe('application/pdf');
    expect(file.buffer.toString('utf8')).toBe('Hello TC PDF');
  });

  it('supports sequential roll-number assignment, graduation promotion, bulk status, batch ID cards PDF, leave approval, and soft archive', async () => {
    const s1 = await service.createStudent(tenantId, {
      admissionNo: 'ADM-01',
      firstName: 'Zoya',
      lastName: 'Khan',
      gender: 'FEMALE',
      dob: '2014-02-02',
      classId: 'cls_5',
      sectionId: 'sec_5a',
      admissionDate: '2026-04-01',
    });
    const s2 = await service.createStudent(tenantId, {
      admissionNo: 'ADM-02',
      firstName: 'Arjun',
      lastName: 'Mehta',
      gender: 'MALE',
      dob: '2014-03-03',
      classId: 'cls_5',
      sectionId: 'sec_5a',
      admissionDate: '2026-04-01',
    });

    const rollRes = await service.autoAssignRollNumbers(tenantId, { classId: 'cls_5', sortBy: 'NAME', padDigits: 2, startFrom: 1, prefix: '' });
    expect(rollRes.updatedCount).toBe(2);
    expect(rollRes.items[0].rollNo).toBe('01');

    const promoRes = await service.promoteStudents(tenantId, {
      fromSessionId: 'ses_2025',
      toSessionId: 'ses_2026',
      fromClassId: 'cls_5',
      toClassId: 'cls_6',
      studentIds: [s1.id],
      action: 'PROMOTE',
      allotSameSection: true,
      allotSameRoll: true,
    });
    expect(promoRes.succeeded).toBe(1);
    expect(mockStudents.find((x) => x.id === s1.id)?.classId).toBe('cls_6');
    expect(mockStudents.find((x) => x.id === s1.id)?.isPromoted).toBe(true);

    const gradRes = await service.promoteStudents(tenantId, {
      toSessionId: 'ses_2026',
      fromClassId: 'cls_5',
      toClassId: 'GRADUATED',
      studentIds: [s2.id],
      action: 'GRADUATE',
      allotSameSection: true,
      allotSameRoll: true,
    });
    expect(gradRes.succeeded).toBe(1);
    expect(mockStudents.find((x) => x.id === s2.id)?.status).toBe('ALUMNI');

    const batchMeta = await service.generateIdCards(tenantId, { studentIds: [s1.id, s2.id], template: 'DEFAULT' });
    expect(batchMeta.count).toBe(2);
    const pdfFile = await service.getIdCardBatchPdf(tenantId, batchMeta.batchId);
    expect(pdfFile.buffer.length).toBeGreaterThan(500);

    mockLeaves.push({ id: 'lv_1', tenantId, studentId: s1.id, fromDate: '2026-05-01', toDate: '2026-05-02', reason: 'Fever', status: 'PENDING' });
    const lv = await service.decideStudentLeave(tenantId, s1.id, 'lv_1', 'usr_admin', { status: 'APPROVED' });
    expect(lv.status).toBe('APPROVED');

    await service.deleteStudent(tenantId, s1.id, false);
    expect(mockStudents.find((x) => x.id === s1.id)?.status).toBe('INACTIVE');
  });

  it('emails parent ID, temporary password, mobile hint, and login URL when onboarding student (including extendedProfile email & sibling re-link)', async () => {
    const mailMock = {
      sendPortalInvitationEmail: vi.fn(async () => true),
      sendNotificationEmail: vi.fn(async () => true),
    } as any;
    const svcWithMail = new StudentsService(createMockPrisma() as any, clock, idGen, mailMock);

    // 1. Onboard student omitting createGuardianLogin while providing extendedProfile.father.email
    const first = await svcWithMail.createStudent(tenantId, {
      admissionNo: 'KPS-9001',
      firstName: 'Meera',
      lastName: 'Verma',
      gender: 'FEMALE',
      dob: '2014-05-10',
      classId: 'cls_5',
      sectionId: 'sec_5a',
      admissionDate: '2026-04-01',
      guardians: [{ name: 'Suresh Verma', relation: 'FATHER', phone: '9876543211', isPrimary: true }],
      extendedProfile: { father: { name: 'Suresh Verma', phone: '9876543211', email: 'Suresh.Verma@Parent.com' } },
    });

    expect(first.admissionNo).toBe('KPS-9001');
    const parentUser = mockUsers.find((u) => u.email === 'suresh.verma@parent.com');
    expect(parentUser).toBeDefined();
    expect(parentUser.mustChangePassword).toBe(true);
    expect(parentUser.linkedStudentIds).toContain(first.id);

    expect(mailMock.sendPortalInvitationEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        toEmail: 'suresh.verma@parent.com',
        userName: 'Suresh Verma',
        roleName: 'Parent / Guardian',
        roleIdLabel: 'Student ID',
        userId: 'KPS-9001',
        mobileNo: '9876543211',
        schoolCode: 'kps',
        tempPassword: expect.stringMatching(/^Edu[a-f0-9]+!$/),
        loginUrl: expect.stringContaining('slug=kps'),
      }),
    );
    // Avoid sending duplicate Admission Confirmation email when portal invite was already sent
    expect(mailMock.sendNotificationEmail).not.toHaveBeenCalled();

    // 2. Onboard sibling to same parent email while still pending activation -> links child & re-sends fresh temp password
    mailMock.sendPortalInvitationEmail.mockClear();
    const second = await svcWithMail.createStudent(tenantId, {
      admissionNo: 'KPS-9002',
      firstName: 'Aarav',
      lastName: 'Verma',
      gender: 'MALE',
      dob: '2016-08-12',
      classId: 'cls_5',
      sectionId: 'sec_5a',
      admissionDate: '2026-04-02',
      guardians: [{ name: 'Suresh Verma', relation: 'FATHER', phone: '9876543211', email: 'suresh.verma@parent.com', isPrimary: true, createLogin: true }],
    });

    const updatedParent = mockUsers.find((u) => u.id === parentUser.id);
    expect(updatedParent.linkedStudentIds).toEqual([first.id, second.id]);
    expect(mailMock.sendPortalInvitationEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        toEmail: 'suresh.verma@parent.com',
        userId: 'KPS-9002',
      }),
    );
  });
});
