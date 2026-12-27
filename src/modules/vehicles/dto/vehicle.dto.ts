/** Request DTOs for vehicles, documents and maintenance. */
import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsBoolean, IsDateString, IsEnum, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, IsBooleanString, ValidateIf } from 'class-validator';
import { Ownership, VehicleAvailability, VehicleStatus, VehicleType } from '../entities/vehicle.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const date = { strict: true };

// ----------------------------------------------------------------- vehicles

export class CreateVehicleDto {
  @ApiProperty() @IsUUID()
  branchId: string;

  @ApiProperty({ example: 'KJA-123-XY', description: 'Saved in uppercase' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase().replace(/\s+/g, '-') : value))
  @Matches(/^[A-Z0-9-]{3,20}$/, { message: 'Registration must be 3 to 20 letters, numbers or dashes, e.g. KJA-123-XY.' })
  registrationNumber: string;

  @ApiProperty({ enum: VehicleType }) @IsEnum(VehicleType)
  type: VehicleType;

  @ApiPropertyOptional({ example: 'Mercedes-Benz' }) @IsOptional() @IsString() @MaxLength(50) @Transform(trim)
  make?: string;

  @ApiPropertyOptional({ example: 'Actros' }) @IsOptional() @IsString() @MaxLength(50) @Transform(trim)
  model?: string;

  @ApiPropertyOptional({ example: 2019 }) @IsOptional() @IsInt() @Min(1950) @Max(2100)
  year?: number;

  @ApiPropertyOptional({ example: 'White' }) @IsOptional() @IsString() @MaxLength(30) @Transform(trim)
  colour?: string;

  @ApiPropertyOptional({ example: 20 }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  capacity?: number;

  @ApiPropertyOptional({ example: 'tonnes' }) @IsOptional() @IsString() @MaxLength(20) @Transform(trim)
  capacityUnit?: string;

  @ApiPropertyOptional({ example: 3.5, description: 'Km it should do on a litre' }) @IsOptional() @IsNumber({ maxDecimalPlaces: 1 }) @Min(0.5) @Max(99)
  kmPerLitre?: number | null;

  @ApiPropertyOptional({ enum: Ownership, default: Ownership.OWNED }) @IsOptional() @IsEnum(Ownership)
  ownership?: Ownership;

  @ApiPropertyOptional({ example: 52300 }) @IsOptional() @IsInt() @Min(0)
  odometerKm?: number;
}

/** Same fields as create, all optional. Status and availability have their own routes. */
export class UpdateVehicleDto extends PartialType(CreateVehicleDto) {
  /** When the form was opened (the record's updatedAt). Somebody saved since: 409 CHANGED_MEANWHILE. */
  @ApiPropertyOptional({ description: "The record's updatedAt when the form was opened" }) @IsOptional() @IsDateString()
  updatedAt?: string;
}

export class SetVehicleAvailabilityDto {
  @ApiProperty({ enum: [VehicleAvailability.AVAILABLE, VehicleAvailability.UNAVAILABLE], description: '"on_trip" is set by shipments' })
  @IsEnum(VehicleAvailability)
  availability: VehicleAvailability;
}

export class ListVehiclesQuery {
  @ApiPropertyOptional({ enum: ['registration', 'newest', 'odometer'] }) @IsOptional() @IsIn(['registration', 'newest', 'odometer'])
  sort?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;

  @ApiPropertyOptional({ enum: VehicleType }) @IsOptional() @IsEnum(VehicleType)
  type?: VehicleType;

  @ApiPropertyOptional({ enum: VehicleStatus }) @IsOptional() @IsEnum(VehicleStatus)
  status?: VehicleStatus;

  @ApiPropertyOptional({ enum: VehicleAvailability }) @IsOptional() @IsEnum(VehicleAvailability)
  availability?: VehicleAvailability;

  @ApiPropertyOptional({ description: 'Matches registration, code, make or model' })
  @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  q?: string;

  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit: number = 20;
}

export class AssignDriverDto {
  @ApiProperty({ nullable: true, description: 'null = nobody has it any more' }) @ValidateIf((o) => o.driverId !== null) @IsUUID()
  driverId: string | null;

  @ApiPropertyOptional({ description: 'Take the driver off the vehicle they have now' }) @IsOptional() @IsBoolean()
  move?: boolean;
}

export class AssignableVehiclesQuery {
  @ApiPropertyOptional({ description: 'Also who is out now, for planning another day' }) @IsOptional() @IsBooleanString()
  onTripToo?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;

  @ApiPropertyOptional({ example: '2026-12-24', description: 'Trip date; documents must be valid on it. Defaults to today.' })
  @IsOptional() @IsDateString(date)
  date?: string;

  @ApiPropertyOptional({ description: 'Matches registration, code, make or model' })
  @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  q?: string;

  @ApiPropertyOptional({ maximum: 100, description: 'At most this many (everyone when left out)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit?: number;
}

export class DueQuery {
  @ApiPropertyOptional({ default: 30, description: 'Services and documents due within this many days (overdue included)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(365)
  days: number = 30;

  @ApiPropertyOptional({ default: 1000, description: 'Services due within this many km' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000)
  km: number = 1000;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;
}

// ---------------------------------------------------------- document types

export class CreateDocumentTypeDto {
  @ApiProperty({ example: 'Hackney permit' })
  @IsString() @IsNotEmpty({ message: 'Name is required.' }) @MaxLength(80) @Transform(trim)
  name: string;

  @ApiPropertyOptional({ default: false, description: 'If true, a vehicle needs a valid one to take a trip' })
  @IsOptional() @IsBoolean()
  isRequired?: boolean;
}

export class UpdateDocumentTypeDto extends PartialType(CreateDocumentTypeDto) {}

// --------------------------------------------------------------- documents

export class CreateDocumentDto {
  @ApiProperty() @IsUUID()
  documentTypeId: string;

  @ApiPropertyOptional({ example: 'AXA/2026/88812' }) @IsOptional() @IsString() @MaxLength(60) @Transform(trim)
  documentNumber?: string;

  @ApiPropertyOptional({ example: '2026-01-01' }) @IsOptional() @IsDateString(date, { message: 'issuedAt must be a date like 2026-01-01.' })
  issuedAt?: string;

  @ApiProperty({ example: '2026-12-31' }) @IsDateString(date, { message: 'expiresAt must be a date like 2026-12-31.' })
  expiresAt: string;
}

/** A renewal: same fields, the type is taken from the document being replaced. */
export class ReplaceDocumentDto extends OmitType(CreateDocumentDto, ['documentTypeId'] as const) {}

// ------------------------------------------------------------- maintenance

export class CreateScheduleDto {
  @ApiProperty({ example: 'Oil change' })
  @IsString() @IsNotEmpty({ message: 'Name is required.' }) @MaxLength(100) @Transform(trim)
  name: string;

  @ApiPropertyOptional({ example: 90 }) @IsOptional() @IsInt() @Min(1) @Max(3650)
  intervalDays?: number;

  @ApiPropertyOptional({ example: 5000 }) @IsOptional() @IsInt() @Min(1) @Max(1000000)
  intervalKm?: number;

  @ApiPropertyOptional({ example: '2026-10-01', description: 'Defaults to today' })
  @IsOptional() @IsDateString(date)
  lastDoneAt?: string;

  @ApiPropertyOptional({ example: 50000, description: "Defaults to the vehicle's odometer" })
  @IsOptional() @IsInt() @Min(0)
  lastDoneKm?: number;
}

export class UpdateScheduleDto extends PartialType(CreateScheduleDto) {}

export class CreateServiceRecordDto {
  @ApiPropertyOptional({ description: 'The schedule this service completes' }) @IsOptional() @IsUUID()
  scheduleId?: string;

  @ApiProperty({ example: '2026-12-20' }) @IsDateString(date, { message: 'servicedAt must be a date like 2026-12-20.' })
  servicedAt: string;

  @ApiProperty({ example: 50000 }) @IsInt() @Min(0)
  odometerKm: number;

  @ApiProperty({ example: 'Engine oil and filter changed' })
  @IsString() @IsNotEmpty({ message: 'Describe the work done.' }) @MaxLength(1000) @Transform(trim)
  workDone: string;

  @ApiPropertyOptional({ example: 'Ikeja Motors' }) @IsOptional() @IsString() @MaxLength(150) @Transform(trim)
  workshop?: string;

  @ApiPropertyOptional({ example: 45000 }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  cost?: number;
}
