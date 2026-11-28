import { z } from 'zod';

export const SessionCreateSchema = z.object({
  name: z.string().min(2, 'Session name is required (e.g. 2026-27)'),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'startDate must be YYYY-MM-DD'),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'endDate must be YYYY-MM-DD'),
});

export type SessionCreateDto = z.infer<typeof SessionCreateSchema>;

export const SessionRolloverSchema = z.object({
  targetSessionId: z.string().min(1, 'targetSessionId is required'),
  copy: z.array(z.string()).optional().default(['CLASSES', 'SUBJECTS']),
});

export type SessionRolloverDto = z.infer<typeof SessionRolloverSchema>;

export const SectionInputSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1, 'Section name is required'),
  capacity: z.number().int().positive().optional().default(40),
  classTeacherId: z.string().nullable().optional(),
});

export const ClassCreateSchema = z.object({
  name: z.string().min(1, 'Class name is required (e.g. Class 6)'),
  displayOrder: z.number().int().optional().default(0),
  departmentId: z.string().nullable().optional(),
  stream: z.string().optional().default('General'),
  sections: z.array(SectionInputSchema).min(1, 'At least one section is required'),
});

export type ClassCreateDto = z.infer<typeof ClassCreateSchema>;

export const ClassUpdateSchema = z.object({
  name: z.string().optional(),
  displayOrder: z.number().int().optional(),
  departmentId: z.string().nullable().optional(),
  stream: z.string().optional(),
  sections: z.array(SectionInputSchema).optional(),
});

export type ClassUpdateDto = z.infer<typeof ClassUpdateSchema>;

export const SectionCreateSchema = z.object({
  gradeId: z.string().min(1, 'Class/grade ID is required'),
  name: z.string().min(1, 'Section name is required'),
  capacity: z.number().int().positive().optional().default(40),
  classTeacherId: z.string().nullable().optional(),
});

export type SectionCreateDto = z.infer<typeof SectionCreateSchema>;

export const SectionUpdateSchema = z.object({
  gradeId: z.string().optional(),
  name: z.string().min(1).optional(),
  capacity: z.number().int().positive().optional(),
  classTeacherId: z.string().nullable().optional(),
});

export type SectionUpdateDto = z.infer<typeof SectionUpdateSchema>;

export const SubjectCreateSchema = z.object({
  name: z.string().min(1, 'Subject name is required'),
  code: z.string().min(1, 'Subject code is required'),
  type: z.enum(['THEORY', 'PRACTICAL', 'BOTH', 'CO_SCHOLASTIC', 'Core', 'Elective', 'Language', 'Extracurricular']).optional().default('THEORY'),
  isElective: z.boolean().optional().default(false),
  departmentId: z.string().nullable().optional(),
  maxMarks: z.number().int().positive().optional().default(100),
  passingMarks: z.number().int().min(0).optional().default(35),
  periodsPerWeek: z.number().int().positive().optional().default(5),
  description: z.string().optional(),
});

export type SubjectCreateDto = z.infer<typeof SubjectCreateSchema>;

export const SubjectUpdateSchema = z.object({
  name: z.string().optional(),
  code: z.string().optional(),
  type: z.enum(['THEORY', 'PRACTICAL', 'BOTH', 'CO_SCHOLASTIC', 'Core', 'Elective', 'Language', 'Extracurricular']).optional(),
  isElective: z.boolean().optional(),
  departmentId: z.string().nullable().optional(),
  maxMarks: z.number().int().positive().optional(),
  passingMarks: z.number().int().min(0).optional(),
  periodsPerWeek: z.number().int().positive().optional(),
  description: z.string().optional(),
});

export type SubjectUpdateDto = z.infer<typeof SubjectUpdateSchema>;

export const ClassSubjectsAssignSchema = z.object({
  subjectIds: z.array(z.string()),
});

export type ClassSubjectsAssignDto = z.infer<typeof ClassSubjectsAssignSchema>;

export const GradeBandSchema = z.object({
  grade: z.string().min(1),
  minPercent: z.number(),
  maxPercent: z.number(),
  gradePoint: z.number(),
  remark: z.string().optional(),
});

export const GradeScaleUpsertSchema = z.object({
  name: z.string().min(1, 'Grade scale name is required'),
  description: z.string().optional(),
  type: z.enum(['GRADE_POINT', 'PERCENTAGE', 'CO_SCHOLASTIC']).optional().default('GRADE_POINT'),
  isDefault: z.boolean().optional().default(false),
  applicableClassIds: z.array(z.string()).optional().default([]),
  bands: z.array(GradeBandSchema).min(1, 'At least one grade band is required'),
});

export type GradeScaleUpsertDto = z.infer<typeof GradeScaleUpsertSchema>;

export const DepartmentCreateSchema = z.object({
  name: z.string().min(1, 'Department name is required'),
  code: z.string().optional(),
  category: z.enum(['ACADEMIC', 'CO_CURRICULAR', 'ADMINISTRATIVE']).optional().default('ACADEMIC'),
  description: z.string().optional().default(''),
  hodId: z.string().nullable().optional(),
  hod_id: z.string().nullable().optional(),
  hodTeacherId: z.string().nullable().optional(),
  hodApprovalRequired: z.boolean().optional().default(false),
  teacherIds: z.array(z.string()).optional().default([]),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional().default('ACTIVE'),
});

export type DepartmentCreateDto = z.infer<typeof DepartmentCreateSchema>;

export const DepartmentUpdateSchema = z.object({
  name: z.string().min(1, 'Department name cannot be empty').optional(),
  code: z.string().optional(),
  category: z.enum(['ACADEMIC', 'CO_CURRICULAR', 'ADMINISTRATIVE']).optional(),
  description: z.string().optional(),
  hodId: z.string().nullable().optional(),
  hod_id: z.string().nullable().optional(),
  hodTeacherId: z.string().nullable().optional(),
  hodApprovalRequired: z.boolean().optional(),
  teacherIds: z.array(z.string()).optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
});

export type DepartmentUpdateDto = z.infer<typeof DepartmentUpdateSchema>;

export const SectionStudentsAssignSchema = z.object({
  studentIds: z.array(z.string()).min(1, 'At least one student ID is required'),
});

export type SectionStudentsAssignDto = z.infer<typeof SectionStudentsAssignSchema>;

export const SectionRollNumbersSchema = z.object({
  sortBy: z.enum(['firstName', 'lastName', 'admissionNo']).optional().default('firstName'),
});

export type SectionRollNumbersDto = z.infer<typeof SectionRollNumbersSchema>;

export const SectionSubjectMappingUpsertSchema = z.object({
  subjectId: z.string().min(1, 'subjectId is required'),
  teacherId: z.string().nullable().optional(),
});

export type SectionSubjectMappingUpsertDto = z.infer<typeof SectionSubjectMappingUpsertSchema>;

export const RoomCreateSchema = z.object({
  name: z.string().min(1, 'Room name is required'),
  code: z.string().min(1, 'Room code is required'),
  type: z.enum(['CLASSROOM', 'LAB', 'AUDITORIUM', 'LIBRARY']).optional().default('CLASSROOM'),
  capacity: z.number().int().positive().optional().default(40),
  floor: z.string().optional().default('Ground Floor'),
});

export type RoomCreateDto = z.infer<typeof RoomCreateSchema>;

export const HouseCreateSchema = z.object({
  name: z.string().min(1, 'House name is required'),
  color: z.string().optional().default('#6366F1'),
  motto: z.string().optional().default('Strive for Excellence'),
});

export type HouseCreateDto = z.infer<typeof HouseCreateSchema>;

