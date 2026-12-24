import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { CreateAdjustmentDto } from '../inventory/dto/inventory.dto';
import { AdjustmentType } from '../inventory/entities/documents.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const SHOW = ['mine', 'open', 'approved', 'rejected', 'cancelled'] as const;
const TYPES = [AdjustmentType.DAMAGE, AdjustmentType.LOSS, AdjustmentType.FOUND, AdjustmentType.COUNT] as const;

export class ReportLossDto extends CreateAdjustmentDto {
  @ApiPropertyOptional({ type: [String], description: 'From POST /losses/photos' }) @IsOptional() @IsArray() @ArrayMaxSize(4, { message: 'At most 4 photos.' }) @ArrayUnique() @IsUUID(undefined, { each: true }) photoIds: string[] = [];
}
export class ConfirmLossDto {
  @ApiProperty({ description: 'false: you looked, and it is not so' }) @IsBoolean() agrees: boolean;
  @ApiPropertyOptional({ description: 'Needed when you do not agree' }) @ValidateIf((o) => !o.agrees || o.note) @IsString() @IsNotEmpty({ message: 'Say what you saw.' }) @MaxLength(500) @Transform(trim) note?: string;
}
export class DecideLossDto {
  @ApiProperty() @IsBoolean() approve: boolean;
  @ApiPropertyOptional({ description: 'Needed to refuse' }) @ValidateIf((o) => !o.approve || o.note) @IsString() @IsNotEmpty({ message: 'Say why you refuse it.' }) @MaxLength(500) @Transform(trim) note?: string;
}
export class ListLossesQuery {
  @ApiPropertyOptional({ enum: SHOW, description: 'mine = waiting for you; open = not decided yet' }) @IsOptional() @IsIn(SHOW) show?: (typeof SHOW)[number];
  @ApiPropertyOptional({ enum: TYPES }) @IsOptional() @IsIn(TYPES) type?: AdjustmentType;
  @ApiPropertyOptional() @IsOptional() @IsUUID() locationId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit: number = 20;
}
export class LossSummaryQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
}
