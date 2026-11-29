import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DocumentsService } from '../src/modules/documents/documents.service';
import { IdGenerator } from '../src/common/id.generator';

describe('Phase B9: Document Templates & PDF Generator Suite', () => {
  const idGen = new IdGenerator();
  const tenantId = 'ten_b9_test';

  const createMockPrisma = () => ({
    tenant: {
      findFirst: vi.fn(async () => ({
        id: tenantId,
        name: 'Sunrise Public School',
        board: 'CBSE',
        udiseCode: '07010101',
        address: { line1: 'Sector 12', city: 'New Delhi', state: 'Delhi', pincode: '110075' },
        phone: '+91-11-22334455',
        email: 'office@sunrise.edu',
      })),
    },
    saasStudent: {
      findFirst: vi.fn(async ({ where }: any) => {
        if (where.id !== 'stu_01') return null;
        return {
          id: 'stu_01',
          tenantId,
          admissionNo: 'ADM-SPR-2026-0001',
          rollNo: '12',
          fullName: 'Rohan Sharma',
          dob: '2011-05-14',
          admissionDate: '2022-04-01',
          className: 'Grade 9',
          sectionName: 'A',
          attendancePercent: 93.5,
          feeDue: 1500,
          guardians: [{ name: 'Sanjay Sharma', email: 'sanjay@example.com' }],
        };
      }),
    },
    saasStudentFeeLine: {
      findMany: vi.fn(async () => [
        { id: 'fl_1', categoryName: 'Tuition Fee', period: '2026-11', amount: 3500, concession: 0, paid: 2000, balance: 1500 },
      ]),
    },
    saasFeePayment: {
      findMany: vi.fn(async () => [
        { id: 'pay_1', receiptNo: 'RCPT-SPR-2026-00001', amount: 2000, mode: 'UPI', status: 'SUCCESS', paidAt: new Date() },
      ]),
    },
    saasExam: {
      findFirst: vi.fn(async () => ({ id: 'exm_1', name: 'Half Yearly Exam 2026', status: 'PUBLISHED' })),
    },
    saasExamMarks: {
      findMany: vi.fn(async () => [
        { subjectId: 'sub_math', marks: 92, grade: 'A1', isAbsent: false },
        { subjectId: 'sub_sci', marks: 85, grade: 'A2', isAbsent: false },
      ]),
    },
    subject: {
      findMany: vi.fn(async () => [
        { id: 'sub_math', name: 'Mathematics', maxMarks: 100 },
        { id: 'sub_sci', name: 'Science', maxMarks: 100 },
      ]),
    },
    saasStaff: {
      findFirst: vi.fn(async ({ where }: any) => {
        if (where.id !== 'stf_01') return null;
        return {
          id: 'stf_01',
          tenantId,
          employeeCode: 'EMP-SPR-0001',
          fullName: 'Meera Kapoor',
          firstName: 'Meera',
          lastName: 'Kapoor',
          designation: 'Senior Teacher',
          department: 'Science',
          joiningDate: '2021-04-01',
          phone: '9876543210',
          email: 'meera@sunrise.edu',
        };
      }),
    },
  });

  let service: DocumentsService;

  beforeEach(() => {
    service = new DocumentsService(createMockPrisma() as any, idGen);
  });

  it('auto-generates multiple starter templates and allows admin custom template creation + activation', async () => {
    const feeTemplates = await service.getTemplates(tenantId, 'FEE_RECEIPT');
    expect(feeTemplates.items.length).toBeGreaterThanOrEqual(3);
    expect(feeTemplates.items.some((t) => t.isDefault)).toBe(true);

    const custom = await service.createTemplate(tenantId, {
      docType: 'FEE_RECEIPT',
      name: 'Annual Royal Blue Theme',
      layoutStyle: 'MODERN',
      accentColor: '#2563EB',
      headerTitle: 'Official Fee Statement',
      showWatermark: true,
      showSignatures: true,
      isDefault: true,
    });

    expect(custom.id).toBeDefined();
    expect(custom.isDefault).toBe(true);

    const updated = await service.getTemplates(tenantId, 'FEE_RECEIPT');
    const defaults = updated.items.filter((t) => t.isDefault);
    expect(defaults.length).toBe(1);
    expect(defaults[0].id).toBe(custom.id);
  });

  it('renders valid binary PDF files for Fee Receipt, TC/Bonafide, and Report Card', async () => {
    const receiptPdf = await service.generateFeeReceiptPdf(tenantId, 'stu_01', {});
    expect(Buffer.isBuffer(receiptPdf.buffer)).toBe(true);
    expect(receiptPdf.buffer.toString('utf8', 0, 5)).toBe('%PDF-');
    expect(receiptPdf.fileName).toContain('.pdf');

    const tcPdf = await service.generateTcPdf(tenantId, 'stu_01', { certType: 'TC', reason: 'Relocation' });
    expect(Buffer.isBuffer(tcPdf.buffer)).toBe(true);
    expect(tcPdf.buffer.toString('utf8', 0, 5)).toBe('%PDF-');

    const rcPdf = await service.generateReportCardPdf(tenantId, 'stu_01', { examId: 'exm_1' });
    expect(Buffer.isBuffer(rcPdf.buffer)).toBe(true);
    expect(rcPdf.buffer.toString('utf8', 0, 5)).toBe('%PDF-');

    const idPdf = await service.generateIdCardPdf(tenantId, 'stu_01', {});
    expect(Buffer.isBuffer(idPdf.buffer)).toBe(true);
    expect(idPdf.buffer.toString('utf8', 0, 5)).toBe('%PDF-');
    expect(idPdf.fileName).toContain('.pdf');

    const staffIdPdf = await service.generateStaffIdCardPdf(tenantId, 'stf_01', {});
    expect(Buffer.isBuffer(staffIdPdf.buffer)).toBe(true);
    expect(staffIdPdf.buffer.toString('utf8', 0, 5)).toBe('%PDF-');
    expect(staffIdPdf.fileName).toContain('Staff_ID_Card_EMP-SPR-0001');
  });
});

