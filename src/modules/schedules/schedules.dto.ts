import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsBoolean, IsIn, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { EXPORTS } from '../exports/export-kinds';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class ScheduleDto {
  @ApiProperty({ example: 'Monday deliveries' }) @IsString() @IsNotEmpty() @MaxLength(80) @Transform(trim)
  name: string;

  @ApiProperty({ enum: EXPORTS }) @IsIn(EXPORTS)
  export: (typeof EXPORTS)[number];

  @ApiPropertyOptional({ description: 'The filters of that list, as its screen sends them' }) @IsOptional() @IsObject()
  filters?: Record<string, string>;

  @ApiPropertyOptional({ enum: ['xlsx', 'csv'] }) @IsOptional() @IsIn(['xlsx', 'csv'])
  format?: 'xlsx' | 'csv';

  @ApiProperty({ enum: ['day', 'week', 'month'] }) @IsIn(['day', 'week', 'month'])
  every: 'day' | 'week' | 'month';

  @ApiPropertyOptional({ description: 'Weekday 1–7 (Monday first) for weekly; day 1–28 for monthly' }) @IsOptional() @IsInt() @Min(1) @Max(28)
  day?: number;

  @ApiPropertyOptional({ description: 'Hour, 0–23, in the business’s time' }) @IsOptional() @IsInt() @Min(0) @Max(23)
  hour?: number;

  @ApiProperty({ description: 'People of the business who get it' }) @IsUUID('all', { each: true }) @ArrayMinSize(1) @ArrayMaxSize(20)
  recipients: string[];

  @ApiPropertyOptional() @IsOptional() @IsBoolean()
  active?: boolean;
}

export class UpdateScheduleDto extends PartialType(ScheduleDto) {}
