import { Injectable, Optional } from '@nestjs/common';
import crypto from 'crypto';
import { PrismaService } from '../infra/db/prisma.service';

export type IdPrefix =
  | 'SCH'
  | 'USR'
  | 'TEN'
  | 'PLN'
  | 'SUB'
  | 'SES'
  | 'CLS'
  | 'SEC'
  | 'SBJ'
  | 'DEP'
  | 'GRD'
  | 'STD'
  | 'STU'
  | 'STF'
  | 'EMP'
  | 'LEV'
  | 'SLE'
  | 'EVT'
  | 'EXM'
  | 'PPR'
  | 'MRK'
  | 'PAP'
  | 'FCAT'
  | 'FSTR'
  | 'FLINE'
  | 'FLN'
  | 'FST'
  | 'PAY'
  | 'FCON'
  | 'NTC'
  | 'THR'
  | 'MSG'
  | 'ROL'
  | 'NTF'
  | 'APR'
  | 'IMP'
  | 'JOB'
  | 'AUD'
  | 'TTB'
  | 'PER'
  | 'GRS'
  | 'FIL'
  | 'ORD'
  | 'INV'
  | 'SBS'
  | 'SSM'
  | 'RM'
  | 'HS'
  | 'DOC'
  | 'INC'
  | 'ENQ'
  | 'ATT'
  | 'RT'
  | 'RTF'
  | 'PWR'
  | 'DTPL';

const counters = new Map<string, number>();
const schoolCodeCache = new Map<string, string>();
const sequenceTablePrisms = new WeakMap<object, Promise<void>>();

function normalizeEntityCode(prefix?: string): string {
  const clean = (prefix || 'REC').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'REC';
  if (clean === 'STU') return 'STD';
  if (clean === 'FLINE') return 'FLN';
  if (clean === 'THD') return 'THR';
  return clean;
}

function sanitizeHint(hint?: string, maxLen = 8): string {
  if (!hint) return '';
  return String(hint)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, maxLen);
}

@Injectable()
export class IdGenerator {
  constructor(@Optional() private readonly prisma?: PrismaService) {}

  private async ensureSequenceTable() {
    if (!this.prisma || typeof this.prisma.$executeRawUnsafe !== 'function') return;
    const cached = sequenceTablePrisms.get(this.prisma);
    if (cached) return cached;

    const promise = (async () => {
      try {
        await this.prisma!.$executeRawUnsafe(`
          CREATE TABLE IF NOT EXISTS saas_id_sequences (
            seq_key VARCHAR(96) PRIMARY KEY,
            last_val INTEGER NOT NULL DEFAULT 0
          );
        `);
      } catch {
        sequenceTablePrisms.delete(this.prisma!);
      }
    })();

    sequenceTablePrisms.set(this.prisma, promise);
    return promise;
  }

  /**
   * Derives a concise 3-4 uppercase character school short code from a school name or slug.
   * Examples: "Bhabha Institute of Technology" -> "BIT", "Sunrise Public School" -> "SPS", "Greenwood" -> "GRE"
   */
  static schoolCodeFromSlug(slugOrName?: string): string {
    const raw = String(slugOrName || 'SCH').trim();
    const stopWords = new Set(['OF', 'AND', 'THE', 'FOR', 'IN', 'AT', 'ON', 'TO']);
    const tokens = raw
      .split(/[^a-zA-Z0-9]+/)
      .map((t) => t.toUpperCase())
      .filter(Boolean);
    const meaningful = tokens.filter((t) => !stopWords.has(t));
    const useTokens = meaningful.length > 0 ? meaningful : tokens;

    if (useTokens.length >= 3) {
      return useTokens.map((t) => t[0]).join('').slice(0, 4);
    }
    if (useTokens.length === 2) {
      const code = useTokens[0].slice(0, 2) + useTokens[1][0];
      return code.slice(0, 4).padEnd(3, 'X');
    }
    const single = (useTokens[0] || 'SCH').replace(/[^A-Z0-9]/g, '');
    return (single.slice(0, 4) || 'SCH').padEnd(3, 'X');
  }

  /**
   * Resolves and caches the school short code for a tenantId.
   */
  async resolveSchoolCode(tenantId?: string, override?: string): Promise<string> {
    if (override) {
      const clean = IdGenerator.schoolCodeFromSlug(override);
      if (tenantId) schoolCodeCache.set(tenantId, clean);
      return clean;
    }
    if (!tenantId) return 'ERP';
    const cached = schoolCodeCache.get(tenantId);
    if (cached) return cached;

    try {
      const tenant = await this.prisma?.tenant?.findFirst({
        where: { id: tenantId },
        select: { slug: true, name: true },
      });
      if (tenant) {
        const code = IdGenerator.schoolCodeFromSlug(tenant.name || tenant.slug || tenantId);
        schoolCodeCache.set(tenantId, code);
        return code;
      }
    } catch {
      // Ignore in mocked test environments
    }

    return IdGenerator.schoolCodeFromSlug(tenantId);
  }

  /**
   * Generates a human-readable, auto-incrementing ID in `<SCHOOL_CODE>-<ENTITY>-<NNNN>` format.
   * Example: `BIT-STD-0001`, `BIT-STF-0001`, `BIT-CLS-0001`, `BIT-DEP-0001`.
   */
  async nextId(
    prefix: IdPrefix | string,
    tenantId?: string,
    schoolCodeOverride?: string,
  ): Promise<string> {
    const entity = normalizeEntityCode(prefix);
    const schoolCode = tenantId || schoolCodeOverride
      ? await this.resolveSchoolCode(tenantId, schoolCodeOverride)
      : '';

    const seqKey = schoolCode
      ? `${schoolCode}:${entity}`
      : tenantId
      ? `${tenantId}:${entity}`
      : `GLOBAL:${entity}`;

    let seq = 0;
    if (this.prisma?.$queryRawUnsafe) {
      try {
        await this.ensureSequenceTable();
        const rows: any[] = await this.prisma.$queryRawUnsafe(
          `INSERT INTO saas_id_sequences (seq_key, last_val)
           VALUES ($1, 1)
           ON CONFLICT (seq_key) DO UPDATE SET last_val = saas_id_sequences.last_val + 1
           RETURNING last_val`,
          seqKey,
        );
        if (Array.isArray(rows) && rows[0]?.last_val) {
          seq = Number(rows[0].last_val);
        }
      } catch {
        seq = 0;
      }
    }

    if (seq <= 0) {
      seq = (counters.get(seqKey) || 0) + 1;
      counters.set(seqKey, seq);
    }

    const seqStr = String(seq).padStart(4, '0');
    if (entity === 'SCH') {
      return `SCH-${schoolCode || 'ERP'}-${seqStr}`.slice(0, 60);
    }
    if (schoolCode) {
      return `${schoolCode}-${entity}-${seqStr}`.slice(0, 60);
    }
    return `${entity}-${seqStr}`.slice(0, 60);
  }

  /**
   * Synchronous readable ID fallback for contexts without DB/tenant resolution.
   */
  generate(prefix?: IdPrefix | string, readableHint?: string): string {
    return IdGenerator.create(prefix, readableHint);
  }

  static create(prefix?: IdPrefix | string, readableHint?: string): string {
    const entity = normalizeEntityCode(prefix);
    const hint = sanitizeHint(readableHint, 8);
    const suffix = crypto.randomBytes(6).toString('hex').toUpperCase();

    if (hint) {
      return `${hint}-${entity}-${suffix}`.slice(0, 60);
    }
    return `${entity}-${suffix}`.slice(0, 60);
  }
}
