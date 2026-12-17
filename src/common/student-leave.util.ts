import { assertTenantId } from './tenant-guard.util';

/**
 * Synchronizes any matching pending STUDENT_LEAVE SaasApproval row when a student leave
 * is approved, rejected, or cancelled. Safe in mocked unit tests lacking saasApproval.
 */
export async function syncStudentLeaveApproval(
  prisma: any,
  tenantId: string,
  leave: { id: string; fromDate?: string; toDate?: string; appliedBy?: string | null },
  nextStatus: 'APPROVED' | 'REJECTED' | 'CANCELLED',
  actorUserId: string,
  note?: string | null,
): Promise<void> {
  const safeTenantId = assertTenantId(tenantId);
  if (!prisma?.saasApproval || typeof prisma.saasApproval.findMany !== 'function') {
    return;
  }

  const pendingApprovals = await prisma.saasApproval
    .findMany({
      where: { tenantId: safeTenantId, type: 'STUDENT_LEAVE', status: 'PENDING' },
    })
    .catch(() => []);

  const matched = (pendingApprovals || []).filter((a: any) => {
    if (!a) return false;
    if (a.tenantId && a.tenantId !== safeTenantId) return false;
    if (a.type && a.type !== 'STUDENT_LEAVE') return false;
    if (a.status && a.status !== 'PENDING') return false;
    if (a.referenceId) {
      return String(a.referenceId) === String(leave.id);
    }
    const prefix = leave.fromDate && leave.toDate ? `${leave.fromDate} to ${leave.toDate}:` : '';
    const descMatch = prefix && typeof a.description === 'string' && a.description.startsWith(prefix);
    const requesterMatch = !leave.appliedBy || a.requesterId === leave.appliedBy;
    return Boolean(descMatch && requesterMatch);
  });

  if (matched.length === 0) return;

  const now = new Date();
  const data = {
    status: nextStatus,
    decidedBy: actorUserId,
    decidedAt: now,
    decisionNote: note || null,
  };

  if (typeof prisma.saasApproval.updateMany === 'function') {
    const ids = matched.map((m: any) => m.id).filter(Boolean);
    if (ids.length > 0) {
      await prisma.saasApproval
        .updateMany({
          where: { id: { in: ids }, tenantId: safeTenantId },
          data,
        })
        .catch(() => {});
      return;
    }
  }

  if (typeof prisma.saasApproval.update === 'function') {
    await Promise.all(
      matched
        .filter((m: any) => m?.id)
        .map((m: any) =>
          prisma.saasApproval
            .update({
              where: { id: m.id },
              data,
            })
            .catch(() => {}),
        ),
    );
  }
}
