import { z } from 'zod';

export const LoginSchema = z.object({
  identifier: z.string().min(1, 'Identifier (email, phone, or employeeCode) is required'),
  password: z.string().min(1, 'Password is required'),
  tenantId: z.string().nullable().optional(),
  tenant_id: z.string().nullable().optional(),
  schoolId: z.string().nullable().optional(),
  id: z.string().nullable().optional(),
  tenantSlug: z.string().nullable().optional(),
  portal: z.string().nullable().optional(),
  loginType: z.string().nullable().optional(),
  role: z.string().nullable().optional(),
  tenantFromHeader: z.boolean().optional(),
  rememberMe: z.boolean().optional(),
});

export type LoginDto = z.infer<typeof LoginSchema>;

export const RefreshTokenSchema = z.object({
  refreshToken: z.string().min(1, 'Refresh token is required'),
});

export type RefreshTokenDto = z.infer<typeof RefreshTokenSchema>;

export const LogoutSchema = z.object({
  refreshToken: z.string().optional(),
});

export type LogoutDto = z.infer<typeof LogoutSchema>;

export const ForgotPasswordSchema = z
  .object({
    identifier: z.string().optional(),
    email: z.string().optional(),
    mobileNo: z.string().optional(),
    phone: z.string().optional(),
  })
  .refine((data) => Boolean(data.identifier || data.email || data.mobileNo || data.phone), {
    message: 'Email or mobile number is required',
  });

export type ForgotPasswordDto = {
  identifier?: string;
  email?: string;
  mobileNo?: string;
  phone?: string;
};

export const ResetPasswordSchema = z
  .object({
    token: z.string().optional(),
    otp: z.string().optional(),
    otpCode: z.string().optional(),
    newPassword: z.string().min(6, 'Password must be at least 6 characters'),
  })
  .refine((data) => Boolean(data.token || data.otp || data.otpCode), {
    message: 'Reset token or OTP is required',
  });

export type ResetPasswordDto = {
  token?: string;
  otp?: string;
  otpCode?: string;
  newPassword: string;
};

export const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z.string().min(6, 'New password must be at least 6 characters'),
});

export type ChangePasswordDto = z.infer<typeof ChangePasswordSchema>;

export const UpdateProfileSchema = z.object({
  name: z.string().optional(),
  phone: z.string().optional(),
  avatarUrl: z.string().nullable().optional(),
});

export type UpdateProfileDto = z.infer<typeof UpdateProfileSchema>;

export const AcceptInviteSchema = z.object({
  token: z.string().min(1, 'Invite token is required'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
});

export type AcceptInviteDto = z.infer<typeof AcceptInviteSchema>;

export const TwoFactorVerifyOtpSchema = z.object({
  otp: z.string().min(6, '6-digit OTP is required').max(10),
});

export type TwoFactorVerifyOtpDto = z.infer<typeof TwoFactorVerifyOtpSchema>;

export const TwoFactorChallengeStartSchema = z.object({
  challengeToken: z.string().min(1, 'challengeToken is required'),
});

export type TwoFactorChallengeStartDto = z.infer<typeof TwoFactorChallengeStartSchema>;

export const TwoFactorChallengeOtpSchema = z.object({
  challengeToken: z.string().min(1, 'challengeToken is required'),
  otp: z.string().min(6, '6-digit OTP is required').max(10),
});

export type TwoFactorChallengeOtpDto = z.infer<typeof TwoFactorChallengeOtpSchema>;

export const TwoFactorChallengeRecoverySchema = z.object({
  challengeToken: z.string().min(1, 'challengeToken is required'),
  recoveryCode: z.string().min(6, 'Recovery code is required'),
});

export type TwoFactorChallengeRecoveryDto = z.infer<typeof TwoFactorChallengeRecoverySchema>;

export const TwoFactorDisableSchema = z.object({
  password: z.string().min(1, 'Current password is required'),
  otp: z.string().min(6, '6-digit OTP is required').max(10),
});

export type TwoFactorDisableDto = z.infer<typeof TwoFactorDisableSchema>;

export const TwoFactorResetSchema = z.object({
  password: z.string().min(1, 'Current password is required'),
});

export type TwoFactorResetDto = z.infer<typeof TwoFactorResetSchema>;

export const TwoFactorRecoveryRequestSchema = z.object({
  identifier: z.string().min(1, 'Email or mobile number is required'),
  password: z.string().min(1, 'Password is required'),
  tenantSlug: z.string().optional(),
  tenantId: z.string().optional(),
  reason: z.string().min(5, 'Please provide a brief reason for recovery'),
});

export type TwoFactorRecoveryRequestDto = z.infer<typeof TwoFactorRecoveryRequestSchema>;

export const TwoFactorRecoveryDecisionSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  reviewNote: z.string().optional(),
});

export type TwoFactorRecoveryDecisionDto = z.infer<typeof TwoFactorRecoveryDecisionSchema>;


