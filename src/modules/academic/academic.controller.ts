import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { AcademicService } from './academic.service';
import { Endpoint } from '../../contract/endpoint.decorator';
import { CurrentUser, CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import {
  SessionCreateSchema,
  SessionRolloverSchema,
  ClassCreateSchema,
  ClassUpdateSchema,
  SectionCreateSchema,
  SectionUpdateSchema,
  SubjectCreateSchema,
  SubjectUpdateSchema,
  ClassSubjectsAssignSchema,
  GradeScaleUpsertSchema,
  SessionCreateDto,
  SessionRolloverDto,
  ClassCreateDto,
  ClassUpdateDto,
  SectionCreateDto,
  SectionUpdateDto,
  SubjectCreateDto,
  SubjectUpdateDto,
  ClassSubjectsAssignDto,
  GradeScaleUpsertDto,
  DepartmentCreateSchema,
  DepartmentUpdateSchema,
  DepartmentCreateDto,
  DepartmentUpdateDto,
  SectionStudentsAssignSchema,
  SectionRollNumbersSchema,
  SectionSubjectMappingUpsertSchema,
  RoomCreateSchema,
  HouseCreateSchema,
  SectionStudentsAssignDto,
  SectionRollNumbersDto,
  SectionSubjectMappingUpsertDto,
  RoomCreateDto,
  HouseCreateDto,
} from './dto/academic.dto';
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
export class AcademicController {
  constructor(private readonly academicService: AcademicService) {}

  // ----------------------------------------------------
  // SESSIONS
  // ----------------------------------------------------

  @Endpoint('SESSIONS_LIST')
  @Get('/academic/sessions')
  async getSessions(@CurrentUser() user: CurrentUserPayload) {
    return this.academicService.getSessions(user.tenantId);
  }

  @RequirePermission('academic.view')
  @Get('/academic-sessions')
  async getAcademicSessionsAlias(@CurrentUser() user: CurrentUserPayload) {
    return this.academicService.getSessions(user.tenantId);
  }

  @Endpoint('SESSION_CREATE')
  @Post('/academic/sessions')
  @HttpCode(HttpStatus.CREATED)
  async createSession(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<SessionCreateDto>(SessionCreateSchema, body);
    return this.academicService.createSession(user.tenantId, dto);
  }

  @RequirePermission('academic.manage')
  @Post('/academic-sessions')
  @HttpCode(HttpStatus.CREATED)
  async createSessionAlias(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    return this.createSession(user, body);
  }

  @Endpoint('SESSION_ACTIVATE')
  @Post('/academic/sessions/:sessionId/activate')
  @HttpCode(HttpStatus.OK)
  async activateSession(
    @CurrentUser() user: CurrentUserPayload,
    @Param('sessionId') sessionId: string,
  ) {
    return this.academicService.activateSession(user.tenantId, sessionId);
  }

  @RequirePermission('academic.manage')
  @Post('/academic-sessions/:sessionId/activate')
  @HttpCode(HttpStatus.OK)
  async activateSessionAlias(
    @CurrentUser() user: CurrentUserPayload,
    @Param('sessionId') sessionId: string,
  ) {
    return this.activateSession(user, sessionId);
  }

  @RequirePermission('academic.manage')
  @Post('/academic-sessions/:sessionId/set-current')
  @HttpCode(HttpStatus.OK)
  async setCurrentSessionAlias(
    @CurrentUser() user: CurrentUserPayload,
    @Param('sessionId') sessionId: string,
  ) {
    return this.activateSession(user, sessionId);
  }

  @RequirePermission('academic.manage')
  @Post('/academic/sessions/:sessionId/set-current')
  @HttpCode(HttpStatus.OK)
  async setCurrentAcademicSessionAlias(
    @CurrentUser() user: CurrentUserPayload,
    @Param('sessionId') sessionId: string,
  ) {
    return this.activateSession(user, sessionId);
  }

  @Endpoint('SESSION_ROLLOVER')
  @Post('/academic/sessions/:sessionId/rollover')
  @HttpCode(HttpStatus.OK)
  async rolloverSession(
    @CurrentUser() user: CurrentUserPayload,
    @Param('sessionId') sessionId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<SessionRolloverDto>(SessionRolloverSchema, body);
    return this.academicService.rolloverSession(user.tenantId, sessionId, dto);
  }

  @RequirePermission('academic.manage')
  @Post('/academic-sessions/:sessionId/rollover')
  @HttpCode(HttpStatus.OK)
  async rolloverSessionAlias(
    @CurrentUser() user: CurrentUserPayload,
    @Param('sessionId') sessionId: string,
    @Body() body: unknown,
  ) {
    return this.rolloverSession(user, sessionId, body);
  }

  @Endpoint('SESSION_LOCK')
  @Post('/academic/sessions/:sessionId/lock')
  @HttpCode(HttpStatus.OK)
  async lockSession(
    @CurrentUser() user: CurrentUserPayload,
    @Param('sessionId') sessionId: string,
  ) {
    return this.academicService.lockSession(user.tenantId, sessionId);
  }

  @RequirePermission('academic.manage')
  @Post('/academic-sessions/:sessionId/lock')
  @HttpCode(HttpStatus.OK)
  async lockSessionAlias(
    @CurrentUser() user: CurrentUserPayload,
    @Param('sessionId') sessionId: string,
  ) {
    return this.lockSession(user, sessionId);
  }

  // ----------------------------------------------------
  // CLASSES & SECTIONS
  // ----------------------------------------------------

  @Endpoint('CLASSES_LIST')
  @Get('/academic/classes')
  async getClasses(
    @CurrentUser() user: CurrentUserPayload,
    @Query('assignedOnly') assignedOnly?: string,
  ) {
    return this.academicService.getClasses(user.tenantId, {
      userId: user.userId,
      roleKey: user.roleKey,
      assignedOnly: assignedOnly === 'true' || assignedOnly === '1',
    });
  }

  @Endpoint('CLASS_CREATE')
  @Post('/academic/classes')
  @HttpCode(HttpStatus.CREATED)
  async createClass(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<ClassCreateDto>(ClassCreateSchema, body);
    return this.academicService.createClass(user.tenantId, dto);
  }

  @Endpoint('CLASS_UPDATE')
  @Put('/academic/classes/:classId')
  async updateClass(
    @CurrentUser() user: CurrentUserPayload,
    @Param('classId') classId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<ClassUpdateDto>(ClassUpdateSchema, body);
    return this.academicService.updateClass(user.tenantId, classId, dto);
  }

  @Endpoint('CLASS_DELETE')
  @Delete('/academic/classes/:classId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteClass(
    @CurrentUser() user: CurrentUserPayload,
    @Param('classId') classId: string,
  ) {
    await this.academicService.deleteClass(user.tenantId, classId);
  }

  @RequirePermission('academic.manage')
  @Post('/academic/sections')
  @HttpCode(HttpStatus.CREATED)
  async createSection(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<SectionCreateDto>(SectionCreateSchema, body);
    return this.academicService.createSection(user.tenantId, dto);
  }

  @RequirePermission('academic.manage')
  @Put('/academic/sections/:sectionId')
  async updateSection(
    @CurrentUser() user: CurrentUserPayload,
    @Param('sectionId') sectionId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<SectionUpdateDto>(SectionUpdateSchema, body);
    return this.academicService.updateSection(user.tenantId, sectionId, dto);
  }

  @RequirePermission('academic.manage')
  @Delete('/academic/sections/:sectionId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteSection(
    @CurrentUser() user: CurrentUserPayload,
    @Param('sectionId') sectionId: string,
  ) {
    await this.academicService.deleteSection(user.tenantId, sectionId);
  }

  // ----------------------------------------------------
  // SUBJECTS
  // ----------------------------------------------------

  @Endpoint('SUBJECTS_LIST')
  @Get('/academic/subjects')
  async getSubjects(@CurrentUser() user: CurrentUserPayload) {
    return this.academicService.getSubjects(user.tenantId);
  }

  @Endpoint('SUBJECT_CREATE')
  @Post('/academic/subjects')
  @HttpCode(HttpStatus.CREATED)
  async createSubject(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<SubjectCreateDto>(SubjectCreateSchema, body);
    return this.academicService.createSubject(user.tenantId, dto);
  }

  @Endpoint('SUBJECT_UPDATE')
  @Put('/academic/subjects/:subjectId')
  async updateSubject(
    @CurrentUser() user: CurrentUserPayload,
    @Param('subjectId') subjectId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<SubjectUpdateDto>(SubjectUpdateSchema, body);
    return this.academicService.updateSubject(user.tenantId, subjectId, dto);
  }

  @RequirePermission('academic.manage')
  @Delete('/academic/subjects/:subjectId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteSubject(
    @CurrentUser() user: CurrentUserPayload,
    @Param('subjectId') subjectId: string,
  ) {
    await this.academicService.deleteSubject(user.tenantId, subjectId);
  }

  @Endpoint('CLASS_SUBJECTS_ASSIGN')
  @Put('/academic/classes/:classId/subjects')
  async assignClassSubjects(
    @CurrentUser() user: CurrentUserPayload,
    @Param('classId') classId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<ClassSubjectsAssignDto>(ClassSubjectsAssignSchema, body);
    return this.academicService.assignClassSubjects(user.tenantId, classId, dto);
  }

  // ----------------------------------------------------
  // GRADE SCALES
  // ----------------------------------------------------

  @Endpoint('GRADE_SCALES_LIST')
  @Get('/academic/grade-scales')
  async getGradeScales(@CurrentUser() user: CurrentUserPayload) {
    return this.academicService.getGradeScales(user.tenantId);
  }

  @Endpoint('GRADE_SCALE_UPSERT')
  @Put('/academic/grade-scales/:gradeScaleId')
  async upsertGradeScale(
    @CurrentUser() user: CurrentUserPayload,
    @Param('gradeScaleId') gradeScaleId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<GradeScaleUpsertDto>(GradeScaleUpsertSchema, body);
    return this.academicService.upsertGradeScale(user.tenantId, gradeScaleId, dto);
  }

  @RequirePermission('academic.manage')
  @Delete('/academic/grade-scales/:gradeScaleId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteGradeScale(
    @CurrentUser() user: CurrentUserPayload,
    @Param('gradeScaleId') gradeScaleId: string,
  ) {
    await this.academicService.deleteGradeScale(user.tenantId, gradeScaleId);
  }

  // ----------------------------------------------------
  // DEPARTMENTS
  // ----------------------------------------------------

  @RequirePermission('academic.view', 'staff.view', 'hr.settings.manage')
  @Get('/academic/departments')
  async getDepartments(
    @CurrentUser() user: CurrentUserPayload,
    @Query('status') status?: string,
  ) {
    return this.academicService.getDepartments(user.tenantId, status);
  }

  @RequirePermission('academic.view', 'staff.view', 'hr.settings.manage')
  @Get('/departments')
  async getDepartmentsAlias(
    @CurrentUser() user: CurrentUserPayload,
    @Query('status') status?: string,
  ) {
    return this.academicService.getDepartments(user.tenantId, status);
  }

  @RequirePermission('academic.view', 'staff.view', 'hr.settings.manage')
  @Get('/staff/departments')
  async getStaffDepartmentsAlias(
    @CurrentUser() user: CurrentUserPayload,
    @Query('status') status?: string,
  ) {
    return this.academicService.getDepartments(user.tenantId, status);
  }

  @RequirePermission('academic.view', 'staff.view', 'hr.settings.manage')
  @Get('/academic/departments/:id')
  async getDepartment(
    @CurrentUser() user: CurrentUserPayload,
    @Param('id') id: string,
  ) {
    return this.academicService.getDepartment(user.tenantId, id);
  }

  @RequirePermission('academic.view', 'staff.view', 'hr.settings.manage')
  @Get('/departments/:id')
  async getDepartmentAlias(
    @CurrentUser() user: CurrentUserPayload,
    @Param('id') id: string,
  ) {
    return this.academicService.getDepartment(user.tenantId, id);
  }

  @RequirePermission('academic.manage', 'staff.update', 'hr.settings.manage')
  @Post('/academic/departments')
  @HttpCode(HttpStatus.CREATED)
  async createDepartment(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<DepartmentCreateDto>(DepartmentCreateSchema, body);
    return this.academicService.createDepartment(user.tenantId, dto);
  }

  @RequirePermission('academic.manage', 'staff.update', 'hr.settings.manage')
  @Post('/departments')
  @HttpCode(HttpStatus.CREATED)
  async createDepartmentAlias(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<DepartmentCreateDto>(DepartmentCreateSchema, body);
    return this.academicService.createDepartment(user.tenantId, dto);
  }

  @RequirePermission('academic.manage', 'staff.update', 'hr.settings.manage')
  @Post('/staff/departments')
  @HttpCode(HttpStatus.CREATED)
  async createStaffDepartmentAlias(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: unknown,
  ) {
    const dto = validate<DepartmentCreateDto>(DepartmentCreateSchema, body);
    return this.academicService.createDepartment(user.tenantId, dto);
  }

  @RequirePermission('academic.manage', 'staff.update', 'hr.settings.manage')
  @Put('/academic/departments/:id')
  async updateDepartment(
    @CurrentUser() user: CurrentUserPayload,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const dto = validate<DepartmentUpdateDto>(DepartmentUpdateSchema, body);
    return this.academicService.updateDepartment(user.tenantId, id, dto);
  }

  @RequirePermission('academic.manage', 'staff.update', 'hr.settings.manage')
  @Put('/departments/:id')
  async updateDepartmentAlias(
    @CurrentUser() user: CurrentUserPayload,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const dto = validate<DepartmentUpdateDto>(DepartmentUpdateSchema, body);
    return this.academicService.updateDepartment(user.tenantId, id, dto);
  }

  @RequirePermission('academic.manage', 'staff.update', 'hr.settings.manage')
  @Put('/staff/departments/:id')
  async updateStaffDepartmentAlias(
    @CurrentUser() user: CurrentUserPayload,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const dto = validate<DepartmentUpdateDto>(DepartmentUpdateSchema, body);
    return this.academicService.updateDepartment(user.tenantId, id, dto);
  }

  @RequirePermission('academic.manage', 'staff.update', 'hr.settings.manage')
  @Delete('/academic/departments/:id')
  @HttpCode(HttpStatus.OK)
  async deleteDepartment(
    @CurrentUser() user: CurrentUserPayload,
    @Param('id') id: string,
  ) {
    return this.academicService.deleteDepartment(user.tenantId, id);
  }

  @RequirePermission('academic.manage', 'staff.update', 'hr.settings.manage')
  @Delete('/departments/:id')
  @HttpCode(HttpStatus.OK)
  async deleteDepartmentAlias(
    @CurrentUser() user: CurrentUserPayload,
    @Param('id') id: string,
  ) {
    return this.academicService.deleteDepartment(user.tenantId, id);
  }

  @RequirePermission('academic.manage', 'staff.update', 'hr.settings.manage')
  @Delete('/staff/departments/:id')
  @HttpCode(HttpStatus.OK)
  async deleteStaffDepartmentAlias(
    @CurrentUser() user: CurrentUserPayload,
    @Param('id') id: string,
  ) {
    return this.academicService.deleteDepartment(user.tenantId, id);
  }

  // ----------------------------------------------------
  // SECTION STUDENT MAPPING, ROLL NUMBERS & SUBJECT MAPPINGS
  // ----------------------------------------------------

  @RequirePermission('academic.manage')
  @Post('/academic/sections/:sectionId/students/assign')
  @HttpCode(HttpStatus.OK)
  async assignStudentsToSection(
    @CurrentUser() user: CurrentUserPayload,
    @Param('sectionId') sectionId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<SectionStudentsAssignDto>(SectionStudentsAssignSchema, body);
    return this.academicService.assignStudentsToSection(user.tenantId, sectionId, dto.studentIds);
  }

  @RequirePermission('academic.manage')
  @Post('/academic/sections/:sectionId/students/unassign')
  @HttpCode(HttpStatus.OK)
  async unassignStudentsFromSection(
    @CurrentUser() user: CurrentUserPayload,
    @Param('sectionId') sectionId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<SectionStudentsAssignDto>(SectionStudentsAssignSchema, body);
    return this.academicService.unassignStudentsFromSection(user.tenantId, sectionId, dto.studentIds);
  }

  @RequirePermission('academic.manage')
  @Post('/academic/sections/:sectionId/roll-numbers/generate')
  @HttpCode(HttpStatus.OK)
  async generateRollNumbers(
    @CurrentUser() user: CurrentUserPayload,
    @Param('sectionId') sectionId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<SectionRollNumbersDto>(SectionRollNumbersSchema, body || {});
    return this.academicService.generateSectionRollNumbers(user.tenantId, sectionId, dto.sortBy);
  }

  @RequirePermission('academic.view')
  @Get('/academic/subject-mappings')
  async getSubjectMappings(@CurrentUser() user: CurrentUserPayload) {
    return this.academicService.getSubjectMappings(user.tenantId);
  }

  @RequirePermission('academic.manage')
  @Put('/academic/sections/:sectionId/subject-mappings')
  async upsertSubjectMapping(
    @CurrentUser() user: CurrentUserPayload,
    @Param('sectionId') sectionId: string,
    @Body() body: unknown,
  ) {
    const dto = validate<SectionSubjectMappingUpsertDto>(SectionSubjectMappingUpsertSchema, body);
    return this.academicService.upsertSectionSubjectMapping(user.tenantId, sectionId, dto);
  }

  // ----------------------------------------------------
  // CLASSROOMS & HOUSES
  // ----------------------------------------------------

  @RequirePermission('academic.view')
  @Get('/academic/rooms')
  async getRooms(@CurrentUser() user: CurrentUserPayload) {
    return this.academicService.getRooms(user.tenantId);
  }

  @RequirePermission('academic.manage')
  @Post('/academic/rooms')
  @HttpCode(HttpStatus.CREATED)
  async createRoom(@CurrentUser() user: CurrentUserPayload, @Body() body: unknown) {
    const dto = validate<RoomCreateDto>(RoomCreateSchema, body);
    return this.academicService.createRoom(user.tenantId, dto);
  }

  @RequirePermission('academic.manage')
  @Delete('/academic/rooms/:roomId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteRoom(@CurrentUser() user: CurrentUserPayload, @Param('roomId') roomId: string) {
    await this.academicService.deleteRoom(user.tenantId, roomId);
  }

  @RequirePermission('academic.view')
  @Get('/academic/houses')
  async getHouses(@CurrentUser() user: CurrentUserPayload) {
    return this.academicService.getHouses(user.tenantId);
  }

  @RequirePermission('academic.manage')
  @Post('/academic/houses')
  @HttpCode(HttpStatus.CREATED)
  async createHouse(@CurrentUser() user: CurrentUserPayload, @Body() body: unknown) {
    const dto = validate<HouseCreateDto>(HouseCreateSchema, body);
    return this.academicService.createHouse(user.tenantId, dto);
  }

  @RequirePermission('academic.manage')
  @Delete('/academic/houses/:houseId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteHouse(@CurrentUser() user: CurrentUserPayload, @Param('houseId') houseId: string) {
    await this.academicService.deleteHouse(user.tenantId, houseId);
  }
}

