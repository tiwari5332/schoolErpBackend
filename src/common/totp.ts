import * as OTPAuth from 'otpauth';

const DEFAULTS = { algorithm: 'SHA1', digits: 6, period: 30 } as const;

export function generateSecret(): string {
  return new OTPAuth.Secret({ size: 20 }).base32;
}

export function generateURI(opts: {
  issuer: string;
  label: string;
  secret: string;
  [key: string]: unknown; // ignores extra v13 options like `strategy`
}): string {
  return new OTPAuth.TOTP({
    ...DEFAULTS,
    issuer: opts.issuer,
    label: opts.label,
    secret: OTPAuth.Secret.fromBase32(opts.secret),
  }).toString();
}

export function generateSync(opts: {
  secret: string;
  [key: string]: unknown;
}): string {
  return new OTPAuth.TOTP({
    ...DEFAULTS,
    secret: OTPAuth.Secret.fromBase32(opts.secret),
  }).generate();
}

export function verifySync(opts: {
  token: string;
  secret: string;
  window?: number;
  [key: string]: unknown;
}): { valid: boolean; timeStep?: number } {
  const delta = new OTPAuth.TOTP({
    ...DEFAULTS,
    secret: OTPAuth.Secret.fromBase32(opts.secret),
  }).validate({ token: opts.token, window: opts.window ?? 1 });

  if (delta === null) {
    return { valid: false };
  }
  const timeStep = Math.floor(Date.now() / (DEFAULTS.period * 1000)) + delta;
  return { valid: true, timeStep };
}