/** Request DTOs for drivers. */
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsIn, IsDateString, IsEmail, IsEnum, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, IsBooleanString } from 'class-validator';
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

  @ApiPropertyOptional({ example: 'ABC12345AA01', description: 'Saved in uppercase without spaces. Whether it is needed: settings/form-fields.ts' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.replace(/\s+/g, '').toUpperCase() : value))
  @Matches(/^[A-Z0-9/-]{4,30}$/, { message: 'Licence number must be 4 to 30 letters, numbers, dashes or slashes.' })
  licenceNumber?: string | null;

  @ApiPropertyOptional({ example: 'E' })
  @IsOptional() @IsString() @MaxLength(20) @Transform(trim)
  licenceClass?: string;

  @ApiPropertyOptional({ example: '2023-01-15' })
  @IsOptional() @IsDateString(date, { message: 'licenceIssuedAt must be a date like 2023-01-15.' })
  licenceIssuedAt?: string;

  @ApiPropertyOptional({ example: '2028-01-14' }) @IsOptional()
  @IsDateString(date, { message: 'licenceExpiresAt must be a date like 2028-01-14.' })
  licenceExpiresAt?: string | null;

  @ApiPropertyOptional({ enum: EmploymentType, default: EmploymentType.EMPLOYEE })
  @IsOptional() @IsEnum(EmploymentType)
  employmentType?: EmploymentType;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(150) @Transform(trim)
  emergencyContactName?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(25)
  emergencyContactPhone?: string;
}

/** Same fields as create, all optional. Status and availability have their own routes. */
export class UpdateDriverDto extends PartialType(CreateDriverDto) {
  /** When the form was opened (the record's updatedAt). Somebody saved since: 409 CHANGED_MEANWHILE. */
  @ApiPropertyOptional({ description: "The record's updatedAt when the form was opened" }) @IsOptional() @IsDateString()
  updatedAt?: string;
}

export class SetAvailabilityDto {
  @ApiProperty({ enum: [DriverAvailability.AVAILABLE, DriverAvailability.OFF_DUTY], description: '"on_trip" is set by deliveries' })
  @IsEnum(DriverAvailability)
  availability: DriverAvailability;
}

export class SuspendDriverDto {
  @ApiProperty({ example: 'Reckless driving report' })
  @IsOptional() // checked in the service, for a clear SUSPENSION_REASON_REQUIRED @IsString() @MaxLength(300) @Transform(trim)
  reason?: string;
}

/** Status and availability in one list, as the screen shows them. */
export const STATES = ['available', 'on_trip', 'off_duty', 'suspended', 'inactive'] as const;
export const ACTIVITY = ['week', 'month', 'idle', 'never'] as const;
/** 'a,b' or ['a','b'] → ['a','b']. */
const list = ({ value }: { value: unknown }) => (Array.isArray(value) ? value : String(value ?? '').split(',')).map((x) => String(x).trim()).filter(Boolean);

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

  // ---- more filters; lists are comma separated, and any one of a list matches

  @ApiPropertyOptional({ description: 'Several branches, e.g. id,id' }) @IsOptional() @Transform(list) @IsUUID('all', { each: true }) @ArrayMaxSize(50)
  branchIds?: string[];

  @ApiPropertyOptional({ description: 'available, on_trip, off_duty (active riders), suspended, inactive' }) @IsOptional() @Transform(list) @IsIn(STATES, { each: true })
  states?: string[];

  @ApiPropertyOptional({ enum: EmploymentType, isArray: true }) @IsOptional() @Transform(list) @IsEnum(EmploymentType, { each: true })
  employment?: EmploymentType[];

  @ApiPropertyOptional({ description: 'Licence classes, e.g. B,C,E' }) @IsOptional() @Transform(list) @IsString({ each: true }) @MaxLength(20, { each: true }) @ArrayMaxSize(20)
  licenceClasses?: string[];

  @ApiPropertyOptional({ example: '2027-01-01', description: 'Licence expires on or after' }) @IsOptional() @IsDateString(date)
  licenceFrom?: string;

  @ApiPropertyOptional({ example: '2027-06-30', description: 'Licence expires on or before' }) @IsOptional() @IsDateString(date)
  licenceTo?: string;

  @ApiPropertyOptional({ example: '2026-01-01', description: 'Added on or after' }) @IsOptional() @IsDateString(date)
  addedFrom?: string;

  @ApiPropertyOptional({ example: '2026-12-31', description: 'Added on or before' }) @IsOptional() @IsDateString(date)
  addedTo?: string;

  @ApiPropertyOptional({ enum: ACTIVITY, description: 'week: drove in the last 7 days; month: in the last 30; idle: not in 30 days, but before; never: no trip yet' })
  @IsOptional() @IsIn(ACTIVITY)
  activity?: (typeof ACTIVITY)[number];

  @ApiPropertyOptional({ description: 'At least this many deliveries in the last 30 days' }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10000)
  minTrips?: number;

  @ApiPropertyOptional({ description: 'At most this many deliveries in the last 30 days' }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10000)
  maxTrips?: number;

  @ApiPropertyOptional({ description: 'On time less than this share (%) of deliveries in the last 30 days; riders with none are left out' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  onTimeBelow?: number;

  @ApiPropertyOptional({ description: 'At least this many failed or returned deliveries in the last 30 days' }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000)
  minFailed?: number;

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
