/** Request DTOs for trips. */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min, ValidateNested } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const MOST = 1_000_000_000;

class AnswerItemDto {
  @ApiProperty({ example: 'Tyres' }) @IsString() @MaxLength(60) name: string;
  @ApiProperty() @IsBoolean() ok: boolean;
}
export class CheckDto {
  @ApiProperty({ type: [AnswerItemDto] }) @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => AnswerItemDto) items: AnswerItemDto[];
  @ApiPropertyOptional({ example: 'Left back tyre is flat' }) @IsOptional() @IsString() @MaxLength(500) @Transform(trim) note?: string;
  @ApiPropertyOptional({ example: 84200, description: 'What the odometer says now' }) @IsOptional() @IsInt() @Min(0) @Max(5_000_000) km?: number;
}
export class NoteDto {
  @ApiProperty({ example: 'Checked by the mechanic, safe to drive' }) @IsString() @Length(3, 300) @Transform(trim) note: string;
}
export class SealDto {
  @ApiProperty({ example: 'NG 448812' }) @IsString() @Length(2, 40) @Transform(trim) number: string;
  @ApiProperty() @IsUUID() photoId: string;
}
export class ReadingDto {
  @ApiProperty({ enum: ['start', 'end'] }) @IsIn(['start', 'end']) kind: 'start' | 'end';
  @ApiProperty({ example: 84200 }) @IsInt() @Min(0) @Max(5_000_000) km: number;
}
export class SpentDto {
  @ApiProperty({ example: 25000 }) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01, { message: 'The amount must be above zero.' }) @Max(MOST) amount: number;
  @ApiProperty({ description: 'What it was for: one of the cost types' }) @IsUUID() costTypeId: string;
  @ApiPropertyOptional({ example: 40, description: 'Fuel: how many litres' }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.1) @Max(5000) litres?: number;
  @ApiPropertyOptional({ description: 'The receipt. The driver always needs one' }) @IsOptional() @IsUUID() photoId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) @Transform(trim) note?: string;
  @ApiPropertyOptional({ example: '2026-12-25', description: 'Default: today' }) @IsOptional() @IsDateString({ strict: true }) spentOn?: string;
}
export class MoneyDto {
  @ApiProperty({ enum: ['given', 'back'] }) @IsIn(['given', 'back']) kind: 'given' | 'back';
  @ApiProperty({ example: 50000 }) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01, { message: 'The amount must be above zero.' }) @Max(MOST) amount: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) @Transform(trim) note?: string;
}
export class DecideDto {
  @ApiProperty() @IsBoolean() ok: boolean;
  @ApiPropertyOptional({ description: 'Needed when refused' }) @IsOptional() @IsString() @MaxLength(300) @Transform(trim) note?: string;
}
export class TakeBackDto {
  @ApiProperty() @IsUUID() shipmentId: string;
}
export class PriceDto {
  @ApiPropertyOptional({ nullable: true, example: 150000, description: 'What the customer pays for this delivery' }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(MOST) charge?: number | null;
  @ApiPropertyOptional({ nullable: true, example: 10000, description: 'What the customer pays for the waiting' }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(MOST) waitingCharge?: number | null;
}
