import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { IsDay } from '../billing/days';
import { PAY_METHODS, PayMethod } from '../invoices/invoice.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const CASH = { maxDecimalPlaces: 2 };
const AMOUNT = { message: 'Enter an amount with at most 2 decimals.' }, ABOVE = { message: 'The amount must be above zero.' };

export class PaidDto {
  @ApiProperty({ example: 23000, description: 'What the receiver paid. 0 when they paid nothing' }) @IsNumber(CASH, AMOUNT) @Min(0) @Max(1e11) amount: number;
  @ApiProperty({ enum: ['cash', 'transfer'] }) @IsIn(['cash', 'transfer']) method: 'cash' | 'transfer';
  @ApiPropertyOptional({ description: 'Needed when it is less than what had to be collected' }) @IsOptional() @IsString() @MaxLength(300) @Transform(trim) note?: string;
}
export class HolderDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID() driverId?: string;
  @ApiPropertyOptional({ description: 'Somebody from outside, by the name on the delivery' }) @IsOptional() @IsString() @MaxLength(150) carrier?: string;
}
export class GiveInDto extends HolderDto {
  @ApiProperty({ type: [String], description: 'The deliveries whose cash is given in (ids from GET /cash/collections)' }) @IsArray() @ArrayMinSize(1, { message: 'Choose at least one delivery.' }) @ArrayMaxSize(300) @IsUUID('4', { each: true }) collections: string[];
  @ApiProperty({ description: 'What you counted' }) @IsNumber(CASH, AMOUNT) @Min(0) @Max(1e11) counted: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(trim) note?: string;
}
export class ConfirmCashDto {
  @ApiProperty({ description: 'What the second person counted' }) @IsNumber(CASH, AMOUNT) @Min(0) @Max(1e11) counted: number;
}
export class CashReasonDto {
  @ApiProperty() @IsString() @Transform(trim) @MinLength(1, { message: 'Say why.' }) @MaxLength(500) reason: string;
}
export class SettleShortDto {
  @ApiProperty() @IsNumber(CASH, AMOUNT) @Min(0.01, ABOVE) @Max(1e11) amount: number;
  @ApiPropertyOptional({ description: 'Needed when it is let off' }) @IsOptional() @IsString() @MaxLength(300) @Transform(trim) note?: string;
}
export class ArrivedDto {
  @ApiProperty({ description: 'false: it never came, so the driver is asked for it' }) @IsBoolean() arrived: boolean;
}
export class CorrectDto {
  @ApiProperty({ description: 'What was really paid' }) @IsNumber(CASH, AMOUNT) @Min(0) @Max(1e11) amount: number;
  @ApiProperty() @IsString() @Transform(trim) @MinLength(1, { message: 'Say why.' }) @MaxLength(300) reason: string;
}
export class PayoutDto {
  @ApiProperty() @IsUUID() customerPartnerId: string;
  @ApiProperty({ description: 'What the screen said is there for them; refused when it changed meanwhile' }) @IsNumber(CASH, AMOUNT) @Min(0.01, ABOVE) @Max(1e12) amount: number;
  @ApiProperty({ enum: PAY_METHODS }) @IsIn(PAY_METHODS) method: PayMethod;
  @ApiProperty() @IsDay() paidOn: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim) reference?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(trim) note?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() confirmDuplicate?: boolean;
}

class Paged {
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim) search?: string;
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @ApiPropertyOptional({ default: 20, maximum: 300 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(300) limit: number = 20;
}
export class CashSummaryQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
}
export const COLLECTION_SHOWS = ['driver', 'transfer', 'client'] as const;
export class ListCollectionsQuery extends Paged {
  @ApiPropertyOptional({ enum: COLLECTION_SHOWS, description: 'driver: cash not given in. transfer: to be seen in the bank. client: in the office and not yet paid to the client' }) @IsOptional() @IsIn(COLLECTION_SHOWS) show?: (typeof COLLECTION_SHOWS)[number];
  @ApiPropertyOptional() @IsOptional() @IsUUID() driverId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(150) carrier?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() customerPartnerId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() shipmentId?: string;
}
export class ListHoldersQuery extends Paged {}
export const HANDOVER_SHOWS = ['waiting', 'short'] as const;
export class ListCashHandoversQuery extends Paged {
  @ApiPropertyOptional({ enum: HANDOVER_SHOWS }) @IsOptional() @IsIn(HANDOVER_SHOWS) show?: (typeof HANDOVER_SHOWS)[number];
  @ApiPropertyOptional() @IsOptional() @IsUUID() driverId?: string;
}
export class ListPayoutsQuery extends Paged {
  @ApiPropertyOptional() @IsOptional() @IsUUID() customerPartnerId?: string;
}
