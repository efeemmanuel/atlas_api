import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { IsDay } from '../billing/days';
import { STAGES, Stage } from './matching.sql';

/** What is looked at: without days, everything since the start. */
export class MatchingScope {
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional({ description: 'One warehouse' }) @IsOptional() @IsUUID() locationId?: string;
  @ApiPropertyOptional({ description: 'From this day' }) @IsOptional() @IsDay() from?: string;
  @ApiPropertyOptional({ description: 'Up to and including this day' }) @IsOptional() @IsDay() to?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() productId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() batchId?: string;
}

export const SHOW = ['short', 'damaged', 'road', 'matched', 'unexplained'] as const;
export const SORTS = ['missing', 'rate', 'total', 'name'] as const;
export class ListMatchingQuery extends MatchingScope {
  @ApiPropertyOptional({ description: 'Product name, SKU or batch number' }) @IsOptional() @IsString() @MaxLength(100) @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value)) q?: string;
  @ApiPropertyOptional({ enum: SHOW }) @IsOptional() @IsIn(SHOW) show?: (typeof SHOW)[number];
  @ApiPropertyOptional({ enum: SORTS }) @IsOptional() @IsIn(SORTS) sort: (typeof SORTS)[number] = 'missing';
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit: number = 20;
}

export const KINDS = ['in', 'found', 'arrived', 'warehouses', 'road', 'delivered', 'used', 'damaged', 'missing', 'sent'] as const;
export class MatchingRecordsQuery extends MatchingScope {
  @ApiProperty({ enum: KINDS, description: 'Which part of the sum' }) @IsIn(KINDS) kind: (typeof KINDS)[number];
  @ApiPropertyOptional({ enum: STAGES }) @IsOptional() @IsIn(STAGES) stage?: Stage;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit: number = 10;
}
