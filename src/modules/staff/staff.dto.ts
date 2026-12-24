import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { IsDay } from '../billing/days';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const blankToNull = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || null : value);
const given = (_: unknown, v: unknown) => v !== null;
const flag = ({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value);

/** Text that may be cleared with null. */
const Words = (max: number): PropertyDecorator => (t, k) => [ApiPropertyOptional(), IsOptional(), ValidateIf(given), IsString(), MaxLength(max), Transform(blankToNull)].forEach((d) => (d as PropertyDecorator)(t, k));
/** A record that may be cleared with null. */
const Ref = (): PropertyDecorator => (t, k) => [ApiPropertyOptional(), IsOptional(), ValidateIf(given), IsUUID()].forEach((d) => (d as PropertyDecorator)(t, k));

export class ListStaffQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim) q?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() departmentId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() teamId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() managerId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional({ enum: ['away', 'in', 'no_department', 'no_manager'] }) @IsOptional() @IsIn(['away', 'in', 'no_department', 'no_manager']) show?: 'away' | 'in' | 'no_department' | 'no_manager';
  @ApiPropertyOptional({ enum: ['name', 'department', 'newest'] }) @IsOptional() @IsIn(['name', 'department', 'newest']) sort: 'name' | 'department' | 'newest' = 'name';
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit: number = 20;
}

export class ListLeaveQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim) q?: string;
  @ApiPropertyOptional({ enum: ['waiting', 'approved', 'declined', 'cancelled', 'away', 'coming'] }) @IsOptional() @IsIn(['waiting', 'approved', 'declined', 'cancelled', 'away', 'coming']) show?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() typeId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() departmentId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() userId?: string;
  @ApiPropertyOptional({ description: 'Leave that touches these days' }) @IsOptional() @IsDay() from?: string;
  @ApiPropertyOptional() @IsOptional() @IsDay() to?: string;
  @ApiPropertyOptional({ enum: ['newest', 'starts', 'longest'] }) @IsOptional() @IsIn(['newest', 'starts', 'longest']) sort: 'newest' | 'starts' | 'longest' = 'newest';
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit: number = 20;
}

export class ColleaguesQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim) q?: string;
  @ApiPropertyOptional({ description: 'Also yourself' }) @IsOptional() @Transform(flag) @IsBoolean() me?: boolean;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(30) limit: number = 30;
}
export class SummaryQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
}
export class CalendarQuery {
  @ApiProperty() @IsDay() from: string;
  @ApiProperty() @IsDay() to: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() departmentId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
}

export class PlaceDto {
  @Words(100) jobTitle?: string | null;
  @Words(30) staffNumber?: string | null;
  @ApiPropertyOptional() @IsOptional() @ValidateIf(given) @IsDay() startedOn?: string | null;
  @Ref() branchId?: string | null;
  @Ref() departmentId?: string | null;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(20) @IsUUID(undefined, { each: true }) teamIds?: string[];
  @Ref() managerId?: string | null;
}
export class AllowancesDto {
  @ApiProperty({ description: 'Days a year by leave type id. Types left out follow the type.', example: {} }) @IsObject() allowances: Record<string, number>;
}
export class DepartmentDto {
  @ApiProperty() @IsString() @MinLength(2, { message: 'Give it a name.' }) @MaxLength(80) @Transform(trim) name: string;
  @Words(300) description?: string | null;
  @Ref() headId?: string | null;
}
export class TeamDto {
  @ApiProperty() @IsString() @MinLength(2, { message: 'Give it a name.' }) @MaxLength(80) @Transform(trim) name: string;
  @Words(300) description?: string | null;
  @Ref() departmentId?: string | null;
  @Ref() leadId?: string | null;
  @ApiPropertyOptional({ type: [String], description: 'Everyone in it' }) @IsOptional() @IsArray() @ArrayMaxSize(200) @IsUUID(undefined, { each: true }) memberIds?: string[];
}

export class HolidayDto {
  @ApiProperty() @IsDay() date: string;
  @ApiProperty() @IsString() @MinLength(2, { message: 'Give every holiday a name.' }) @MaxLength(60) @Transform(trim) name: string;
}
export class LeaveRulesDto {
  @ApiProperty({ type: [Number] }) @IsArray() @ArrayMinSize(1, { message: 'Choose at least one working day.' }) @ArrayMaxSize(7) @IsInt({ each: true }) @Min(0, { each: true }) @Max(6, { each: true }) workDays: number[];
  @ApiProperty({ type: [HolidayDto] }) @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => HolidayDto) holidays: HolidayDto[];
  @ApiProperty() @IsBoolean() reliefRequired: boolean;
}
export class LeaveTypeDto {
  @ApiProperty() @IsString() @MinLength(2, { message: 'Give it a name.' }) @MaxLength(60) @Transform(trim) name: string;
  @ApiPropertyOptional({ description: 'null = no limit' }) @IsOptional() @ValidateIf(given) @IsInt() @Min(0) @Max(366) daysPerYear?: number | null;
  @ApiProperty() @IsBoolean() paid: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;
}

export class PreviewQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() typeId?: string;
  @ApiProperty() @IsDay() from: string;
  @ApiProperty() @IsDay() to: string;
}
export class AskLeaveDto {
  @ApiProperty() @IsUUID() typeId: string;
  @ApiProperty() @IsDay() startsOn: string;
  @ApiProperty() @IsDay() endsOn: string;
  @Words(500) reason?: string | null;
  @Ref() reliefId?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() passWork?: boolean;
}
export class DecideLeaveDto {
  @ApiProperty() @IsBoolean() approve: boolean;
  @Words(500) note?: string | null;
}
export class OutDto {
  @ApiProperty() @IsDay() startsOn: string;
  @ApiPropertyOptional({ description: 'null = until you say you are back' }) @IsOptional() @ValidateIf(given) @IsDay() endsOn?: string | null;
  @Ref() reliefId?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() passWork?: boolean;
  @Words(300) note?: string | null;
}
