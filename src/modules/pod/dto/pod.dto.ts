/** Request DTOs for delivery links and proof of delivery. */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsIn, IsLatitude, IsLongitude, IsNumber, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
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

class WhereDto {
  @ApiPropertyOptional({ example: 6.5244 }) @IsOptional() @IsLatitude()
  latitude?: number;

  @ApiPropertyOptional({ example: 3.3792 }) @IsOptional() @IsLongitude()
  longitude?: number;
}

export class ConfirmLoadingDto extends WhereDto {
  @ApiPropertyOptional({ type: [PodLineDto], description: 'Lines left out are confirmed as planned/loaded' })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => PodLineDto)
  lines?: PodLineDto[];

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(trim)
  note?: string;
}

export class ReceiveDto extends WhereDto {
  @ApiPropertyOptional({ type: [PodLineDto], description: 'Lines left out are received in full' })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => PodLineDto)
  lines?: PodLineDto[];

  @ApiPropertyOptional({ example: 'Bisi Adeyemi' }) @IsOptional() @IsString() @MaxLength(150) @Transform(trim)
  receiverName?: string;

  @ApiPropertyOptional({ example: 'NG 448812', description: 'The number on the seal of the doors' }) @IsOptional() @IsString() @MaxLength(40) @Transform(trim)
  sealNumber?: string;

  @ApiPropertyOptional({ description: 'The seal was broken or gone' }) @IsOptional() @IsBoolean()
  sealBroken?: boolean;

  @ApiPropertyOptional({ type: PaidDto, description: 'What was paid at the door, when there was something to collect' }) @IsOptional() @ValidateNested() @Type(() => PaidDto)
  paid?: PaidDto;

  @ApiPropertyOptional({ example: '482913' }) @IsOptional() @IsString() @Length(6, 6) @Matches(/^\d{6}$/, { message: 'The code is 6 digits.' })
  code?: string;

  @ApiPropertyOptional({ description: 'PNG data URL (data:image/png;base64,...), at most ~200 KB' })
  @IsOptional() @IsString() @MaxLength(280_000, { message: 'The signature image is too large.' })
  @Matches(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/, { message: 'The signature must be a PNG image.' })
  signature?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(trim)
  note?: string;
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

export class CorrectionDto {
  @ApiProperty({ type: [PodLineDto] })
  @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => PodLineDto)
  lines: PodLineDto[];

  @ApiProperty({ example: 'Recount at the store found 20, not 18' }) @IsString() @Length(3, 500) @Transform(trim)
  note: string;
}
