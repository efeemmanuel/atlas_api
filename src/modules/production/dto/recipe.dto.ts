/** Request DTOs for recipes. */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { RECIPE_STATUSES, RecipeStatus } from '../recipe.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const PLACES = { maxDecimalPlaces: 3 };

export class RecipeLineDto {
  @ApiProperty() @IsUUID() productId: string;
  @ApiProperty({ example: 25 }) @IsNumber(PLACES, { message: 'Enter how much is needed, with at most 3 decimals.' }) @Min(0.001, { message: 'Each material needs a quantity above zero.' }) @Max(99_999_999) quantity: number;
  @ApiPropertyOptional({ example: 1.5, description: 'Normal loss in percent, on top of the quantity' }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(50, { message: "Normal loss can't be more than 50%." }) waste?: number;
}

export class SendRecipeDto {
  @ApiProperty() @IsUUID() productId: string;
  @ApiProperty({ example: 100, description: 'How many units the materials make' }) @IsNumber(PLACES) @Min(0.001, { message: 'Say how many units it makes.' }) @Max(99_999_999) makes: number;
  @ApiPropertyOptional({ example: 2, description: 'Percent that real use may differ before it needs a reason' }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(25, { message: "The allowed difference can't be more than 25%." }) allowance?: number;
  @ApiProperty({ type: [RecipeLineDto] }) @IsArray() @ArrayMinSize(1, { message: 'Add at least one material.' }) @ArrayMaxSize(60) @ArrayUnique((x: RecipeLineDto) => x?.productId, { message: 'Each material can be on the recipe once.' }) @ValidateNested({ each: true }) @Type(() => RecipeLineDto) lines: RecipeLineDto[];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) @Transform(trim) note?: string;
}

export class DecideRecipeDto {
  @ApiProperty() @IsBoolean() approve: boolean;
  @ApiPropertyOptional({ description: 'Required when refusing' }) @IsOptional() @IsString() @MaxLength(500) @Transform(trim) note?: string;
}
export class RetireRecipeDto {
  @ApiProperty() @IsString() @Transform(trim) @MaxLength(500) reason: string;
}

export class ListRecipesQuery {
  @ApiPropertyOptional({ description: "Matches the product's name or SKU" }) @IsOptional() @IsString() @MaxLength(100) @Transform(trim) search?: string;
  @ApiPropertyOptional({ enum: RECIPE_STATUSES, description: 'Left out: in use and waiting' }) @IsOptional() @IsIn(RECIPE_STATUSES) status?: RecipeStatus;
  @ApiPropertyOptional() @IsOptional() @IsUUID() productId?: string;
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @ApiPropertyOptional({ default: 20, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit: number = 20;
}
export class NeedsQuery {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber(PLACES) @Min(0) quantity?: number;
  @ApiPropertyOptional({ description: 'Where the materials are taken from' }) @IsOptional() @IsUUID() locationId?: string;
}
