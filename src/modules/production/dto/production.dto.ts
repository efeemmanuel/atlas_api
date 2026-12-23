/** Request DTOs for production receipts. */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsDateString, IsEnum, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { IncomingLineDto } from '../../inventory/dto/inventory.dto';
import { ProductionStatus } from '../production-receipt.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Product, quantity and batch details are the same as a goods receipt line. */
export class CreateProductionDto extends IncomingLineDto {
  @ApiProperty({ description: 'Where the goods go, e.g. a factory floor' }) @IsUUID()
  locationId: string;

  @ApiPropertyOptional({ example: '2026-12-23', description: 'Defaults to today; not in the future' })
  @IsOptional() @IsDateString({ strict: true }, { message: 'producedAt must be a date like 2026-12-23.' })
  producedAt?: string;

  @ApiPropertyOptional({ example: 'Night' }) @IsOptional() @IsString() @MaxLength(50) @Transform(trim)
  shift?: string;

  @ApiPropertyOptional({ example: 'Line 2' }) @IsOptional() @IsString() @MaxLength(50) @Transform(trim)
  productionLine?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) @Transform(trim)
  note?: string;
}

export class VoidProductionDto {
  @ApiPropertyOptional({ example: 'Recorded against the wrong product', description: 'Required (checked by the service)' })
  @IsOptional() @IsString() @MaxLength(500) @Transform(trim)
  reason?: string;
}

export class ListProductionQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  locationId?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  productId?: string;

  @ApiPropertyOptional({ enum: ProductionStatus }) @IsOptional() @IsEnum(ProductionStatus)
  status?: ProductionStatus;

  @ApiPropertyOptional({ example: '2026-12-01' }) @IsOptional() @IsDateString({ strict: true })
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31', description: 'Inclusive' }) @IsOptional() @IsDateString({ strict: true })
  to?: string;

  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 50, maximum: 200 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200)
  limit: number = 50;
}
