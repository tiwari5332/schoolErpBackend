import { SetMetadata } from '@nestjs/common';
import { PermissionKey, RoleKey } from '../../contract/generated/enums';

export const PERMISSIONS_KEY = 'permissions';
export const RequirePermission = (...permissions: (PermissionKey | string)[]) =>
  SetMetadata(PERMISSIONS_KEY, permissions.length === 1 ? permissions[0] : permissions);

export const ROLES_KEY = 'roles';
export const RequireRole = (...roles: (RoleKey | string)[]) =>
  SetMetadata(ROLES_KEY, roles);

