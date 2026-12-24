import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { IsDay } from '../billing/days';
import { MeasureKey, MEASURE_KEYS } from './measures';
import type { Dimension, Unit } from './analytics.service';

/** Written out: the service imports these classes, so it can't be read here while the program starts. */
const DIMENSIONS: Dimension[] = ['products', 'customers', 'branches', 'warehouses', 'reasons'];

export class AnalyticsQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional({ example: '2026-12-01', description: 'Default: 29 days before "to"' }) @IsOptional() @IsDay() from?: string;
  @ApiPropertyOptional({ example: '2026-12-31', description: 'Default: today' }) @IsOptional() @IsDay() to?: string;
  @ApiPropertyOptional({ enum: ['day', 'week', 'month', 'quarter'], description: 'Default: what suits the period' }) @IsOptional() @IsIn(['day', 'week', 'month', 'quarter']) by?: Unit;
  @ApiPropertyOptional({ enum: ['before', 'year'], default: 'before', description: 'Compare with the period just before, or with the same days last year' }) @IsOptional() @IsIn(['before', 'year']) against?: 'before' | 'year';
}
export class RankQuery extends AnalyticsQuery {
  @ApiPropertyOptional({ enum: DIMENSIONS }) @IsIn(DIMENSIONS) of: Dimension;
  @ApiPropertyOptional({ enum: MEASURE_KEYS }) @IsOptional() @IsIn(MEASURE_KEYS) sort?: MeasureKey;
  @ApiPropertyOptional({ default: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}
export class AheadQuery extends AnalyticsQuery {
  @ApiPropertyOptional({ enum: MEASURE_KEYS, default: 'orders' }) @IsOptional() @IsIn(MEASURE_KEYS) of?: MeasureKey;
  @ApiPropertyOptional() @IsOptional() @IsUUID() productId?: string;
  @ApiPropertyOptional({ default: 8 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(26) weeks?: number;
}
export class TripsQuery extends AnalyticsQuery {
  @ApiPropertyOptional({ enum: ['drivers', 'vehicles', 'areas'] }) @IsIn(['drivers', 'vehicles', 'areas']) of: 'drivers' | 'vehicles' | 'areas';
}
