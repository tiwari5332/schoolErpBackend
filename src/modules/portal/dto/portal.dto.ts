import { z } from 'zod';

export const PortalLeaveApplySchema = z
  .object({
    fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD'),
    toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD'),
    reason: z.string().trim().min(1, 'Reason is required').max(1000),
    category: z.string().trim().max(100).optional(),
  })
  .refine((data) => data.fromDate <= data.toDate, {
    message: 'fromDate must be before or equal to toDate',
    path: ['toDate'],
  });

export type PortalLeaveApplyDto = z.infer<typeof PortalLeaveApplySchema>;

export const PortalAttendanceQuerySchema = z.object({
  month: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Must be YYYY-MM').optional(),
  ),
});

export type PortalAttendanceQueryDto = z.infer<typeof PortalAttendanceQuerySchema>;

export const PortalCalendarQuerySchema = z.object({
  month: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Must be YYYY-MM').optional(),
  ),
  days: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.coerce.number().int().min(1).max(180).optional().default(30),
  ),
});

export type PortalCalendarQueryDto = z.infer<typeof PortalCalendarQuerySchema>;

export const PortalResultsQuerySchema = z.object({
  examId: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().trim().min(1).optional(),
  ),
});

export type PortalResultsQueryDto = z.infer<typeof PortalResultsQuerySchema>;

