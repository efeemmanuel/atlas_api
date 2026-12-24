import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsDateString, IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { TASK_RECORD_TYPES, TaskPriority, TaskStatus } from '../task.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const blankToNull = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || null : value);
const date = { strict: true } as const;

export class CreateTaskDto {
  @ApiProperty({ example: 'Call Bisi about the short delivery' })
  @IsString() @MinLength(2, { message: 'Give the task a title.' }) @MaxLength(200) @Transform(trim)
  title: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) @Transform(blankToNull)
  description?: string | null;

  @ApiPropertyOptional({ enum: TaskPriority }) @IsOptional() @IsEnum(TaskPriority)
  priority?: TaskPriority;

  @ApiPropertyOptional({ enum: TaskStatus }) @IsOptional() @IsEnum(TaskStatus)
  status?: TaskStatus;

  @ApiPropertyOptional({ example: '2026-12-31' }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsDateString(date)
  dueDate?: string | null;

  @ApiPropertyOptional() @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID()
  assigneeId?: string | null;

  @ApiPropertyOptional() @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID()
  branchId?: string | null;

  @ApiPropertyOptional({ enum: TASK_RECORD_TYPES }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsIn(TASK_RECORD_TYPES)
  recordType?: (typeof TASK_RECORD_TYPES)[number] | null;

  @ApiPropertyOptional() @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID()
  recordId?: string | null;

  @ApiPropertyOptional({ example: 'ORD-00004' }) @IsOptional() @IsString() @MaxLength(150) @Transform(blankToNull)
  recordLabel?: string | null;
}

export class UpdateTaskDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(200) @Transform(trim)
  title?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) @Transform(blankToNull)
  description?: string | null;

  @ApiPropertyOptional({ enum: TaskPriority }) @IsOptional() @IsEnum(TaskPriority)
  priority?: TaskPriority;

  @ApiPropertyOptional({ enum: TaskStatus }) @IsOptional() @IsEnum(TaskStatus)
  status?: TaskStatus;

  @ApiPropertyOptional() @IsOptional() @ValidateIf((_, v) => v !== null) @IsDateString(date)
  dueDate?: string | null;

  @ApiPropertyOptional() @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID()
  assigneeId?: string | null;

  @ApiPropertyOptional() @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID()
  branchId?: string | null;
}

export const TASK_SORTS = ['due', 'newest', 'priority', 'updated'] as const;

export class ListTasksQuery {
  @ApiPropertyOptional({ description: 'Title, number, description or record' }) @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  q?: string;

  @ApiPropertyOptional({ description: 'One or more, comma separated: todo,in_progress,done' })
  @IsOptional() @IsString() @MaxLength(60)
  status?: string;

  @ApiPropertyOptional({ description: 'One or more, comma separated' }) @IsOptional() @IsString() @MaxLength(60)
  priority?: string;

  @ApiPropertyOptional({ description: '"me", "none" or a person id' }) @IsOptional() @IsString() @MaxLength(40)
  assignee?: string;

  @ApiPropertyOptional({ enum: ['overdue', 'today', 'week', 'none'] }) @IsOptional() @IsIn(['overdue', 'today', 'week', 'none'])
  due?: 'overdue' | 'today' | 'week' | 'none';

  @ApiPropertyOptional() @IsOptional() @IsDateString(date)
  dueFrom?: string;

  @ApiPropertyOptional() @IsOptional() @IsDateString(date)
  dueTo?: string;

  @ApiPropertyOptional({ enum: TASK_RECORD_TYPES }) @IsOptional() @IsIn(TASK_RECORD_TYPES)
  recordType?: (typeof TASK_RECORD_TYPES)[number];

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  recordId?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;

  @ApiPropertyOptional({ description: 'Only tasks I made' }) @IsOptional() @IsIn(['true', 'false'])
  mine?: 'true' | 'false';

  @ApiPropertyOptional({ enum: TASK_SORTS, default: 'due' }) @IsOptional() @IsIn(TASK_SORTS)
  sort: (typeof TASK_SORTS)[number] = 'due';

  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 25, maximum: 200 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200)
  limit: number = 25;
}
