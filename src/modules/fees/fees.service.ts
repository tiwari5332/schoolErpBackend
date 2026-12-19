import { Injectable, Logger, Optional } from '@nestjs/common';
import crypto from 'crypto';
import { PrismaService } from '../../infra/db/prisma.service';
import { MailService } from '../../infra/mail/mail.service';
import { IdGenerator } from '../../common/id.generator';
import { Clock } from '../../common/clock';
import { DomainError } from '../../common/domain.error';
import { createPaginationMeta } from '../../common/pagination.util';
import { assertLinkedStudentAccess, assertTenantId } from '../../common/tenant-guard.util';
import {
  dispatchInAppNotificationBatch,
  dispatchInAppNotifications,
  NotificationBatchItem,
  resolveParentUserIdsByStudent,
  resolveTargetUserIds,
} from '../../common/notification.util';
import {
  FeeCategoryCreateDto,
  FeeCategoryUpdateDto,
  FeeStructureCreateDto,
  FeeStructureUpdateDto,
  FeeAssignStudentDto,
  FeeCollectDto,
  FeePaymentsQueryDto,
  FeePaymentRefundDto,
  FeeConcessionDto,
  FeeDuesQueryDto,
  FeeRemindersSendDto,
  FeeOnlineInitiateDto,
  FeeOnlineConfirmDto,
  StudentFeeTemplateAssignDto,
  StudentGenerateFeeFromTemplateDto,
} from './dto/fees.dto';

export const DEFAULT_FEE_CATEGORIES = [
  { id: 'fcat_tuition', name: 'Tuition Fee', code: 'TUI', description: 'Regular academic tuition', categoryType: 'FIXED', defaultAmount: 3000, isOptional: false, isRefundable: false },
  { id: 'fcat_admission', name: 'Admission Fee', code: 'ADM', description: 'One-time admission charge', categoryType: 'FIXED', defaultAmount: 5000, isOptional: false, isRefundable: false },
  { id: 'fcat_transport', name: 'Transport Fee', code: 'TRN', description: 'Bus and van commute', categoryType: 'OPTIONAL', defaultAmount: 1500, isOptional: true, isRefundable: false },
  { id: 'fcat_exam', name: 'Examination Fee', code: 'EXM', description: 'Term examination assessment', categoryType: 'FIXED', defaultAmount: 800, isOptional: false, isRefundable: false },
  { id: 'fcat_annual', name: 'Annual Charges', code: 'ANN', description: 'Annual development fee', categoryType: 'FIXED', defaultAmount: 2500, isOptional: false, isRefundable: false },
  { id: 'fcat_library', name: 'Library Fee', code: 'LIB', description: 'Books and media access', categoryType: 'OPTIONAL', defaultAmount: 400, isOptional: true, isRefundable: true },
  { id: 'fcat_lab', name: 'Laboratory Fee', code: 'LAB', description: 'Science and computer lab equipment', categoryType: 'FIXED', defaultAmount: 600, isOptional: false, isRefundable: false },
];

@Injectable()
export class FeesService {
  private readonly logger = new Logger(FeesService.name);
  private onlineOrdersTableEnsured = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly idGen: IdGenerator,
    @Optional() private readonly mailService?: MailService,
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

  private async resolveCategoryName(tenantId: string, categoryId: string, fallbackName?: string): Promise<string> {
    if (fallbackName && fallbackName.trim()) return fallbackName.trim();
    const cat = await this.prisma.saasFeeCategory.findFirst({
      where: { id: categoryId, tenantId },
    });
    if (cat) return cat.name;
    const defaultCat = DEFAULT_FEE_CATEGORIES.find((c) => c.id === categoryId);
    return defaultCat?.name || 'Fee Head';
  }

  private async resolveFeeHeads(tenantId: string, rawHeads: any[]): Promise<{ heads: any[]; totalAmount: number }> {
    const baseFixedTotal = rawHeads
      .filter((h) => (h.calculationType || 'FIXED') === 'FIXED')
      .reduce((sum, h) => sum + Number(h.amount || 0), 0);

    const hasFallbackMissingName = rawHeads.some((h) => !(h.categoryName && String(h.categoryName).trim()));
    const catNameMap = new Map<string, string>();
    let preloadedCategories = false;
    if (hasFallbackMissingName && typeof this.prisma.saasFeeCategory?.findMany === 'function') {
      const cats = await this.prisma.saasFeeCategory.findMany({ where: { tenantId } });
      for (const c of cats || []) {
        catNameMap.set(c.id, c.name);
      }
      preloadedCategories = true;
    }

    const resolvedHeads: any[] = [];
    let totalAmount = 0;

    for (const h of rawHeads) {
      let name = h.categoryName && String(h.categoryName).trim() ? String(h.categoryName).trim() : '';
      if (!name) {
        if (preloadedCategories) {
          name = catNameMap.get(h.categoryId) || DEFAULT_FEE_CATEGORIES.find((c) => c.id === h.categoryId)?.name || 'Fee Head';
        } else {
          name = await this.resolveCategoryName(tenantId, h.categoryId, h.categoryName);
        }
      }
      const calcType = h.calculationType || (h.isOptional ? 'OPTIONAL' : 'FIXED');
      let computedAmount = Number(h.amount || 0);
      if (calcType === 'PERCENT_OF_BASE' && h.percentage !== undefined) {
        computedAmount = Math.round((baseFixedTotal * Number(h.percentage)) / 100);
      }
      resolvedHeads.push({
        categoryId: h.categoryId,
        categoryName: name,
        calculationType: calcType,
        amount: computedAmount,
        percentage: h.percentage ?? undefined,
        isOptional: Boolean(h.isOptional || calcType === 'OPTIONAL'),
        isDiscountable: h.isDiscountable !== false,
      });
      totalAmount += computedAmount;
    }

    return { heads: resolvedHeads, totalAmount };
  }

  private computeStudentFeePlanSummary(heads: any[], discountType: string, discountValue: number) {
    const grossAmount = heads.reduce((sum, h) => sum + Number(h.amount || 0), 0);
    const discountableGross = heads
      .filter((h) => h.isDiscountable !== false)
      .reduce((sum, h) => sum + Number(h.amount || 0), 0);

    let discountAmount = 0;
    if (discountType === 'PERCENT') {
      const pct = Math.min(100, Math.max(0, Number(discountValue || 0)));
      discountAmount = Math.round(((discountableGross || grossAmount) * pct) / 100);
    } else if (discountType === 'FIXED') {
      discountAmount = Math.min(grossAmount, Math.max(0, Number(discountValue || 0)));
    }

    const netAmount = Math.max(0, grossAmount - discountAmount);
    return { grossAmount, discountAmount, netAmount };
  }

  private async waterfallApplyConcessionToLines(tenantId: string, studentId: string, concessionTotal: number, explicitLineId?: string) {
    if (concessionTotal <= 0) return;

    if (explicitLineId) {
      const line = await this.prisma.saasStudentFeeLine.findFirst({
        where: { id: explicitLineId, tenantId, studentId },
      });
      if (!line) {
        throw new DomainError('NOT_FOUND', 'Fee line not found for this student');
      }
      const applied = Math.min(concessionTotal, Number(line.balance || 0));
      const concession = Number(line.concession || 0) + applied;
      const balance = Math.max(0, Number(line.balance || 0) - applied);
      await this.prisma.saasStudentFeeLine.update({
        where: { id: line.id },
        data: { concession, balance, status: balance === 0 ? 'PAID' : line.status },
      });
      return;
    }

    const unpaidLines = await this.prisma.saasStudentFeeLine.findMany({
      where: { tenantId, studentId, balance: { gt: 0 } },
      orderBy: { dueDate: 'asc' },
    });

    let remaining = concessionTotal;
    for (const line of unpaidLines) {
      if (remaining <= 0) break;
      const applied = Math.min(remaining, Number(line.balance || 0));
      const newConcession = Number(line.concession || 0) + applied;
      const newBalance = Math.max(0, Number(line.balance || 0) - applied);
      await this.prisma.saasStudentFeeLine.update({
        where: { id: line.id },
        data: {
          concession: newConcession,
          balance: newBalance,
          status: newBalance === 0 ? 'PAID' : line.status,
        },
      });
      remaining -= applied;
    }
  }

  // ----------------------------------------------------
  // CATEGORIES
  // ----------------------------------------------------

  async getCategories(tenantId: string) {
    const list = await this.prisma.saasFeeCategory.findMany({
      where: { tenantId },
      orderBy: { name: 'asc' },
    });

    if (list.length === 0) {
      return { items: DEFAULT_FEE_CATEGORIES };
    }

    return {
      items: list.map((c: any) => ({
        id: c.id,
        name: c.name,
        code: c.code,
        description: c.description || null,
        categoryType: c.categoryType || 'FIXED',
        defaultAmount: Number(c.defaultAmount || 0),
        isOptional: Boolean(c.isOptional),
        isRefundable: Boolean(c.isRefundable),
      })),
    };
  }

  async createCategory(tenantId: string, dto: FeeCategoryCreateDto) {
    const existing = await this.prisma.saasFeeCategory.findFirst({
      where: { tenantId, code: dto.code },
    });
    if (existing) {
      throw new DomainError('DUPLICATE_ENTRY', `Fee category with code '${dto.code}' already exists`);
    }

    const catId = await this.idGen.nextId('FCAT', tenantId);
    const cat = await this.prisma.saasFeeCategory.create({
      data: {
        id: catId,
        tenantId,
        name: dto.name,
        code: dto.code,
        description: dto.description || null,
        categoryType: dto.categoryType || 'FIXED',
        defaultAmount: Number(dto.defaultAmount || 0),
        isOptional: Boolean(dto.isOptional),
        isRefundable: Boolean(dto.isRefundable),
      },
    });

    return {
      id: cat.id,
      name: cat.name,
      code: cat.code,
      description: cat.description || null,
      categoryType: (cat as any).categoryType || 'FIXED',
      defaultAmount: Number((cat as any).defaultAmount || 0),
      isOptional: Boolean((cat as any).isOptional),
      isRefundable: Boolean((cat as any).isRefundable),
    };
  }

  async updateCategory(tenantId: string, categoryId: string, dto: FeeCategoryUpdateDto) {
    const existing = await this.prisma.saasFeeCategory.findFirst({
      where: { id: categoryId, tenantId },
    });
    if (!existing) {
      throw new DomainError('NOT_FOUND', 'Fee category not found');
    }

    const updated = await this.prisma.saasFeeCategory.update({
      where: { id: categoryId },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.code !== undefined ? { code: dto.code } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
        ...(dto.categoryType !== undefined ? { categoryType: dto.categoryType } : {}),
        ...(dto.defaultAmount !== undefined ? { defaultAmount: dto.defaultAmount } : {}),
        ...(dto.isOptional !== undefined ? { isOptional: dto.isOptional } : {}),
        ...(dto.isRefundable !== undefined ? { isRefundable: dto.isRefundable } : {}),
      },
    });

    return {
      id: updated.id,
      name: updated.name,
      code: updated.code,
      description: updated.description || null,
      categoryType: (updated as any).categoryType || 'FIXED',
      defaultAmount: Number((updated as any).defaultAmount || 0),
      isOptional: Boolean((updated as any).isOptional),
      isRefundable: Boolean((updated as any).isRefundable),
    };
  }

  async deleteCategory(tenantId: string, categoryId: string) {
    const existing = await this.prisma.saasFeeCategory.findFirst({
      where: { id: categoryId, tenantId },
    });
    if (!existing) {
      throw new DomainError('NOT_FOUND', 'Fee category not found');
    }
    await this.prisma.saasFeeCategory.delete({ where: { id: categoryId } });
    return { deleted: true };
  }

  // ----------------------------------------------------
  // STRUCTURES & REUSABLE FEE TEMPLATES
  // ----------------------------------------------------

  private formatOrdinalDay(day: number): string {
    const mod100 = day % 100;
    if (mod100 >= 11 && mod100 <= 13) return `${day}th`;
    switch (day % 10) {
      case 1:
        return `${day}st`;
      case 2:
        return `${day}nd`;
      case 3:
        return `${day}rd`;
      default:
        return `${day}th`;
    }
  }

  private async getSchoolFeeDueSetting(tenantId: string): Promise<{ feeDueDay: number; scheduleLabel: string }> {
    let feeDueDay = 10;
    try {
      const rows = await this.prisma.$queryRawUnsafe<any[]>(
        `SELECT data FROM saas_tenant_preferences WHERE tenant_id = $1`,
        tenantId,
      );
      if (rows && rows.length > 0 && rows[0]?.data?.feeDueDay !== undefined) {
        const parsed = Number(rows[0].data.feeDueDay);
        if (Number.isFinite(parsed)) {
          feeDueDay = Math.min(28, Math.max(1, Math.trunc(parsed)));
        }
      }
    } catch {
      // safe fallback to default 10th
    }
    return {
      feeDueDay,
      scheduleLabel: `${this.formatOrdinalDay(feeDueDay)} of every month`,
    };
  }

  private computePeriodDueDate(period: string | undefined, feeDueDay: number): string {
    const cleanPeriod = period && /^\d{4}-\d{2}$/.test(period.trim())
      ? period.trim()
      : this.getCurrentMonthString();
    return `${cleanPeriod}-${String(feeDueDay).padStart(2, '0')}`;
  }

  async getStructures(tenantId: string, classId?: string) {
    const where: any = { tenantId };
    if (classId) where.classId = classId;

    const [{ feeDueDay, scheduleLabel }, structures, classes] = await Promise.all([
      this.getSchoolFeeDueSetting(tenantId),
      this.prisma.saasFeeStructure.findMany({
        where,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.schoolClass.findMany({
        where: { tenantId },
      }),
    ]);
    const classMap = new Map(classes.map((c) => [c.id, c.name]));

    const items = structures.map((s: any) => {
      const appIds = Array.isArray(s.applicableClassIds) && s.applicableClassIds.length > 0
        ? s.applicableClassIds
        : s.classId && s.classId !== 'ALL'
          ? [s.classId]
          : [];
      const classLabel =
        s.classId === 'ALL'
          ? 'All Classes'
          : appIds.length > 1
            ? `${appIds.length} Classes (${appIds.map((id: string) => classMap.get(id) || id).join(', ')})`
            : classMap.get(s.classId) || 'Class';

      return {
        id: s.id,
        name: s.name,
        classId: s.classId,
        className: classLabel,
        applicableClassIds: appIds,
        description: s.description || null,
        frequency: s.frequency,
        heads: Array.isArray(s.heads) ? s.heads : [],
        totalAmount: s.totalAmount,
        dueDate: scheduleLabel,
        schoolFeeDueDay: feeDueDay,
        lateFeePerDay: Number(s.lateFeePerDay || 0),
        autoGenerateOnAdmission: s.autoGenerateOnAdmission !== false,
        isDefault: Boolean(s.isDefault),
      };
    });

    return { items };
  }

  async createStructure(tenantId: string, dto: FeeStructureCreateDto) {
    const structureId = await this.idGen.nextId('FSTR', tenantId);
    const [{ heads: headsWithNames, totalAmount }, { feeDueDay, scheduleLabel }] = await Promise.all([
      this.resolveFeeHeads(tenantId, dto.heads),
      this.getSchoolFeeDueSetting(tenantId),
    ]);

    const applicableClassIds = Array.isArray(dto.applicableClassIds) && dto.applicableClassIds.length > 0
      ? dto.applicableClassIds
      : dto.classId && dto.classId !== 'ALL'
        ? [dto.classId]
        : [];
    const primaryClassId = dto.classId || applicableClassIds[0] || 'ALL';

    const structure = await this.prisma.saasFeeStructure.create({
      data: {
        id: structureId,
        tenantId,
        name: dto.name,
        classId: primaryClassId,
        frequency: dto.frequency || 'MONTHLY',
        description: dto.description || null,
        applicableClassIds,
        heads: headsWithNames,
        totalAmount,
        dueDate: scheduleLabel,
        lateFeePerDay: Number(dto.lateFeePerDay || 0),
        autoGenerateOnAdmission: dto.autoGenerateOnAdmission !== false,
        isDefault: Boolean(dto.isDefault),
      },
    });

    const targetClassIds =
      primaryClassId === 'ALL'
        ? (await this.prisma.schoolClass.findMany({ where: { tenantId }, select: { id: true } })).map((c) => c.id)
        : applicableClassIds;

    if (dto.generateInvoicesNow !== false && targetClassIds.length > 0) {
      const studentsRaw = await this.prisma.saasStudent.findMany({
        where:
          targetClassIds.length === 1
            ? { tenantId, classId: targetClassIds[0], status: 'ACTIVE' }
            : { tenantId, status: 'ACTIVE' },
      });
      const students =
        targetClassIds.length === 1
          ? studentsRaw
          : studentsRaw.filter((s) => targetClassIds.includes(s.classId));

      const currentPeriod = this.getCurrentMonthString();
      const dueDate = this.computePeriodDueDate(currentPeriod, feeDueDay);
      const validHeads = headsWithNames.filter((h) => h.amount > 0);
      const feeLinesToCreate: any[] = [];

      for (const s of students) {
        for (const h of validHeads) {
          feeLinesToCreate.push({
            id: await this.idGen.nextId('FLN', tenantId),
            tenantId,
            studentId: s.id,
            structureId,
            categoryName: h.categoryName,
            period: currentPeriod,
            dueDate,
            amount: h.amount,
            concession: 0,
            lateFee: 0,
            paid: 0,
            balance: h.amount,
            status: 'PENDING',
          });
        }
      }

      if (feeLinesToCreate.length > 0) {
        if (typeof (this.prisma.saasStudentFeeLine as any).createMany === 'function') {
          await (this.prisma.saasStudentFeeLine as any).createMany({ data: feeLinesToCreate });
        } else {
          await Promise.all(
            feeLinesToCreate.map((data) => this.prisma.saasStudentFeeLine.create({ data })),
          );
        }
      }

      if (students.length > 0) {
        await Promise.all(
          students.map((s) =>
            this.prisma.saasStudent.update({
              where: { id: s.id },
              data: {
                feeDue: Number(s.feeDue) + totalAmount,
              },
            }),
          ),
        );
      }
    }

    return {
      id: structure.id,
      name: structure.name,
      classId: structure.classId,
      applicableClassIds,
      description: (structure as any).description || null,
      frequency: structure.frequency,
      heads: headsWithNames,
      totalAmount,
      dueDate: structure.dueDate,
      lateFeePerDay: Number((structure as any).lateFeePerDay || 0),
      autoGenerateOnAdmission: (structure as any).autoGenerateOnAdmission !== false,
      isDefault: Boolean((structure as any).isDefault),
    };
  }

  async updateStructure(tenantId: string, structureId: string, dto: FeeStructureUpdateDto) {
    const existing = await this.prisma.saasFeeStructure.findFirst({
      where: { id: structureId, tenantId },
    });
    if (!existing) {
      throw new DomainError('NOT_FOUND', 'Fee structure not found');
    }

    const { scheduleLabel } = await this.getSchoolFeeDueSetting(tenantId);

    const updateData: any = {};
    if (dto.name !== undefined) updateData.name = dto.name;
    if (dto.classId !== undefined) updateData.classId = dto.classId;
    if (dto.applicableClassIds !== undefined) updateData.applicableClassIds = dto.applicableClassIds;
    if (dto.frequency !== undefined) updateData.frequency = dto.frequency;
    if (dto.description !== undefined) updateData.description = dto.description;
    updateData.dueDate = scheduleLabel;
    if (dto.lateFeePerDay !== undefined) updateData.lateFeePerDay = dto.lateFeePerDay;
    if (dto.autoGenerateOnAdmission !== undefined) updateData.autoGenerateOnAdmission = dto.autoGenerateOnAdmission;
    if (dto.isDefault !== undefined) updateData.isDefault = dto.isDefault;

    if (dto.heads) {
      const { heads: headsWithNames, totalAmount } = await this.resolveFeeHeads(tenantId, dto.heads);
      updateData.heads = headsWithNames;
      updateData.totalAmount = totalAmount;
    }

    const updated: any = await this.prisma.saasFeeStructure.update({
      where: { id: structureId },
      data: updateData,
    });

    return {
      id: updated.id,
      name: updated.name,
      classId: updated.classId,
      applicableClassIds: Array.isArray(updated.applicableClassIds) ? updated.applicableClassIds : [],
      description: updated.description || null,
      frequency: updated.frequency,
      heads: Array.isArray(updated.heads) ? updated.heads : [],
      totalAmount: updated.totalAmount,
      dueDate: updated.dueDate,
      lateFeePerDay: Number(updated.lateFeePerDay || 0),
      autoGenerateOnAdmission: updated.autoGenerateOnAdmission !== false,
      isDefault: Boolean(updated.isDefault),
    };
  }

  async deleteStructure(tenantId: string, structureId: string) {
    const existing = await this.prisma.saasFeeStructure.findFirst({
      where: { id: structureId, tenantId },
    });
    if (!existing) {
      throw new DomainError('NOT_FOUND', 'Fee structure not found');
    }
    await this.prisma.saasFeeStructure.delete({ where: { id: structureId } });
    return { deleted: true };
  }

  // ----------------------------------------------------
  // STUDENT 360 FEE TEMPLATE & DISCOUNT PLAN
  // ----------------------------------------------------

  async getStudentFeeTemplate(tenantId: string, studentId: string) {
    const student: any = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const ext = (student.extendedProfile && typeof student.extendedProfile === 'object') ? student.extendedProfile : {};
    const savedPlan = ext.feePlan || null;
    const [{ feeDueDay, scheduleLabel }, allStructures] = await Promise.all([
      this.getSchoolFeeDueSetting(tenantId),
      this.getStructures(tenantId),
    ]);
    const matchingClassTemplates = allStructures.items.filter(
      (st) => st.classId === student.classId || st.classId === 'ALL' || (Array.isArray(st.applicableClassIds) && st.applicableClassIds.includes(student.classId)),
    );

    const activePlan = savedPlan
      ? { ...savedPlan, dueDate: scheduleLabel }
      : (matchingClassTemplates[0]
      ? {
          templateId: matchingClassTemplates[0].id,
          templateName: matchingClassTemplates[0].name,
          frequency: matchingClassTemplates[0].frequency,
          dueDate: scheduleLabel,
          heads: matchingClassTemplates[0].heads,
          discountType: 'NONE',
          discountValue: 0,
          discountReason: '',
          isInheritedFromClass: true,
        }
      : {
          templateId: null,
          templateName: 'Custom Fee Structure',
          frequency: 'MONTHLY',
          dueDate: scheduleLabel,
          heads: [],
          discountType: 'NONE',
          discountValue: 0,
          discountReason: '',
          isInheritedFromClass: false,
        });

    const summary = this.computeStudentFeePlanSummary(
      Array.isArray(activePlan.heads) ? activePlan.heads : [],
      activePlan.discountType || 'NONE',
      Number(activePlan.discountValue || 0),
    );

    return {
      studentId: student.id,
      studentName: student.fullName,
      classId: student.classId,
      className: student.className,
      schoolFeeDueDay: feeDueDay,
      schoolFeeDueSchedule: scheduleLabel,
      plan: {
        ...activePlan,
        ...summary,
      },
      availableTemplates: allStructures.items,
    };
  }

  async assignStudentFeeTemplate(tenantId: string, adminUserId: string, studentId: string, dto: StudentFeeTemplateAssignDto) {
    const student: any = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const [{ heads: resolvedHeads }, { scheduleLabel }] = await Promise.all([
      this.resolveFeeHeads(tenantId, dto.heads),
      this.getSchoolFeeDueSetting(tenantId),
    ]);
    let templateName = dto.templateName;
    if (!templateName && dto.templateId) {
      const tpl = await this.prisma.saasFeeStructure.findFirst({ where: { id: dto.templateId, tenantId } });
      if (tpl) templateName = tpl.name;
    }

    const summary = this.computeStudentFeePlanSummary(
      resolvedHeads,
      dto.discountType || 'NONE',
      Number(dto.discountValue || 0),
    );

    const feePlan = {
      templateId: dto.templateId || null,
      templateName: templateName || 'Custom Fee Structure',
      frequency: dto.frequency || 'MONTHLY',
      dueDate: scheduleLabel,
      heads: resolvedHeads,
      discountType: dto.discountType || 'NONE',
      discountValue: Number(dto.discountValue || 0),
      discountReason: dto.discountReason || '',
      ...summary,
      updatedBy: adminUserId,
      updatedAt: new Date().toISOString(),
    };

    const currentExt = (student.extendedProfile && typeof student.extendedProfile === 'object') ? student.extendedProfile : {};
    await this.prisma.saasStudent.update({
      where: { id: studentId },
      data: {
        extendedProfile: {
          ...currentExt,
          feePlan,
        },
      },
    });

    return {
      studentId,
      plan: feePlan,
    };
  }

  async generateStudentFeesFromTemplate(
    tenantId: string,
    userId: string,
    studentId: string,
    dto: StudentGenerateFeeFromTemplateDto,
  ) {
    const student: any = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const currentData = await this.getStudentFeeTemplate(tenantId, studentId);
    let plan = currentData.plan;

    if (dto.templateId && dto.templateId !== plan.templateId) {
      const explicitTpl = await this.prisma.saasFeeStructure.findFirst({
        where: { id: dto.templateId, tenantId },
      });
      if (!explicitTpl) {
        throw new DomainError('NOT_FOUND', 'Selected fee template not found');
      }
      const heads = Array.isArray(explicitTpl.heads) ? (explicitTpl.heads as any[]) : [];
      const summary = this.computeStudentFeePlanSummary(heads, plan.discountType || 'NONE', Number(plan.discountValue || 0));
      plan = {
        ...plan,
        templateId: explicitTpl.id,
        templateName: explicitTpl.name,
        heads,
        ...summary,
      };
    }

    const activeHeads = (Array.isArray(plan.heads) ? plan.heads : []).filter((h: any) => Number(h.amount || 0) > 0);
    if (activeHeads.length === 0) {
      throw new DomainError('VALIDATION_ERROR', 'No fee heads configured on the student fee structure.');
    }

    const { grossAmount, discountAmount, netAmount } = this.computeStudentFeePlanSummary(
      activeHeads,
      plan.discountType || 'NONE',
      Number(plan.discountValue || 0),
    );

    // Distribute student template discount proportionally across discountable heads
    let remainingDiscount = discountAmount;
    const discountableHeads = activeHeads.filter((h: any) => h.isDiscountable !== false);
    const discountableBase = discountableHeads.reduce((s: number, h: any) => s + Number(h.amount || 0), 0);

    const { feeDueDay } = await this.getSchoolFeeDueSetting(tenantId);
    const resolvedDueDate = this.computePeriodDueDate(dto.period, feeDueDay);

    const linesPayload: any[] = [];
    for (let i = 0; i < activeHeads.length; i++) {
      const h = activeHeads[i];
      const headAmt = Number(h.amount || 0);
      let headDiscount = 0;
      if (remainingDiscount > 0 && h.isDiscountable !== false && discountableBase > 0) {
        const isLastDiscountable = discountableHeads[discountableHeads.length - 1] === h;
        headDiscount = isLastDiscountable
          ? Math.min(headAmt, remainingDiscount)
          : Math.min(headAmt, Math.round((headAmt / discountableBase) * discountAmount));
        remainingDiscount = Math.max(0, remainingDiscount - headDiscount);
      }

      const balance = Math.max(0, headAmt - headDiscount);
      const lineId = await this.idGen.nextId('FLN', tenantId);
      linesPayload.push({
        id: lineId,
        tenantId,
        studentId,
        structureId: plan.templateId || null,
        categoryName: h.categoryName || 'Tuition Fee',
        period: dto.period,
        dueDate: resolvedDueDate,
        amount: headAmt,
        concession: headDiscount,
        lateFee: 0,
        paid: 0,
        balance,
        status: balance === 0 ? 'PAID' : 'PENDING',
      });
    }

    const createdLines = await Promise.all(
      linesPayload.map((data) => this.prisma.saasStudentFeeLine.create({ data })),
    );

    if (discountAmount > 0 && this.prisma.saasFeeConcession?.create) {
      const fconId = await this.idGen.nextId('FCON', tenantId);
      await this.prisma.saasFeeConcession.create({
        data: {
          id: fconId,
          tenantId,
          studentId,
          lineId: createdLines[0]?.id || null,
          amount: discountAmount,
          reason: plan.discountReason || `Fee plan discount (${plan.templateName})`,
          status: 'APPROVED',
          approvedBy: userId,
          approvedAt: new Date(),
        },
      });
    }

    const updatedFeeDue = Number(student.feeDue || 0) + netAmount;
    await this.prisma.saasStudent.update({
      where: { id: studentId },
      data: { feeDue: updatedFeeDue },
    });

    return {
      studentId,
      period: dto.period,
      dueDate: resolvedDueDate,
      grossAmount,
      discountAmount,
      netBilled: netAmount,
      newFeeDue: updatedFeeDue,
      linesCreated: createdLines.length,
      lines: createdLines,
    };
  }

  // ----------------------------------------------------
  // STUDENT ASSIGNMENT & LEDGER
  // ----------------------------------------------------

  async assignStudentFee(tenantId: string, studentId: string, dto: FeeAssignStudentDto) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    let categoryName = 'Custom Fee';
    const cat = await this.prisma.saasFeeCategory.findFirst({
      where: { id: dto.categoryId, tenantId },
    });
    if (cat) {
      categoryName = cat.name;
    } else {
      const def = DEFAULT_FEE_CATEGORIES.find((c) => c.id === dto.categoryId);
      if (def) categoryName = def.name;
    }

    const { feeDueDay } = await this.getSchoolFeeDueSetting(tenantId);
    const resolvedDueDate = this.computePeriodDueDate(dto.period, feeDueDay);

    const lineId = await this.idGen.nextId('FLN', tenantId);
    const line = await this.prisma.saasStudentFeeLine.create({
      data: {
        id: lineId,
        tenantId,
        studentId,
        structureId: null,
        categoryName,
        period: dto.period,
        dueDate: resolvedDueDate,
        amount: dto.amount,
        concession: 0,
        lateFee: 0,
        paid: 0,
        balance: dto.amount,
        status: 'PENDING',
      },
    });

    // Update student feeDue
    await this.prisma.saasStudent.update({
      where: { id: studentId },
      data: { feeDue: Number(student.feeDue) + dto.amount },
    });

    return {
      id: line.id,
      studentId: line.studentId,
      categoryName: line.categoryName,
      period: line.period,
      dueDate: line.dueDate,
      amount: line.amount,
      balance: line.balance,
      status: line.status,
    };
  }

  async getStudentLedger(tenantId: string, studentId: string) {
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

    let totalBilled = 0;
    let totalPaid = 0;
    let totalConcession = 0;
    let outstanding = 0;

    const formattedLines = lines.map((l) => {
      totalBilled += l.amount;
      totalPaid += l.paid;
      totalConcession += l.concession;
      outstanding += l.balance;

      return {
        id: l.id,
        period: l.period,
        categoryName: l.categoryName,
        dueDate: l.dueDate,
        amount: l.amount,
        concession: l.concession,
        lateFee: l.lateFee,
        paid: l.paid,
        balance: l.balance,
        status: l.status,
      };
    });

    return {
      student: {
        id: student.id,
        name: student.fullName,
        admissionNo: student.admissionNo,
        className: student.className,
        sectionName: student.sectionName,
      },
      summary: {
        totalBilled,
        totalPaid,
        totalConcession,
        outstanding,
      },
      lines: formattedLines,
      payments: payments.map((p) => ({
        id: p.id,
        receiptNo: p.receiptNo,
        amount: p.amount,
        mode: p.mode,
        paidAt: p.paidAt.toISOString(),
        collectedBy: p.collectedBy,
      })),
    };
  }

  // ----------------------------------------------------
  // PAYMENTS & COLLECTIONS
  // ----------------------------------------------------

  async collectFee(
    tenantId: string,
    userId: string,
    dto: Omit<FeeCollectDto, 'discountAmount' | 'lateFee'> & { discountAmount?: number; lateFee?: number },
  ) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: dto.studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const discountAmount = Math.max(0, Number(dto.discountAmount || 0));
    const lateFeeAmount = Math.max(0, Number(dto.lateFee || 0));
    const payAmount = Math.max(0, Number(dto.amount || 0));
    if (payAmount <= 0 && discountAmount <= 0) {
      throw new DomainError('VALIDATION_ERROR', 'Either payment amount or discount amount must be greater than zero');
    }

    const [count, tenant] = await Promise.all([
      this.prisma.saasFeePayment.count({ where: { tenantId } }),
      this.prisma.tenant?.findFirst({ where: { id: tenantId }, select: { slug: true, name: true } }) ?? Promise.resolve(null),
    ]);
    const schoolCode = IdGenerator.schoolCodeFromSlug(tenant?.slug || tenant?.name || tenantId);
    const year = this.clock.now().getFullYear();
    const receiptNo = `RCPT-${schoolCode}-${year}-${String(count + 1).padStart(5, '0')}`;

    const allExistingLines = await this.prisma.saasStudentFeeLine.findMany({
      where: { tenantId, studentId: dto.studentId },
      orderBy: { dueDate: 'asc' },
    });

    if (lateFeeAmount > 0 && allExistingLines.length > 0) {
      const targetLine = allExistingLines.find((l) => l.balance > 0) || allExistingLines[0];
      await this.prisma.saasStudentFeeLine.update({
        where: { id: targetLine.id },
        data: {
          lateFee: Number(targetLine.lateFee || 0) + lateFeeAmount,
          balance: Number(targetLine.balance || 0) + lateFeeAmount,
          status: targetLine.paid > 0 ? 'PARTIAL' : 'PENDING',
        },
      });
    }

    if (discountAmount > 0) {
      await this.waterfallApplyConcessionToLines(tenantId, dto.studentId, discountAmount);
      if (this.prisma.saasFeeConcession?.create) {
        const fconId = await this.idGen.nextId('FCON', tenantId);
        await this.prisma.saasFeeConcession.create({
          data: {
            id: fconId,
            tenantId,
            studentId: dto.studentId,
            lineId: null,
            amount: discountAmount,
            reason: dto.discountReason || dto.reference || 'Fee discount applied at collection',
            status: 'APPROVED',
            approvedBy: userId,
            approvedAt: new Date(),
          },
        });
      }
    }

    let remainingAmount = payAmount;
    const paidLines: any[] = [];

    if (payAmount > 0 && dto.lineAllocations && dto.lineAllocations.length > 0) {
      for (const alloc of dto.lineAllocations) {
        if (alloc.amount <= 0) {
          throw new DomainError('VALIDATION_ERROR', 'Allocation amount must be positive');
        }
        const line = await this.prisma.saasStudentFeeLine.findFirst({
          where: { id: alloc.lineId, tenantId, studentId: dto.studentId },
        });
        if (!line) {
          throw new DomainError('NOT_FOUND', `Fee line ${alloc.lineId} not found for this student`);
        }
        const newPaid = line.paid + alloc.amount;
        const newBalance = Math.max(0, line.balance - alloc.amount);
        const newStatus = newBalance === 0 ? 'PAID' : 'PARTIAL';

        await this.prisma.saasStudentFeeLine.update({
          where: { id: line.id },
          data: {
            paid: newPaid,
            balance: newBalance,
            status: newStatus,
          },
        });

        paidLines.push({
          lineId: line.id,
          categoryName: line.categoryName,
          period: line.period,
          amount: alloc.amount,
        });
      }
    } else if (payAmount > 0) {
      // Waterfall allocation to oldest unpaid lines
      const unpaidLines = await this.prisma.saasStudentFeeLine.findMany({
        where: {
          tenantId,
          studentId: dto.studentId,
          balance: { gt: 0 },
        },
        orderBy: { dueDate: 'asc' },
      });

      for (const line of unpaidLines) {
        if (remainingAmount <= 0) break;

        const payable = Math.min(remainingAmount, line.balance);
        const newPaid = line.paid + payable;
        const newBalance = line.balance - payable;
        const newStatus = newBalance === 0 ? 'PAID' : 'PARTIAL';

        await this.prisma.saasStudentFeeLine.update({
          where: { id: line.id },
          data: {
            paid: newPaid,
            balance: newBalance,
            status: newStatus,
          },
        });

        paidLines.push({
          lineId: line.id,
          categoryName: line.categoryName,
          period: line.period,
          amount: payable,
        });

        remainingAmount -= payable;
      }
    }

    // Recalculate student total feeDue safely
    let newStudentFeeDue = 0;
    if (allExistingLines.length > 0) {
      const remainingStudentLines = await this.prisma.saasStudentFeeLine.findMany({
        where: { tenantId, studentId: dto.studentId, balance: { gt: 0 } },
      });
      newStudentFeeDue = remainingStudentLines.reduce((acc, l) => acc + l.balance, 0);
    } else {
      newStudentFeeDue = Math.max(0, Number(student.feeDue || 0) + lateFeeAmount - discountAmount - payAmount);
    }

    await this.prisma.saasStudent.update({
      where: { id: dto.studentId },
      data: { feeDue: newStudentFeeDue },
    });

    const paymentId = await this.idGen.nextId('PAY', tenantId);
    const refNotes = [
      dto.reference,
      discountAmount > 0 ? `Discount: ₹${discountAmount}${dto.discountReason ? ` (${dto.discountReason})` : ''}` : '',
      lateFeeAmount > 0 ? `Late Fee: ₹${lateFeeAmount}` : '',
    ]
      .filter(Boolean)
      .join(' • ');

    const payment = await this.prisma.saasFeePayment.create({
      data: {
        id: paymentId,
        tenantId,
        receiptNo,
        studentId: student.id,
        studentName: student.fullName,
        className: `${student.className}-${student.sectionName}`,
        amount: payAmount,
        mode: dto.mode || 'CASH',
        reference: refNotes || null,
        collectedBy: userId,
        status: 'SUCCESS',
        lines: paidLines,
      },
    });

    // Send real-time fee receipt via email
    let emailSent = false;
    if (this.mailService) {
      const guardians = Array.isArray(student.guardians) ? (student.guardians as any[]) : [];
      const emails = Array.from(
        new Set(guardians.map((g) => g?.email).filter((e) => typeof e === 'string' && e.includes('@'))),
      );
      if (emails.length > 0) {
        const tenant = await (this.prisma.tenant?.findFirst({ where: { id: tenantId }, select: { name: true } }) ??
          Promise.resolve(null));
        const res = await Promise.allSettled(
          emails.map((to) =>
            this.mailService!.sendFeeReceiptEmail({
              tenantId,
              to,
              schoolName: tenant?.name,
              studentName: student.fullName,
              className: `${student.className}-${student.sectionName}`,
              receiptNo: payment.receiptNo,
              amount: payment.amount,
              mode: payment.mode,
              paidAt: payment.paidAt.toISOString().split('T')[0],
              lines: paidLines,
            }),
          ),
        );
        emailSent = res.some((r) => r.status === 'fulfilled' && r.value);
      }
    }

    return {
      payment: {
        id: payment.id,
        receiptNo: payment.receiptNo,
        amount: payment.amount,
        status: payment.status,
      },
      receipt: {
        id: payment.id,
        receiptNo: payment.receiptNo,
        studentId: payment.studentId,
        studentName: payment.studentName,
        className: payment.className,
        amount: payment.amount,
        mode: payment.mode,
        reference: payment.reference || null,
        paidAt: payment.paidAt.toISOString(),
        collectedBy: payment.collectedBy,
        lines: paidLines,
        emailSent,
      },
    };
  }

  async getPayments(tenantId: string, query: FeePaymentsQueryDto) {
    const { page, pageSize, mode, fromDate, toDate, studentId } = query;
    const skip = (page - 1) * pageSize;

    const where: any = { tenantId };
    if (mode) where.mode = mode;
    if (studentId) where.studentId = studentId;
    if (fromDate) where.paidAt = { ...where.paidAt, gte: new Date(fromDate) };
    if (toDate) where.paidAt = { ...where.paidAt, lte: new Date(toDate) };

    const [payments, total] = await Promise.all([
      this.prisma.saasFeePayment.findMany({
        where,
        orderBy: { paidAt: 'desc' },
        skip,
        take: pageSize,
      }),
      this.prisma.saasFeePayment.count({ where }),
    ]);

    return {
      items: payments.map((p) => ({
        id: p.id,
        receiptNo: p.receiptNo,
        studentId: p.studentId,
        studentName: p.studentName,
        className: p.className,
        amount: p.amount,
        mode: p.mode,
        reference: p.reference || null,
        paidAt: p.paidAt.toISOString(),
        collectedBy: p.collectedBy,
        status: p.status,
      })),
      meta: createPaginationMeta(page, pageSize, total),
    };
  }

  async getReceipt(
    tenantId: string,
    paymentId: string,
    actor?: { userId?: string; roleKey?: string },
  ) {
    assertTenantId(tenantId);
    const payment = await this.prisma.saasFeePayment.findFirst({
      where: { id: paymentId, tenantId },
    });
    if (!payment) {
      throw new DomainError('NOT_FOUND', 'Payment not found');
    }
    if (actor) {
      await this.assertStudentAccess(tenantId, actor, payment.studentId);
    }

    return {
      id: payment.id,
      receiptNo: payment.receiptNo,
      studentId: payment.studentId,
      studentName: payment.studentName,
      className: payment.className,
      amount: payment.amount,
      mode: payment.mode,
      reference: payment.reference || null,
      paidAt: payment.paidAt.toISOString(),
      collectedBy: payment.collectedBy,
      lines: Array.isArray(payment.lines)
        ? (payment.lines as any[]).map((l) => ({
            ...l,
            title:
              l?.title ||
              (l?.categoryName
                ? l.period
                  ? `${l.categoryName} (${l.period})`
                  : l.categoryName
                : 'Fee Line'),
          }))
        : [],
      pdfUrl: `/api/fees/payments/${payment.id}/receipt`,
    };
  }

  async refundPayment(tenantId: string, paymentId: string, dto: FeePaymentRefundDto) {
    assertTenantId(tenantId);
    const payment = await this.prisma.saasFeePayment.findFirst({
      where: { id: paymentId, tenantId },
    });
    if (!payment) {
      throw new DomainError('NOT_FOUND', 'Payment not found');
    }
    if (payment.status === 'REFUNDED') {
      throw new DomainError('CONFLICT', 'Payment has already been refunded');
    }

    const updated = await this.prisma.saasFeePayment.update({
      where: { id: paymentId },
      data: {
        status: 'REFUNDED',
        refundReason: dto.reason,
        refundedAt: new Date(),
      },
    });

    // Re-adjust student balance
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: payment.studentId, tenantId },
    });
    if (student) {
      await this.prisma.saasStudent.update({
        where: { id: student.id },
        data: { feeDue: Number(student.feeDue) + payment.amount },
      });
    }

    return {
      id: updated.id,
      receiptNo: updated.receiptNo,
      amount: updated.amount,
      status: updated.status,
      refundReason: updated.refundReason,
    };
  }

  async applyConcession(tenantId: string, userId: string, dto: FeeConcessionDto) {
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: dto.studentId, tenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    await this.waterfallApplyConcessionToLines(tenantId, dto.studentId, dto.amount, dto.lineId);

    const remainingLines = await this.prisma.saasStudentFeeLine.findMany({
      where: { tenantId, studentId: dto.studentId, balance: { gt: 0 } },
    });
    const updatedStudentFeeDue =
      remainingLines.length > 0
        ? remainingLines.reduce((acc, l) => acc + Number(l.balance || 0), 0)
        : Math.max(0, Number(student.feeDue) - dto.amount);

    await this.prisma.saasStudent.update({
      where: { id: student.id },
      data: { feeDue: updatedStudentFeeDue },
    });

    const fconId = await this.idGen.nextId('FCON', tenantId);
    const concession = await this.prisma.saasFeeConcession.create({
      data: {
        id: fconId,
        tenantId,
        studentId: dto.studentId,
        lineId: dto.lineId || null,
        amount: dto.amount,
        reason: dto.reason,
        status: 'APPROVED',
        approvedBy: userId,
        approvedAt: new Date(),
      },
    });

    return {
      id: concession.id,
      studentId: concession.studentId,
      amount: concession.amount,
      reason: concession.reason,
      status: concession.status,
    };
  }

  // ----------------------------------------------------
  // DUES, REMINDERS & SUMMARY
  // ----------------------------------------------------

  async getDues(tenantId: string, query: FeeDuesQueryDto) {
    const { classId, sectionId, page, pageSize } = query;
    const skip = (page - 1) * pageSize;

    const where: any = { tenantId, feeDue: { gt: 0 } };
    if (classId) where.classId = classId;
    if (sectionId) where.sectionId = sectionId;

    const [defaulters, total] = await Promise.all([
      this.prisma.saasStudent.findMany({
        where,
        orderBy: { feeDue: 'desc' },
        skip,
        take: pageSize,
      }),
      this.prisma.saasStudent.count({ where }),
    ]);

    const totalDues = defaulters.reduce((sum, d) => sum + Number(d.feeDue), 0);

    const unpaidLines = await this.prisma.saasStudentFeeLine.findMany({
      where: {
        tenantId,
        studentId: { in: defaulters.map((d) => d.id) },
        balance: { gt: 0 },
      },
      orderBy: { dueDate: 'asc' },
    });
    const oldestDueByStudent = new Map<string, string>();
    for (const line of unpaidLines) {
      if (!oldestDueByStudent.has(line.studentId) && line.dueDate) {
        oldestDueByStudent.set(line.studentId, line.dueDate);
      }
    }

    const items = defaulters.map((d) => ({
      studentId: d.id,
      admissionNo: d.admissionNo,
      name: d.fullName,
      className: d.className,
      sectionName: d.sectionName,
      feeDue: Number(d.feeDue),
      oldestDueDate: oldestDueByStudent.get(d.id) || null,
      email: Array.isArray(d.guardians) ? (d.guardians as any[]).find((g) => g?.email)?.email || null : null,
      phone: Array.isArray(d.guardians) && (d.guardians as any[])[0]?.phone ? (d.guardians as any[])[0].phone : null,
    }));

    return {
      items,
      totalDues,
      meta: createPaginationMeta(page, pageSize, total),
    };
  }

  private async getChannelPreferences(tenantId: string): Promise<{
    emailEnabled: boolean;
    smsEnabled: boolean;
    whatsappEnabled: boolean;
  }> {
    try {
      const rows: any[] = await this.prisma.$queryRawUnsafe?.(
        `SELECT data FROM saas_tenant_preferences WHERE tenant_id = $1`,
        tenantId,
      );
      if (rows && rows.length > 0 && rows[0]?.data) {
        const d = rows[0].data;
        return {
          emailEnabled: d.emailEnabled !== undefined ? Boolean(d.emailEnabled) : true,
          smsEnabled: d.smsEnabled !== undefined ? Boolean(d.smsEnabled) : false,
          whatsappEnabled: d.whatsappEnabled !== undefined ? Boolean(d.whatsappEnabled) : false,
        };
      }
    } catch {
      // safe default when table absent or mocked
    }
    return { emailEnabled: true, smsEnabled: false, whatsappEnabled: false };
  }

  async sendReminders(tenantId: string, dto: FeeRemindersSendDto) {
    const safeTenantId = assertTenantId(tenantId);
    const prefs = await this.getChannelPreferences(safeTenantId);
    const channel = (dto.channel || 'EMAIL').toUpperCase();
    if (channel === 'EMAIL' && !prefs.emailEnabled) {
      throw new DomainError('VALIDATION_ERROR', 'Email service is currently disabled in System Settings.');
    }
    if (channel === 'SMS' && !prefs.smsEnabled) {
      throw new DomainError('VALIDATION_ERROR', 'SMS service is disabled in System Settings. Enable SMS under System Settings or choose Email.');
    }
    if (channel === 'WHATSAPP' && !prefs.whatsappEnabled) {
      throw new DomainError('VALIDATION_ERROR', 'WhatsApp service is disabled in System Settings. Enable WhatsApp under System Settings or choose Email.');
    }

    const where: any = { tenantId: safeTenantId, feeDue: { gt: 0 } };
    if (dto.studentIds && dto.studentIds.length > 0) {
      where.id = { in: dto.studentIds };
    }

    const targetStudents = await this.prisma.saasStudent.findMany({ where });
    const filteredTargets =
      dto.studentIds && dto.studentIds.length > 0
        ? targetStudents.filter((s) => dto.studentIds!.includes(s.id))
        : targetStudents;

    const inAppPromise =
      filteredTargets.length > 0
        ? resolveParentUserIdsByStudent(this.prisma, safeTenantId, filteredTargets)
            .then((parentIdsByStudent) => {
              const notifItems: NotificationBatchItem[] = [];
              for (const stu of filteredTargets) {
                const parentIds = parentIdsByStudent.get(stu.id) || [];
                const classLabel = stu.className
                  ? ` (${stu.className}${stu.sectionName ? `-${stu.sectionName}` : ''})`
                  : '';
                for (const uid of parentIds) {
                  notifItems.push({
                    userId: uid,
                    title: 'Fee Payment Reminder',
                    body: `Fee of Rs. ${Number(stu.feeDue || 0)} is due for ${stu.fullName}${classLabel}.`,
                    type: 'FEES',
                    link: '/fees',
                  });
                }
              }
              return dispatchInAppNotificationBatch(this.prisma, this.idGen, safeTenantId, notifItems);
            })
            .catch(() => ({ count: 0 }))
        : Promise.resolve({ count: 0 });

    let delivered = 0;
    const emailPromise = (async () => {
      if (channel === 'EMAIL' && this.mailService && filteredTargets.length > 0) {
        const tenant = await (this.prisma.tenant?.findFirst({ where: { id: safeTenantId }, select: { name: true } }) ??
          Promise.resolve(null));
        for (const stu of filteredTargets) {
          const guardians = Array.isArray(stu.guardians) ? (stu.guardians as any[]) : [];
          const emails = Array.from(
            new Set(guardians.map((g) => g?.email).filter((e) => typeof e === 'string' && e.includes('@'))),
          );
          for (const to of emails) {
            const ok = await this.mailService.sendFeeReminderEmail({
              tenantId: safeTenantId,
              to,
              schoolName: tenant?.name,
              studentName: stu.fullName,
              className: `${stu.className}-${stu.sectionName}`,
              feeDue: Number(stu.feeDue || 0),
            });
            if (ok) delivered += 1;
          }
        }
      }
    })();

    await Promise.all([inAppPromise, emailPromise]);

    const sentCount = filteredTargets.length;
    this.logger.log(`[Fee Reminders] Processed ${sentCount} ${channel} reminders (${delivered} delivered) for tenant ${safeTenantId}`);

    return {
      sent: sentCount,
      delivered,
      channel,
    };
  }

  async getFeeSummary(tenantId: string) {
    const today = this.getTodayString();
    const currentMonth = this.getCurrentMonthString();

    let collectedToday = 0;
    let collectedThisMonth = 0;
    let totalPending = 0;
    let defaultersCount = 0;

    if (
      typeof (this.prisma.saasFeePayment as any)?.aggregate === 'function' &&
      typeof (this.prisma.saasStudent as any)?.aggregate === 'function'
    ) {
      const todayStart = new Date(`${today}T00:00:00.000Z`);
      const todayEnd = new Date(`${today}T23:59:59.999Z`);
      const year = Number(currentMonth.slice(0, 4));
      const monthIdx = Number(currentMonth.slice(5, 7));
      const monthStart = new Date(Date.UTC(year, monthIdx - 1, 1, 0, 0, 0, 0));
      const monthEnd = new Date(Date.UTC(year, monthIdx, 0, 23, 59, 59, 999));

      const [todayAgg, monthAgg, defaultersAgg] = await Promise.all([
        (this.prisma.saasFeePayment as any).aggregate({
          where: { tenantId, status: 'SUCCESS', paidAt: { gte: todayStart, lte: todayEnd } },
          _sum: { amount: true },
        }),
        (this.prisma.saasFeePayment as any).aggregate({
          where: { tenantId, status: 'SUCCESS', paidAt: { gte: monthStart, lte: monthEnd } },
          _sum: { amount: true },
        }),
        (this.prisma.saasStudent as any).aggregate({
          where: { tenantId, feeDue: { gt: 0 } },
          _sum: { feeDue: true },
          _count: { id: true },
        }),
      ]);

      collectedToday = Number(todayAgg?._sum?.amount || 0);
      collectedThisMonth = Number(monthAgg?._sum?.amount || 0);
      totalPending = Number(defaultersAgg?._sum?.feeDue || 0);
      defaultersCount = Number(defaultersAgg?._count?.id || 0);
    } else {
      const [allPayments, defaulters] = await Promise.all([
        this.prisma.saasFeePayment.findMany({
          where: { tenantId, status: 'SUCCESS' },
        }),
        this.prisma.saasStudent.findMany({
          where: { tenantId, feeDue: { gt: 0 } },
        }),
      ]);

      collectedToday = allPayments
        .filter((p) => p.paidAt.toISOString().startsWith(today))
        .reduce((sum, p) => sum + p.amount, 0);

      collectedThisMonth = allPayments
        .filter((p) => p.paidAt.toISOString().startsWith(currentMonth))
        .reduce((sum, p) => sum + p.amount, 0);

      totalPending = defaulters.reduce((sum, d) => sum + Number(d.feeDue), 0);
      defaultersCount = defaulters.length;
    }

    const totalBilled = collectedThisMonth + totalPending;
    const collectionRate = totalBilled > 0 ? Number(((collectedThisMonth / totalBilled) * 100).toFixed(1)) : 0;

    return {
      collectedToday,
      collectedThisMonth,
      totalPending,
      defaultersCount,
      collectionRate,
    };
  }

  // ----------------------------------------------------
  // ONLINE PAYMENTS
  // ----------------------------------------------------

  private async ensureOnlineOrdersTable(): Promise<void> {
    if (this.onlineOrdersTableEnsured) return;
    if (typeof this.prisma.$executeRawUnsafe !== 'function') {
      this.onlineOrdersTableEnsured = true;
      return;
    }
    try {
      await this.prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS saas_fee_online_orders (
          order_id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL,
          student_id TEXT NOT NULL,
          line_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
          expected_amount NUMERIC NOT NULL,
          status TEXT NOT NULL DEFAULT 'PENDING',
          payment_id TEXT,
          expires_at TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          paid_at TIMESTAMPTZ
        )
      `);
      await this.prisma.$executeRawUnsafe(`
        CREATE INDEX IF NOT EXISTS idx_saas_fee_online_orders_tenant_student
          ON saas_fee_online_orders(tenant_id, student_id)
      `);
      this.onlineOrdersTableEnsured = true;
    } catch {
      // Safe no-op in mocked environments
    }
  }

  private parseOnlineOrderLineIds(raw: unknown): string[] {
    let items: unknown[] = [];
    if (Array.isArray(raw)) {
      items = raw;
    } else if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) items = parsed;
      } catch {
        items = [];
      }
    }
    return Array.from(
      new Set(
        items
          .map((x) => String(x || '').trim())
          .filter((x) => x.length > 0 && x !== 'default'),
      ),
    );
  }

  private getFeeLineBalance(line: any): number {
    if (line?.balance !== undefined && line?.balance !== null) {
      return Math.max(0, Number(line.balance));
    }
    return Math.max(0, Number(line?.amount || 0) - Number(line?.paid || 0));
  }

  async initiateOnlinePayment(tenantId: string, dto: FeeOnlineInitiateDto) {
    const safeTenantId = assertTenantId(tenantId);
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: dto.studentId, tenantId: safeTenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const realLineIds = this.parseOnlineOrderLineIds(dto.lineIds);
    if (realLineIds.length > 0) {
      const candidateLines = await this.prisma.saasStudentFeeLine.findMany({
        where: { tenantId: safeTenantId, studentId: dto.studentId, id: { in: realLineIds } },
      });
      const realIdSet = new Set(realLineIds);
      const selectedLines = (candidateLines || []).filter(
        (l: any) =>
          l.tenantId === safeTenantId &&
          l.studentId === dto.studentId &&
          realIdSet.has(l.id),
      );
      if (selectedLines.length !== realLineIds.length) {
        throw new DomainError('NOT_FOUND', 'One or more selected fee lines were not found for this student');
      }
      const unpaidLines = selectedLines.filter((l: any) => this.getFeeLineBalance(l) > 0);
      if (unpaidLines.length === 0) {
        throw new DomainError('VALIDATION_ERROR', 'Selected fee lines have no pending balance');
      }
      const maxSelectable = unpaidLines.reduce(
        (sum: number, l: any) => sum + this.getFeeLineBalance(l),
        0,
      );
      if (Number(dto.amount) > maxSelectable + 0.01) {
        throw new DomainError(
          'VALIDATION_ERROR',
          'Payment amount exceeds selected fee lines outstanding balance',
        );
      }
    } else {
      let totalOutstanding = Math.max(0, Number(student.feeDue || 0));
      if (totalOutstanding <= 0 && typeof this.prisma.saasStudentFeeLine?.findMany === 'function') {
        const unpaid = await this.prisma.saasStudentFeeLine.findMany({
          where: { tenantId: safeTenantId, studentId: dto.studentId, balance: { gt: 0 } },
        });
        totalOutstanding = (unpaid || [])
          .filter((l: any) => l.tenantId === safeTenantId && l.studentId === dto.studentId)
          .reduce((sum: number, l: any) => sum + this.getFeeLineBalance(l), 0);
      }
      if (totalOutstanding <= 0) {
        throw new DomainError('VALIDATION_ERROR', 'No pending fee dues available for payment');
      }
      if (Number(dto.amount) > totalOutstanding + 0.01) {
        throw new DomainError('VALIDATION_ERROR', 'Payment amount exceeds student outstanding dues');
      }
    }

    const orderId = `ord_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000);

    if (typeof this.prisma.$executeRawUnsafe === 'function') {
      await this.ensureOnlineOrdersTable();
      await this.prisma.$executeRawUnsafe(
        `INSERT INTO saas_fee_online_orders (order_id, tenant_id, student_id, line_ids, expected_amount, status, expires_at)
         VALUES ($1, $2, $3, $4::jsonb, $5, 'PENDING', $6)`,
        orderId,
        safeTenantId,
        dto.studentId,
        JSON.stringify(realLineIds),
        Number(dto.amount),
        expiresAt,
      );
    }

    return {
      orderId,
      amount: dto.amount,
      currency: 'INR',
      key: process.env.RAZORPAY_KEY_ID || '',
    };
  }

  async confirmOnlinePayment(tenantId: string, userId: string, dto: FeeOnlineConfirmDto) {
    const safeTenantId = assertTenantId(tenantId);
    const student = await this.prisma.saasStudent.findFirst({
      where: { id: dto.studentId, tenantId: safeTenantId },
    });
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    let orderRow: any = null;
    if (typeof this.prisma.$queryRawUnsafe === 'function') {
      await this.ensureOnlineOrdersTable();
      const rows = await this.prisma
        .$queryRawUnsafe<any[]>(
          `SELECT order_id, tenant_id, student_id, line_ids, expected_amount, status, expires_at
           FROM saas_fee_online_orders
           WHERE order_id = $1
           LIMIT 1`,
          dto.orderId,
        )
        .catch(() => []);
      orderRow = Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
    }

    if (orderRow) {
      if (orderRow.tenant_id !== safeTenantId) {
        throw new DomainError('NOT_FOUND', 'Payment order not found');
      }
      if (orderRow.student_id !== dto.studentId) {
        throw new DomainError('FORBIDDEN', 'Payment order does not belong to this student');
      }
      const orderStatus = String(orderRow.status || '').toUpperCase();
      if (orderStatus === 'PAID') {
        throw new DomainError('CONFLICT', 'This online payment order has already been confirmed');
      }
      if (orderStatus !== 'PENDING') {
        throw new DomainError('CONFLICT', 'Payment order is not pending confirmation');
      }
      if (orderRow.expires_at) {
        const expMs = new Date(orderRow.expires_at).getTime();
        if (!Number.isNaN(expMs) && expMs < Date.now()) {
          throw new DomainError('PAYMENT_FAILED', 'Payment order has expired. Please initiate a new payment.');
        }
      }
      if (Math.abs(Number(dto.amount) - Number(orderRow.expected_amount)) > 0.01) {
        throw new DomainError('VALIDATION_ERROR', 'Confirmed payment amount does not match initiated order amount');
      }
    }

    const razorpaySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
    if (razorpaySecret) {
      const providedSignature = String(dto.signature || '').trim();
      if (!providedSignature) {
        throw new DomainError('PAYMENT_FAILED', 'Payment gateway signature is required');
      }
      const expectedSignature = crypto
        .createHmac('sha256', razorpaySecret)
        .update(`${dto.orderId}|${dto.paymentId}`)
        .digest('hex');
      const providedBuf = Buffer.from(providedSignature, 'utf8');
      const expectedBuf = Buffer.from(expectedSignature, 'utf8');
      if (
        providedBuf.length !== expectedBuf.length ||
        !crypto.timingSafeEqual(providedBuf, expectedBuf)
      ) {
        throw new DomainError('PAYMENT_FAILED', 'Invalid payment gateway signature');
      }
    }

    const dtoLineIds = this.parseOnlineOrderLineIds(dto.lineIds);
    const orderLineIds = this.parseOnlineOrderLineIds(orderRow?.line_ids);
    if (orderLineIds.length > 0 && dtoLineIds.length > 0) {
      const allowedSet = new Set(orderLineIds);
      if (dtoLineIds.some((id) => !allowedSet.has(id))) {
        throw new DomainError('VALIDATION_ERROR', 'Confirmed fee lines do not match initiated payment order');
      }
    }
    const targetLineIds = dtoLineIds.length > 0 ? dtoLineIds : orderLineIds;

    let lineAllocations: Array<{ lineId: string; amount: number }> | undefined;
    if (targetLineIds.length > 0) {
      const candidateLines = await this.prisma.saasStudentFeeLine.findMany({
        where: {
          tenantId: safeTenantId,
          studentId: dto.studentId,
          id: { in: targetLineIds },
          balance: { gt: 0 },
        },
        orderBy: { dueDate: 'asc' },
      });
      const targetSet = new Set(targetLineIds);
      const unpaidLines = (candidateLines || []).filter(
        (l: any) =>
          l.tenantId === safeTenantId &&
          l.studentId === dto.studentId &&
          targetSet.has(l.id) &&
          this.getFeeLineBalance(l) > 0,
      );
      if (unpaidLines.length === 0) {
        throw new DomainError('VALIDATION_ERROR', 'Selected fee lines have no pending balance to settle');
      }
      const maxSelectable = unpaidLines.reduce(
        (sum: number, l: any) => sum + this.getFeeLineBalance(l),
        0,
      );
      if (Number(dto.amount) > maxSelectable + 0.01) {
        throw new DomainError(
          'VALIDATION_ERROR',
          'Payment amount exceeds remaining balance of selected fee lines',
        );
      }

      let remaining = Number(dto.amount);
      const allocations: Array<{ lineId: string; amount: number }> = [];
      for (const line of unpaidLines) {
        if (remaining <= 0) break;
        const bal = this.getFeeLineBalance(line);
        const allocAmt = Math.min(remaining, bal);
        if (allocAmt > 0) {
          allocations.push({ lineId: line.id, amount: Number(allocAmt.toFixed(2)) });
          remaining = Number((remaining - allocAmt).toFixed(2));
        }
      }
      if (allocations.length > 0) {
        lineAllocations = allocations;
      }
    }

    const collectRes = await this.collectFee(safeTenantId, userId, {
      studentId: dto.studentId,
      amount: dto.amount,
      mode: dto.mode || 'UPI',
      reference: dto.paymentId,
      ...(lineAllocations ? { lineAllocations } : {}),
    });

    if (typeof this.prisma.$executeRawUnsafe === 'function') {
      await this.ensureOnlineOrdersTable();
      await this.prisma
        .$executeRawUnsafe(
          `UPDATE saas_fee_online_orders
           SET status = 'PAID', payment_id = $2, paid_at = NOW()
           WHERE order_id = $1 AND tenant_id = $3`,
          dto.orderId,
          dto.paymentId,
          safeTenantId,
        )
        .catch(() => {});
    }

    const parentUserIds = await resolveTargetUserIds(this.prisma, safeTenantId, {
      targetAudience: 'PARENTS',
      studentIds: [dto.studentId],
    }).catch(() => []);
    if (parentUserIds.length > 0) {
      await dispatchInAppNotifications(this.prisma, this.idGen, safeTenantId, {
        userIds: parentUserIds,
        title: 'Online Fee Payment Confirmed',
        body: `Payment of Rs. ${Number(dto.amount)} for ${student.fullName} is confirmed (Receipt #${collectRes.receipt.receiptNo}).`,
        type: 'FEES',
        link: '/fees',
      }).catch(() => {});
    }

    return {
      success: true,
      receiptNo: collectRes.receipt.receiptNo,
      paymentId: dto.paymentId,
      receiptId: collectRes.payment.id,
    };
  }
}
