/** Request DTOs for delivery links and proof of delivery. */
import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsLatitude, IsLongitude, IsNumber, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateNested, ValidateBy } from 'class-validator';
import { PaidDto } from '../../cash/cash.dto';
import { LinkRole } from '../pod.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class IssueLinkDto {
  @ApiProperty({ enum: LinkRole }) @IsEnum(LinkRole)
  role: LinkRole;

  @ApiPropertyOptional({ enum: ['email', 'sms'], description: 'Also send it to the driver, at the address written on the shipment' }) @IsOptional() @IsIn(['email', 'sms'])
  send?: 'email' | 'sms';
}

export class PodLineDto {
  @ApiProperty({ description: 'Shipment line id' }) @IsUUID()
  lineId: string;

  @ApiProperty({ example: 18 }) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0)
  quantity: number;

  @ApiPropertyOptional({ example: '2 cartons crushed', description: 'Needed when less than loaded' })
  @IsOptional() @IsString() @MaxLength(200) @Transform(trim)
  reason?: string;
}

/** Smaller than this is no photo of a place, even made small on the phone. */
const LEAST_PHOTO_BYTES = 2048;

/** A whole JPG: begins and ends as one does, and big enough to show something. A few bytes that only start like one are refused. */
export function isRealJpeg(v: unknown): boolean {
  if (typeof v !== 'string') return false;
  const bytes = Buffer.from(v.slice(v.indexOf(',') + 1), 'base64');
  return bytes.length >= LEAST_PHOTO_BYTES && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9;
}

/** A picture as text, made smaller on the phone first. */
const Photo = () => applyDecorators(
  ApiPropertyOptional({ description: 'JPG data URL (data:image/jpeg;base64,...), at most ~450 KB' }), IsOptional(), IsString(), MaxLength(620_000, { message: 'The photo is too large.' }),
  Matches(/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/=]+$/, { message: 'The photo must be a JPG picture.' }),
  ValidateBy({ name: 'realJpeg', validator: { validate: isRealJpeg, defaultMessage: () => 'The photo must be a real picture. Take it again.' } }));

class WhereDto {
  @ApiPropertyOptional({ example: 6.5244 }) @IsOptional() @IsLatitude()
  latitude?: number;

  @ApiPropertyOptional({ example: 3.3792 }) @IsOptional() @IsLongitude()
  longitude?: number;
}

/** What a phone may have kept while there was no network. */
class KeptDto extends WhereDto {
  @ApiPropertyOptional({ description: "The phone's own number for this answer: sent twice, it counts once" }) @IsOptional() @IsUUID()
  ref?: string;

  @ApiPropertyOptional({ description: 'It was kept without network and happened so many seconds ago (at most a week)' }) @IsOptional() @IsInt() @Min(0) @Max(604_800)
  ago?: number;
}

export class ConfirmLoadingDto extends KeptDto {
  @ApiPropertyOptional({ type: [PodLineDto], description: 'Lines left out are confirmed as planned/loaded' })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => PodLineDto)
  lines?: PodLineDto[];

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(trim)
  note?: string;
}

export class ReceiveDto extends KeptDto {
  @ApiPropertyOptional({ type: [PodLineDto], description: 'Lines left out are received in full' })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => PodLineDto)
  lines?: PodLineDto[];

  @ApiPropertyOptional({ example: 'Bisi Adeyemi' }) @IsOptional() @IsString() @MaxLength(150) @Transform(trim)
  receiverName?: string;

  @ApiPropertyOptional({ type: PaidDto, description: 'What was paid at the door, when there was something to collect' }) @IsOptional() @ValidateNested() @Type(() => PaidDto)
  paid?: PaidDto;

  @ApiPropertyOptional({ example: '4829' }) @IsOptional() @Matches(/^\d{4}$/, { message: 'The code is 4 digits.' })
  code?: string;

  @ApiPropertyOptional({ example: 'Their phone is off', description: 'Why there is no code; needs a photo. The office and the receiver are told.' }) @IsOptional() @IsString() @Length(3, 200) @Transform(trim)
  noCode?: string;

  @Photo()
  photo?: string;

  @ApiPropertyOptional({ description: 'PNG data URL (data:image/png;base64,...), at most ~200 KB' })
  @IsOptional() @IsString() @MaxLength(280_000, { message: 'The signature image is too large.' })
  @Matches(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/, { message: 'The signature must be a PNG image.' })
  signature?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(trim)
  note?: string;
}

export class CouldNotDeliverDto extends KeptDto {
  @ApiProperty({ description: 'One of the failure reasons' }) @IsUUID()
  reasonId: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) @Transform(trim)
  note?: string;

  @Photo()
  photo?: string;
}

export class PositionDto {
  @ApiProperty({ example: 6.5244 }) @IsLatitude()
  latitude: number;

  @ApiProperty({ example: 3.3792 }) @IsLongitude()
  longitude: number;

  @ApiPropertyOptional({ example: 12, description: 'Metres' }) @IsOptional() @IsNumber() @Min(0) @Max(1_000_000)
  accuracy?: number;

  @ApiPropertyOptional({ example: 90, description: 'Which way the phone is moving, in degrees from north' }) @IsOptional() @IsNumber() @Min(0) @Max(360)
  heading?: number;
}

export class GoingThereDto {
  @ApiProperty({ description: 'true: on the way to this one now. false: something else comes first after all' }) @IsBoolean()
  going: boolean;
}

export class CorrectionDto {
  @ApiProperty({ type: [PodLineDto] })
  @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => PodLineDto)
  lines: PodLineDto[];

  @ApiProperty({ example: 'Recount at the store found 20, not 18' }) @IsString() @Length(3, 500) @Transform(trim)
  note: string;
}

export class PhoneDto {
  @ApiPropertyOptional({ example: 'Chrome on Android', description: 'Added by the web app' }) @IsOptional() @IsString() @MaxLength(60)
  name?: string;
}
export class LetPhoneInDto {
  @ApiProperty({ description: 'Which phone asks, as GET /rider-pages/:id said' }) @IsString() @Length(16, 16)
  ask: string;
  @ApiProperty() @IsBoolean()
  yes: boolean;
}
