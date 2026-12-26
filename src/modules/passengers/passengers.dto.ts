import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsLatitude, IsLongitude, IsNumber, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { PAID_BY, PaidBy, TRIP_STATUSES, BusTripStatus } from './bus.entity';

const Trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));
const PHONE = /^\+?[0-9 ()-]{7,20}$/;
const phone = { message: 'Write the phone number with 7 to 20 digits.' };

export class TerminalDto {
  @ApiProperty() @IsUUID() branchId: string;
  @ApiProperty({ example: 'Jibowu' }) @Trim() @IsString() @Length(2, 80) name: string;
  @ApiProperty({ example: 'Lagos' }) @Trim() @IsString() @Length(2, 80) city: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Trim() @IsString() @MaxLength(200) address?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsLatitude() latitude?: number | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsLongitude() longitude?: number | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;
}

export class LineDto {
  @ApiProperty() @IsUUID() fromId: string;
  @ApiProperty() @IsUUID() toId: string;
  @ApiProperty({ example: 15000 }) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100_000_000) fare: number;
  @ApiProperty({ example: 540, description: 'How long it usually takes, in minutes' }) @IsInt() @Min(5) @Max(7 * 1440) minutes: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;
}

export class NewTripDto {
  @ApiProperty() @IsUUID() lineId: string;
  @ApiProperty() @IsDateString() departsAt: string;
  @ApiProperty({ example: 14 }) @IsInt() @Min(1) @Max(120) seats: number;
  @ApiPropertyOptional({ description: 'Left out: the fare of the bus route' }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100_000_000) fare?: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsUUID() vehicleId?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsUUID() driverId?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Trim() @IsString() @MaxLength(500) note?: string | null;
  @ApiPropertyOptional({ description: 'The same trip on so many days after it. The bus and the driver go on the first one only.' }) @IsOptional() @IsInt() @Min(0) @Max(30) repeatDays?: number;
}

export class ChangeTripDto {
  @ApiPropertyOptional() @IsOptional() @IsDateString() departsAt?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(120) seats?: number;
  @ApiPropertyOptional({ description: 'For tickets sold from now on' }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100_000_000) fare?: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsUUID() vehicleId?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsUUID() driverId?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Trim() @IsString() @MaxLength(500) note?: string | null;
}

export class ListTripsQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional({ enum: TRIP_STATUSES }) @IsOptional() @IsIn(TRIP_STATUSES) status?: BusTripStatus;
  @ApiPropertyOptional({ description: 'First day, YYYY-MM-DD' }) @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) from?: string;
  @ApiPropertyOptional({ description: 'Last day, YYYY-MM-DD' }) @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) to?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() lineId?: string;
  @ApiPropertyOptional({ description: 'A trip or ticket number, a terminal, or a name of a passenger' }) @IsOptional() @Trim() @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional({ default: 1 }) @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @ApiPropertyOptional({ default: 25 }) @Type(() => Number) @IsInt() @Min(1) @Max(100) limit: number = 25;
}

export class TicketMoneyQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional({ description: 'First day, YYYY-MM-DD. Left out: today' }) @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) from?: string;
  @ApiPropertyOptional({ description: 'Last day, YYYY-MM-DD. Left out: today' }) @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) to?: string;
}

export class PassengerDto {
  @ApiPropertyOptional({ description: 'Left out: the first free one' }) @IsOptional() @IsInt() @Min(1) seat?: number;
  @ApiProperty() @Trim() @IsString() @Length(2, 120) name: string;
  @ApiPropertyOptional() @IsOptional() @Trim() @Matches(PHONE, phone) phone?: string;
  @ApiPropertyOptional({ description: 'Who to call if something happens' }) @IsOptional() @Trim() @IsString() @Length(2, 120) kinName?: string;
  @ApiPropertyOptional() @IsOptional() @Trim() @Matches(PHONE, phone) kinPhone?: string;
}
export class SellDto {
  @ApiProperty({ type: [PassengerDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => PassengerDto) passengers: PassengerDto[];
  @ApiPropertyOptional({ enum: PAID_BY, description: 'Left out: not paid yet' }) @IsOptional() @IsIn(PAID_BY) paidBy?: PaidBy;
}
export class ChangeTicketDto extends PartialType(PassengerDto) {}
export class PayTicketDto {
  @ApiProperty({ enum: PAID_BY }) @IsIn(PAID_BY) paidBy: PaidBy;
}
export class BoardDto {
  @ApiProperty() @IsBoolean() boarded: boolean;
}
export class ReasonDto {
  @ApiProperty() @Trim() @IsString() @Length(3, 300) reason: string;
}
