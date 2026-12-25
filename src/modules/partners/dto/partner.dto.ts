/** Request DTOs for partners (customers and suppliers) and their addresses. */
import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsISO31661Alpha2,
  IsLatitude,
  IsLongitude,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { AddressType, PartnerStatus, PartnerTier, PartnerType, UPDATES_BY, UpdatesBy } from '../entities/partner.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const lower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);
const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);

// ---------------------------------------------------------------- addresses

export class CreateAddressDto {
  @ApiProperty({ enum: AddressType })
  @IsEnum(AddressType)
  type: AddressType;

  @ApiPropertyOptional({ example: 'Ikeja shop' })
  @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  label?: string;

  @ApiProperty({ example: '14 Allen Avenue' })
  @IsString() @IsNotEmpty({ message: 'Address line 1 is required.' }) @MaxLength(200) @Transform(trim)
  line1: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) @Transform(trim)
  line2?: string;

  @ApiPropertyOptional({ example: 'Ikeja' }) @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  city?: string;

  @ApiPropertyOptional({ example: 'Lagos' }) @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  state?: string;

  @ApiPropertyOptional({ example: 'NG', description: "Defaults to the business's country" })
  @IsOptional() @IsISO31661Alpha2({ message: 'Country must be a two-letter code, e.g. NG.' }) @Transform(upper)
  country?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) @Transform(trim)
  postalCode?: string;

  @ApiPropertyOptional({ example: 6.6018 }) @IsOptional() @IsLatitude()
  latitude?: number;

  @ApiPropertyOptional({ example: 3.3515 }) @IsOptional() @IsLongitude()
  longitude?: number;

  @ApiPropertyOptional({ example: 'Mama Ngozi' }) @IsOptional() @IsString() @MaxLength(150) @Transform(trim)
  contactName?: string;

  @ApiPropertyOptional({ example: '0803 123 4567' }) @IsOptional() @IsString() @MaxLength(25)
  contactPhone?: string;

  @ApiPropertyOptional({ description: 'Make this the default address of its type' })
  @IsOptional() @IsBoolean()
  isDefault?: boolean;
}

/** The type can't change; everything else can. */
export class UpdateAddressDto extends PartialType(OmitType(CreateAddressDto, ['type'] as const)) {}

// ----------------------------------------------------------------- partners

export class CreatePartnerDto {
  @ApiProperty({ example: 'Mama Ngozi Stores' })
  @IsString() @IsNotEmpty({ message: 'Name is required.' }) @MaxLength(200) @Transform(trim)
  name: string;

  @ApiPropertyOptional({ enum: PartnerType, default: PartnerType.BUSINESS })
  @IsOptional() @IsEnum(PartnerType)
  type?: PartnerType;

  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean()
  isCustomer?: boolean;

  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean()
  isSupplier?: boolean;

  @ApiPropertyOptional({ enum: PartnerTier }) @IsOptional() @IsEnum(PartnerTier)
  tier?: PartnerTier;

  @ApiPropertyOptional({ example: 'Ngozi Eze' }) @IsOptional() @IsString() @MaxLength(150) @Transform(trim)
  contactPerson?: string;

  @ApiPropertyOptional({ example: 'orders@mamangozi.ng' })
  @IsOptional() @IsEmail({}, { message: 'Enter a valid email address.' }) @Transform(lower)
  email?: string;

  @ApiPropertyOptional({ example: '0803 123 4567' }) @IsOptional() @IsString() @MaxLength(25)
  phone?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) @Transform(trim)
  taxId?: string;

  @ApiPropertyOptional({ enum: [...UPDATES_BY, 'none'], description: "How they hear about deliveries; null = the business's usual way" })
  @IsOptional() @IsIn([...UPDATES_BY, 'none'], { message: 'Choose email, SMS, WhatsApp or no messages.' })
  updatesBy?: UpdatesBy | 'none' | null;

  @ApiPropertyOptional({ description: 'The customer agreed to get news and offers by email' }) @IsOptional() @IsBoolean()
  newsAgreed?: boolean;

  @ApiPropertyOptional({ description: 'Home branch (for filtering)' }) @IsOptional() @IsUUID()
  branchId?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000)
  notes?: string;

  @ApiPropertyOptional({ type: [CreateAddressDto] })
  @IsOptional() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => CreateAddressDto)
  addresses?: CreateAddressDto[];

  @ApiPropertyOptional({ description: 'Save even if the phone or email is already used (after PARTNER_POSSIBLE_DUPLICATE)' })
  @IsOptional() @IsBoolean()
  confirmDuplicate?: boolean;
}

/** Same fields as create (except addresses, which have their own routes), all optional. */
export class UpdatePartnerDto extends PartialType(OmitType(CreatePartnerDto, ['addresses'] as const)) {}

export class CheckDuplicateDto {
  @ApiPropertyOptional() @IsOptional() @IsEmail() @Transform(lower)
  email?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(25)
  phone?: string;
}

export class ListPartnersQuery {
  @ApiPropertyOptional({ enum: ['name', 'newest', 'code'] }) @IsOptional() @IsIn(['name', 'newest', 'code'])
  sort?: string;

  @ApiPropertyOptional({ enum: ['customer', 'supplier'] })
  @IsOptional() @IsIn(['customer', 'supplier'])
  role?: 'customer' | 'supplier';

  @ApiPropertyOptional({ enum: PartnerTier }) @IsOptional() @IsEnum(PartnerTier)
  tier?: PartnerTier;

  @ApiPropertyOptional({ enum: PartnerStatus }) @IsOptional() @IsEnum(PartnerStatus)
  status?: PartnerStatus;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;

  @ApiPropertyOptional({ description: 'Matches name, code, phone or email' })
  @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  q?: string;

  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit: number = 20;
}
