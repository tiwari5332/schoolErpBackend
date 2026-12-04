import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { TenantContext } from '../../infra/db/tenant-context';

export interface CurrentUserPayload {
  id?: string;
  userId: string;
  tenantId: string;
  schoolId?: string;
  roleId?: string;
  roleKey?: string;
  roleName?: string;
  linkedStaffId?: string | null;
  permissions?: string[];
  isPlatformOwner?: boolean;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): CurrentUserPayload => {
    const request = ctx.switchToHttp().getRequest();
    if (request.user) {
      return {
        id: request.user.sub || request.user.id || request.user.userId,
        userId: request.user.sub || request.user.id || request.user.userId,
        tenantId: request.user.tenantId,
        schoolId: request.user.schoolId || request.user.tenantId,
        roleId: request.user.roleId,
        roleKey: request.user.roleKey,
        roleName: request.user.roleName,
        linkedStaffId: request.user.linkedStaffId || null,
        permissions: request.user.permissions,
        isPlatformOwner: request.user.isPlatformOwner,
      };
    }
    return {
      userId: TenantContext.getUserId() || '',
      tenantId: TenantContext.get()?.tenantId || '',
      schoolId: TenantContext.get()?.tenantId || '',
      roleKey: TenantContext.getRoleKey(),
      permissions: TenantContext.getPermissions(),
      isPlatformOwner: TenantContext.isPlatformOwner(),
    };
  },
);

export const TenantId = createParamDecorator(
  (_data: unknown, _ctx: ExecutionContext) => {
    return TenantContext.getTenantId();
  },
);

export const SessionId = createParamDecorator(
  (_data: unknown, _ctx: ExecutionContext) => {
    return TenantContext.getSessionId();
  },
);

