/** Request DTOs for products, categories and units. */
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import { ProductStatus } from '../entities/product.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);

// ----------------------------------------------------------------- products

export class CreateProductDto {
  @ApiProperty({ example: 'IND-40', description: 'Letters, numbers, dot, dash or underscore. Saved in uppercase.' })
  @Transform(upper)
  @Matches(/^[A-Z0-9._-]{1,40}$/, { message: 'SKU must be 1 to 40 letters, numbers, dots, dashes or underscores, e.g. IND-40.' })
  sku: string;

  @ApiProperty({ example: 'Indomie 40-pack' })
  @IsString() @IsNotEmpty({ message: 'Product name is required.' }) @MaxLength(200) @Transform(trim)
  name: string;

  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(1000) @Transform(trim)
  description?: string;

  @ApiPropertyOptional({ enum: ['goods', 'material'], default: 'goods', description: 'material: raw material or packaging' })
  @IsOptional() @IsIn(['goods', 'material'])
  kind?: 'goods' | 'material';

  @ApiPropertyOptional()
  @IsOptional() @IsUUID('all', { message: 'categoryId must be a valid ID.' })
  categoryId?: string;

  @ApiProperty({ example: 'CTN', description: 'See GET /units.' })
  @Transform(upper) @IsString() @IsNotEmpty({ message: 'Unit is required.' }) @MaxLength(10)
  unitCode: string;

  @ApiPropertyOptional({ example: '6154000123456' })
  @IsOptional() @IsString() @MaxLength(50) @Transform(trim)
  barcode?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional() @IsBoolean()
  isBatchTracked?: boolean;

  @ApiPropertyOptional({ default: false, description: 'Only allowed when batch-tracked.' })
  @IsOptional() @IsBoolean()
  hasExpiry?: boolean;

  @ApiPropertyOptional({ example: 50 })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 3 }, { message: 'Reorder level must be a number.' }) @Min(0)
  reorderLevel?: number;

  @ApiPropertyOptional({ example: 12.5, description: 'Kilograms per unit' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 3 }, { message: 'Weight must be a number.' }) @Min(0)
  weightKg?: number;

  @ApiPropertyOptional({ example: 0.04, description: 'Cubic metres per unit' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 4 }, { message: 'Volume must be a number.' }) @Min(0)
  volumeM3?: number;
}

/** Same fields as create, all optional. Send null to clear an optional field. */
export class UpdateProductDto extends PartialType(CreateProductDto) {}

export class PriceDto {
  @ApiProperty() @IsUUID() id: string;
  @ApiProperty({ nullable: true, description: 'null = no price' }) @ValidateIf((_, v) => v !== null) @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Enter a price, with at most 2 decimals.' }) @Min(0, { message: "A price can't be below zero." }) @Max(99_999_999_999) price: number | null;
}
export class CostDto {
  @ApiProperty() @IsUUID() id: string;
  @ApiProperty({ nullable: true, description: 'null = not known' }) @ValidateIf((_, v) => v !== null) @IsNumber({ maxDecimalPlaces: 4 }, { message: 'Enter what one unit cost.' }) @Min(0, { message: "A cost can't be below zero." }) @Max(99_999_999_999) cost: number | null;
}
export class SetCostsDto {
  @ApiProperty({ type: [CostDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ArrayUnique((x: CostDto) => x?.id) @ValidateNested({ each: true }) @Type(() => CostDto) costs: CostDto[];
}
export class SetPricesDto {
  @ApiProperty({ type: [PriceDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ArrayUnique((x: PriceDto) => x?.id) @ValidateNested({ each: true }) @Type(() => PriceDto) prices: PriceDto[];
}

export class ListProductsQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20)
  unitCode?: string;

  @ApiPropertyOptional({ enum: ['batch', 'expiry', 'no_reorder', 'no_price', 'no_cost'], description: 'batch-tracked, has expiry dates, no reorder level, no price or no cost price set' }) @IsOptional() @IsIn(['batch', 'expiry', 'no_reorder', 'no_price', 'no_cost'])
  trait?: 'batch' | 'expiry' | 'no_reorder' | 'no_price' | 'no_cost';

  @ApiPropertyOptional({ enum: ['goods', 'material'] }) @IsOptional() @IsIn(['goods', 'material'])
  kind?: 'goods' | 'material';

  @ApiPropertyOptional({ enum: ['name', 'newest', 'sku'] }) @IsOptional() @IsIn(['name', 'newest', 'sku'])
  sort?: 'name' | 'newest' | 'sku';

  @ApiPropertyOptional({ description: 'Matches name, SKU or barcode' })
  @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  search?: string;

  @ApiPropertyOptional()
  @IsOptional() @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({ enum: ProductStatus })
  @IsOptional() @IsEnum(ProductStatus)
  status?: ProductStatus;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit: number = 20;
}

// --------------------------------------------------------------- categories

export class CreateCategoryDto {
  @ApiProperty({ example: 'Noodles' })
  @IsString() @IsNotEmpty({ message: 'Category name is required.' }) @MaxLength(100) @Transform(trim)
  name: string;

  @ApiPropertyOptional({ description: 'Parent category, for a sub-category' })
  @IsOptional() @IsUUID()
  parentId?: string;
}

export class UpdateCategoryDto {
  @ApiPropertyOptional()
  @IsOptional() @IsString() @IsNotEmpty({ message: 'Category name cannot be blank.' }) @MaxLength(100) @Transform(trim)
  name?: string;

  @ApiPropertyOptional({ nullable: true, description: 'null makes it a top-level category' })
  @IsOptional() @IsUUID()
  parentId?: string | null;

  @ApiPropertyOptional()
  @IsOptional() @IsBoolean()
  isActive?: boolean;
}

// -------------------------------------------------------------------- units

export class CreateUnitDto {
  @ApiProperty({ example: 'BAG50' })
  @Transform(upper)
  @Matches(/^[A-Z0-9]{1,10}$/, { message: 'Unit code must be 1 to 10 letters or numbers, e.g. BAG50.' })
  code: string;

  @ApiProperty({ example: 'Bag (50kg)' })
  @IsString() @IsNotEmpty({ message: 'Unit name is required.' }) @MaxLength(50) @Transform(trim)
  name: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional() @IsBoolean()
  allowsDecimals?: boolean;
}

/** The code can't change: products refer to it. */
export class UpdateUnitDto {
  @ApiPropertyOptional()
  @IsOptional() @IsString() @IsNotEmpty({ message: 'Unit name cannot be blank.' }) @MaxLength(50) @Transform(trim)
  name?: string;

  @ApiPropertyOptional({ description: "Can't be turned off while products use the unit" })
  @IsOptional() @IsBoolean()
  allowsDecimals?: boolean;
}
