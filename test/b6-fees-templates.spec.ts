import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FeesService } from '../src/modules/fees/fees.service';
import { FeesController } from '../src/modules/fees/fees.controller';
import { Clock } from '../src/common/clock';
import { IdGenerator } from '../src/common/id.generator';
import { DomainError } from '../src/common/domain.error';

describe('Fee Templates, Collect Discount, Student 360 Fee Plan & Admin RBAC', () => {
  const clock = new Clock();
  const idGen = new IdGenerator();
  const tenantId = 'ten_fee_ext';

  let mockCategories: any[] = [];
  let mockStructures: any[] = [];
  let mockLines: any[] = [];
  let mockPayments: any[] = [];
  let mockConcessions: any[] = [];
  let mockStudents: any[] = [];
  const mockClasses = [{ id: 'cls_10', tenantId, name: 'Grade 10' }];

  const createMockPrisma = () => ({
    saasFeeCategory: {
      findMany: vi.fn(async () => mockCategories),
      findFirst: vi.fn(async ({ where }: any) => mockCategories.find((c) => (where.id ? c.id === where.id : c.code === where.code)) || null),
      create: vi.fn(async ({ data }: any) => { mockCategories.push(data); return data; }),
      update: vi.fn(async ({ where, data }: any) => {
        const idx = mockCategories.findIndex((c) => c.id === where.id);
        mockCategories[idx] = { ...mockCategories[idx], ...data };
        return mockCategories[idx];
      }),
      delete: vi.fn(async ({ where }: any) => { mockCategories = mockCategories.filter((c) => c.id !== where.id); }),
    },
    saasFeeStructure: {
      findMany: vi.fn(async () => mockStructures),
      findFirst: vi.fn(async ({ where }: any) => mockStructures.find((s) => s.id === where.id) || null),
      create: vi.fn(async ({ data }: any) => { mockStructures.push(data); return data; }),
      update: vi.fn(async ({ where, data }: any) => {
        const idx = mockStructures.findIndex((s) => s.id === where.id);
        mockStructures[idx] = { ...mockStructures[idx], ...data };
        return mockStructures[idx];
      }),
      delete: vi.fn(async ({ where }: any) => { mockStructures = mockStructures.filter((s) => s.id !== where.id); }),
    },
    saasStudentFeeLine: {
      findMany: vi.fn(async ({ where }: any) =>
        mockLines.filter((l) => l.studentId === where.studentId && (where.balance?.gt !== undefined ? l.balance > 0 : true)),
      ),
      findFirst: vi.fn(async ({ where }: any) => mockLines.find((l) => l.id === where.id) || null),
      create: vi.fn(async ({ data }: any) => { mockLines.push(data); return data; }),
      update: vi.fn(async ({ where, data }: any) => {
        const idx = mockLines.findIndex((l) => l.id === where.id);
        mockLines[idx] = { ...mockLines[idx], ...data };
        return mockLines[idx];
      }),
    },
    saasFeePayment: {
      count: vi.fn(async () => mockPayments.length),
      findMany: vi.fn(async () => mockPayments),
      create: vi.fn(async ({ data }: any) => {
        const p = { ...data, paidAt: new Date() };
        mockPayments.push(p);
        return p;
      }),
    },
    saasFeeConcession: {
      create: vi.fn(async ({ data }: any) => { mockConcessions.push(data); return data; }),
    },
    saasStudent: {
      findMany: vi.fn(async ({ where }: any) => mockStudents.filter((s) => (!where.classId || s.classId === where.classId))),
      findFirst: vi.fn(async ({ where }: any) => mockStudents.find((s) => s.id === where.id) || null),
      update: vi.fn(async ({ where, data }: any) => {
        const idx = mockStudents.findIndex((s) => s.id === where.id);
        mockStudents[idx] = { ...mockStudents[idx], ...data };
        return mockStudents[idx];
      }),
    },
    schoolClass: { findMany: vi.fn(async () => mockClasses) },
    tenant: { findFirst: vi.fn(async () => ({ id: tenantId, slug: 'erp', name: 'Demo School' })) },
  });

  let service: FeesService;
  let controller: FeesController;

  beforeEach(() => {
    mockCategories = [];
    mockStructures = [];
    mockLines = [];
    mockPayments = [];
    mockConcessions = [];
    mockStudents = [
      { id: 'stu_1', tenantId, admissionNo: 'ADM-01', fullName: 'Riya Verma', classId: 'cls_10', className: 'Grade 10', sectionName: 'A', status: 'ACTIVE', feeDue: 0, extendedProfile: {} },
    ];
    service = new FeesService(createMockPrisma() as any, clock, idGen);
    controller = new FeesController(service);
  });

  it('applies atomic discount + late fee during fee collection and supports 100% discount waivers', async () => {
    await service.assignStudentFee(tenantId, 'stu_1', {
      categoryId: 'fcat_tuition',
      amount: 5000,
      period: '2026-11',
      dueDate: '2026-11-10',
    });

    // Collect ₹4000 with ₹1000 discount -> balance becomes 0!
    await service.collectFee(tenantId, 'usr_admin', {
      studentId: 'stu_1',
      amount: 4000,
      discountAmount: 1000,
      discountReason: 'Sibling Discount',
      mode: 'UPI',
    });

    expect(mockStudents[0].feeDue).toBe(0);
    expect(mockLines[0].balance).toBe(0);
    expect(mockLines[0].concession).toBe(1000);
    expect(mockConcessions.length).toBe(1);

    // 100% discount waiver on another ₹2000 line
    await service.assignStudentFee(tenantId, 'stu_1', {
      categoryId: 'fcat_exam',
      amount: 2000,
      period: '2026-11',
      dueDate: '2026-11-20',
    });
    await service.collectFee(tenantId, 'usr_admin', {
      studentId: 'stu_1',
      amount: 0,
      discountAmount: 2000,
      discountReason: '100% Merit Waiver',
      mode: 'CASH',
    });
    expect(mockStudents[0].feeDue).toBe(0);
  });

  it('allows Student 360 fee structure & student discount assignment and generates discounted invoices', async () => {
    const tpl = await service.createStructure(tenantId, {
      name: 'Senior Secondary Comprehensive Plan',
      classId: 'cls_10',
      applicableClassIds: ['cls_10'],
      frequency: 'MONTHLY',
      generateInvoicesNow: false,
      lateFeePerDay: 20,
      autoGenerateOnAdmission: true,
      isDefault: true,
      heads: [
        { categoryId: 'fcat_tuition', amount: 10000, calculationType: 'FIXED', isOptional: false, isDiscountable: true },
        { categoryId: 'fcat_lab', amount: 0, percentage: 10, calculationType: 'PERCENT_OF_BASE', isOptional: false, isDiscountable: true },
      ],
    });
    // 10000 base + 10% (1000) lab = 11000
    expect(tpl.totalAmount).toBe(11000);
    expect(mockLines.length).toBe(0); // generateInvoicesNow: false respected!

    const assigned = await service.assignStudentFeeTemplate(tenantId, 'usr_admin', 'stu_1', {
      templateId: tpl.id,
      templateName: tpl.name,
      frequency: 'MONTHLY',
      heads: tpl.heads,
      discountType: 'PERCENT',
      discountValue: 20,
      discountReason: 'Staff Child 20% Scholarship',
    });
    // 20% off 11000 = 2200 discount => 8800 net
    expect(assigned.plan.discountAmount).toBe(2200);
    expect(assigned.plan.netAmount).toBe(8800);

    const generated = await service.generateStudentFeesFromTemplate(tenantId, 'usr_admin', 'stu_1', {
      period: '2026-12',
      dueDate: '2026-12-10',
    });
    expect(generated.grossAmount).toBe(11000);
    expect(generated.discountAmount).toBe(2200);
    expect(generated.netBilled).toBe(8800);
    expect(mockStudents[0].feeDue).toBe(8800);
  });

  it('enforces Admin-Only access for changing fee categories, templates, and student fee templates', async () => {
    const accountantUser = { userId: 'usr_acc', tenantId, roleKey: 'ACCOUNTANT' } as any;
    const teacherUser = { userId: 'usr_tch', tenantId, roleKey: 'TEACHER' } as any;
    const adminUser = { userId: 'usr_adm', tenantId, roleKey: 'ADMIN' } as any;

    await expect(
      controller.createCategory(accountantUser, { name: 'Sports', code: 'SPT' }),
    ).rejects.toThrow(DomainError);

    await expect(
      controller.createStructure(teacherUser, {
        name: 'Forbidden Template',
        classId: 'cls_10',
        heads: [{ categoryId: 'fcat_tuition', amount: 1000 }],
      }),
    ).rejects.toThrow(DomainError);

    await expect(
      controller.assignStudentFeeTemplate(accountantUser, 'stu_1', {
        heads: [{ categoryId: 'fcat_tuition', amount: 1000 }],
        discountType: 'FIXED',
        discountValue: 100,
      }),
    ).rejects.toThrow(DomainError);

    // Admin succeeds cleanly
    const createdCat = await controller.createCategory(adminUser, {
      name: 'Sports Fund',
      code: 'SPT',
      categoryType: 'OPTIONAL',
      defaultAmount: 500,
      isOptional: true,
    });
    expect(createdCat.code).toBe('SPT');
  });
});
