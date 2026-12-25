import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Length, Max, MaxLength, Min } from 'class-validator';
import { CONSENT_KINDS, ConsentKind } from './consent.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class AgreeDto {
  @ApiProperty({ description: 'The version that was shown' }) @IsInt() @Min(0) version: number;
}

export class PublishDto {
  @ApiProperty() @IsString() @Transform(trim) @Length(2, 150, { message: 'Give it a heading.' }) title: string;
  @ApiProperty() @IsString() @Transform(trim) @Length(20, 40_000, { message: 'Write what people agree to.' }) body: string;
  @ApiPropertyOptional({ description: 'What is different, for whoever agreed before' }) @IsOptional() @IsString() @Transform(trim) @MaxLength(300) note?: string;
  @ApiProperty({ description: 'The version it follows, so two people never write over each other' }) @IsInt() @Min(0) after: number;
}

export class AgreedFilters {
  @ApiPropertyOptional({ enum: CONSENT_KINDS }) @IsOptional() @IsIn(CONSENT_KINDS) kind?: ConsentKind;
  @ApiPropertyOptional({ description: 'Name of a person or business' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(100) q?: string;
}
export class ListAgreedQuery extends AgreedFilters {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @ApiPropertyOptional({ default: 20 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit: number = 20;
}
export class ExportAgreedQuery extends AgreedFilters {
  @ApiPropertyOptional({ enum: ['xlsx', 'csv'] }) @IsOptional() @IsIn(['xlsx', 'csv']) format: 'xlsx' | 'csv' = 'xlsx';
}
