/**
 * Request DTOs for settings. Every field in the PATCH body is optional:
 * only the fields sent are changed.
 */
import { ApiPropertyOptional, ApiProperty, OmitType, PickType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsNumber, IsBoolean, IsEmail, IsIn, IsISO31661Alpha2, IsNotEmpty, IsOptional, IsString, Length, MaxLength, ValidateNested, IsInt, Min, Max, Matches, IsUrl } from 'class-validator';
import { SectorPreset } from '../catalog';
import { UPDATE_MOMENTS, UpdateMoment } from '../entities/organisation-settings.entity';
import { SCENE_PACKS, THEMES } from '../extras';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);

export const DATE_FORMATS = ['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD'];
export const LANGUAGES = ['en', 'fr'];

export class AddressDto {
  @ApiPropertyOptional({ example: '12 Marina Road' }) @IsOptional() @IsString() @MaxLength(200) @Transform(trim) line1?: string;
  @ApiPropertyOptional({ example: 'Lagos' }) @IsOptional() @IsString() @MaxLength(100) @Transform(trim) city?: string;
  @ApiPropertyOptional({ example: 'Lagos' }) @IsOptional() @IsString() @MaxLength(100) @Transform(trim) state?: string;
  @ApiPropertyOptional({ example: 'NG' }) @IsOptional() @IsISO31661Alpha2() @Transform(upper) country?: string;
}

class SafetyItemDto {
  @ApiProperty({ example: 'Tyres' }) @IsString() @Length(2, 60) @Transform(trim) name: string;
  @ApiProperty({ description: 'The vehicle may not leave when this is wrong' }) @IsBoolean() must: boolean;
}

export class OperationalSettingsDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() allowNegativeStock?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() allowBackorders?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() proofOfDeliveryRequired?: boolean;
  @ApiPropertyOptional({ enum: ['code', 'signature', 'both'] }) @IsOptional() @IsIn(['code', 'signature', 'both']) proofMethod?: 'code' | 'signature' | 'both';
  @ApiPropertyOptional({ example: 48, minimum: 1, maximum: 720 }) @IsOptional() @IsInt() @Min(1) @Max(720) deliveryLinkHours?: number;
  @ApiPropertyOptional({ example: 2, description: 'Say so when nothing was heard from a load on the road for this many hours; 0 = never' }) @IsOptional() @IsInt() @Min(0) @Max(72) lostSignalHours?: number;
  @ApiPropertyOptional({ example: 30, description: 'Note a stop on the road this many minutes long; 0 = never' }) @IsOptional() @IsInt() @Min(0) @Max(600) stopMinutes?: number;
  @ApiPropertyOptional({ example: 2, description: 'Note when a load is this many km from its planned road; 0 = never' }) @IsOptional() @IsInt() @Min(0) @Max(50) offRouteKm?: number;
  @ApiPropertyOptional({ example: 10, description: 'Minutes the driver has to say why, before the office hears' }) @IsOptional() @IsInt() @Min(0) @Max(120) askDriverMinutes?: number;
  @ApiPropertyOptional({ description: 'Tell the office when a load reaches its customer' }) @IsOptional() @IsBoolean() tellArrivals?: boolean;
  @ApiPropertyOptional({ example: 18, description: 'The last hour customers take deliveries' }) @IsOptional() @IsInt() @Min(1) @Max(24) deliveriesUntil?: number;
  @ApiPropertyOptional({ description: 'A safety check before a vehicle leaves' }) @IsOptional() @IsBoolean() safetyCheck?: boolean;
  @ApiPropertyOptional({ type: [SafetyItemDto] }) @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ArrayUnique((i: SafetyItemDto) => i.name?.toLowerCase(), { message: 'Each point needs its own name.' }) @ValidateNested({ each: true }) @Type(() => SafetyItemDto) safetyItems?: SafetyItemDto[];
  @ApiPropertyOptional({ description: 'The doors are sealed when it leaves, and the number is read when they are opened' }) @IsOptional() @IsBoolean() sealTrucks?: boolean;
  @ApiPropertyOptional({ example: 60 }) @IsOptional() @IsInt() @Min(0) @Max(1440) freeWaitMinutes?: number;
  @ApiPropertyOptional({ example: 5000, description: 'What an hour of waiting at a customer costs them; 0 = not charged' }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(10_000_000) waitPrice?: number;
  @ApiPropertyOptional({ enum: ['receiver', 'goods', 'client', 'paid'], description: 'Who usually pays for a delivery' }) @IsOptional() @IsIn(['receiver', 'goods', 'client', 'paid']) feeFrom?: 'receiver' | 'goods' | 'client' | 'paid';
  @ApiPropertyOptional({ example: 25 }) @IsOptional() @IsInt() @Min(5) @Max(200) fuelExtraPercent?: number;
  @ApiPropertyOptional({ description: 'The owners read in the evening how the day went' }) @IsOptional() @IsBoolean() eveningSummary?: boolean;
  @ApiPropertyOptional({ example: 19, description: 'The hour, 15 to 23' }) @IsOptional() @IsInt() @Min(15) @Max(23) eveningAt?: number;
  @ApiPropertyOptional({ example: 50 }) @IsOptional() @IsInt() @Min(1) @Max(500) returnKm?: number;
  @ApiPropertyOptional({ description: 'Production receipts need a maker and a checker' }) @IsOptional() @IsBoolean() checkProduction?: boolean;
  @ApiPropertyOptional({ description: 'Transfer dispatch needs a maker and a checker' }) @IsOptional() @IsBoolean() checkTransferDispatch?: boolean;
  @ApiPropertyOptional({ description: 'Transfer receipt needs a maker and a checker' }) @IsOptional() @IsBoolean() checkTransferReceive?: boolean;
  @ApiPropertyOptional({ description: 'Shipment loading needs a maker and a checker' }) @IsOptional() @IsBoolean() checkShipmentLoading?: boolean;
  @ApiPropertyOptional({ description: 'Nobody counts the same goods at two stages' }) @IsOptional() @IsBoolean() countStagesApart?: boolean;
  @ApiPropertyOptional({ description: 'Atlas picks who checks a count, by chance' }) @IsOptional() @IsBoolean() pickChecker?: boolean;
  @ApiPropertyOptional({ example: 30, description: 'Pick somebody else when the first has not counted after this many minutes' }) @IsOptional() @IsInt() @Min(5) @Max(1440) repickMinutes?: number;
  @ApiPropertyOptional({ example: 2, description: 'A supervisor settles it after so many differences; 0 = never' }) @IsOptional() @IsInt() @Min(0) @Max(2) supervisorAfter?: number;
  @ApiPropertyOptional({ description: 'Damage, losses and finds are reported and approved by somebody else' }) @IsOptional() @IsBoolean() lossReports?: boolean;
  @ApiPropertyOptional({ description: 'Reported damage needs a photo' }) @IsOptional() @IsBoolean() lossPhoto?: boolean;
  @ApiPropertyOptional({ description: 'A second person confirms what is reported' }) @IsOptional() @IsBoolean() lossWitness?: boolean;
  @ApiPropertyOptional({ description: 'Somebody from outside the branch approves it' }) @IsOptional() @IsBoolean() lossOutside?: boolean;
  @ApiPropertyOptional({ example: 2, description: 'Surprise counts a month in each warehouse; 0 = none' }) @IsOptional() @IsInt() @Min(0) @Max(8) surpriseCounts?: number;
  @ApiPropertyOptional({ example: 5, description: 'Products in each surprise count' }) @IsOptional() @IsInt() @Min(1) @Max(30) surpriseProducts?: number;
  @ApiPropertyOptional({ description: 'Selling below the price needs approval' }) @IsOptional() @IsBoolean() fixedPrices?: boolean;
  @ApiPropertyOptional({ description: "Deliveries need the code, sent only to the customer's saved number" }) @IsOptional() @IsBoolean() codeToCustomer?: boolean;
  @ApiPropertyOptional({ description: 'Tell customers about their deliveries' }) @IsOptional() @IsBoolean() customerUpdates?: boolean;
  @ApiPropertyOptional({ enum: ['email', 'sms', 'whatsapp'] }) @IsOptional() @IsIn(['email', 'sms', 'whatsapp']) customerUpdatesBy?: 'email' | 'sms' | 'whatsapp';
  @ApiPropertyOptional({ enum: UPDATE_MOMENTS, isArray: true }) @IsOptional() @IsArray() @ArrayUnique() @IsIn([...UPDATE_MOMENTS], { each: true }) customerUpdatesWhen?: UpdateMoment[];
}

class OrganisationFields {
  @ApiPropertyOptional({ enum: THEMES, description: 'Look and feel for everyone in the business' })
  @IsOptional() @IsIn(THEMES, { message: 'Theme must be glass, clean, midnight, command or tower.' })
  theme?: string;

  @ApiPropertyOptional({ enum: SCENE_PACKS, description: 'The set of 3D models and scenes' })
  @IsOptional() @IsIn(SCENE_PACKS, { message: 'Choose one of the 3D packs.' })
  scenePack?: string;

  @ApiPropertyOptional({ description: 'Show 3D illustrations' }) @IsOptional() @IsBoolean()
  show3d?: boolean;

  @ApiPropertyOptional({ description: 'Animations (trucks, routes, transitions)' }) @IsOptional() @IsBoolean()
  animations?: boolean;

  @ApiPropertyOptional({ description: 'Show this look on sign-in, password and invitation pages too' }) @IsOptional() @IsBoolean()
  themedSignIn?: boolean;

  @ApiPropertyOptional({ example: '#0F766E', description: 'Brand colour; null = Atlas default' })
  @IsOptional() @Matches(/^#[0-9A-Fa-f]{6}$/, { message: 'Brand colour must look like #0F766E.' })
  brandColor?: string | null;

  @ApiPropertyOptional({ example: 'https://res.cloudinary.com/.../logo.png', description: 'Logo URL; null = Atlas logo' })
  @IsOptional() @IsUrl({ protocols: ['https', 'http'], require_tld: false }, { message: 'Logo must be a web address.' }) @MaxLength(500)
  logoUrl?: string | null;

  @ApiPropertyOptional({ example: 'Chi Foods Limited' })
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(200) @Transform(trim)
  legalName?: string;

  @ApiPropertyOptional({ example: 'Chi Foods' })
  @IsOptional() @IsString() @IsNotEmpty({ message: 'Trading name cannot be blank.' }) @MaxLength(150) @Transform(trim)
  tradingName?: string;

  @ApiPropertyOptional({ example: 'hello@chifoods.com' })
  @IsOptional() @IsEmail({}, { message: 'Enter a valid email address.' }) @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  contactEmail?: string;

  /** Checked against the business's country in the service (0803... or +234...). */
  @ApiPropertyOptional({ example: '0803 123 4567' })
  @IsOptional() @IsString() @MaxLength(25)
  contactPhone?: string;

  @ApiPropertyOptional({ type: AddressDto })
  @IsOptional() @ValidateNested() @Type(() => AddressDto)
  address?: AddressDto;

  @ApiPropertyOptional({ example: 'NG' })
  @IsOptional() @IsISO31661Alpha2({ message: 'Country must be a 2-letter code, e.g. NG.' }) @Transform(upper)
  country?: string;

  /** Checked in the service against the currency codes Node knows. */
  @ApiPropertyOptional({ example: 'NGN' })
  @IsOptional() @IsString() @Length(3, 3, { message: 'Currency must be a 3-letter code, e.g. NGN.' }) @Transform(upper)
  currency?: string;

  /** Checked in the service against the time zones Node knows. */
  @ApiPropertyOptional({ example: 'Africa/Lagos' })
  @IsOptional() @IsString() @MaxLength(64) @Transform(trim)
  timezone?: string;

  @ApiPropertyOptional({ enum: LANGUAGES })
  @IsOptional() @IsIn(LANGUAGES)
  language?: string;

  @ApiPropertyOptional({ enum: DATE_FORMATS })
  @IsOptional() @IsIn(DATE_FORMATS)
  dateFormat?: string;

  @ApiPropertyOptional({ type: OperationalSettingsDto })
  @IsOptional() @ValidateNested() @Type(() => OperationalSettingsDto)
  settings?: OperationalSettingsDto;
}

const LOOK = ['theme', 'scenePack', 'show3d', 'animations', 'themedSignIn', 'brandColor', 'logoUrl'] as const;
export class UpdateOrganisationDto extends OmitType(OrganisationFields, LOOK) {}
/** How the app looks; it has its own permission. */
export class UpdateAppearanceDto extends PickType(OrganisationFields, LOOK) {}
