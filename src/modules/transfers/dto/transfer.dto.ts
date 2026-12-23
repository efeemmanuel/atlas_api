/** Request DTOs for transfers. */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsEnum, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { TransferStatus } from '../transfer.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const MAX_LINES = 200;

export class TransferLineDto {
  @ApiProperty() @IsUUID()
  productId: string;

  @ApiProperty({ example: 60 }) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001, { message: 'Quantity must be greater than zero.' })
  quantity: number;

  @ApiPropertyOptional({ description: 'Batch-tracked products: required by confirm (see GET /stock/suggest-batch)' })
  @IsOptional() @IsUUID()
  batchId?: string;

  @ApiPropertyOptional({ description: 'Needed when the batch is not the first to expire' })
  @IsOptional() @IsString() @MaxLength(500) @Transform(trim)
  batchOverrideReason?: string;
}

export class CreateTransferDto {
  @ApiProperty() @IsUUID()
  sourceLocationId: string;

  @ApiProperty() @IsUUID()
  destinationLocationId: string;

  @ApiPropertyOptional({ example: '2026-12-27' }) @IsOptional() @IsDateString({ strict: true })
  expectedArrivalAt?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) @Transform(trim)
  note?: string;

  @ApiProperty({ type: [TransferLineDto] })
  @IsArray() @ArrayMinSize(1, { message: 'Add at least one line.' }) @ArrayMaxSize(MAX_LINES)
  @ValidateNested({ each: true }) @Type(() => TransferLineDto)
  lines: TransferLineDto[];
}

/** Draft only. `lines`, if sent, replaces all lines. */
export class UpdateTransferDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  sourceLocationId?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  destinationLocationId?: string;

  @ApiPropertyOptional() @IsOptional() @IsDateString({ strict: true })
  expectedArrivalAt?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) @Transform(trim)
  note?: string;

  @ApiPropertyOptional({ type: [TransferLineDto] })
  @IsOptional() @IsArray() @ArrayMinSize(1, { message: 'Add at least one line.' }) @ArrayMaxSize(MAX_LINES)
  @ValidateNested({ each: true }) @Type(() => TransferLineDto)
  lines?: TransferLineDto[];
}

export class DispatchLineDto {
  @ApiProperty() @IsUUID()
  lineId: string;

  @ApiProperty({ example: 60, description: 'Up to the requested quantity (0 = not sent)' })
  @IsNumber({ maxDecimalPlaces: 3 }) @Min(0)
  quantity: number;
}

export class DispatchTransferDto {
  @ApiPropertyOptional({ type: [DispatchLineDto], description: 'Lines left out are dispatched in full' })
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_LINES) @ValidateNested({ each: true }) @Type(() => DispatchLineDto)
  lines?: DispatchLineDto[];
}

export class ReceiveLineDto {
  @ApiProperty() @IsUUID()
  lineId: string;

  @ApiProperty({ example: 55, description: 'Up to the dispatched quantity' })
  @IsNumber({ maxDecimalPlaces: 3 }) @Min(0)
  quantity: number;

  @ApiPropertyOptional({ example: '5 cartons crushed in transit', description: 'Required when less than dispatched' })
  @IsOptional() @IsString() @MaxLength(500) @Transform(trim)
  shortfallReason?: string;
}

export class ReceiveTransferDto {
  @ApiPropertyOptional({ type: [ReceiveLineDto], description: 'Lines left out are received in full' })
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_LINES) @ValidateNested({ each: true }) @Type(() => ReceiveLineDto)
  lines?: ReceiveLineDto[];
}

export class CancelTransferDto {
  @ApiPropertyOptional({ example: 'Customer order cancelled', description: 'Required (checked by the service)' })
  @IsOptional() @IsString() @MaxLength(500) @Transform(trim)
  reason?: string;
}

export class ListTransfersQuery {
  @ApiPropertyOptional({ enum: TransferStatus }) @IsOptional() @IsEnum(TransferStatus)
  status?: TransferStatus;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  sourceLocationId?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  destinationLocationId?: string;

  @ApiPropertyOptional({ enum: ['incoming', 'outgoing'], description: 'Relative to your branches' })
  @IsOptional() @IsIn(['incoming', 'outgoing'])
  direction?: 'incoming' | 'outgoing';

  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 50, maximum: 200 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200)
  limit: number = 50;
}
