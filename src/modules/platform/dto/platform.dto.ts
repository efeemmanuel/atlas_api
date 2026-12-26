/** Request DTOs for the platform admin. */
import { ApiProperty, ApiPropertyOptional, IntersectionType, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsDateString, IsEmail, IsHexColor, IsIn, IsInt, IsISO31661Alpha2, IsISO4217CurrencyCode, IsNotEmpty, IsNumber, IsObject, IsOptional, IsString, IsTimeZone, IsUrl,
  IsUUID, Length, Matches, Max, MaxLength, Min, registerDecorator, ValidateIf, ValidateNested,
} from 'class-validator';
import { PASSWORD_MESSAGE, PASSWORD_RULE } from '../../auth/dto/auth.dto';
import { TEAM_SIZES, TeamSize } from '../../access/approvals';
import { MODEL_KEYS, MODULE_KEYS, PackKey, PACKS } from '../../settings/catalog';
import { EXTRA_KEYS, SCENE_PACKS, THEMES } from '../../settings/extras';
import { CatalogStatus } from '../entities/sector-pack.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const trimLower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);
export const PACK_ART = ['truck', 'van', 'warehouse', 'store', 'parcel'] as const;

/** { fleet: true, costs: false }: known features only, yes or no. */
function IsFeatureChanges() {
  return (target: object, propertyName: string) =>
    registerDecorator({
      target: target.constructor,
      propertyName,
      options: { message: 'features must be known features set to true or false.' },
      validator: { validate: (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.entries(v).every(([k, on]) => MODULE_KEYS.includes(k) && typeof on === 'boolean') },
    });
}

/** { 'theme:tower': 5000 }: known things only, each with a price of 0 or more, to the kobo. */
function IsPrices() {
  return (target: object, propertyName: string) =>
    registerDecorator({
      target: target.constructor,
      propertyName,
      options: { message: 'Each extra needs a price of 0 or more.' },
      validator: { validate: (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.entries(v).every(([k, p]) => EXTRA_KEYS.includes(k) && typeof p === 'number' && p >= 0 && p <= 999_999_999_999 && Math.abs(p * 100 - Math.round(p * 100)) < 1e-4) },
    });
}

// ------------------------------------------------------------------ sign-in

export class PlatformLoginDto {
  @ApiProperty() @Transform(trimLower) @IsEmail()
  email: string;

  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(128)
  password: string;

  @ApiPropertyOptional({ example: '482913', description: 'From the authenticator app' }) @IsOptional() @IsString() @Transform(({ value }) => (typeof value === 'string' ? value.replace(/\s/g, '') : value)) @Length(6, 6)
  code?: string;
}

export class PlatformSetUpDto {
  @ApiProperty() @Transform(trimLower) @IsEmail()
  email: string;

  @ApiProperty({ description: 'The temporary password' }) @IsString() @IsNotEmpty() @MaxLength(128)
  password: string;

  @ApiProperty() @IsString() @Matches(PASSWORD_RULE, { message: PASSWORD_MESSAGE })
  newPassword: string;

  @ApiProperty({ example: '482913' }) @IsString() @Transform(({ value }) => (typeof value === 'string' ? value.replace(/\s/g, '') : value)) @Length(6, 6, { message: 'Enter the 6-digit code from your authenticator app.' })
  code: string;
}

export class PlatformTokenDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(200)
  refreshToken: string;
}

// ---------------------------------------------------------- packs and plans

class PackDto {
  @ApiProperty({ example: 'Cold chain' }) @IsString() @Transform(trim) @Length(2, 80, { message: 'Give the pack a name.' })
  name: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @Transform(trim) @MaxLength(200)
  description?: string;

  @ApiPropertyOptional({ enum: PACK_ART }) @IsOptional() @IsIn(PACK_ART)
  art?: string;

  @ApiPropertyOptional({ example: '#0f766e' }) @IsOptional() @IsHexColor() @Length(7, 7)
  color?: string;

  @ApiProperty({ enum: MODULE_KEYS, isArray: true }) @IsArray() @ArrayUnique() @IsIn(MODULE_KEYS, { each: true })
  features: string[];
}

/** applyTo: 'all' = tenants who have it get the change too; 'new' = they stay exactly as they are. */
class PackFields extends PartialType(PackDto) {}
export class UpdatePackDto extends PackFields {
  @ApiPropertyOptional({ enum: ['all', 'new'] }) @IsOptional() @IsIn(['all', 'new'])
  applyTo?: 'all' | 'new';
}

export class UpdateKindDto {
  @ApiPropertyOptional({ example: 'Dispatch company' }) @IsOptional() @IsString() @Transform(trim) @Length(2, 80, { message: 'Give this kind of business a name.' })
  name?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @Transform(trim) @Length(10, 200, { message: 'Say in a line or two what such a business does (10 to 200 characters).' })
  description?: string;

  @ApiPropertyOptional({ enum: MODULE_KEYS, isArray: true, description: 'Everything that is ticked to begin with' }) @IsOptional() @IsArray() @ArrayUnique() @IsIn(MODULE_KEYS, { each: true })
  features?: string[];

  @ApiPropertyOptional({ enum: ['all', 'new'] }) @IsOptional() @IsIn(['all', 'new'])
  applyTo?: 'all' | 'new';
}

export class CreatePlanDto {
  @ApiProperty({ example: 'Growth' }) @IsString() @Transform(trim) @Length(2, 80, { message: 'Give the plan a name.' })
  name: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @Transform(trim) @MaxLength(200)
  description?: string;

  @ApiPropertyOptional({ example: 50000 }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(999_999_999_999)
  price?: number;

  @ApiPropertyOptional({ example: 'NGN' }) @IsOptional() @IsISO4217CurrencyCode()
  currency?: string;

  @ApiPropertyOptional({ enum: ['monthly', 'yearly'] }) @IsOptional() @IsIn(['monthly', 'yearly'])
  period?: 'monthly' | 'yearly';

  @ApiPropertyOptional({ nullable: true, description: 'Null = every feature' }) @IsOptional() @IsArray() @ArrayUnique() @IsIn(MODULE_KEYS, { each: true })
  features?: string[] | null;

  @ApiPropertyOptional({ enum: THEMES, isArray: true, nullable: true, description: 'Null = every theme' })
  @IsOptional() @IsArray() @ArrayMinSize(1, { message: 'Choose at least one theme.' }) @ArrayUnique() @IsIn(THEMES, { each: true })
  themes?: string[] | null;

  @ApiPropertyOptional({ enum: SCENE_PACKS, isArray: true, nullable: true, description: 'Null = every 3D pack' })
  @IsOptional() @IsArray() @ArrayMinSize(1, { message: 'Choose at least one 3D pack.' }) @ArrayUnique() @IsIn(SCENE_PACKS, { each: true })
  scenePacks?: string[] | null;

  @ApiPropertyOptional({ example: { 'theme:tower': 5000 }, description: 'What the plan asks for things it does not include' }) @IsOptional() @IsPrices()
  addOns?: Record<string, number>;

  @ApiPropertyOptional({ nullable: true, description: 'Null = no limit' }) @IsOptional() @IsInt() @Min(1) @Max(1_000_000)
  maxUsers?: number | null;

  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsInt() @Min(1) @Max(1_000_000)
  maxBranches?: number | null;
}
class PlanFields extends PartialType(CreatePlanDto) {}
export class UpdatePlanDto extends PlanFields {
  @ApiPropertyOptional({ enum: ['all', 'new'] }) @IsOptional() @IsIn(['all', 'new'])
  applyTo?: 'all' | 'new';

  @ApiPropertyOptional({ enum: CatalogStatus }) @IsOptional() @IsIn(Object.values(CatalogStatus))
  status?: CatalogStatus;
}

export class OrderDto {
  @ApiProperty({ type: [String], description: 'Every id, in the order to show them' }) @IsArray() @ArrayMaxSize(500) @ArrayUnique() @IsUUID(undefined, { each: true })
  ids: string[];
}

// ------------------------------------------------------------------ tenants

export class OwnLimitsDto {
  @ApiPropertyOptional({ enum: THEMES, isArray: true, nullable: true, description: 'Null = every theme' })
  @IsOptional() @IsArray() @ArrayMinSize(1, { message: 'Choose at least one theme.' }) @ArrayUnique() @IsIn(THEMES, { each: true })
  themes?: string[] | null;

  @ApiPropertyOptional({ enum: SCENE_PACKS, isArray: true, nullable: true, description: 'Null = every 3D pack' })
  @IsOptional() @IsArray() @ArrayMinSize(1, { message: 'Choose at least one 3D pack.' }) @ArrayUnique() @IsIn(SCENE_PACKS, { each: true })
  scenePacks?: string[] | null;

  @ApiPropertyOptional({ enum: EXTRA_KEYS, isArray: true, description: 'Things on top of the plan, at the price the plan sets' })
  @IsOptional() @IsArray() @ArrayUnique() @IsIn(EXTRA_KEYS, { each: true })
  extras?: string[];

  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsInt() @Min(1) @Max(1_000_000)
  maxUsers?: number | null;

  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsInt() @Min(1) @Max(1_000_000)
  maxBranches?: number | null;

  @ApiPropertyOptional() @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(999_999_999_999)
  price?: number;
}

export class SetupDto {
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMaxSize(50) @ArrayUnique() @IsUUID(undefined, { each: true })
  packIds: string[];

  @ApiPropertyOptional({ enum: MODEL_KEYS, isArray: true, description: 'What kinds of business it is. A pack without one comes whole; one with several gets the features of all of them' }) @IsOptional() @IsArray() @ArrayUnique() @IsIn(MODEL_KEYS, { each: true, message: 'Choose one of the business models.' })
  models?: string[];

  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsUUID()
  planId?: string | null;

  @ApiPropertyOptional({ example: { fleet: true, costs: false }, description: 'Changes for this business only' }) @IsOptional() @IsObject() @IsFeatureChanges()
  features?: Record<string, boolean>;

  @ApiPropertyOptional({ type: OwnLimitsDto, description: 'What is here wins over the plan' }) @IsOptional() @ValidateNested() @Type(() => OwnLimitsDto)
  limits?: OwnLimitsDto;
}

export class FirstAdminDto {
  @ApiProperty({ example: 'Ada Okafor' }) @IsString() @Transform(trim) @Length(2, 150, { message: 'Enter the person\'s full name.' })
  fullName: string;

  @ApiProperty() @Transform(trimLower) @IsEmail({}, { message: 'Enter a valid email address.' }) @MaxLength(254)
  email: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(25)
  phone?: string;
}

class BrandingDto {
  @ApiPropertyOptional({ enum: THEMES }) @IsOptional() @IsIn(THEMES)
  theme?: string;

  @ApiPropertyOptional({ example: '#7c3aed' }) @IsOptional() @IsHexColor() @Length(7, 7)
  brandColor?: string;

  @ApiPropertyOptional() @ValidateIf((_, v) => v !== undefined && v !== '') @IsUrl({ protocols: ['https'], require_protocol: true }) @MaxLength(500)
  logoUrl?: string;
}

export class CreateTenantDto {
  @ApiProperty({ example: 'Eze Foods' }) @IsString() @Transform(trim) @Length(2, 150, { message: 'Enter the business name.' })
  name: string;

  @ApiProperty({ example: 'NG' }) @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value)) @IsISO31661Alpha2({ message: 'Country must be a 2-letter code, e.g. NG.' })
  country: string;

  @ApiPropertyOptional({ enum: TEAM_SIZES, description: 'How many people work there: decides when a second person has to agree' }) @IsOptional() @IsIn([...TEAM_SIZES], { message: 'Say how many people work there.' })
  teamSize?: TeamSize;

  @ApiProperty({ type: SetupDto }) @ValidateNested() @Type(() => SetupDto)
  setup: SetupDto;

  @ApiProperty({ type: FirstAdminDto }) @ValidateNested() @Type(() => FirstAdminDto)
  admin: FirstAdminDto;

  @ApiPropertyOptional({ type: BrandingDto }) @IsOptional() @ValidateNested() @Type(() => BrandingDto)
  branding?: BrandingDto;
}

export class AskForPackDto {
  @ApiProperty({ enum: PACKS.map((p) => p.key) }) @IsIn(PACKS.map((p) => p.key), { message: 'Choose a sector pack.' })
  pack: PackKey;

  @ApiPropertyOptional({ enum: MODEL_KEYS, description: 'What kind of business it is there. Left out, the pack comes whole' }) @IsOptional() @IsIn(MODEL_KEYS, { message: 'Choose one of the business models.' })
  model?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(trim)
  note?: string;
}

export class ApprovePackDto {
  @ApiPropertyOptional({ example: 10000, description: "In the currency and period of its plan. Default: the plan's price for this pack" }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(1e11)
  price?: number;
}

export class RefusePackDto {
  @ApiProperty() @IsString() @Transform(trim) @Length(3, 500, { message: 'Say why, in a few words.' })
  reason: string;
}

export class WaitingRequestsQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  tenantId?: string;
}

export class SuspendDto {
  @ApiProperty({ example: 'Two months unpaid' }) @IsString() @Transform(trim) @Length(3, 500, { message: 'Say why, in a few words.' })
  reason: string;
}

class PageDto {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 25, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit: number = 25;
}

export class ListTenantsQuery extends PageDto {
  @ApiPropertyOptional({ description: 'Business name, or a person\'s email' }) @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  q?: string;

  @ApiPropertyOptional({ enum: ['active', 'suspended', 'quiet', 'waiting'], description: 'quiet: nobody signed in for 30 days. waiting: no admin has joined yet' }) @IsOptional() @IsIn(['active', 'suspended', 'quiet', 'waiting'])
  status?: 'active' | 'suspended' | 'quiet' | 'waiting';

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  packId?: string;

  @ApiPropertyOptional({ enum: MODEL_KEYS }) @IsOptional() @IsIn(MODEL_KEYS)
  kind?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  planId?: string;

  @ApiPropertyOptional({ enum: ['newest', 'name', 'activity'] }) @IsOptional() @IsIn(['newest', 'name', 'activity'])
  sort: 'newest' | 'name' | 'activity' = 'newest';
}

export class PeopleQuery extends PageDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  q?: string;
}

export class InsightsQuery {
  @ApiPropertyOptional({ example: '2026-12-01', description: 'Default: 29 days before "to"' }) @IsOptional() @IsDateString() @Length(10, 10, { message: 'from must be a date, like 2026-12-01.' })
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31', description: 'Default: today' }) @IsOptional() @IsDateString() @Length(10, 10, { message: 'to must be a date, like 2026-12-31.' })
  to?: string;
}

export const ACTIVITY_KINDS = ['trouble', 'signin', 'visits', 'businesses', 'billing', 'catalog', 'support', 'team', 'inside'] as const;

export class ActivityFilters {
  @ApiPropertyOptional({ description: 'What one platform admin did' }) @IsOptional() @IsUUID()
  adminId?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  tenantId?: string;

  @ApiPropertyOptional({ description: 'A business, a platform admin, or what it was done to' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ description: 'From this moment' }) @IsOptional() @IsDateString()
  since?: string;

  @ApiPropertyOptional({ description: 'Before this moment' }) @IsOptional() @IsDateString()
  until?: string;

  @ApiPropertyOptional({ enum: ACTIVITY_KINDS, isArray: true, description: 'One or more, with commas between' })
  @IsOptional() @Transform(({ value }) => (typeof value === 'string' ? value.split(',').filter(Boolean) : value)) @IsArray() @IsIn(ACTIVITY_KINDS, { each: true })
  kinds?: string[];

  @ApiPropertyOptional({ description: 'Days and hours are counted in this time zone', default: 'Africa/Lagos' }) @IsOptional() @IsTimeZone()
  tz?: string;
}

export class ActivityQuery extends IntersectionType(PageDto, ActivityFilters) {
  @ApiPropertyOptional({ enum: ['newest', 'oldest'], default: 'newest' }) @IsOptional() @IsIn(['newest', 'oldest'])
  sort?: 'newest' | 'oldest';
}

export class ExportActivityQuery extends ActivityFilters {
  @ApiPropertyOptional({ enum: ['csv', 'xlsx'], default: 'xlsx' }) @IsOptional() @IsIn(['csv', 'xlsx'])
  format?: 'csv' | 'xlsx';
}
