/** Request DTOs for delivery costs. */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsDateString, IsIn, IsNumber, IsOptional, IsString, IsUUID, Length, MaxLength, Min } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateCostDto {
  @ApiProperty({ description: 'GET /cost-types' }) @IsUUID()
  costTypeId: string;

  @ApiProperty({ example: 25000 }) @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Enter an amount with at most 2 decimal places.' })
  @Min(0.01, { message: 'The amount must be above zero.' })
  amount: number;

  @ApiPropertyOptional({ example: '2026-12-23', description: 'Defaults to today' }) @IsOptional() @IsDateString({ strict: true })
  costDate?: string;

  @ApiPropertyOptional({ example: 'TOTAL-RCPT-88123' }) @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  receiptReference?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(trim)
  note?: string;
}

export class ReverseCostDto {
  @ApiPropertyOptional({ example: 'Entered twice' }) @IsOptional() @IsString() @MaxLength(500) @Transform(trim)
  reason?: string;
}

export class CreateCostTypeDto {
  @ApiProperty({ example: 'Police checkpoint' }) @IsString() @Length(2, 80) @Transform(trim)
  name: string;
}

export const GROUP_BY = ['branch', 'vehicle', 'driver', 'provider', 'type', 'month'] as const;
export type GroupBy = (typeof GROUP_BY)[number];

export class CostReportQuery {
  @ApiProperty({ enum: GROUP_BY }) @IsIn(GROUP_BY)
  groupBy: GroupBy;

  @ApiPropertyOptional({ example: '2026-12-01' }) @IsOptional() @IsDateString({ strict: true })
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31' }) @IsOptional() @IsDateString({ strict: true })
  to?: string;
}
