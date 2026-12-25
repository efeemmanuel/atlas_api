/** Request DTOs for stock, batches, goods receipts and adjustments. */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsEnum, IsIn, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { AdjustmentType, ReceiptStatus } from '../entities/documents.entity';
import { MovementType } from '../entities/stock.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);
const date = { strict: true };
const MAX_LINES = 200;

class Paging {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 50, maximum: 200 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200)
  limit: number = 50;
}

// ------------------------------------------------------------------- lines

/** A line that brings new stock in: the batch is given by number and created if new. */
export class IncomingLineDto {
  @ApiProperty() @IsUUID()
  productId: string;

  @ApiProperty({ example: 100 }) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001, { message: 'Quantity must be greater than zero.' })
  quantity: number;

  @ApiPropertyOptional({ example: 850, description: 'What one unit cost. Left out when changing a draft: stays as it was' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 4 }) @Min(0, { message: "A cost can't be below zero." })
  unitCost?: number;

  @ApiPropertyOptional({ example: 'B2311', description: 'Required for batch-tracked products' })
  @IsOptional() @IsString() @Transform(upper)
  @Matches(/^[A-Z0-9/._-]{1,50}$/, { message: 'Batch number must be 1 to 50 letters, numbers, / . _ or -.' })
  batchNumber?: string;

  @ApiPropertyOptional({ example: '2026-11-01' }) @IsOptional() @IsDateString(date, { message: 'manufacturedAt must be a date like 2026-11-01.' })
  manufacturedAt?: string;

  @ApiPropertyOptional({ example: '2027-06-30', description: 'Required when the product has expiry dates' })
  @IsOptional() @IsDateString(date, { message: 'expiresAt must be a date like 2027-06-30.' })
  expiresAt?: string;
}

// ----------------------------------------------------------- goods receipts

export class CreateReceiptDto {
  @ApiProperty() @IsUUID()
  locationId: string;

  @ApiPropertyOptional({ description: 'An active supplier' }) @IsOptional() @IsUUID()
  supplierPartnerId?: string;

  @ApiPropertyOptional({ example: 'DN-4471' }) @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  reference?: string;

  @ApiPropertyOptional({ example: '2026-12-23', description: 'Defaults to today; not in the future' })
  @IsOptional() @IsDateString(date, { message: 'receivedAt must be a date like 2026-12-23.' })
  receivedAt?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) @Transform(trim)
  note?: string;

  @ApiProperty({ type: [IncomingLineDto] })
  @IsArray() @ArrayMinSize(1, { message: 'Add at least one line.' }) @ArrayMaxSize(MAX_LINES)
  @ValidateNested({ each: true }) @Type(() => IncomingLineDto)
  lines: IncomingLineDto[];
}

/** Draft only. `lines`, if sent, replaces all lines. */
export class UpdateReceiptDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  locationId?: string;

  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsUUID()
  supplierPartnerId?: string | null;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  reference?: string;

  @ApiPropertyOptional() @IsOptional() @IsDateString(date)
  receivedAt?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) @Transform(trim)
  note?: string;

  @ApiPropertyOptional({ type: [IncomingLineDto] })
  @IsOptional() @IsArray() @ArrayMinSize(1, { message: 'Add at least one line.' }) @ArrayMaxSize(MAX_LINES)
  @ValidateNested({ each: true }) @Type(() => IncomingLineDto)
  lines?: IncomingLineDto[];
}

export class VoidReceiptDto {
  @ApiPropertyOptional({ example: 'Entered against the wrong warehouse' })
  @IsOptional() @IsString() @MaxLength(500) @Transform(trim)
  reason?: string;
}

export class ListReceiptsQuery extends Paging {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  locationId?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  supplierPartnerId?: string;

  @ApiPropertyOptional({ enum: ReceiptStatus }) @IsOptional() @IsEnum(ReceiptStatus)
  status?: ReceiptStatus;
}

// -------------------------------------------------------------- adjustments

export class AdjustmentLineDto {
  @ApiProperty() @IsUUID()
  productId: string;

  @ApiPropertyOptional({ description: 'Required for batch-tracked products (an existing batch)' })
  @IsOptional() @IsUUID()
  batchId?: string;

  @ApiPropertyOptional({ example: 5, description: 'damage / loss / found: how many (always positive)' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001, { message: 'Quantity must be greater than zero.' })
  quantity?: number;

  @ApiPropertyOptional({ example: 42, description: 'count: what was counted (0 allowed)' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 3 }) @Min(0)
  countedQuantity?: number;
}

/** One product at one warehouse, for a business that keeps no separate stock records. */
export class PutRightDto extends AdjustmentLineDto {
  @ApiProperty() @IsUUID()
  locationId: string;

  @ApiProperty({ enum: [AdjustmentType.COUNT, AdjustmentType.DAMAGE, AdjustmentType.LOSS] }) @IsIn([AdjustmentType.COUNT, AdjustmentType.DAMAGE, AdjustmentType.LOSS], { message: 'type must be count, damage or loss.' })
  type: AdjustmentType;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) @Transform(trim)
  note?: string;
}
export class CreateAdjustmentDto {
  @ApiProperty() @IsUUID()
  locationId: string;

  @ApiProperty({ enum: [AdjustmentType.COUNT, AdjustmentType.DAMAGE, AdjustmentType.LOSS, AdjustmentType.FOUND] })
  @IsIn([AdjustmentType.COUNT, AdjustmentType.DAMAGE, AdjustmentType.LOSS, AdjustmentType.FOUND], {
    message: 'type must be count, damage, loss or found.',
  })
  type: AdjustmentType;

  @ApiPropertyOptional({ description: 'From GET /adjustment-reasons (required; checked by the service)' })
  @IsOptional() @IsUUID()
  reasonId?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) @Transform(trim)
  note?: string;

  @ApiProperty({ type: [AdjustmentLineDto] })
  @IsArray() @ArrayMinSize(1, { message: 'Add at least one line.' }) @ArrayMaxSize(MAX_LINES)
  @ValidateNested({ each: true }) @Type(() => AdjustmentLineDto)
  lines: AdjustmentLineDto[];
}

export class OpeningBalancesDto {
  @ApiProperty() @IsUUID()
  locationId: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) @Transform(trim)
  note?: string;

  @ApiProperty({ type: [IncomingLineDto] })
  @IsArray() @ArrayMinSize(1, { message: 'Add at least one line.' }) @ArrayMaxSize(1000)
  @ValidateNested({ each: true }) @Type(() => IncomingLineDto)
  lines: IncomingLineDto[];
}

export class ListAdjustmentsQuery extends Paging {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  locationId?: string;

  @ApiPropertyOptional({ enum: AdjustmentType }) @IsOptional() @IsEnum(AdjustmentType)
  type?: AdjustmentType;
}

export class CreateReasonDto {
  @ApiProperty({ example: 'Rodent damage' })
  @IsString() @IsNotEmpty({ message: 'Name is required.' }) @MaxLength(80) @Transform(trim)
  name: string;
}

export class UpdateReasonDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @IsNotEmpty() @MaxLength(80) @Transform(trim)
  name?: string;

  @ApiPropertyOptional() @IsOptional() @IsBoolean()
  isActive?: boolean;
}

// -------------------------------------------------------------------- reads

export class StockQuery extends Paging {
  @ApiPropertyOptional({ description: 'Product name or SKU' }) @IsOptional() @IsString() @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ enum: ['expired', 'expiring', 'recalled'], description: 'expiring: within 30 days' }) @IsOptional() @IsIn(['expired', 'expiring', 'recalled'])
  flag?: 'expired' | 'expiring' | 'recalled';

  @ApiPropertyOptional({ enum: ['product', 'available_asc', 'available_desc', 'expiry'] }) @IsOptional() @IsIn(['product', 'available_asc', 'available_desc', 'expiry'])
  sort?: 'product' | 'available_asc' | 'available_desc' | 'expiry';

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  locationId?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  productId?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  batchId?: string;

  @ApiPropertyOptional({ description: "Only products at or below their reorder level at a location" })
  @IsOptional() @Transform(({ value }) => value === true || value === 'true') @IsBoolean()
  lowStock?: boolean;

  @ApiPropertyOptional({ description: 'Include rows with nothing on hand' })
  @IsOptional() @Transform(({ value }) => value === true || value === 'true') @IsBoolean()
  includeEmpty?: boolean;
}

export class SummaryQuery {
  @ApiProperty() @IsUUID()
  productId: string;
}

export class MovementsQuery extends Paging {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  productId?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  locationId?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  batchId?: string;

  @ApiPropertyOptional({ enum: MovementType }) @IsOptional() @IsEnum(MovementType)
  type?: MovementType;

  @ApiPropertyOptional({ example: '2026-12-01' }) @IsOptional() @IsDateString(date)
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31', description: 'Inclusive' }) @IsOptional() @IsDateString(date)
  to?: string;
}

export class SuggestBatchQuery {
  @ApiProperty() @IsUUID()
  productId: string;

  @ApiProperty() @IsUUID()
  locationId: string;

  @ApiProperty({ example: 30 }) @Type(() => Number) @IsNumber() @Min(0.001)
  quantity: number;
}

export class BatchesQuery extends Paging {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  productId?: string;

  @ApiPropertyOptional({ example: '2027-01-31', description: 'Batches expiring on or before this date (expired included)' })
  @IsOptional() @IsDateString(date)
  expiringBefore?: string;
}

export class RecallDto {
  @ApiProperty({ example: 'Supplier recall notice 12/2026' })
  @IsString() @IsNotEmpty({ message: 'Give a reason for the recall.' }) @MaxLength(500) @Transform(trim)
  reason: string;
}

export class VerifyQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  locationId?: string;
}

export class StockOverviewQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  locationId?: string;
}
