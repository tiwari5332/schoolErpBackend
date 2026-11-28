import { describe, it, expect } from 'vitest';
import { IdGenerator } from '../src/common/id.generator';

describe('Human-Readable School-Coded Auto-Incrementing IdGenerator', () => {
  it('derives clean 3-4 character school short codes from school names/slugs', () => {
    expect(IdGenerator.schoolCodeFromSlug('Bhabha Institute of Technology')).toBe('BIT');
    expect(IdGenerator.schoolCodeFromSlug('Delhi Public School')).toBe('DPS');
    expect(IdGenerator.schoolCodeFromSlug('Sunrise Academy')).toBe('SUA');
    expect(IdGenerator.schoolCodeFromSlug('Greenwood')).toBe('GREE');
  });

  it('generates sequential school-coded STD, STF, CLS, and DEP IDs per tenant', async () => {
    const seqStore = new Map<string, number>();
    const mockPrisma: any = {
      tenant: {
        findFirst: async () => ({
          id: 'SCH-BIT-0001',
          name: 'Bhabha Institute of Technology',
          slug: 'bhabha-institute-of-technology',
        }),
      },
      $executeRawUnsafe: async () => 1,
      $queryRawUnsafe: async (_sql: string, key: string) => {
        const next = (seqStore.get(key) || 0) + 1;
        seqStore.set(key, next);
        return [{ last_val: next }];
      },
    };

    const idGen = new IdGenerator(mockPrisma);

    const std1 = await idGen.nextId('STU', 'ten_test_bit');
    const std2 = await idGen.nextId('STD', 'ten_test_bit');
    const stf1 = await idGen.nextId('STF', 'ten_test_bit');
    const cls1 = await idGen.nextId('CLS', 'ten_test_bit');
    const dep1 = await idGen.nextId('DEP', 'ten_test_bit');

    expect(std1).toBe('BIT-STD-0001');
    expect(std2).toBe('BIT-STD-0002');
    expect(stf1).toBe('BIT-STF-0001');
    expect(cls1).toBe('BIT-CLS-0001');
    expect(dep1).toBe('BIT-DEP-0001');
  });
});

