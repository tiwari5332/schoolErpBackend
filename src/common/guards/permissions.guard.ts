import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DomainError } from '../domain.error';
import { PERMISSIONS_KEY, ROLES_KEY } from '../decorators/permissions.decorator';
import { CONTRACT_ENDPOINT_KEY } from '../../contract/endpoint.decorator';
import { CONTRACT_ROUTES, EndpointId } from '../../contract/generated/routes';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  private matchesPermission(user: any, perm: string): boolean {
    if (perm === 'PLATFORM_OWNER') {
      return Boolean(user.isPlatformOwner) || user.roleKey === 'PLATFORM_OWNER';
    }
    if (perm === 'PARENT') {
      return user.roleKey === 'PARENT' || user.roleKey === 'SUPER_ADMIN';
    }
    if (
      !perm.includes('.') &&
      ['PARENT', 'PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN'].includes(perm)
    ) {
      return user.roleKey === perm || user.roleKey === 'SUPER_ADMIN';
    }
    if (user.roleKey === 'SUPER_ADMIN') {
      return true;
    }
    const userPermissions: string[] = Array.isArray(user.permissions) ? user.permissions : [];
    return userPermissions.includes(perm);
  }

  canActivate(context: ExecutionContext): boolean {
    const endpointId = this.reflector.get<EndpointId>(
      CONTRACT_ENDPOINT_KEY,
      context.getHandler(),
    );

    // 1. Check roles required
    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    // 2. Check permission required (supports single string or OR array of permissions)
    const rawRequiredPermission = this.reflector.getAllAndOverride<string | string[]>(PERMISSIONS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    let requiredPermissions: string[] = Array.isArray(rawRequiredPermission)
      ? rawRequiredPermission.filter(Boolean)
      : rawRequiredPermission
        ? [rawRequiredPermission]
        : [];

    // Check if contract specifies a permission or role guard
    if (requiredPermissions.length === 0 && endpointId) {
      const contractPerm = CONTRACT_ROUTES[endpointId]?.permission;
      if (contractPerm) {
        requiredPermissions = [contractPerm];
      }
    }

    if (!requiredRoles && requiredPermissions.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user) {
      throw new DomainError('UNAUTHENTICATED', 'Authentication required');
    }

    // Platform owner has full access
    if (user.isPlatformOwner || user.roleKey === 'PLATFORM_OWNER') {
      return true;
    }

    // Role check
    if (requiredRoles && requiredRoles.length > 0) {
      if (!requiredRoles.includes(user.roleKey)) {
        throw new DomainError('FORBIDDEN', `Role '${user.roleKey}' is not permitted.`);
      }
    }

    // Permission check (OR semantics when multiple permissions are specified)
    if (requiredPermissions.length > 0) {
      if (requiredPermissions.length === 1) {
        const requiredPermission = requiredPermissions[0];
        if (requiredPermission === 'PLATFORM_OWNER' && user.roleKey !== 'PLATFORM_OWNER') {
          throw new DomainError('FORBIDDEN', 'Platform owner access required.');
        }
        if (requiredPermission === 'PARENT' && user.roleKey !== 'PARENT' && user.roleKey !== 'SUPER_ADMIN') {
          throw new DomainError('FORBIDDEN', 'Parent access required.');
        }

        if (
          !requiredPermission.includes('.') &&
          ['PARENT', 'PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN'].includes(requiredPermission)
        ) {
          if (user.roleKey !== requiredPermission && user.roleKey !== 'SUPER_ADMIN') {
            throw new DomainError('FORBIDDEN', `Access forbidden. Requires role: ${requiredPermission}`);
          }
          return true;
        }

        if (user.roleKey === 'SUPER_ADMIN') {
          return true;
        }

        const userPermissions = user.permissions || [];
        if (!userPermissions.includes(requiredPermission)) {
          throw new DomainError(
            'FORBIDDEN',
            `Missing required permission: '${requiredPermission}'`,
          );
        }
      } else {
        const granted = requiredPermissions.some((perm) => this.matchesPermission(user, perm));
        if (!granted) {
          throw new DomainError(
            'FORBIDDEN',
            `Missing required permission: one of [${requiredPermissions.join(', ')}]`,
          );
        }
      }
    }

    return true;
  }
}

