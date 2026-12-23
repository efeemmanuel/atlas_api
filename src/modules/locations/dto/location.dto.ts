/** Request DTOs for locations. */
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsEnum, IsInt, IsLatitude, IsLongitude, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { AddressDto } from '../../settings/dto/settings.dto';
import { LocationStatus, LocationType } from '../entities/location.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateLocationDto {
  @ApiProperty() @IsUUID()
  branchId: string;

  @ApiProperty({ example: 'LAG-WH1', description: '2 to 20 letters, numbers or dashes. Saved in uppercase.' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @Matches(/^[A-Z0-9-]{2,20}$/, { message: 'Location code must be 2 to 20 letters, numbers or dashes, e.g. LAG-WH1.' })
  code: string;

  @ApiProperty({ example: 'Lagos Main Warehouse' })
  @IsString() @IsNotEmpty({ message: 'Location name is required.' }) @MaxLength(150) @Transform(trim)
  name: string;

  @ApiProperty({ enum: LocationType })
  @IsEnum(LocationType)
  type: LocationType;

  @ApiPropertyOptional({ description: 'Required for third_party_warehouse: the partner who runs it' })
  @IsOptional() @IsUUID()
  operatorPartnerId?: string;

  @ApiPropertyOptional({ type: AddressDto })
  @IsOptional() @ValidateNested() @Type(() => AddressDto)
  address?: AddressDto;

  @ApiPropertyOptional({ example: 6.4541 }) @IsOptional() @IsLatitude()
  latitude?: number;

  @ApiPropertyOptional({ example: 3.3947 }) @IsOptional() @IsLongitude()
  longitude?: number;

  @ApiPropertyOptional({ example: 'Emeka Obi' }) @IsOptional() @IsString() @MaxLength(150) @Transform(trim)
  contactName?: string;

  @ApiPropertyOptional({ example: '0803 123 4567' }) @IsOptional() @IsString() @MaxLength(25)
  contactPhone?: string;
}

/** Same fields as create, all optional. */
export class UpdateLocationDto extends PartialType(CreateLocationDto) {}

export class ListLocationsQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;

  @ApiPropertyOptional({ enum: LocationType }) @IsOptional() @IsEnum(LocationType)
  type?: LocationType;

  @ApiPropertyOptional({ enum: LocationStatus }) @IsOptional() @IsEnum(LocationStatus)
  status?: LocationStatus;

  @ApiPropertyOptional({ description: 'Matches code or name' })
  @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  q?: string;

  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit: number = 20;
}
