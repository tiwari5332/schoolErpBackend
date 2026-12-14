import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { BulkService } from './bulk.service';
import { Endpoint } from '../../contract/endpoint.decorator';
import { CurrentUser, CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import {
  BulkUploadSchema,
  BulkHistoryQuerySchema,
  BulkUploadDto,
  BulkHistoryQueryDto,
} from './dto/bulk.dto';
import { DomainError } from '../../common/domain.error';

function validate<T>(schema: any, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const details = result.error.errors.map((e: any) => ({
      field: e.path.join('.'),
      message: e.message,
    }));
    throw new DomainError('VALIDATION_ERROR', 'Validation failed', details);
  }
  return result.data as T;
}

@Controller()
export class BulkController {
  constructor(private readonly bulkService: BulkService) {}

  @Endpoint('BULK_TEMPLATE')
  @RequirePermission('students.import', 'staff.import')
  @Get('/bulk/templates/:entity')
  async getTemplate(
    @CurrentUser() user: CurrentUserPayload,
    @Param('entity') entity: string,
  ) {
    return this.bulkService.getTemplate(entity, user);
  }

  @Endpoint('BULK_UPLOAD')
  @RequirePermission('students.import', 'staff.import')
  @Post('/bulk/imports')
  @HttpCode(HttpStatus.CREATED)
  async upload(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<BulkUploadDto>(BulkUploadSchema, body);
    return this.bulkService.upload(user.tenantId, user.userId, dto, user);
  }

  @Endpoint('BULK_GET')
  @RequirePermission('students.import', 'staff.import')
  @Get('/bulk/imports/:importId')
  async getImport(
    @CurrentUser() user: CurrentUserPayload,
    @Param('importId') importId: string,
  ) {
    return this.bulkService.getImport(user.tenantId, importId, user);
  }

  @Endpoint('BULK_ROWS')
  @RequirePermission('students.import', 'staff.import')
  @Get('/bulk/imports/:importId/rows')
  async getRows(
    @CurrentUser() user: CurrentUserPayload,
    @Param('importId') importId: string,
  ) {
    return this.bulkService.getRows(user.tenantId, importId, user);
  }

  @Endpoint('BULK_COMMIT')
  @RequirePermission('students.import', 'staff.import')
  @Post('/bulk/imports/:importId/commit')
  @HttpCode(HttpStatus.OK)
  async commitImport(
    @CurrentUser() user: CurrentUserPayload,
    @Param('importId') importId: string,
  ) {
    return this.bulkService.commitImport(user.tenantId, importId, user);
  }

  @Endpoint('BULK_ERROR_REPORT')
  @RequirePermission('students.import', 'staff.import')
  @Get('/bulk/imports/:importId/error-report')
  async getErrorReport(
    @CurrentUser() user: CurrentUserPayload,
    @Param('importId') importId: string,
  ) {
    return this.bulkService.getErrorReport(user.tenantId, importId, user);
  }

  @Endpoint('BULK_CANCEL')
  @RequirePermission('students.import', 'staff.import')
  @Post('/bulk/imports/:importId/cancel')
  @HttpCode(HttpStatus.NO_CONTENT)
  async cancelImport(
    @CurrentUser() user: CurrentUserPayload,
    @Param('importId') importId: string,
  ) {
    await this.bulkService.cancelImport(user.tenantId, importId, user);
  }

  @Endpoint('BULK_HISTORY')
  @RequirePermission('students.import', 'staff.import')
  @Get('/bulk/imports')
  async getHistory(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: unknown,
  ) {
    const queryDto = validate<BulkHistoryQueryDto>(BulkHistoryQuerySchema, query);
    return this.bulkService.getHistory(user.tenantId, queryDto, user);
  }
}

