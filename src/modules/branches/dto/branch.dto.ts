/** Request DTOs for branches. */
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsEmail, IsEnum, IsInt, IsNotEmpty, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { AddressDto } from '../../settings/dto/settings.dto';
import { BranchStatus } from '../entities/branch.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateBranchDto {
  @ApiProperty({ example: 'LAG', description: '2 to 10 letters, numbers or dashes. Saved in uppercase.' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @Matches(/^[A-Z0-9-]{2,10}$/, { message: 'Branch code must be 2 to 10 letters, numbers or dashes, e.g. LAG.' })
  code: string;

  @ApiProperty({ example: 'Lagos Branch' })
  @IsString() @IsNotEmpty({ message: 'Branch name is required.' }) @MaxLength(150) @Transform(trim)
  name: string;

  @ApiPropertyOptional({ type: AddressDto })
  @IsOptional() @ValidateNested() @Type(() => AddressDto)
  address?: AddressDto;

  @ApiPropertyOptional({ example: 'Tunde Bello' })
  @IsOptional() @IsString() @MaxLength(150) @Transform(trim)
  contactName?: string;

  @ApiPropertyOptional({ example: '0803 123 4567' })
  @IsOptional() @IsString() @MaxLength(25)
  contactPhone?: string;

  @ApiPropertyOptional({ example: 'lagos@chifoods.com' })
  @IsOptional() @IsEmail({}, { message: 'Enter a valid email address.' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  contactEmail?: string;
}

/** Same fields as create, all optional. */
export class UpdateBranchDto extends PartialType(CreateBranchDto) {}

export class ListBranchesQuery {
  @ApiPropertyOptional({ description: 'Matches code or name' })
  @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  search?: string;

  @ApiPropertyOptional({ enum: BranchStatus })
  @IsOptional() @IsEnum(BranchStatus)
  status?: BranchStatus;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit: number = 20;
}
