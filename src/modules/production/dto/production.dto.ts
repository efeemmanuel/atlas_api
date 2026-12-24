/** Request DTOs for production receipts. */
import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsDateString, IsEnum, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { IncomingLineDto } from '../../inventory/dto/inventory.dto';
import { ProductionStatus } from '../production-receipt.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** What was really used of one material on the recipe. */
export class UsedMaterialDto {
  @ApiProperty() @IsUUID() productId: string;
  @ApiProperty({ example: 25.5 }) @IsNumber({ maxDecimalPlaces: 3 }, { message: 'Enter what was used, with at most 3 decimals.' }) @Min(0) @Max(99_999_999) quantity: number;
  @ApiPropertyOptional({ example: 'One bag was torn', description: 'Needed when it is further from the recipe than allowed' }) @IsOptional() @IsString() @MaxLength(300) @Transform(trim) reason?: string;
}

/** Product, quantity and batch details are the same as a goods receipt line. */
export class CreateProductionDto extends OmitType(IncomingLineDto, ['unitCost'] as const) {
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

  @ApiPropertyOptional({ type: [UsedMaterialDto], description: "What was really used. A material left out counts as the recipe says. Ignored for a product without a recipe" })
  @IsOptional() @IsArray() @ArrayMaxSize(60) @ArrayUnique((x: UsedMaterialDto) => x?.productId) @ValidateNested({ each: true }) @Type(() => UsedMaterialDto)
  materials?: UsedMaterialDto[];

  @ApiPropertyOptional({ description: 'Where the materials are taken from. Defaults to where the goods go' }) @IsOptional() @IsUUID()
  materialsLocationId?: string;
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
