/**
 * Request DTOs for settings. Every field in the PATCH body is optional:
 * only the fields sent are changed.
 */
import { ApiPropertyOptional, OmitType, PickType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMinSize, ArrayUnique, IsArray, IsNumber, IsBoolean, IsEmail, IsIn, IsISO31661Alpha2, IsLatitude, IsLongitude, IsNotEmpty, IsOptional, IsString, Length, MaxLength, ValidateNested, IsInt, Min, Max, Matches, IsUrl, IsDateString } from 'class-validator';
import { DELIVERS, Delivers, UPDATE_EVERY, UPDATE_MOMENTS, UPDATE_WAYS, UpdateMoment, UpdateWay } from '../entities/organisation-settings.entity';
import { APPROVAL_CHOICES, ApprovalChoice, TEAM_SIZES, TeamSize } from '../../access/approvals';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);

export const DATE_FORMATS = ['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD'];
export const LANGUAGES = ['en', 'fr'];

export class AddressDto {
  @ApiPropertyOptional({ example: '12 Marina Road' }) @IsOptional() @IsString() @MaxLength(200) @Transform(trim) line1?: string;
  @ApiPropertyOptional({ example: 'Lagos' }) @IsOptional() @IsString() @MaxLength(100) @Transform(trim) city?: string;
  @ApiPropertyOptional({ example: 'Lagos' }) @IsOptional() @IsString() @MaxLength(100) @Transform(trim) state?: string;
  @ApiPropertyOptional({ example: 'NG' }) @IsOptional() @IsISO31661Alpha2() @Transform(upper) country?: string;
  @ApiPropertyOptional({ example: 6.6018 }) @IsOptional() @IsLatitude() latitude?: number;
  @ApiPropertyOptional({ example: 3.3515 }) @IsOptional() @IsLongitude() longitude?: number;
}

export class OperationalSettingsDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() proofOfDeliveryRequired?: boolean;
  @ApiPropertyOptional({ enum: ['code', 'signature', 'both'] }) @IsOptional() @IsIn(['code', 'signature', 'both']) proofMethod?: 'code' | 'signature' | 'both';
  @ApiPropertyOptional({ example: 48, minimum: 1, maximum: 720 }) @IsOptional() @IsInt() @Min(1) @Max(720) deliveryLinkHours?: number;
  @ApiPropertyOptional({ example: 2, description: 'Say so when nothing was heard from a load on the road for this many hours; 0 = never' }) @IsOptional() @IsInt() @Min(0) @Max(72) lostSignalHours?: number;
  @ApiPropertyOptional({ example: 30, description: 'Note a stop on the road this many minutes long; 0 = never' }) @IsOptional() @IsInt() @Min(0) @Max(600) stopMinutes?: number;
  @ApiPropertyOptional({ example: 2, description: 'Note when a load is this many km from its planned road; 0 = never' }) @IsOptional() @IsInt() @Min(0) @Max(50) offRouteKm?: number;
  @ApiPropertyOptional({ example: 10, description: 'Minutes the driver has to say why, before the office hears' }) @IsOptional() @IsInt() @Min(0) @Max(120) askDriverMinutes?: number;
  @ApiPropertyOptional({ description: 'Tell the office when a load reaches its customer' }) @IsOptional() @IsBoolean() tellArrivals?: boolean;
  @ApiPropertyOptional({ example: 18, description: 'The last hour receivers take deliveries' }) @IsOptional() @IsInt() @Min(1) @Max(24) deliveriesUntil?: number;
  @ApiPropertyOptional({ enum: ['receiver', 'goods', 'client', 'paid'], description: 'Who usually pays for a delivery' }) @IsOptional() @IsIn(['receiver', 'goods', 'client', 'paid']) feeFrom?: 'receiver' | 'goods' | 'client' | 'paid';
  @ApiPropertyOptional({ enum: ['none', 'fixed', 'percent'], description: 'What a rider earns for a delivery' }) @IsOptional() @IsIn(['none', 'fixed', 'percent']) riderPay?: 'none' | 'fixed' | 'percent';
  @ApiPropertyOptional({ example: 1000, description: 'An amount, or a percentage of the price' }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(1e9) riderPayValue?: number;
  @ApiPropertyOptional({ description: 'The owners read in the morning what waits for them' }) @IsOptional() @IsBoolean() morningMessage?: boolean;
  @ApiPropertyOptional({ example: 7, description: 'The hour, 5 to 11' }) @IsOptional() @IsInt() @Min(5) @Max(11) morningAt?: number;
  @ApiPropertyOptional({ description: 'The owners read in the evening how the day went' }) @IsOptional() @IsBoolean() eveningSummary?: boolean;
  @ApiPropertyOptional({ example: 19, description: 'The hour, 15 to 23' }) @IsOptional() @IsInt() @Min(15) @Max(23) eveningAt?: number;
  @ApiPropertyOptional({ enum: TEAM_SIZES }) @IsOptional() @IsIn([...TEAM_SIZES]) teamSize?: TeamSize;
  @ApiPropertyOptional({ enum: APPROVAL_CHOICES, description: 'When a second person has to agree; auto follows the size of the team' }) @IsOptional() @IsIn([...APPROVAL_CHOICES]) approvals?: ApprovalChoice;
  @ApiPropertyOptional({ description: 'Cash is counted twice from this amount on; 0 = always' }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(1e9) cashSecondCountFrom?: number;
  @ApiPropertyOptional({ enum: DELIVERS, description: 'Whose goods: of clients, or its own. Changes only while nothing is open' }) @IsOptional() @IsIn([...DELIVERS]) delivers?: Delivers;
  @ApiPropertyOptional({ description: "A delivery is only closed with the code the receiver has" }) @IsOptional() @IsBoolean() deliveryCode?: boolean;
  @ApiPropertyOptional({ description: 'On: Atlas writes to receivers itself. Off: everything goes to the client' }) @IsOptional() @IsBoolean() tellReceivers?: boolean;
  @ApiPropertyOptional({ description: 'Send messages about deliveries' }) @IsOptional() @IsBoolean() customerUpdates?: boolean;
  @ApiPropertyOptional({ enum: UPDATE_WAYS, isArray: true }) @IsOptional() @IsArray() @ArrayMinSize(1, { message: 'Choose at least one way to tell receivers.' }) @ArrayUnique() @IsIn([...UPDATE_WAYS], { each: true }) customerUpdatesBy?: UpdateWay[];
  @ApiPropertyOptional({ enum: UPDATE_EVERY, description: 'Minutes between two messages about where it is; 0 = off' }) @IsOptional() @IsIn(UPDATE_EVERY) customerUpdatesEvery?: number;
  @ApiPropertyOptional({ enum: UPDATE_MOMENTS, isArray: true }) @IsOptional() @IsArray() @ArrayUnique() @IsIn([...UPDATE_MOMENTS], { each: true }) customerUpdatesWhen?: UpdateMoment[];
  @ApiPropertyOptional({ description: 'Clients have a page of their own' }) @IsOptional() @IsBoolean() clientPages?: boolean;
  @ApiPropertyOptional({ description: 'Clients can send deliveries from it' }) @IsOptional() @IsBoolean() clientRequests?: boolean;
  @ApiPropertyOptional({ description: 'Clients can pass on a page of one delivery' }) @IsOptional() @IsBoolean() customerLinks?: boolean;
  @ApiPropertyOptional({ description: 'Whoever waits for a delivery sees the rider on a map, once it is their turn' }) @IsOptional() @IsBoolean() riderOnMap?: boolean;
  @ApiPropertyOptional({ description: 'A photo at every delivery' }) @IsOptional() @IsBoolean() photoAlways?: boolean;
  @ApiPropertyOptional({ description: 'Money is collected at the door; off only once it is all settled' }) @IsOptional() @IsBoolean() cashAtDoor?: boolean;
  @ApiPropertyOptional({ description: 'The page that closes the day' }) @IsOptional() @IsBoolean() closeDay?: boolean;
  @ApiPropertyOptional({ description: 'Ask Atlas and the AI' }) @IsOptional() @IsBoolean() askAtlas?: boolean;
  @ApiPropertyOptional({ description: 'Say who could best carry a delivery' }) @IsOptional() @IsBoolean() suggestRiders?: boolean;
  @ApiPropertyOptional({ description: 'A code at sign-in for everybody, not only owners and who handles money' }) @IsOptional() @IsBoolean() codeForAll?: boolean;
}

class OrganisationFields {
  @ApiPropertyOptional({ example: '#2B5CE6', description: 'Brand colour; null = Atlas default' })
  @IsOptional() @Matches(/^#[0-9A-Fa-f]{6}$/, { message: 'Brand colour must look like #2B5CE6.' })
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

const LOOK = ['brandColor', 'logoUrl'] as const;
export class UpdateOrganisationDto extends OmitType(OrganisationFields, LOOK) {
  /** When the form was opened (the record's updatedAt). Somebody saved since: 409 CHANGED_MEANWHILE. */
  @ApiPropertyOptional({ description: "The record's updatedAt when the form was opened" }) @IsOptional() @IsDateString()
  updatedAt?: string;
}
/** How the app looks; it has its own permission. */
export class UpdateAppearanceDto extends PickType(OrganisationFields, LOOK) {}
