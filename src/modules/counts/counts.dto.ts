import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { IsDay } from '../billing/days';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const blankToNull = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || null : value);
const given = (_: unknown, v: unknown) => v !== null;
const SHOW = ['counting', 'submitted', 'approved', 'cancelled', 'mine', 'decide'] as const;

export class ListCountsQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim) q?: string;
  @ApiPropertyOptional({ enum: SHOW, description: 'A status; mine = for me to count; decide = waiting for my decision' }) @IsOptional() @IsIn(SHOW) show?: (typeof SHOW)[number];
  @ApiPropertyOptional() @IsOptional() @IsUUID() locationId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional({ description: 'Started from this day' }) @IsOptional() @IsDay() from?: string;
  @ApiPropertyOptional() @IsOptional() @IsDay() to?: string;
  @ApiPropertyOptional({ enum: ['newest', 'due', 'differences'] }) @IsOptional() @IsIn(['newest', 'due', 'differences']) sort: 'newest' | 'due' | 'differences' = 'newest';
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit: number = 20;
}
export class CountSummaryQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
}
export class CountPeopleQuery {
  @ApiProperty() @IsUUID() locationId: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim) q?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(30) limit: number = 30;
}

export class StartCountDto {
  @ApiPropertyOptional({ example: 'Month-end count' }) @IsOptional() @ValidateIf(given) @IsString() @MaxLength(100) @Transform(blankToNull) name?: string | null;
  @ApiProperty() @IsUUID() locationId: string;
  @ApiProperty({ enum: ['all', 'categories', 'products'] }) @IsIn(['all', 'categories', 'products']) scope: 'all' | 'categories' | 'products';
  @ApiPropertyOptional({ type: [String] }) @ValidateIf((o) => o.scope === 'categories') @IsArray() @ArrayMinSize(1, { message: 'Choose at least one category.' }) @ArrayMaxSize(100) @ArrayUnique() @IsUUID(undefined, { each: true }) categoryIds?: string[];
  @ApiPropertyOptional({ type: [String] }) @ValidateIf((o) => o.scope === 'products') @IsArray() @ArrayMinSize(1, { message: 'Choose at least one product.' }) @ArrayMaxSize(500) @ArrayUnique() @IsUUID(undefined, { each: true }) productIds?: string[];
  @ApiPropertyOptional({ type: [String], description: 'Who counts. Empty: anyone there who may.' }) @IsOptional() @IsArray() @ArrayMaxSize(20) @ArrayUnique() @IsUUID(undefined, { each: true }) counterIds: string[] = [];
  @ApiPropertyOptional({ description: "Don't show the system's figures to whoever counts" }) @IsOptional() @IsBoolean() blind: boolean = true;
  @ApiPropertyOptional() @IsOptional() @ValidateIf(given) @IsDay() dueOn?: string | null;
  @ApiPropertyOptional() @IsOptional() @ValidateIf(given) @IsString() @MaxLength(1000) @Transform(blankToNull) note?: string | null;
}

export class CountedLineDto {
  @ApiProperty() @IsUUID() id: string;
  @ApiProperty({ nullable: true, description: 'null = not counted yet' }) @ValidateIf(given) @IsNumber({ maxDecimalPlaces: 3 }, { message: 'Enter a number, with at most 3 decimals.' }) @Min(0, { message: "A count can't be below zero." }) @Max(99_999_999_999) counted: number | null;
  @ApiPropertyOptional() @IsOptional() @ValidateIf(given) @IsString() @MaxLength(300) @Transform(blankToNull) note?: string | null;
}
export class SaveLinesDto {
  @ApiProperty({ type: [CountedLineDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => CountedLineDto) lines: CountedLineDto[];
}
export class AddLineDto {
  @ApiProperty() @IsUUID() productId: string;
  @ApiPropertyOptional() @IsOptional() @ValidateIf(given) @IsUUID() batchId?: string | null;
}
export class SubmitCountDto {
  @ApiPropertyOptional({ description: 'Send it although some lines are not counted: their stock stays as it is' }) @IsOptional() @IsBoolean() partial?: boolean;
  @ApiPropertyOptional() @IsOptional() @ValidateIf(given) @IsString() @MaxLength(500) @Transform(blankToNull) note?: string | null;
}
export class RecountDto {
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMinSize(1, { message: 'Tick the lines to count again.' }) @ArrayMaxSize(2000) @ArrayUnique() @IsUUID(undefined, { each: true }) lineIds: string[];
  @ApiProperty() @IsString() @Transform(trim) @MinLength(3, { message: 'Say why it should be counted again.' }) @MaxLength(500) note: string;
}
export class ApproveCountDto {
  @ApiPropertyOptional() @IsOptional() @ValidateIf(given) @IsString() @MaxLength(500) @Transform(blankToNull) note?: string | null;
}
export class CancelCountDto {
  @ApiProperty() @IsString() @Transform(trim) @MinLength(3, { message: 'Say why it is cancelled.' }) @MaxLength(500) reason: string;
}
