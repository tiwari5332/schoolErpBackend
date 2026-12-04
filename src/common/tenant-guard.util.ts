import { DomainError } from './domain.error';

/**
 * Ensures every tenant-scoped database query or mutation uses a non-empty tenantId.
 * Prevents silent cross-tenant data exposure when Prisma ignores empty/undefined filters.
 */
export function assertTenantId(tenantId?: string | null): string {
  const id = typeof tenantId === 'string' ? tenantId.trim() : '';
  if (!id) {
    throw new DomainError('FORBIDDEN', 'Tenant isolation scope is required');
  }
  return id;
}

/**
 * Sanitizes filenames used in Content-Disposition headers to avoid CRLF/quote header injection.
 */
export function sanitizeDownloadFileName(fileName: string, fallback = 'document.pdf'): string {
  const cleaned = String(fileName || fallback)
    .replace(/["\r\n\\/]/g, '_')
    .trim();
  return cleaned || fallback;
}

/**
 * Enforces student ownership checks whenever the authenticated caller has a PARENT or STUDENT role.
 */
export async function assertLinkedStudentAccess(
  prisma: any,
  tenantId: string,
  actor: { userId?: string; roleKey?: string } | undefined,
  studentId: string,
): Promise<void> {
  const safeTenantId = assertTenantId(tenantId);
  if (!actor) return;

  const roleKey = String(actor.roleKey || '').toUpperCase();
  if (roleKey !== 'PARENT' && roleKey !== 'STUDENT') {
    return;
  }

  if (!actor.userId || !prisma?.user) {
    throw new DomainError('FORBIDDEN', 'You are not authorized to access this student record');
  }

  const user =
    typeof prisma.user.findFirst === 'function'
      ? await prisma.user.findFirst({ where: { id: actor.userId, tenantId: safeTenantId } }).catch(() => null)
      : typeof prisma.user.findUnique === 'function'
        ? await prisma.user.findUnique({ where: { id: actor.userId } }).catch(() => null)
        : null;

  if (!user || (user.tenantId && user.tenantId !== safeTenantId)) {
    throw new DomainError('FORBIDDEN', 'You are not authorized to access this student record');
  }

  const linked = Array.isArray(user.linkedStudentIds)
    ? user.linkedStudentIds.map((x: unknown) => String(x))
    : [];
  if (linked.includes(studentId)) {
    return;
  }

  if (linked.length === 0 && typeof prisma.saasStudent?.findFirst === 'function') {
    const student = await prisma.saasStudent
      .findFirst({ where: { id: studentId, tenantId: safeTenantId } })
      .catch(() => null);
    if (!student) {
      throw new DomainError('NOT_FOUND', 'Student not found');
    }

    const uEmail = String(user.email || '').trim().toLowerCase();
    const uPhone = String(user.phone || '').replace(/\D/g, '').slice(-10);

    if (roleKey === 'STUDENT') {
      const sEmail = String((student as any).email || '').trim().toLowerCase();
      const sPhone = String((student as any).phone || '').replace(/\D/g, '').slice(-10);
      if ((uEmail && sEmail && sEmail === uEmail) || (uPhone && sPhone && sPhone === uPhone)) {
        return;
      }
    }

    const guardians = Array.isArray((student as any).guardians) ? ((student as any).guardians as any[]) : [];
    const guardianMatch = guardians.some((g) => {
      const ge = String(g?.email || '').trim().toLowerCase();
      const gp = String(g?.phone || '').replace(/\D/g, '').slice(-10);
      return (uEmail && ge && ge === uEmail) || (uPhone && gp && gp === uPhone);
    });
    if (guardianMatch) {
      return;
    }
  }

  throw new DomainError('FORBIDDEN', 'You are not authorized to access this student record');
}
