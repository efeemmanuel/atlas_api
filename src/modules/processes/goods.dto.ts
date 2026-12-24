/** Request DTOs for the counts of a process. */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsDateString, IsIn, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { Payer, PAYERS } from './goods.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const blankToNull = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || null : value);

export class CountedLineDto {
  @ApiProperty() @IsUUID()
  productId: string;

  @ApiProperty({ example: 98 }) @IsNumber({ maxDecimalPlaces: 3 }, { message: 'Enter how many you counted. Nothing there is 0.' }) @Min(0, { message: "A count can't be below zero." }) @Max(99_999_999)
  quantity: number;

  @ApiPropertyOptional({ example: 'B2311', description: 'Goods coming in, for products with batches' }) @IsOptional() @IsString() @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() || undefined : value))
  @Matches(/^[A-Z0-9/._-]{1,50}$/, { message: 'Batch number must be 1 to 50 letters, numbers, / . _ or -.' })
  batchNumber?: string;

  @ApiPropertyOptional({ example: '2027-06-30' }) @IsOptional() @IsDateString({ strict: true }, { message: 'The expiry date must be a date like 2027-06-30.' })
  expiresAt?: string;
}
export class CountDto {
  @ApiProperty({ type: [CountedLineDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => CountedLineDto)
  lines: CountedLineDto[];

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(blankToNull)
  note?: string | null;
}
export class ApproveCountDto {
  @ApiPropertyOptional({ description: 'Needed when the count differs from what was expected' }) @IsOptional() @IsString() @MaxLength(500) @Transform(blankToNull)
  gapReason?: string | null;

  @ApiPropertyOptional({ enum: PAYERS, description: 'Who pays for what is missing' }) @IsOptional() @IsIn(PAYERS)
  payer?: Payer;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(150) @Transform(blankToNull)
  payerName?: string | null;

  @ApiPropertyOptional() @IsOptional() @ValidateIf((_, v) => v !== null) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(999_999_999_999)
  payAmount?: number | null;
}
export class WhyDto {
  @ApiProperty() @IsString() @MinLength(2, { message: 'Say why.' }) @MaxLength(500) @Transform(trim)
  why: string;
}
export class MoveLineDto {
  @ApiProperty() @IsUUID()
  productId: string;
  @ApiProperty() @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001, { message: 'Enter how many to move.' }) @Max(99_999_999)
  quantity: number;
}
export class MoveDto {
  @ApiProperty() @IsUUID()
  fromLocationId: string;
  @ApiProperty() @IsUUID()
  toLocationId: string;
  @ApiProperty({ type: [MoveLineDto] }) @IsArray() @ArrayMinSize(1, { message: 'Add at least one product.' }) @ArrayMaxSize(200) @ArrayUnique((l: MoveLineDto) => l?.productId) @ValidateNested({ each: true }) @Type(() => MoveLineDto)
  lines: MoveLineDto[];
}
export class JoinDto {
  @ApiProperty() @IsUUID()
  runId: string;
}
export class RestDto {
  @ApiProperty() @IsUUID()
  orderId: string;
}
export class CloseDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(blankToNull)
  note?: string | null;
}
export class PaidDto {
  @ApiProperty() @IsBoolean()
  paid: boolean;
}
