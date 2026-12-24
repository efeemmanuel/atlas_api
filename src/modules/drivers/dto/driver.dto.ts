/** Request DTOs for drivers. */
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsDateString, IsEmail, IsEnum, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, IsBooleanString } from 'class-validator';
import { DriverAvailability, DriverStatus, EmploymentType } from '../entities/driver.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const date = { strict: true };

export class CreateDriverDto {
  @ApiProperty() @IsUUID()
  branchId: string;

  @ApiProperty({ example: 'Musa Bello' })
  @IsString() @IsNotEmpty({ message: 'Full name is required.' }) @MaxLength(150) @Transform(trim)
  fullName: string;

  @ApiProperty({ example: '0803 123 4567', description: 'Delivery links are sent here' })
  @IsString() @IsNotEmpty({ message: 'Phone number is required.' }) @MaxLength(25)
  phone: string;

  @ApiPropertyOptional({ example: 'musa@example.com' })
  @IsOptional() @IsEmail({}, { message: 'Enter a valid email address.' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  email?: string;

  @ApiProperty({ example: 'ABC12345AA01', description: 'Saved in uppercase without spaces' })
  @Transform(({ value }) => (typeof value === 'string' ? value.replace(/\s+/g, '').toUpperCase() : value))
  @Matches(/^[A-Z0-9/-]{4,30}$/, { message: 'Licence number must be 4 to 30 letters, numbers, dashes or slashes.' })
  licenceNumber: string;

  @ApiPropertyOptional({ example: 'E' })
  @IsOptional() @IsString() @MaxLength(20) @Transform(trim)
  licenceClass?: string;

  @ApiPropertyOptional({ example: '2023-01-15' })
  @IsOptional() @IsDateString(date, { message: 'licenceIssuedAt must be a date like 2023-01-15.' })
  licenceIssuedAt?: string;

  @ApiProperty({ example: '2028-01-14' })
  @IsDateString(date, { message: 'licenceExpiresAt must be a date like 2028-01-14.' })
  licenceExpiresAt: string;

  @ApiPropertyOptional({ enum: EmploymentType, default: EmploymentType.EMPLOYEE })
  @IsOptional() @IsEnum(EmploymentType)
  employmentType?: EmploymentType;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(150) @Transform(trim)
  emergencyContactName?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(25)
  emergencyContactPhone?: string;
}

/** Same fields as create, all optional. Status and availability have their own routes. */
export class UpdateDriverDto extends PartialType(CreateDriverDto) {}

export class SetAvailabilityDto {
  @ApiProperty({ enum: [DriverAvailability.AVAILABLE, DriverAvailability.OFF_DUTY], description: '"on_trip" is set by shipments' })
  @IsEnum(DriverAvailability)
  availability: DriverAvailability;
}

export class SuspendDriverDto {
  @ApiProperty({ example: 'Reckless driving report' })
  @IsOptional() // checked in the service, for a clear SUSPENSION_REASON_REQUIRED @IsString() @MaxLength(300) @Transform(trim)
  reason?: string;
}

export class ListDriversQuery {
  @ApiPropertyOptional({ enum: ['name', 'newest', 'licence'] }) @IsOptional() @IsIn(['name', 'newest', 'licence'])
  sort?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;

  @ApiPropertyOptional({ enum: DriverAvailability }) @IsOptional() @IsEnum(DriverAvailability)
  availability?: DriverAvailability;

  @ApiPropertyOptional({ enum: DriverStatus }) @IsOptional() @IsEnum(DriverStatus)
  status?: DriverStatus;

  @ApiPropertyOptional({ description: 'Licences expiring within this many days (includes already expired)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(365)
  licenceExpiringWithinDays?: number;

  @ApiPropertyOptional({ description: 'Matches name, code, phone or licence number' })
  @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  q?: string;

  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit: number = 20;
}

export class AssignableQuery {
  @ApiPropertyOptional({ description: 'Also who is out now, for planning another day' }) @IsOptional() @IsBooleanString()
  onTripToo?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;

  @ApiPropertyOptional({ example: '2026-12-24', description: 'Trip date; licence must be valid on it. Defaults to today.' })
  @IsOptional() @IsDateString(date)
  date?: string;

  @ApiPropertyOptional({ description: 'Matches name, code, phone or licence number' })
  @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  q?: string;

  @ApiPropertyOptional({ maximum: 100, description: 'At most this many (everyone when left out)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit?: number;
}
