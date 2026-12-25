import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { IsDay } from '../billing/days';
import { PAY_METHODS, PayMethod } from '../invoices/invoice.entity';
import { HIRE_EVERY, HireEvery } from './hire.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const CASH = { maxDecimalPlaces: 2 };
const AMOUNT = { message: 'Enter an amount with at most 2 decimals.' }, ABOVE = { message: 'The amount must be above zero.' };

export class HireTermsDto {
  @ApiProperty({ description: 'The day it went out' }) @IsDay() startsOn: string;
  @ApiProperty({ description: 'The first day somebody has to pay' }) @IsDay() firstDueOn: string;
  @ApiPropertyOptional({ description: 'When it should come back. Left out: until somebody ends it' }) @IsOptional() @IsDay() endsOn?: string;
  @ApiProperty({ enum: HIRE_EVERY }) @IsIn(HIRE_EVERY) every: HireEvery;
  @ApiProperty({ example: 25000 }) @IsNumber(CASH, AMOUNT) @Min(0.01, ABOVE) @Max(1e11) amount: number;
}
export class GiveOutDto extends HireTermsDto {
  @ApiProperty() @IsUUID() vehicleId: string;
  @ApiPropertyOptional({ description: 'A client who has it. Left out: the driver pays for it' }) @IsOptional() @IsUUID() customerPartnerId?: string;
  @ApiPropertyOptional({ description: 'The driver who pays for it; with a client, whoever drives it for them' }) @IsOptional() @IsUUID() driverId?: string;
  @ApiPropertyOptional({ description: 'Take the other vehicle back this driver has' }) @IsOptional() @IsBoolean() move?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) @Transform(trim) note?: string;
}
export class ChangeHireDto {
  @ApiPropertyOptional({ description: 'For the payment days that still come' }) @IsOptional() @IsNumber(CASH, AMOUNT) @Min(0.01, ABOVE) @Max(1e11) amount?: number;
  @ApiPropertyOptional({ nullable: true, type: String }) @ValidateIf((d: ChangeHireDto) => d.endsOn !== null && d.endsOn !== undefined) @IsDay() endsOn?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) @Transform(trim) note?: string;
}
export class EndHireDto {
  @ApiProperty({ description: 'The day it came back' }) @IsDay() endedOn: string;
  @ApiPropertyOptional({ description: 'For the days since the last payment day' }) @IsOptional() @IsNumber(CASH, AMOUNT) @Min(0) @Max(1e11) lastAmount?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(trim) note?: string;
}
export class PayHireDto {
  @ApiProperty() @IsNumber(CASH, AMOUNT) @Min(0.01, ABOVE) @Max(1e12) amount: number;
  @ApiProperty({ enum: PAY_METHODS }) @IsIn(PAY_METHODS) method: PayMethod;
  @ApiProperty() @IsDay() paidOn: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim) reference?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(trim) note?: string;
  @ApiPropertyOptional({ description: 'Save although another payment has this reference' }) @IsOptional() @IsBoolean() confirmDuplicate?: boolean;
}
export class HireReasonDto {
  @ApiProperty() @IsString() @Transform(trim) @MinLength(1, { message: 'Say why.' }) @MaxLength(500) reason: string;
}

export const HIRE_SHOWS = ['running', 'late', 'back', 'ended'] as const;
export class HireSummaryQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() vehicleId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() driverId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() customerPartnerId?: string;
}
export class ListHiresQuery extends HireSummaryQuery {
  @ApiPropertyOptional({ enum: HIRE_SHOWS, description: 'late: owes money from before today. back: should have come back' }) @IsOptional() @IsIn(HIRE_SHOWS) show?: (typeof HIRE_SHOWS)[number];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim) search?: string;
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @ApiPropertyOptional({ default: 20, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit: number = 20;
}
