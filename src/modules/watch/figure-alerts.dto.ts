import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { TESTS, WINDOWS } from './figure-alert.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class FigureAlertDto {
  @ApiProperty({ example: 'Too many late deliveries' }) @IsString() @IsNotEmpty() @MaxLength(80) @Transform(trim)
  name: string;

  @ApiProperty({ example: 'late', description: 'A standard figure, or c:<id> for one of your own' }) @IsString() @Matches(/^([a-zA-Z]{2,40}|c:[0-9a-f-]{36})$/)
  figure: string;

  @ApiProperty({ enum: WINDOWS, description: 'today, this week (from Monday), this month, the last 7 or 30 days' }) @IsIn(WINDOWS)
  window: (typeof WINDOWS)[number];

  @ApiProperty({ enum: TESTS, description: 'above/below a number, or a rise/fall of this many % against the period before' }) @IsIn(TESTS)
  test: (typeof TESTS)[number];

  @ApiProperty({ example: 10 }) @Type(() => Number) @IsNumber({ allowNaN: false, allowInfinity: false }) @Min(-1e12) @Max(1e12)
  value: number;

  @ApiPropertyOptional({ description: 'Only this branch; empty = all you can see' }) @IsOptional() @IsUUID()
  branchId?: string | null;

  @ApiPropertyOptional() @IsOptional() @IsBoolean() email?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() sms?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;
}

export class UpdateFigureAlertDto extends PartialType(FigureAlertDto) {}
