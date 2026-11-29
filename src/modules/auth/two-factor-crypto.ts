import crypto from 'crypto';
import { env } from '../../config/env.config';

const ADMIN_MANDATORY_2FA_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'SCHOOL_ADMIN']);
const RECOVERY_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

function deriveKey(purpose: string): Buffer {
  const rawKey = (env as any).TWO_FACTOR_ENCRYPTION_KEY || env.JWT_SECRET;
  return crypto
    .createHash('sha256')
    .update(`${purpose}:${rawKey}`)
    .digest();
}

export function isAdminMandatory2FA(roleKey?: string | null): boolean {
  return ADMIN_MANDATORY_2FA_ROLES.has(String(roleKey || '').toUpperCase());
}

export function isRecoveryApproverForTarget(
  actorUserId: string,
  actorRoleKey: string | undefined,
  actorTenantId: string | undefined,
  targetUserId: string,
  targetRoleKey: string | undefined,
  targetTenantId: string | null | undefined,
): boolean {
  if (!actorUserId || actorUserId === targetUserId) return false;
  const actorRole = String(actorRoleKey || '').toUpperCase();
  if (actorRole === 'PLATFORM_OWNER') return true;
  if (isAdminMandatory2FA(targetRoleKey)) {
    // Only PLATFORM_OWNER can approve/reset a School Admin's mandatory 2FA
    return false;
  }
  // School Admins can approve Staff 2FA recovery strictly within their own tenant
  return isAdminMandatory2FA(actorRole) && Boolean(actorTenantId) && actorTenantId === targetTenantId;
}

export function encryptTotpSecret(plainSecret: string): string {
  const key = deriveKey('edutrio-2fa-totp-aes256gcm-v1');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainSecret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptTotpSecret(payload: string): string {
  const parts = String(payload || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Invalid encrypted TOTP secret format');
  }
  const [, ivB64, tagB64, dataB64] = parts;
  const key = deriveKey('edutrio-2fa-totp-aes256gcm-v1');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function generateRecoveryCodes(count = 8): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    let raw = '';
    const bytes = crypto.randomBytes(10);
    for (let j = 0; j < 10; j++) {
      raw += RECOVERY_CODE_ALPHABET[bytes[j] % RECOVERY_CODE_ALPHABET.length];
    }
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 10)}`);
  }
  return codes;
}

export function normalizeRecoveryCode(code: string): string {
  return String(code || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export function hashRecoveryCode(code: string): string {
  const key = deriveKey('edutrio-2fa-recovery-hmac-v1');
  return crypto
    .createHmac('sha256', key)
    .update(normalizeRecoveryCode(code))
    .digest('hex');
}

export function hashChallengeToken(token: string): string {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}
