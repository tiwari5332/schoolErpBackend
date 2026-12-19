import { Injectable, Optional } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import { PrismaService } from '../../infra/db/prisma.service';
import { IdGenerator } from '../../common/id.generator';
import { DomainError } from '../../common/domain.error';
import { MailService } from '../../infra/mail/mail.service';
import { assertLinkedStudentAccess, assertTenantId } from '../../common/tenant-guard.util';
import {
  DocumentTemplateCreateDto,
  DocumentTemplateRecord,
  DocumentTemplateUpdateDto,
  DocumentType,
  TemplateStyle,
} from './documents.dto';

interface StarterTemplateSeed {
  key: string;
  docType: DocumentType;
  name: string;
  layoutStyle: TemplateStyle;
  accentColor: string;
  headerTitle: string;
  headerSubtitle: string;
  footerNote: string;
  showWatermark: boolean;
  showSignatures: boolean;
  isDefault: boolean;
}

const STARTER_TEMPLATES: StarterTemplateSeed[] = [
  // Fee Receipt (3 themes)
  {
    key: 'tpl_fee_classic',
    docType: 'FEE_RECEIPT',
    name: 'Classic Institutional Receipt',
    layoutStyle: 'CLASSIC',
    accentColor: '#1E293B',
    headerTitle: 'Official Fee Receipt',
    headerSubtitle: 'Recognized K-12 Institution • Accounts Department',
    footerNote: 'This is an official computer-generated fee receipt. Retain for annual tax & audit verification.',
    showWatermark: true,
    showSignatures: true,
    isDefault: true,
  },
  {
    key: 'tpl_fee_modern',
    docType: 'FEE_RECEIPT',
    name: 'Modern Emerald Receipt',
    layoutStyle: 'MODERN',
    accentColor: '#059669',
    headerTitle: 'Fee Payment Acknowledgement',
    headerSubtitle: 'Real-Time Digital Accounts & Billing Ledger',
    footerNote: 'Thank you for timely payment. Queries may be directed to the School Accounts Desk.',
    showWatermark: false,
    showSignatures: true,
    isDefault: false,
  },
  {
    key: 'tpl_fee_minimal',
    docType: 'FEE_RECEIPT',
    name: 'Minimal Compact Receipt',
    layoutStyle: 'MINIMAL',
    accentColor: '#334155',
    headerTitle: 'Fee Receipt Voucher',
    headerSubtitle: 'Summary Payment Confirmation',
    footerNote: 'Generated electronically. Valid without physical stamp.',
    showWatermark: false,
    showSignatures: false,
    isDefault: false,
  },
  // Transfer Certificate (3 themes)
  {
    key: 'tpl_tc_classic',
    docType: 'TRANSFER_CERTIFICATE',
    name: 'Classic Official Seal TC',
    layoutStyle: 'CLASSIC',
    accentColor: '#1E3A8A',
    headerTitle: 'Transfer & School Leaving Certificate',
    headerSubtitle: 'Issued strictly in accordance with Academic Board Norms',
    footerNote: 'Certified that all entries above match the official Admission & Attendance Register.',
    showWatermark: true,
    showSignatures: true,
    isDefault: true,
  },
  {
    key: 'tpl_tc_modern',
    docType: 'TRANSFER_CERTIFICATE',
    name: 'Modern Indigo Certificate',
    layoutStyle: 'MODERN',
    accentColor: '#4F46E5',
    headerTitle: 'Student Clearance & Certificate',
    headerSubtitle: 'Verified Academic & No-Dues Clearance Record',
    footerNote: 'Digitally verified against live attendance and accounts records.',
    showWatermark: true,
    showSignatures: true,
    isDefault: false,
  },
  {
    key: 'tpl_tc_minimal',
    docType: 'TRANSFER_CERTIFICATE',
    name: 'Minimal Formal Certificate',
    layoutStyle: 'MINIMAL',
    accentColor: '#0F172A',
    headerTitle: 'School Certificate',
    headerSubtitle: 'Official Institutional Verification',
    footerNote: 'Official extract from school student registry.',
    showWatermark: false,
    showSignatures: true,
    isDefault: false,
  },
  // Report Card (3 themes)
  {
    key: 'tpl_rc_classic',
    docType: 'REPORT_CARD',
    name: 'Classic Academic Transcript',
    layoutStyle: 'CLASSIC',
    accentColor: '#312E81',
    headerTitle: 'Official Academic Report Card',
    headerSubtitle: 'Scholastic Evaluation & Performance Transcript',
    footerNote: 'Promoted / Result declared by the Examination Board. Parent signature required within 7 days.',
    showWatermark: true,
    showSignatures: true,
    isDefault: true,
  },
  {
    key: 'tpl_rc_modern',
    docType: 'REPORT_CARD',
    name: 'Modern Progress Card',
    layoutStyle: 'MODERN',
    accentColor: '#4F46E5',
    headerTitle: 'Student Progress Report',
    headerSubtitle: 'Comprehensive Term Assessment Summary',
    footerNote: 'Continuous academic evaluation record generated from Examination & Attendance modules.',
    showWatermark: false,
    showSignatures: true,
    isDefault: false,
  },
  {
    key: 'tpl_rc_minimal',
    docType: 'REPORT_CARD',
    name: 'Minimalist Score Sheet',
    layoutStyle: 'MINIMAL',
    accentColor: '#0F766E',
    headerTitle: 'Statement of Marks',
    headerSubtitle: 'Examination Result Summary',
    footerNote: 'Computer generated statement of marks.',
    showWatermark: false,
    showSignatures: true,
    isDefault: false,
  },
  // Student ID Card (3 themes)
  {
    key: 'tpl_id_classic',
    docType: 'ID_CARD',
    name: 'Classic Institutional ID Card',
    layoutStyle: 'CLASSIC',
    accentColor: '#1E293B',
    headerTitle: 'STUDENT IDENTITY CARD',
    headerSubtitle: 'Academic Identity Pass',
    footerNote: 'If found, please return to the School Administrative Office.',
    showWatermark: true,
    showSignatures: true,
    isDefault: true,
  },
  {
    key: 'tpl_id_modern',
    docType: 'ID_CARD',
    name: 'Modern Indigo PVC Card',
    layoutStyle: 'MODERN',
    accentColor: '#4F46E5',
    headerTitle: 'OFFICIAL STUDENT ID',
    headerSubtitle: 'Verified Campus Pass',
    footerNote: 'Property of School Administration • Valid for current academic session.',
    showWatermark: false,
    showSignatures: true,
    isDefault: false,
  },
  {
    key: 'tpl_id_minimal',
    docType: 'ID_CARD',
    name: 'Minimalist Clean ID Pass',
    layoutStyle: 'MINIMAL',
    accentColor: '#0F766E',
    headerTitle: 'IDENTITY CARD',
    headerSubtitle: 'Student Registry Card',
    footerNote: 'Authorized institutional identity card.',
    showWatermark: false,
    showSignatures: false,
    isDefault: false,
  },
];

@Injectable()
export class DocumentsService {
  private readonly memoryStore = new Map<string, DocumentTemplateRecord[]>();
  private tableReady = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly idGen: IdGenerator,
    @Optional() private readonly mailService?: MailService,
  ) {}

  private async ensureTable() {
    if (this.tableReady) return;
    try {
      await this.prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS saas_document_templates (
          id VARCHAR(64) PRIMARY KEY,
          tenant_id VARCHAR(64) NOT NULL,
          doc_type VARCHAR(48) NOT NULL,
          name VARCHAR(120) NOT NULL,
          layout_style VARCHAR(24) NOT NULL,
          accent_color VARCHAR(16) NOT NULL,
          header_title VARCHAR(160) NOT NULL,
          header_subtitle VARCHAR(220) NOT NULL,
          footer_note TEXT NOT NULL,
          show_watermark BOOLEAN DEFAULT true,
          show_signatures BOOLEAN DEFAULT true,
          is_default BOOLEAN DEFAULT false,
          is_system BOOLEAN DEFAULT false,
          created_at TIMESTAMP DEFAULT NOW()
        );
      `);
      this.tableReady = true;
    } catch {
      // ignore in mocked test environments
    }
  }

  private mapRow(r: any): DocumentTemplateRecord {
    return {
      id: r.id,
      tenantId: r.tenant_id ?? r.tenantId,
      docType: (r.doc_type ?? r.docType) as DocumentType,
      name: r.name,
      layoutStyle: (r.layout_style ?? r.layoutStyle) as TemplateStyle,
      accentColor: r.accent_color ?? r.accentColor ?? '#4F46E5',
      headerTitle: r.header_title ?? r.headerTitle ?? '',
      headerSubtitle: r.header_subtitle ?? r.headerSubtitle ?? '',
      footerNote: r.footer_note ?? r.footerNote ?? '',
      showWatermark: Boolean(r.show_watermark ?? r.showWatermark ?? true),
      showSignatures: Boolean(r.show_signatures ?? r.showSignatures ?? true),
      isDefault: Boolean(r.is_default ?? r.isDefault ?? false),
      isSystem: Boolean(r.is_system ?? r.isSystem ?? false),
      createdAt: r.created_at ? new Date(r.created_at).toISOString() : r.createdAt || new Date().toISOString(),
    };
  }

  private buildStarterTemplates(tenantId: string): DocumentTemplateRecord[] {
    const safeTenant = tenantId || 'default';
    const now = new Date().toISOString();
    return STARTER_TEMPLATES.map((seed) => ({
      id: `${seed.key}_${safeTenant.slice(-6)}`,
      tenantId: safeTenant,
      docType: seed.docType,
      name: seed.name,
      layoutStyle: seed.layoutStyle,
      accentColor: seed.accentColor,
      headerTitle: seed.headerTitle,
      headerSubtitle: seed.headerSubtitle,
      footerNote: seed.footerNote,
      showWatermark: seed.showWatermark,
      showSignatures: seed.showSignatures,
      isDefault: seed.isDefault,
      isSystem: true,
      createdAt: now,
    }));
  }

  async getTemplates(tenantId: string, docType?: DocumentType): Promise<{ items: DocumentTemplateRecord[] }> {
    await this.ensureTable();
    const starters = this.buildStarterTemplates(tenantId);
    let list: DocumentTemplateRecord[] = [];
    try {
      const rows: any[] = await this.prisma.$queryRawUnsafe(
        `SELECT * FROM saas_document_templates WHERE tenant_id = $1 ORDER BY is_default DESC, created_at ASC`,
        tenantId,
      );
      list = Array.isArray(rows) ? rows.map((r) => this.mapRow(r)) : [];

      // Seed any missing document-type starter templates (e.g., when a new docType like ID_CARD is introduced)
      const existingTypes = new Set(list.map((t) => t.docType));
      const missingStarters = starters.filter((s) => !existingTypes.has(s.docType));
      for (const tpl of missingStarters) {
        await this.prisma.$executeRawUnsafe(
          `INSERT INTO saas_document_templates
            (id, tenant_id, doc_type, name, layout_style, accent_color, header_title, header_subtitle, footer_note, show_watermark, show_signatures, is_default, is_system)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
           ON CONFLICT (id) DO NOTHING`,
          tpl.id,
          tpl.tenantId,
          tpl.docType,
          tpl.name,
          tpl.layoutStyle,
          tpl.accentColor,
          tpl.headerTitle,
          tpl.headerSubtitle,
          tpl.footerNote,
          tpl.showWatermark,
          tpl.showSignatures,
          tpl.isDefault,
          tpl.isSystem,
        );
        list.push(tpl);
      }
    } catch {
      if (!this.memoryStore.has(tenantId)) {
        this.memoryStore.set(tenantId, starters);
      } else {
        const mem = this.memoryStore.get(tenantId)!;
        const existingTypes = new Set(mem.map((t) => t.docType));
        starters.filter((s) => !existingTypes.has(s.docType)).forEach((m) => mem.push(m));
      }
      list = this.memoryStore.get(tenantId)!;
    }

    const filtered = docType ? list.filter((t) => t.docType === docType) : list;
    return { items: filtered };
  }

  async createTemplate(tenantId: string, dto: DocumentTemplateCreateDto): Promise<DocumentTemplateRecord> {
    const existingList = (await this.getTemplates(tenantId, dto.docType)).items;
    const shouldBeDefault = dto.isDefault || existingList.length === 0;
    const id = await this.idGen.nextId('DTPL', tenantId);
    const created: DocumentTemplateRecord = {
      id,
      tenantId,
      docType: dto.docType,
      name: dto.name,
      layoutStyle: dto.layoutStyle || 'CLASSIC',
      accentColor: dto.accentColor || '#4F46E5',
      headerTitle:
        dto.headerTitle ||
        (dto.docType === 'FEE_RECEIPT'
          ? 'Official Fee Receipt'
          : dto.docType === 'TRANSFER_CERTIFICATE'
          ? 'Transfer Certificate'
          : dto.docType === 'ID_CARD'
          ? 'Student Identity Card'
          : 'Academic Report Card'),
      headerSubtitle: dto.headerSubtitle || 'Recognized K-12 Institution',
      footerNote: dto.footerNote || 'Generated electronically via School ERP.',
      showWatermark: dto.showWatermark ?? true,
      showSignatures: dto.showSignatures ?? true,
      isDefault: shouldBeDefault,
      isSystem: false,
      createdAt: new Date().toISOString(),
    };

    try {
      if (shouldBeDefault) {
        await this.prisma.$executeRawUnsafe(
          `UPDATE saas_document_templates SET is_default = false WHERE tenant_id = $1 AND doc_type = $2`,
          tenantId,
          dto.docType,
        );
      }
      await this.prisma.$executeRawUnsafe(
        `INSERT INTO saas_document_templates
          (id, tenant_id, doc_type, name, layout_style, accent_color, header_title, header_subtitle, footer_note, show_watermark, show_signatures, is_default, is_system)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,false)`,
        created.id,
        tenantId,
        created.docType,
        created.name,
        created.layoutStyle,
        created.accentColor,
        created.headerTitle,
        created.headerSubtitle,
        created.footerNote,
        created.showWatermark,
        created.showSignatures,
        created.isDefault,
      );
    } catch {
      const mem = this.memoryStore.get(tenantId) || [];
      if (shouldBeDefault) {
        mem.forEach((m) => {
          if (m.docType === dto.docType) m.isDefault = false;
        });
      }
      mem.push(created);
      this.memoryStore.set(tenantId, mem);
    }

    return created;
  }

  async updateTemplate(
    tenantId: string,
    templateId: string,
    dto: DocumentTemplateUpdateDto,
  ): Promise<DocumentTemplateRecord> {
    const all = (await this.getTemplates(tenantId)).items;
    const target = all.find((t) => t.id === templateId);
    if (!target) {
      throw new DomainError('NOT_FOUND', 'Document template not found');
    }

    const updated: DocumentTemplateRecord = {
      ...target,
      name: dto.name ?? target.name,
      layoutStyle: dto.layoutStyle ?? target.layoutStyle,
      accentColor: dto.accentColor ?? target.accentColor,
      headerTitle: dto.headerTitle ?? target.headerTitle,
      headerSubtitle: dto.headerSubtitle ?? target.headerSubtitle,
      footerNote: dto.footerNote ?? target.footerNote,
      showWatermark: dto.showWatermark ?? target.showWatermark,
      showSignatures: dto.showSignatures ?? target.showSignatures,
      isDefault: dto.isDefault ?? target.isDefault,
    };

    try {
      if (dto.isDefault) {
        await this.prisma.$executeRawUnsafe(
          `UPDATE saas_document_templates SET is_default = false WHERE tenant_id = $1 AND doc_type = $2`,
          tenantId,
          target.docType,
        );
      }
      await this.prisma.$executeRawUnsafe(
        `UPDATE saas_document_templates
         SET name=$1, layout_style=$2, accent_color=$3, header_title=$4, header_subtitle=$5, footer_note=$6, show_watermark=$7, show_signatures=$8, is_default=$9
         WHERE id=$10 AND tenant_id=$11`,
        updated.name,
        updated.layoutStyle,
        updated.accentColor,
        updated.headerTitle,
        updated.headerSubtitle,
        updated.footerNote,
        updated.showWatermark,
        updated.showSignatures,
        updated.isDefault,
        templateId,
        tenantId,
      );
    } catch {
      const mem = this.memoryStore.get(tenantId) || [];
      mem.forEach((m, idx) => {
        if (dto.isDefault && m.docType === target.docType) m.isDefault = false;
        if (m.id === templateId) mem[idx] = updated;
      });
    }

    return updated;
  }

  async activateTemplate(tenantId: string, templateId: string): Promise<DocumentTemplateRecord> {
    return this.updateTemplate(tenantId, templateId, { isDefault: true });
  }

  async deleteTemplate(tenantId: string, templateId: string): Promise<{ deleted: boolean }> {
    const all = (await this.getTemplates(tenantId)).items;
    const target = all.find((t) => t.id === templateId);
    if (!target) {
      throw new DomainError('NOT_FOUND', 'Document template not found');
    }
    if (target.isSystem) {
      throw new DomainError('CONFLICT', 'Built-in system starter templates cannot be deleted.');
    }

    try {
      await this.prisma.$executeRawUnsafe(
        `DELETE FROM saas_document_templates WHERE id = $1 AND tenant_id = $2`,
        templateId,
        tenantId,
      );
    } catch {
      const mem = (this.memoryStore.get(tenantId) || []).filter((m) => m.id !== templateId);
      this.memoryStore.set(tenantId, mem);
    }
    return { deleted: true };
  }

  private async resolveTemplate(
    tenantId: string,
    docType: DocumentType,
    templateId?: string,
  ): Promise<DocumentTemplateRecord> {
    const { items } = await this.getTemplates(tenantId, docType);
    if (templateId) {
      const match = items.find((t) => t.id === templateId);
      if (match) return match;
    }
    const found = items.find((t) => t.isDefault) || items[0];
    if (found) return found;
    const fallback = this.buildStarterTemplates(tenantId).find((t) => t.docType === docType);
    return fallback || this.buildStarterTemplates(tenantId)[0];
  }

  private async getSchoolMeta(tenantId: string) {
    const tenant = await (this.prisma.tenant?.findFirst({ where: { id: tenantId } }) ?? Promise.resolve(null));
    const addrObj = tenant?.address && typeof tenant.address === 'object' ? (tenant.address as any) : null;
    const addressLine = addrObj
      ? [addrObj.line1, addrObj.city, addrObj.state, addrObj.pincode].filter(Boolean).join(', ')
      : typeof tenant?.address === 'string'
      ? tenant.address
      : '';
    return {
      name: tenant?.name || 'School Administration',
      board: tenant?.board || '',
      udiseCode: tenant?.udiseCode || '',
      addressLine,
      phone: tenant?.phone || '',
      email: tenant?.email || '',
    };
  }

  // ----------------------------------------------------
  // SHARED PDFKIT MULTI-TEMPLATE ENGINE
  // ----------------------------------------------------

  private createPdfBuffer(renderFn: (doc: any) => void): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ size: 'A4', margin: 40 });
      const chunks: Buffer[] = [];
      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
      renderFn(doc);
      doc.end();
    });
  }

  private drawTemplateChrome(
    doc: any,
    tpl: DocumentTemplateRecord,
    school: { name: string; board: string; udiseCode: string; addressLine: string; phone: string; email: string },
    docBadgeText: string,
  ) {
    const pageW = doc.page.width;
    const pageH = doc.page.height;
    const accent = tpl.accentColor || '#1E293B';
    let headerBottomY = 155;

    // Draw watermark FIRST behind everything, using save/restore AND preserving doc.x / doc.y
    if (tpl.showWatermark) {
      doc.save();
      doc
        .fillColor('#F1F5F9')
        .font('Helvetica-Bold')
        .fontSize(42)
        .rotate(-30, { origin: [pageW / 2, pageH / 2] })
        .text(school.name.slice(0, 22).toUpperCase(), 80, pageH / 2 - 20, {
          align: 'center',
          width: pageW - 160,
          lineBreak: false,
        });
      doc.restore();
    }

    if (tpl.layoutStyle === 'CLASSIC') {
      doc.save();
      doc.lineWidth(2).strokeColor(accent).rect(24, 24, pageW - 48, pageH - 48).stroke();
      doc.lineWidth(0.75).strokeColor('#94A3B8').rect(30, 30, pageW - 60, pageH - 60).stroke();
      doc.restore();

      let curY = 46;
      const contentW = pageW - 90;
      const nameText = school.name.toUpperCase();
      doc.fillColor(accent).font('Helvetica-Bold').fontSize(17);
      const nameH = doc.heightOfString(nameText, { width: contentW, align: 'center' });
      doc.text(nameText, 45, curY, { align: 'center', width: contentW });
      curY += nameH + 4;

      const metaLine1 = [
        school.addressLine,
        school.board ? `Affiliated to ${school.board}` : '',
        school.udiseCode ? `Code: ${school.udiseCode}` : '',
      ]
        .filter(Boolean)
        .join('  |  ');
      if (metaLine1) {
        doc.fillColor('#475569').font('Helvetica').fontSize(9);
        const m1H = doc.heightOfString(metaLine1, { width: contentW, align: 'center' });
        doc.text(metaLine1, 45, curY, { align: 'center', width: contentW });
        curY += m1H + 2;
      }

      const metaLine2 = [
        school.phone ? `Tel: ${school.phone}` : '',
        school.email ? `Email: ${school.email}` : '',
      ]
        .filter(Boolean)
        .join('  |  ');
      if (metaLine2) {
        doc.fillColor('#64748B').font('Helvetica').fontSize(8.5);
        const m2H = doc.heightOfString(metaLine2, { width: contentW, align: 'center' });
        doc.text(metaLine2, 45, curY, { align: 'center', width: contentW });
        curY += m2H + 4;
      }

      const bannerY = curY + 6;
      doc.save();
      doc.fillColor(accent).rect(45, bannerY, contentW, 26).fill();
      doc.restore();
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(10.5).text(
        tpl.headerTitle.toUpperCase(),
        45,
        bannerY + 7,
        { align: 'center', width: contentW, lineBreak: false },
      );
      headerBottomY = bannerY + 40;
    } else if (tpl.layoutStyle === 'MODERN') {
      doc.save();
      doc.fillColor(accent).rect(0, 0, pageW, 108).fill();
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(18).text(school.name, 42, 26, { width: pageW - 220 });
      doc.fillColor('#E2E8F0').font('Helvetica').fontSize(9).text(school.addressLine || tpl.headerSubtitle, 42, 50, {
        width: pageW - 220,
      });
      if (school.phone || school.email) {
        doc.fillColor('#CBD5E1').font('Helvetica').fontSize(8.5).text(
          [school.phone, school.email].filter(Boolean).join(' • '),
          42,
          66,
          { width: pageW - 220 },
        );
      }
      // Right pill
      doc.roundedRect(pageW - 185, 30, 143, 38, 6).fill('#FFFFFF');
      doc.fillColor(accent).font('Helvetica-Bold').fontSize(10).text(docBadgeText.toUpperCase(), pageW - 185, 44, {
        width: 143,
        align: 'center',
        lineBreak: false,
      });
      doc.restore();

      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(13).text(tpl.headerTitle, 42, 124);
      doc.fillColor('#64748B').font('Helvetica').fontSize(9).text(tpl.headerSubtitle, 42, 141);
      headerBottomY = 164;
    } else {
      // MINIMAL
      doc.save();
      doc.lineWidth(3).strokeColor(accent).moveTo(42, 40).lineTo(pageW - 42, 40).stroke();
      doc.restore();
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(15).text(school.name, 42, 50);
      doc.fillColor('#64748B').font('Helvetica').fontSize(8.5).text(
        [school.addressLine, school.phone, school.email].filter(Boolean).join(' • '),
        42,
        69,
      );
      doc.fillColor(accent).font('Helvetica-Bold').fontSize(11).text(tpl.headerTitle.toUpperCase(), 42, 90);
      doc.lineWidth(0.5).strokeColor('#CBD5E1').moveTo(42, 108).lineTo(pageW - 42, 108).stroke();
      headerBottomY = 122;
    }

    // Explicitly lock cursor below header so body layout never inherits watermark y
    doc.x = 45;
    doc.y = headerBottomY;
  }

  private drawFooterAndSignatures(
    doc: any,
    tpl: DocumentTemplateRecord,
    leftRole: string,
    middleRole: string,
    rightRole: string,
  ) {
    const pageW = doc.page.width;
    const pageH = doc.page.height;

    if (tpl.showSignatures) {
      const sigY = pageH - 115;
      doc.lineWidth(0.75).strokeColor('#94A3B8');
      doc.moveTo(48, sigY).lineTo(175, sigY).stroke();
      doc.moveTo(pageW / 2 - 63, sigY).lineTo(pageW / 2 + 63, sigY).stroke();
      doc.moveTo(pageW - 175, sigY).lineTo(pageW - 48, sigY).stroke();

      doc.fillColor('#475569').font('Helvetica').fontSize(8.5);
      doc.text(leftRole, 48, sigY + 6, { width: 127, align: 'center' });
      doc.text(middleRole, pageW / 2 - 63, sigY + 6, { width: 126, align: 'center' });
      doc.fillColor('#0F172A').font('Helvetica-Bold').text(rightRole, pageW - 175, sigY + 6, {
        width: 127,
        align: 'center',
      });
    }

    doc.fillColor('#64748B').font('Helvetica-Oblique').fontSize(8).text(tpl.footerNote, 45, pageH - 68, {
      width: pageW - 90,
      align: 'center',
    });
  }

  // ----------------------------------------------------
  // 1. FEE RECEIPT PDF
  // ----------------------------------------------------

  async generateFeeReceiptPdf(
    tenantId: string,
    studentId: string,
    opts: { paymentId?: string; templateId?: string },
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const student = await this.prisma.saasStudent.findFirst({ where: { id: studentId, tenantId } });
    if (!student) throw new DomainError('NOT_FOUND', 'Student not found');

    const [school, tpl, lines, payments] = await Promise.all([
      this.getSchoolMeta(tenantId),
      this.resolveTemplate(tenantId, 'FEE_RECEIPT', opts.templateId),
      this.prisma.saasStudentFeeLine.findMany({ where: { tenantId, studentId }, orderBy: { dueDate: 'asc' } }),
      this.prisma.saasFeePayment.findMany({ where: { tenantId, studentId }, orderBy: { paidAt: 'desc' } }),
    ]);

    const activePayment = opts.paymentId
      ? payments.find((p) => p.id === opts.paymentId || p.receiptNo === opts.paymentId)
      : payments.find((p) => p.status !== 'REFUNDED') || payments[0];

    const receiptNo = activePayment?.receiptNo || `STMT-${student.admissionNo}`;
    const receiptDate = activePayment?.paidAt
      ? new Date(activePayment.paidAt).toLocaleDateString('en-IN')
      : new Date().toLocaleDateString('en-IN');

    const totalBilled = lines.reduce((sum, l) => sum + Number(l.amount || 0), 0);
    const totalConcession = lines.reduce((sum, l) => sum + Number(l.concession || 0), 0);
    const totalPaid = payments
      .filter((p) => p.status !== 'REFUNDED')
      .reduce((sum, p) => sum + Number(p.amount || 0), 0);
    const outstanding = Number(student.feeDue || 0);

    const buffer = await this.createPdfBuffer((doc) => {
      this.drawTemplateChrome(doc, tpl, school, 'Fee Receipt');

      const startY = doc.y;
      const boxW = doc.page.width - 90;
      doc.roundedRect(45, startY, boxW, 64, 6).fill('#F8FAFC').stroke('#E2E8F0');
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10).text(`Student: ${student.fullName}`, 58, startY + 11);
      doc.fillColor('#475569').font('Helvetica').fontSize(9);
      doc.text(`Student ID: ${student.admissionNo}   |   Class: ${student.className}-${student.sectionName}`, 58, startY + 27);
      doc.text(`Payment Mode: ${activePayment?.mode || 'N/A'}   |   Status: ${outstanding === 0 ? 'PAID' : 'BALANCE PENDING'}`, 58, startY + 42);

      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9.5).text(`Receipt No: ${receiptNo}`, doc.page.width - 235, startY + 13, {
        width: 178,
        align: 'right',
      });
      doc.fillColor('#475569').font('Helvetica').fontSize(9).text(`Date: ${receiptDate}`, doc.page.width - 235, startY + 29, {
        width: 178,
        align: 'right',
      });
      if (activePayment) {
        doc.fillColor(tpl.accentColor).font('Helvetica-Bold').fontSize(10).text(
          `Paid Now: INR ${Number(activePayment.amount || 0).toLocaleString('en-IN')}`,
          doc.page.width - 235,
          startY + 44,
          { width: 178, align: 'right' },
        );
      }

      // Fee Breakdown Table
      let y = startY + 82;
      doc.fillColor(tpl.accentColor).rect(45, y, boxW, 22).fill();
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(9);
      doc.text('Fee Head / Period', 54, y + 6);
      doc.text('Billed (INR)', 285, y + 6, { width: 70, align: 'right' });
      doc.text('Paid (INR)', 365, y + 6, { width: 70, align: 'right' });
      doc.text('Balance (INR)', 445, y + 6, { width: 95, align: 'right' });
      y += 22;

      const rowsToRender =
        lines.length > 0
          ? lines
          : [{ categoryName: 'Consolidated Tuition & School Fee', period: '-', amount: totalPaid + outstanding, paid: totalPaid, balance: outstanding }];

      rowsToRender.forEach((l: any, idx: number) => {
        if (y > 620) return;
        if (idx % 2 === 1) {
          doc.fillColor('#F8FAFC').rect(45, y, boxW, 20).fill();
        }
        doc.fillColor('#1E293B').font('Helvetica').fontSize(8.8);
        doc.text(`${l.categoryName}${l.period && l.period !== '-' ? ` (${l.period})` : ''}`, 54, y + 5, { width: 225 });
        doc.text(Number(l.amount || 0).toLocaleString('en-IN'), 285, y + 5, { width: 70, align: 'right' });
        doc.text(Number(l.paid || 0).toLocaleString('en-IN'), 365, y + 5, { width: 70, align: 'right' });
        doc.text(Number(l.balance || 0).toLocaleString('en-IN'), 445, y + 5, { width: 95, align: 'right' });
        doc.lineWidth(0.5).strokeColor('#E2E8F0').moveTo(45, y + 20).lineTo(45 + boxW, y + 20).stroke();
        y += 20;
      });

      // Totals Summary
      y += 16;
      const sumX = doc.page.width - 245;
      doc.roundedRect(sumX, y, 200, 74, 6).fill('#F8FAFC').stroke('#CBD5E1');
      doc.fillColor('#475569').font('Helvetica').fontSize(9);
      doc.text('Total Billed:', sumX + 12, y + 10);
      doc.text(`INR ${(totalBilled || totalPaid + outstanding).toLocaleString('en-IN')}`, sumX + 90, y + 10, { width: 98, align: 'right' });
      doc.text('Concession:', sumX + 12, y + 26);
      doc.text(`- INR ${totalConcession.toLocaleString('en-IN')}`, sumX + 90, y + 26, { width: 98, align: 'right' });
      doc.text('Total Paid:', sumX + 12, y + 42);
      doc.fillColor('#059669').font('Helvetica-Bold').text(`INR ${totalPaid.toLocaleString('en-IN')}`, sumX + 90, y + 42, { width: 98, align: 'right' });
      doc.fillColor('#0F172A').font('Helvetica-Bold').text('Balance Due:', sumX + 12, y + 57);
      doc.fillColor('#DC2626').text(`INR ${outstanding.toLocaleString('en-IN')}`, sumX + 90, y + 57, { width: 98, align: 'right' });

      this.drawFooterAndSignatures(doc, tpl, 'Parent / Guardian', 'Fee Clerk', 'Authorized Signatory');
    });

    const safeFileName = `Fee_Receipt_${receiptNo.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;
    return { buffer, fileName: safeFileName };
  }

  // ----------------------------------------------------
  // 2. TRANSFER / BONAFIDE CERTIFICATE PDF
  // ----------------------------------------------------

  async generateTcPdf(
    tenantId: string,
    studentId: string,
    opts: { certType?: 'TC' | 'BONAFIDE'; reason?: string; tcNumber?: string; templateId?: string },
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const student = await this.prisma.saasStudent.findFirst({ where: { id: studentId, tenantId } });
    if (!student) throw new DomainError('NOT_FOUND', 'Student not found');

    const certType = opts.certType === 'BONAFIDE' ? 'BONAFIDE' : 'TC';
    const [school, tpl] = await Promise.all([
      this.getSchoolMeta(tenantId),
      this.resolveTemplate(tenantId, 'TRANSFER_CERTIFICATE', opts.templateId),
    ]);

    const guardians = Array.isArray(student.guardians) ? (student.guardians as any[]) : [];
    const primaryGuardian = guardians[0]?.name || 'Parent / Guardian';
    const issueDate = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
    const tcNo = opts.tcNumber || `${certType}-${new Date().getFullYear()}-${student.admissionNo}`;
    const feeDue = Number(student.feeDue || 0);

    const buffer = await this.createPdfBuffer((doc) => {
      this.drawTemplateChrome(
        doc,
        tpl,
        school,
        certType === 'BONAFIDE' ? 'Bonafide Cert.' : 'Transfer Cert.',
      );

      // ── Use explicit y throughout; never rely on doc.y after center-aligned text ──
      const pageW = doc.page.width;
      const boxW = pageW - 90; // content width, margin 45 each side
      const leftX = 45;

      // Store y snapshot after chrome header
      let y = doc.y + 4;

      // ── Title Banner ──────────────────────────────────────────────────────────
      doc.fillColor(tpl.accentColor).font('Helvetica-Bold').fontSize(13);
      const titleText = certType === 'BONAFIDE' ? 'BONAFIDE STUDENT CERTIFICATE' : 'TRANSFER CERTIFICATE';
      doc.text(titleText, leftX, y, { width: boxW, align: 'center', lineBreak: false });
      y += 22;

      // ── Three-column header info (explicit x, same y for all three) ───────────
      doc.fillColor('#334155').font('Helvetica-Bold').fontSize(9);
      const infoY = y;
      doc.text(`Certificate No: ${tcNo}`, leftX, infoY, { width: 170, lineBreak: false });
      doc.text(`Student ID: ${student.admissionNo}`, leftX + 165, infoY, { width: boxW - 330, align: 'center', lineBreak: false });
      doc.text(`Issue Date: ${issueDate}`, leftX, infoY, { width: boxW, align: 'right', lineBreak: false });
      y += 18;

      // ── Divider ───────────────────────────────────────────────────────────────
      doc.lineWidth(0.75).strokeColor('#CBD5E1').moveTo(leftX, y).lineTo(leftX + boxW, y).stroke();
      y += 14;

      // ── TC content ────────────────────────────────────────────────────────────
      if (certType === 'TC') {
        const rows = [
          ['1. Name of the Pupil', student.fullName.toUpperCase()],
          ["2. Father's / Guardian's Name", primaryGuardian],
          ['3. Date of Birth', student.dob || 'As per Admission Register'],
          ['4. Date of Admission', student.admissionDate
            ? new Date(student.admissionDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
            : '-'],
          ['5. Class & Section Last Studied', `${student.className || '-'} (Section ${student.sectionName || '-'})`],
          ['6. Fee & No-Dues Clearance Status', feeDue <= 0
            ? 'All Dues Cleared (No Dues Pending)'
            : `Cleared via Override (Pending: INR ${feeDue.toLocaleString('en-IN')})`],
          ['7. Recorded Attendance Percentage', `${Number(student.attendancePercent || 0)}%`],
          ['8. General Conduct & Character', 'Good / Satisfactory'],
          ['9. Reason for Leaving School', opts.reason || 'Parent Relocated / Academic Progression'],
        ];

        const LABEL_W = 225;
        const VAL_X = leftX + LABEL_W + 8;
        const VAL_W = boxW - LABEL_W - 14;

        rows.forEach(([label, val], idx) => {
          const valText = String(val);
          doc.font('Helvetica').fontSize(9.5);
          const valH = doc.heightOfString(valText, { width: VAL_W });
          const rowH = Math.max(26, valH + 12);

          // Alternating row fill
          if (idx % 2 === 0) {
            doc.save();
            doc.fillColor('#F8FAFC').rect(leftX, y, boxW, rowH).fill();
            doc.restore();
          }
          // Label — explicit x,y
          doc.fillColor('#334155').font('Helvetica-Bold').fontSize(9.5)
            .text(label, leftX + 8, y + 7, { width: LABEL_W, lineBreak: false });
          // Value — explicit x,y (same y)
          doc.fillColor('#0F172A').font('Helvetica').fontSize(9.5)
            .text(valText, VAL_X, y + 7, { width: VAL_W });
          // Row border
          doc.save();
          doc.lineWidth(0.4).strokeColor('#E2E8F0')
            .moveTo(leftX, y + rowH).lineTo(leftX + boxW, y + rowH).stroke();
          doc.restore();
          y += rowH;
        });
      } else {
        // Bonafide — prose paragraph
        const paraText =
          `This is to certify that ${student.fullName.toUpperCase()}, son/daughter/ward of ${primaryGuardian}, ` +
          `bearing Student ID ${student.admissionNo} (Date of Birth: ${student.dob || 'on record'}), ` +
          `is a bonafide student of ${school.name}, currently studying in ` +
          `${student.className || '-'} (Section ${student.sectionName || '-'}).\n\n` +
          `This certificate is issued on request for official verification purposes as of ${issueDate}.`;

        doc.fillColor('#1E293B').font('Helvetica').fontSize(11.5)
          .text(paraText, leftX + 4, y + 10, { width: boxW - 8, lineGap: 6, align: 'justify' });
      }

      this.drawFooterAndSignatures(doc, tpl, 'Prepared By (Clerk)', 'Checked By (Coordinator)', 'Principal (Seal & Sign)');
    });

    const safeFileName = `${certType}_${student.admissionNo.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;
    return { buffer, fileName: safeFileName };
  }

  // ----------------------------------------------------
  // 3. REPORT CARD PDF
  // ----------------------------------------------------

  async generateReportCardPdf(
    tenantId: string,
    studentId: string,
    opts: {
      examId?: string;
      templateId?: string;
      adHocGrades?: Array<{ subject: string; maxMarks: number; obtained: number; grade: string }>;
    },
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const student = await this.prisma.saasStudent.findFirst({ where: { id: studentId, tenantId } });
    if (!student) throw new DomainError('NOT_FOUND', 'Student not found');

    const [school, tpl] = await Promise.all([
      this.getSchoolMeta(tenantId),
      this.resolveTemplate(tenantId, 'REPORT_CARD', opts.templateId),
    ]);

    let examTitle = 'Academic Evaluation';
    const subjectRows: Array<{ subject: string; maxMarks: number; obtained: number; grade: string; remark: string }> = [];

    if (opts.adHocGrades && opts.adHocGrades.length > 0) {
      for (const g of opts.adHocGrades) {
        subjectRows.push({
          subject: g.subject,
          maxMarks: g.maxMarks,
          obtained: g.obtained,
          grade: g.grade,
          remark: g.obtained >= 33 ? 'PASS' : 'NEEDS IMPROVEMENT',
        });
      }
    } else {
      const exam = opts.examId
        ? await this.prisma.saasExam.findFirst({ where: { id: opts.examId, tenantId } })
        : await this.prisma.saasExam.findFirst({ where: { tenantId, status: 'PUBLISHED' }, orderBy: { startDate: 'desc' } });

      if (exam) {
        examTitle = exam.name;
        const [marks, papers, subjects] = await Promise.all([
          this.prisma.saasExamMarks.findMany({
            where: { tenantId, studentId, examId: exam.id },
          }),
          this.prisma.saasExamPaper?.findMany({
            where: { tenantId, examId: exam.id, classId: student.classId },
          }) ?? Promise.resolve([]),
          this.prisma.subject?.findMany() ?? Promise.resolve([]),
        ]);
        const paperMap = new Map((papers as any[]).map((p) => [p.subjectId, p]));
        const subMap = new Map((subjects as any[]).map((s) => [s.id, s]));

        for (const m of marks) {
          const paper = paperMap.get(m.subjectId);
          const sub = subMap.get(m.subjectId);
          const maxM = Number(paper?.maxMarks || sub?.maxMarks || 100);
          const score = Number(m.marks || 0);
          subjectRows.push({
            subject: paper?.subjectName || sub?.name || m.subjectId,
            maxMarks: maxM,
            obtained: m.isAbsent ? 0 : score,
            grade: m.isAbsent ? 'AB' : m.grade || (score >= 90 ? 'A1' : score >= 75 ? 'A2' : score >= 60 ? 'B1' : score >= 33 ? 'C' : 'E'),
            remark: m.isAbsent ? 'ABSENT' : score >= 33 ? 'PASS' : 'FAIL',
          });
        }
      }
    }

    const totalObtained = subjectRows.reduce((s, r) => s + r.obtained, 0);
    const totalMax = subjectRows.reduce((s, r) => s + r.maxMarks, 0);
    const percentage = totalMax > 0 ? Math.round((totalObtained / totalMax) * 1000) / 10 : 0;
    const overallGrade =
      percentage >= 91 ? 'A1' : percentage >= 81 ? 'A2' : percentage >= 71 ? 'B1' : percentage >= 61 ? 'B2' : percentage >= 51 ? 'C1' : percentage >= 33 ? 'D' : 'E';
    const resultStatus = percentage >= 33 ? 'PASS' : 'NEEDS IMPROVEMENT';

    const buffer = await this.createPdfBuffer((doc) => {
      this.drawTemplateChrome(doc, tpl, school, 'Report Card');

      let y = doc.y;
      const boxW = doc.page.width - 90;

      doc.roundedRect(45, y, boxW, 56, 6).fill('#F8FAFC').stroke('#E2E8F0');
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10).text(`Student Name: ${student.fullName}`, 58, y + 10);
      doc.fillColor('#475569').font('Helvetica').fontSize(9);
      doc.text(`Student ID: ${student.admissionNo}   |   Roll No: ${student.rollNo || '-'}`, 58, y + 26);
      doc.text(`Class & Section: ${student.className} - ${student.sectionName}   |   Attendance: ${Number(student.attendancePercent || 0)}%`, 58, y + 40);

      doc.fillColor(tpl.accentColor).font('Helvetica-Bold').fontSize(10).text(examTitle, doc.page.width - 235, y + 12, {
        width: 178,
        align: 'right',
      });
      doc.fillColor('#334155').font('Helvetica').fontSize(9).text(`Date: ${new Date().toLocaleDateString('en-IN')}`, doc.page.width - 235, y + 29, {
        width: 178,
        align: 'right',
      });
      y += 72;

      // Marks Table
      doc.fillColor(tpl.accentColor).rect(45, y, boxW, 24).fill();
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(9);
      doc.text('Subject', 54, y + 7);
      doc.text('Max Marks', 260, y + 7, { width: 65, align: 'center' });
      doc.text('Obtained', 335, y + 7, { width: 65, align: 'center' });
      doc.text('Grade', 405, y + 7, { width: 55, align: 'center' });
      doc.text('Status', 465, y + 7, { width: 80, align: 'center' });
      y += 24;

      if (subjectRows.length === 0) {
        doc.fillColor('#64748B').font('Helvetica').fontSize(9.5).text('No examination marks published yet.', 54, y + 14);
        y += 40;
      } else {
        subjectRows.forEach((r, idx) => {
          if (idx % 2 === 1) doc.fillColor('#F8FAFC').rect(45, y, boxW, 22).fill();
          doc.fillColor('#0F172A').font('Helvetica').fontSize(9);
          doc.text(r.subject, 54, y + 6, { width: 200 });
          doc.text(String(r.maxMarks), 260, y + 6, { width: 65, align: 'center' });
          doc.font('Helvetica-Bold').text(String(r.obtained), 335, y + 6, { width: 65, align: 'center' });
          doc.fillColor(tpl.accentColor).text(r.grade, 405, y + 6, { width: 55, align: 'center' });
          doc.fillColor(r.remark === 'PASS' ? '#059669' : '#DC2626').font('Helvetica').text(r.remark, 465, y + 6, { width: 80, align: 'center' });
          doc.lineWidth(0.5).strokeColor('#E2E8F0').moveTo(45, y + 22).lineTo(45 + boxW, y + 22).stroke();
          y += 22;
        });
      }

      // Grand Total Strip
      y += 14;
      doc.roundedRect(45, y, boxW, 42, 6).fill('#F8FAFC').stroke(tpl.accentColor);
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10);
      doc.text(`Grand Total: ${totalObtained} / ${totalMax}`, 58, y + 14);
      doc.text(`Percentage: ${percentage}%`, 235, y + 14);
      doc.fillColor(tpl.accentColor).text(`Grade: ${overallGrade}`, 375, y + 14);
      doc.fillColor(percentage >= 33 ? '#059669' : '#DC2626').text(resultStatus, 455, y + 14, { width: 90, align: 'right' });

      this.drawFooterAndSignatures(doc, tpl, 'Class Teacher', 'Controller of Exams', 'Principal');
    });

    const safeFileName = `Report_Card_${student.admissionNo.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;
    return { buffer, fileName: safeFileName };
  }

  // ----------------------------------------------------
  // 4. STUDENT IDENTITY CARD (ID CARD) PDF
  // ----------------------------------------------------

  async generateIdCardPdf(
    tenantId: string,
    studentId: string,
    opts: { templateId?: string },
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const student = await this.prisma.saasStudent.findFirst({ where: { id: studentId, tenantId } });
    if (!student) throw new DomainError('NOT_FOUND', 'Student not found');

    const [school, tpl] = await Promise.all([
      this.getSchoolMeta(tenantId),
      this.resolveTemplate(tenantId, 'ID_CARD', opts.templateId),
    ]);

    const guardians = Array.isArray(student.guardians) ? (student.guardians as any[]) : [];
    const primaryGuardian = guardians[0]?.name || '-';
    const emergencyPhone = guardians[0]?.phone || school.phone || '-';
    const nowYear = new Date().getFullYear();
    const sessionLabel = `Academic Session ${nowYear}-${String(nowYear + 1).slice(-2)}`;

    const buffer = await this.createPdfBuffer((doc) => {
      const cardW = 260;
      const cardH = 400;
      const cardX = (doc.page.width - cardW) / 2;
      const cardY = 80;
      const accent = tpl.accentColor || '#4F46E5';

      // Cut guidelines / PVC Card Container
      doc.roundedRect(cardX, cardY, cardW, cardH, 12).lineWidth(1.5).strokeColor(accent).fillAndStroke('#FFFFFF', accent);

      const schoolNameText = (school.name || 'School Administration').toUpperCase();
      const studentNameText = (student.fullName || 'Student').toUpperCase();
      const admNoText = student.admissionNo || student.id;
      const classLabel = `${student.className || '-'}${student.sectionName ? ` — Section ${student.sectionName}` : ''}`;

      // Top Header Banner inside ID Card
      if (tpl.layoutStyle === 'MINIMAL') {
        doc.lineWidth(3).strokeColor(accent).moveTo(cardX + 14, cardY + 14).lineTo(cardX + cardW - 14, cardY + 14).stroke();
        doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(11).text(schoolNameText, cardX + 12, cardY + 24, {
          width: cardW - 24,
          align: 'center',
        });
        doc.fillColor(accent).font('Helvetica-Bold').fontSize(8.5).text(tpl.headerTitle.toUpperCase(), cardX + 12, cardY + 42, {
          width: cardW - 24,
          align: 'center',
        });
      } else {
        doc.save();
        doc.roundedRect(cardX, cardY, cardW, 74, 12).fill(accent);
        doc.rect(cardX, cardY + 56, cardW, 18).fill(accent);
        doc.restore();
        doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(11.5).text(schoolNameText, cardX + 12, cardY + 16, {
          width: cardW - 24,
          align: 'center',
        });
        doc.fillColor('#E2E8F0').font('Helvetica').fontSize(8).text(tpl.headerTitle.toUpperCase(), cardX + 12, cardY + 38, {
          width: cardW - 24,
          align: 'center',
        });
        doc.fillColor('#CBD5E1').fontSize(7.5).text(sessionLabel, cardX + 12, cardY + 52, {
          width: cardW - 24,
          align: 'center',
        });
      }

      // Photo Placeholder Box
      const photoSize = 76;
      const photoX = cardX + (cardW - photoSize) / 2;
      const photoY = cardY + 90;
      doc.roundedRect(photoX, photoY, photoSize, photoSize, 10).lineWidth(1.5).strokeColor(accent).fillAndStroke('#F8FAFC', accent);
      doc.fillColor('#94A3B8').font('Helvetica-Bold').fontSize(8).text('STUDENT\nPHOTO', photoX, photoY + 28, {
        width: photoSize,
        align: 'center',
      });

      // Student Name & Class Pill
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(13).text(studentNameText, cardX + 14, photoY + photoSize + 12, {
        width: cardW - 28,
        align: 'center',
      });
      const badgeY = doc.y + 4;
      doc.roundedRect(cardX + 42, badgeY, cardW - 84, 18, 9).fill('#EEF2FF');
      doc.fillColor(accent).font('Helvetica-Bold').fontSize(8.5).text(
        classLabel,
        cardX + 42,
        badgeY + 4.5,
        { width: cardW - 84, align: 'center' },
      );

      // Details Box
      let detY = badgeY + 28;
      doc.roundedRect(cardX + 16, detY, cardW - 32, 108, 8).fill('#F8FAFC').stroke('#E2E8F0');
      detY += 10;
      const details = [
        ['Student ID:', admNoText],
        ['Guardian:', primaryGuardian],
        ['Emergency Ph:', emergencyPhone],
        ['Blood Group:', student.bloodGroup || '-'],
      ];
      details.forEach(([lbl, val]) => {
        doc.fillColor('#64748B').font('Helvetica-Bold').fontSize(8).text(lbl, cardX + 26, detY, { width: 80 });
        doc.fillColor('#0F172A').font('Helvetica').fontSize(8.2).text(String(val), cardX + 106, detY, { width: cardW - 130 });
        detY += 18;
      });

      // Signatures + Footer Strip
      if (tpl.showSignatures) {
        doc.lineWidth(0.5).strokeColor('#94A3B8').moveTo(cardX + cardW - 96, cardY + cardH - 46).lineTo(cardX + cardW - 20, cardY + cardH - 46).stroke();
        doc.fillColor('#475569').font('Helvetica-Bold').fontSize(7).text('Principal Sign', cardX + cardW - 96, cardY + cardH - 42, {
          width: 76,
          align: 'center',
        });
      }
      doc.fillColor('#64748B').font('Helvetica').fontSize(7).text(tpl.footerNote, cardX + 14, cardY + cardH - 22, {
        width: cardW - 28,
        align: 'center',
      });

      // Below card print crop hint
      doc.fillColor('#94A3B8').font('Helvetica').fontSize(8.5).text(
        `PVC / Standard Portrait Identity Card (${school.name})`,
        40,
        cardY + cardH + 22,
        { width: doc.page.width - 80, align: 'center' },
      );
    });

    const safeFileName = `ID_Card_${(student.admissionNo || student.id).replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;
    return { buffer, fileName: safeFileName };
  }

  // ----------------------------------------------------
  // 5. STAFF IDENTITY CARD (ID CARD) PDF
  // ----------------------------------------------------

  private decodeSupportedImageBuffer(rawPhoto?: unknown): Buffer | null {
    if (typeof rawPhoto !== 'string') return null;
    const trimmed = rawPhoto.trim();
    if (!trimmed) return null;

    let base64Part = '';
    const dataUrlMatch = /^data:([^;]+);base64,(.+)$/is.exec(trimmed);
    if (dataUrlMatch) {
      const mime = dataUrlMatch[1].trim().toLowerCase();
      if (!['image/png', 'image/jpeg', 'image/jpg'].includes(mime)) {
        return null;
      }
      base64Part = dataUrlMatch[2].replace(/\s+/g, '');
    } else if (/^https?:\/\//i.test(trimmed)) {
      return null;
    } else {
      base64Part = trimmed.replace(/\s+/g, '');
    }

    if (!base64Part || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64Part)) {
      return null;
    }

    try {
      const buf = Buffer.from(base64Part, 'base64');
      const isPng =
        buf.length >= 24 &&
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a;
      const isJpeg = buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
      return isPng || isJpeg ? buf : null;
    } catch {
      return null;
    }
  }

  private tryRenderPhotoInBox(
    doc: PDFKit.PDFDocument,
    rawPhoto: unknown,
    x: number,
    y: number,
    size: number,
    radius: number,
    accent: string,
  ): boolean {
    const imgBuf = this.decodeSupportedImageBuffer(rawPhoto);
    if (!imgBuf) return false;
    try {
      doc.save();
      doc.roundedRect(x, y, size, size, radius).clip();
      doc.rect(x, y, size, size).fill('#F8FAFC');
      doc.image(imgBuf, x + 1, y + 1, {
        fit: [size - 2, size - 2],
        align: 'center',
        valign: 'center',
      });
      doc.restore();
      doc.roundedRect(x, y, size, size, radius).lineWidth(1.5).strokeColor(accent).stroke();
      return true;
    } catch {
      try {
        doc.restore();
      } catch {
        // ignore restore error
      }
      return false;
    }
  }

  async generateStaffIdCardPdf(
    tenantId: string,
    staffId: string,
    opts: { templateId?: string },
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const staff = await this.prisma.saasStaff.findFirst({ where: { id: staffId, tenantId } });
    if (!staff) throw new DomainError('NOT_FOUND', 'Staff member not found');

    const [school, tpl] = await Promise.all([
      this.getSchoolMeta(tenantId),
      this.resolveTemplate(tenantId, 'ID_CARD', opts.templateId),
    ]);

    let ext: Record<string, any> = {};
    try {
      if (typeof this.prisma.$queryRawUnsafe === 'function') {
        const rows = await this.prisma.$queryRawUnsafe<any[]>(
          `SELECT data FROM saas_staff_extended_profiles WHERE staff_id = $1 AND tenant_id = $2`,
          staffId,
          tenantId,
        );
        if (rows?.[0]?.data && typeof rows[0].data === 'object') {
          ext = rows[0].data;
        }
      }
    } catch {
      // Optional extended profile table may not exist yet in unit-test mocks
    }

    const empCodeText = staff.employeeCode || staff.id;
    const roleLabel = `${staff.designation || 'Faculty'}${staff.department ? ` — ${staff.department}` : ''}`;
    const emergencyPhone = ext.emergencyContact || staff.phone || school.phone || '-';
    const bloodGroup = ext.bloodGroup || '-';
    const nowYear = new Date().getFullYear();
    const sessionLabel = `Academic Session ${nowYear}-${String(nowYear + 1).slice(-2)}`;
    const cardTitle = tpl.headerTitle.replace(/STUDENT/gi, 'STAFF');

    const buffer = await this.createPdfBuffer((doc) => {
      const cardW = 260;
      const cardH = 408;
      const cardX = (doc.page.width - cardW) / 2;
      const cardY = 76;
      const accent = tpl.accentColor || '#4F46E5';

      // PVC Card Container
      doc.roundedRect(cardX, cardY, cardW, cardH, 12).lineWidth(1.5).strokeColor(accent).fillAndStroke('#FFFFFF', accent);

      const schoolNameText = (school.name || 'School Administration').toUpperCase();
      const staffNameText = (staff.fullName || `${staff.firstName} ${staff.lastName}` || 'Staff Member').toUpperCase();

      // Header Banner
      if (tpl.layoutStyle === 'MINIMAL') {
        doc.lineWidth(3).strokeColor(accent).moveTo(cardX + 14, cardY + 14).lineTo(cardX + cardW - 14, cardY + 14).stroke();
        doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(11).text(schoolNameText, cardX + 12, cardY + 24, {
          width: cardW - 24,
          align: 'center',
        });
        doc.fillColor(accent).font('Helvetica-Bold').fontSize(8.5).text(cardTitle.toUpperCase(), cardX + 12, cardY + 42, {
          width: cardW - 24,
          align: 'center',
        });
      } else {
        doc.save();
        doc.roundedRect(cardX, cardY, cardW, 74, 12).fill(accent);
        doc.rect(cardX, cardY + 56, cardW, 18).fill(accent);
        doc.restore();
        doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(11.5).text(schoolNameText, cardX + 12, cardY + 16, {
          width: cardW - 24,
          align: 'center',
        });
        doc.fillColor('#E2E8F0').font('Helvetica').fontSize(8).text(cardTitle.toUpperCase(), cardX + 12, cardY + 38, {
          width: cardW - 24,
          align: 'center',
        });
        doc.fillColor('#CBD5E1').fontSize(7.5).text(sessionLabel, cardX + 12, cardY + 52, {
          width: cardW - 24,
          align: 'center',
        });
      }

      // Photo Box (embeds PNG/JPEG photoUrl when valid, otherwise falls back to placeholder)
      const photoSize = 74;
      const photoX = cardX + (cardW - photoSize) / 2;
      const photoY = cardY + 88;
      const photoRendered = this.tryRenderPhotoInBox(
        doc,
        ext.photoUrl || staff.photoUrl,
        photoX,
        photoY,
        photoSize,
        10,
        accent,
      );
      if (!photoRendered) {
        doc.roundedRect(photoX, photoY, photoSize, photoSize, 10).lineWidth(1.5).strokeColor(accent).fillAndStroke('#F8FAFC', accent);
        doc.fillColor('#94A3B8').font('Helvetica-Bold').fontSize(8).text('STAFF\nPHOTO', photoX, photoY + 27, {
          width: photoSize,
          align: 'center',
        });
      }

      // Name & Role Pill
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(12.5).text(staffNameText, cardX + 14, photoY + photoSize + 10, {
        width: cardW - 28,
        align: 'center',
      });
      const badgeY = doc.y + 4;
      doc.roundedRect(cardX + 26, badgeY, cardW - 52, 18, 9).fill('#EEF2FF');
      doc.fillColor(accent).font('Helvetica-Bold').fontSize(8).text(roleLabel, cardX + 30, badgeY + 5, {
        width: cardW - 60,
        align: 'center',
      });

      // Details Box
      let detY = badgeY + 26;
      doc.roundedRect(cardX + 16, detY, cardW - 32, 122, 8).fill('#F8FAFC').stroke('#E2E8F0');
      detY += 10;
      const details = [
        ['Employee Code:', empCodeText],
        ['Department:', staff.department || '-'],
        ['Joining Date:', staff.joiningDate || '-'],
        ['Phone:', staff.phone || '-'],
        ['Emergency Ph:', emergencyPhone],
        ['Blood Group:', bloodGroup],
      ];
      details.forEach(([lbl, val]) => {
        doc.fillColor('#64748B').font('Helvetica-Bold').fontSize(7.8).text(lbl, cardX + 24, detY, { width: 82 });
        doc.fillColor('#0F172A').font('Helvetica').fontSize(8).text(String(val), cardX + 106, detY, { width: cardW - 130 });
        detY += 17.5;
      });

      // Authorized Signature & Footer
      if (tpl.showSignatures) {
        doc.lineWidth(0.5).strokeColor('#94A3B8').moveTo(cardX + cardW - 96, cardY + cardH - 46).lineTo(cardX + cardW - 20, cardY + cardH - 46).stroke();
        doc.fillColor('#475569').font('Helvetica-Bold').fontSize(7).text('Principal Sign', cardX + cardW - 96, cardY + cardH - 42, {
          width: 76,
          align: 'center',
        });
      }
      doc.fillColor('#64748B').font('Helvetica').fontSize(7).text(tpl.footerNote, cardX + 14, cardY + cardH - 22, {
        width: cardW - 28,
        align: 'center',
      });

      doc.fillColor('#94A3B8').font('Helvetica').fontSize(8.5).text(
        `PVC / Standard Portrait Staff Identity Card (${school.name})`,
        40,
        cardY + cardH + 22,
        { width: doc.page.width - 80, align: 'center' },
      );
    });

    const safeFileName = `Staff_ID_Card_${empCodeText.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;
    return { buffer, fileName: safeFileName };
  }

  // ----------------------------------------------------
  // 6. STAFF SALARY PAYSLIP PDF
  // ----------------------------------------------------

  async generatePayslipPdf(
    tenantId: string,
    payslip: {
      payrollId: string;
      staffName: string;
      empId: string;
      designation?: string;
      department?: string;
      panMasked?: string;
      bankMasked?: string;
      uan?: string;
      month: string;
      monthLabel: string;
      status: string;
      payDate?: string;
      workingDays: number;
      presentDays: number;
      leaveDays: number;
      lopDays: number;
      grossPay: number;
      totalDeductions: number;
      netPay: number;
      earnings: Array<{ label: string; amount: number }>;
      deductions: Array<{ label: string; amount: number }>;
    },
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const safeTenantId = assertTenantId(tenantId);
    const school = await this.getSchoolMeta(safeTenantId);

    const tpl: DocumentTemplateRecord = {
      id: 'tpl_payslip_classic',
      tenantId: safeTenantId,
      docType: 'FEE_RECEIPT',
      name: 'Official Salary Payslip',
      layoutStyle: 'CLASSIC',
      accentColor: '#1E293B',
      headerTitle: 'Salary Payslip',
      headerSubtitle: 'Monthly Earnings & Deductions Statement',
      footerNote: 'Computer-generated salary statement. Valid without physical signature.',
      showWatermark: true,
      showSignatures: false,
      isDefault: true,
      isSystem: true,
      createdAt: new Date().toISOString(),
    };

    const buffer = await this.createPdfBuffer((doc) => {
      this.drawTemplateChrome(doc, tpl, school, 'Salary Payslip');

      let y = doc.y;
      const boxW = doc.page.width - 90;
      const rightColX = doc.page.width - 245;

      // Employee & Pay Summary Card
      doc.roundedRect(45, y, boxW, 84, 6).fill('#F8FAFC').stroke('#CBD5E1');
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10.5).text(payslip.staffName, 58, y + 10, {
        width: 280,
      });
      doc.fillColor('#475569').font('Helvetica').fontSize(8.8);
      doc.text(`Employee Code: ${payslip.empId}`, 58, y + 26, { width: 280 });
      doc.text(
        `Designation: ${payslip.designation || '-'}   |   Dept: ${payslip.department || '-'}`,
        58,
        y + 41,
        { width: 280 },
      );
      doc.text(
        `PAN: ${payslip.panMasked || 'Not configured'}   |   UAN: ${payslip.uan || 'Not configured'}`,
        58,
        y + 56,
        { width: 280 },
      );

      doc.fillColor(tpl.accentColor).font('Helvetica-Bold').fontSize(10).text(payslip.monthLabel, rightColX, y + 10, {
        width: 188,
        align: 'right',
      });
      const isPaid = String(payslip.status || '').toUpperCase() === 'PAID';
      doc.fillColor(isPaid ? '#059669' : '#D97706').font('Helvetica-Bold').fontSize(9).text(
        `Status: ${payslip.status || 'GENERATED'}`,
        rightColX,
        y + 27,
        { width: 188, align: 'right' },
      );
      doc.fillColor('#475569').font('Helvetica').fontSize(8.5).text(
        `Pay Date: ${payslip.payDate || 'Pending Disbursement'}`,
        rightColX,
        y + 42,
        { width: 188, align: 'right' },
      );
      doc.text(`Bank: ${payslip.bankMasked || 'Not configured'}`, rightColX, y + 57, {
        width: 188,
        align: 'right',
      });

      y += 96;

      // Attendance & LOP Summary Bar
      doc.roundedRect(45, y, boxW, 44, 6).fill('#FFFFFF').stroke('#E2E8F0');
      const attMetrics: Array<[string, string]> = [
        ['Working Days', String(payslip.workingDays ?? 0)],
        ['Paid Days', String(payslip.presentDays ?? 0)],
        ['Leave Days', String(payslip.leaveDays ?? 0)],
        ['LOP Days', String(payslip.lopDays ?? 0)],
      ];
      const metricColW = boxW / 4;
      attMetrics.forEach(([label, value], idx) => {
        const mx = 45 + idx * metricColW;
        if (idx > 0) {
          doc.lineWidth(0.5).strokeColor('#E2E8F0').moveTo(mx, y + 8).lineTo(mx, y + 36).stroke();
        }
        doc.fillColor('#64748B').font('Helvetica').fontSize(8).text(label, mx, y + 8, {
          width: metricColW,
          align: 'center',
        });
        doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10.5).text(value, mx, y + 21, {
          width: metricColW,
          align: 'center',
        });
      });

      y += 58;

      // Side-by-side Itemized Earnings & Deductions Table
      const colGap = 14;
      const colW = (boxW - colGap) / 2;
      const leftX = 45;
      const rightX = 45 + colW + colGap;

      const drawTableHeader = (topY: number) => {
        doc.fillColor(tpl.accentColor).rect(leftX, topY, colW, 22).fill();
        doc.fillColor(tpl.accentColor).rect(rightX, topY, colW, 22).fill();
        doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(9);
        doc.text('Earnings', leftX + 10, topY + 6, { width: colW - 92 });
        doc.text('Amount (INR)', leftX + colW - 82, topY + 6, { width: 72, align: 'right' });
        doc.text('Deductions', rightX + 10, topY + 6, { width: colW - 92 });
        doc.text('Amount (INR)', rightX + colW - 82, topY + 6, { width: 72, align: 'right' });
      };

      drawTableHeader(y);
      y += 22;

      const earningsRows =
        payslip.earnings.length > 0 ? payslip.earnings : [{ label: 'Basic Pay', amount: payslip.grossPay }];
      const deductionsRows =
        payslip.deductions.length > 0 ? payslip.deductions : [{ label: 'No Deductions', amount: 0 }];
      const rowCount = Math.max(earningsRows.length, deductionsRows.length);

      for (let i = 0; i < rowCount; i++) {
        if (y > doc.page.height - 170) {
          doc.addPage();
          y = 50;
          drawTableHeader(y);
          y += 22;
        }
        if (i % 2 === 1) {
          doc.fillColor('#F8FAFC').rect(leftX, y, colW, 20).fill();
          doc.fillColor('#F8FAFC').rect(rightX, y, colW, 20).fill();
        }
        const eRow = earningsRows[i];
        const dRow = deductionsRows[i];
        if (eRow) {
          doc.fillColor('#1E293B').font('Helvetica').fontSize(8.5).text(eRow.label, leftX + 10, y + 5, {
            width: colW - 92,
            ellipsis: true,
          });
          doc.font('Helvetica-Bold').text(Number(eRow.amount || 0).toLocaleString('en-IN'), leftX + colW - 82, y + 5, {
            width: 72,
            align: 'right',
          });
        }
        if (dRow) {
          doc.fillColor('#1E293B').font('Helvetica').fontSize(8.5).text(dRow.label, rightX + 10, y + 5, {
            width: colW - 92,
            ellipsis: true,
          });
          doc.font('Helvetica-Bold').text(Number(dRow.amount || 0).toLocaleString('en-IN'), rightX + colW - 82, y + 5, {
            width: 72,
            align: 'right',
          });
        }
        doc.lineWidth(0.5).strokeColor('#E2E8F0');
        doc.moveTo(leftX, y + 20).lineTo(leftX + colW, y + 20).stroke();
        doc.moveTo(rightX, y + 20).lineTo(rightX + colW, y + 20).stroke();
        y += 20;
      }

      // Gross & Total Deductions Totals Strip
      doc.fillColor('#F1F5F9').rect(leftX, y, colW, 24).fill();
      doc.fillColor('#F1F5F9').rect(rightX, y, colW, 24).fill();
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9);
      doc.text('Gross Earnings', leftX + 10, y + 7, { width: colW - 92 });
      doc.text(`INR ${Number(payslip.grossPay || 0).toLocaleString('en-IN')}`, leftX + colW - 92, y + 7, {
        width: 82,
        align: 'right',
      });
      doc.text('Total Deductions', rightX + 10, y + 7, { width: colW - 92 });
      doc.text(`INR ${Number(payslip.totalDeductions || 0).toLocaleString('en-IN')}`, rightX + colW - 92, y + 7, {
        width: 82,
        align: 'right',
      });

      y += 38;

      // Net Credited Pay Highlight Box
      doc.roundedRect(45, y, boxW, 52, 6).fill('#F8FAFC').stroke(tpl.accentColor);
      doc.fillColor('#475569').font('Helvetica-Bold').fontSize(8.5).text('NET CREDITED PAY', 60, y + 11);
      doc.fillColor('#64748B').font('Helvetica').fontSize(8.5).text(
        `Statement ID: ${payslip.payrollId}   •   Period: ${payslip.monthLabel}`,
        60,
        y + 27,
      );
      doc.fillColor('#059669').font('Helvetica-Bold').fontSize(15).text(
        `INR ${Number(payslip.netPay || 0).toLocaleString('en-IN')}`,
        doc.page.width - 255,
        y + 17,
        { width: 195, align: 'right' },
      );

      this.drawFooterAndSignatures(doc, tpl, 'Accounts', 'HR Desk', 'Authorized Signatory');
    });

    const cleanEmp = String(payslip.empId || 'STAFF').replace(/[^a-zA-Z0-9_-]/g, '_');
    const cleanMonth = String(payslip.month || 'SLIP').replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeFileName = `Payslip_${cleanEmp}_${cleanMonth}.pdf`;
    return { buffer, fileName: safeFileName };
  }

  // ----------------------------------------------------
  // EMAIL DOCUMENT (shared helper for all 4 doc types)
  // ----------------------------------------------------

  async assertStudentAccess(
    tenantId: string,
    actor: { userId?: string; roleKey?: string } | undefined,
    studentId: string,
  ) {
    return assertLinkedStudentAccess(this.prisma, assertTenantId(tenantId), actor, studentId);
  }

  async resolveGuardianEmail(student: any): Promise<string | null> {
    const guardians = Array.isArray(student.guardians) ? (student.guardians as any[]) : [];
    for (const g of guardians) {
      if (g.email) return g.email;
    }
    // Fallback: check student email
    if (student.email) return student.email;
    return null;
  }

  private async assertEmailChannelEnabled(tenantId: string) {
    try {
      const rows = await this.prisma.$queryRawUnsafe<any[]>(
        `SELECT data FROM saas_tenant_preferences WHERE tenant_id = $1`,
        tenantId,
      );
      const pref = rows?.[0]?.data;
      if (pref && pref.emailEnabled === false) {
        throw new DomainError(
          'VALIDATION_ERROR',
          'Email service is currently disabled in System Settings → Messaging Channels.',
        );
      }
    } catch (e) {
      if (e instanceof DomainError) throw e;
    }
  }

  async emailFeeReceiptPdf(
    tenantId: string,
    studentId: string,
    opts: { paymentId?: string; templateId?: string; toEmail?: string },
  ): Promise<{ sent: boolean; to: string; error?: string }> {
    await this.assertEmailChannelEnabled(tenantId);
    const student = await this.prisma.saasStudent.findFirst({ where: { id: studentId, tenantId } });
    if (!student) throw new DomainError('NOT_FOUND', 'Student not found');

    const recipientEmail = (opts.toEmail || await this.resolveGuardianEmail(student) || '').trim();
    if (!recipientEmail || !recipientEmail.includes('@')) {
      throw new DomainError('VALIDATION_ERROR', 'No email address found for student or guardian. Enter an email address to send.');
    }

    const { buffer, fileName } = await this.generateFeeReceiptPdf(tenantId, studentId, opts);
    const school = await this.getSchoolMeta(tenantId);

    if (!this.mailService) {
      throw new DomainError('INTERNAL_ERROR', 'MailService unavailable');
    }
    return this.mailService.sendDocumentEmail({
      tenantId,
      to: recipientEmail,
      subject: `Fee Receipt — ${student.fullName} (${student.admissionNo})`,
      schoolName: school.name,
      studentName: student.fullName,
      bodyText: `Dear Parent/Guardian,\n\nPlease find attached the official Fee Receipt for ${student.fullName} (${student.className} — ${student.sectionName}).\n\nThis is an auto-generated document from ${school.name}.`,
      attachmentBuffer: buffer,
      attachmentFileName: fileName,
    });
  }

  async emailTcPdf(
    tenantId: string,
    studentId: string,
    opts: { certType?: 'TC' | 'BONAFIDE'; reason?: string; tcNumber?: string; templateId?: string; toEmail?: string },
  ): Promise<{ sent: boolean; to: string; error?: string }> {
    await this.assertEmailChannelEnabled(tenantId);
    const student = await this.prisma.saasStudent.findFirst({ where: { id: studentId, tenantId } });
    if (!student) throw new DomainError('NOT_FOUND', 'Student not found');

    const recipientEmail = (opts.toEmail || await this.resolveGuardianEmail(student) || '').trim();
    if (!recipientEmail || !recipientEmail.includes('@')) {
      throw new DomainError('VALIDATION_ERROR', 'No email address found for student or guardian. Enter an email address to send.');
    }

    const certType = opts.certType === 'BONAFIDE' ? 'BONAFIDE' : 'TC';
    const { buffer, fileName } = await this.generateTcPdf(tenantId, studentId, opts);
    const school = await this.getSchoolMeta(tenantId);

    const docLabel = certType === 'TC' ? 'Transfer Certificate' : 'Bonafide Certificate';
    if (!this.mailService) {
      throw new DomainError('INTERNAL_ERROR', 'MailService unavailable');
    }
    return this.mailService.sendDocumentEmail({
      tenantId,
      to: recipientEmail,
      subject: `${docLabel} — ${student.fullName} (${student.admissionNo})`,
      schoolName: school.name,
      studentName: student.fullName,
      bodyText: `Dear Parent/Guardian,\n\nPlease find attached the official ${docLabel} for ${student.fullName} (${student.className} — ${student.sectionName}).\n\nThis is an auto-generated document from ${school.name}.`,
      attachmentBuffer: buffer,
      attachmentFileName: fileName,
    });
  }

  async emailReportCardPdf(
    tenantId: string,
    studentId: string,
    opts: { examId?: string; templateId?: string; toEmail?: string; adHocGrades?: Array<{ subject: string; maxMarks: number; obtained: number; grade: string }> },
  ): Promise<{ sent: boolean; to: string; error?: string }> {
    await this.assertEmailChannelEnabled(tenantId);
    const student = await this.prisma.saasStudent.findFirst({ where: { id: studentId, tenantId } });
    if (!student) throw new DomainError('NOT_FOUND', 'Student not found');

    const recipientEmail = (opts.toEmail || await this.resolveGuardianEmail(student) || '').trim();
    if (!recipientEmail || !recipientEmail.includes('@')) {
      throw new DomainError('VALIDATION_ERROR', 'No email address found for student or guardian. Enter an email address to send.');
    }

    const { buffer, fileName } = await this.generateReportCardPdf(tenantId, studentId, opts);
    const school = await this.getSchoolMeta(tenantId);

    if (!this.mailService) {
      throw new DomainError('INTERNAL_ERROR', 'MailService unavailable');
    }
    return this.mailService.sendDocumentEmail({
      tenantId,
      to: recipientEmail,
      subject: `Report Card — ${student.fullName} (${student.admissionNo})`,
      schoolName: school.name,
      studentName: student.fullName,
      bodyText: `Dear Parent/Guardian,\n\nPlease find attached the official Report Card for ${student.fullName} (${student.className} — ${student.sectionName}).\n\nThis is an auto-generated document from ${school.name}.`,
      attachmentBuffer: buffer,
      attachmentFileName: fileName,
    });
  }

  async emailIdCardPdf(
    tenantId: string,
    studentId: string,
    opts: { templateId?: string; toEmail?: string },
  ): Promise<{ sent: boolean; to: string; error?: string }> {
    await this.assertEmailChannelEnabled(tenantId);
    const student = await this.prisma.saasStudent.findFirst({ where: { id: studentId, tenantId } });
    if (!student) throw new DomainError('NOT_FOUND', 'Student not found');

    const recipientEmail = (opts.toEmail || await this.resolveGuardianEmail(student) || '').trim();
    if (!recipientEmail || !recipientEmail.includes('@')) {
      throw new DomainError('VALIDATION_ERROR', 'No email address found for student or guardian. Enter an email address to send.');
    }

    const { buffer, fileName } = await this.generateIdCardPdf(tenantId, studentId, opts);
    const school = await this.getSchoolMeta(tenantId);

    if (!this.mailService) {
      throw new DomainError('INTERNAL_ERROR', 'MailService unavailable');
    }
    return this.mailService.sendDocumentEmail({
      tenantId,
      to: recipientEmail,
      subject: `Student ID Card — ${student.fullName} (${student.admissionNo})`,
      schoolName: school.name,
      studentName: student.fullName,
      bodyText: `Dear Parent/Guardian,\n\nPlease find attached the Student ID Card for ${student.fullName} (${student.className} — ${student.sectionName}).\n\nThis is an auto-generated document from ${school.name}.`,
      attachmentBuffer: buffer,
      attachmentFileName: fileName,
    });
  }

  async emailStaffIdCardPdf(
    tenantId: string,
    staffId: string,
    opts: { templateId?: string; toEmail?: string },
  ): Promise<{ sent: boolean; to: string; error?: string }> {
    await this.assertEmailChannelEnabled(tenantId);
    const staff = await this.prisma.saasStaff.findFirst({ where: { id: staffId, tenantId } });
    if (!staff) throw new DomainError('NOT_FOUND', 'Staff member not found');

    const recipientEmail = (opts.toEmail || staff.email || '').trim();
    if (!recipientEmail || !recipientEmail.includes('@')) {
      throw new DomainError('VALIDATION_ERROR', 'No email address found for staff member. Enter an email address to send.');
    }

    const { buffer, fileName } = await this.generateStaffIdCardPdf(tenantId, staffId, opts);
    const school = await this.getSchoolMeta(tenantId);

    if (!this.mailService) {
      throw new DomainError('INTERNAL_ERROR', 'MailService unavailable');
    }
    return this.mailService.sendDocumentEmail({
      tenantId,
      to: recipientEmail,
      subject: `Staff ID Card — ${staff.fullName} (${staff.employeeCode || staff.id})`,
      schoolName: school.name,
      studentName: staff.fullName,
      bodyText: `Dear ${staff.fullName},\n\nPlease find attached your official Staff Identity Card (${staff.designation} — ${staff.department}).\n\nThis is an auto-generated document from ${school.name}.`,
      attachmentBuffer: buffer,
      attachmentFileName: fileName,
    });
  }
}
