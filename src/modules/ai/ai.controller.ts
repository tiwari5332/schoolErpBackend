import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { z } from 'zod';
import { AiService } from './ai.service';
import { CurrentUser, CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { RequireRole } from '../../common/decorators/permissions.decorator';
import { DomainError } from '../../common/domain.error';

const ScheduleRemedialSchema = z.object({
  studentId: z.string().trim().min(1),
  studentName: z.string().trim().optional(),
  actionTag: z.string().trim().max(120).optional(),
  note: z.string().trim().max(1000).optional(),
});

const SyncStudyPlanSchema = z.object({
  taskId: z.string().trim().min(1, 'taskId cannot be empty').max(120).optional(),
  completed: z.boolean().optional(),
});

@Controller()
export class AiController {
  constructor(private readonly aiService: AiService) {}

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER')
  @Get('/ai/teacher/insights')
  async getTeacherInsights(@CurrentUser() user: CurrentUserPayload) {
    return this.aiService.getTeacherInsights(user.tenantId);
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER')
  @Post('/ai/teacher/remedial')
  @HttpCode(HttpStatus.OK)
  async scheduleRemedial(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const parsed = ScheduleRemedialSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new DomainError('VALIDATION_ERROR', 'Validation failed');
    }
    return this.aiService.scheduleRemedial(user.tenantId, user.userId, parsed.data);
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER')
  @Post('/ai/teacher/worksheet')
  @HttpCode(HttpStatus.OK)
  async generateWorksheet(@CurrentUser() user: CurrentUserPayload) {
    return this.aiService.generateWorksheet(user.tenantId);
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER', 'PARENT', 'STUDENT')
  @Get('/portal/children/:studentId/ai-analytics')
  async getChildAiAnalytics(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
  ) {
    await this.aiService.assertStudentAccess(user.tenantId, user, studentId);
    return this.aiService.getChildAiAnalytics(user.tenantId, studentId);
  }

  @RequireRole('PLATFORM_OWNER', 'SUPER_ADMIN', 'ADMIN', 'PRINCIPAL', 'TEACHER', 'PARENT', 'STUDENT')
  @Post('/portal/children/:studentId/study-plan/sync')
  @HttpCode(HttpStatus.OK)
  async syncStudyPlan(
    @CurrentUser() user: CurrentUserPayload,
    @Param('studentId') studentId: string,
    @Body() body: unknown,
  ) {
    const parsed = SyncStudyPlanSchema.safeParse(body ?? {});
    if (!parsed.success) {
      const details = parsed.error.errors.map((e: any) => ({
        field: e.path.join('.'),
        message: e.message,
      }));
      throw new DomainError('VALIDATION_ERROR', 'Validation failed', details);
    }
    await this.aiService.assertStudentAccess(user.tenantId, user, studentId);
    return this.aiService.syncStudyPlan(user.tenantId, studentId, parsed.data);
  }
}
