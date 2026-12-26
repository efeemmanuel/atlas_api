import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { IsDay } from '../billing/days';
import { PAY_METHODS, PayMethod } from '../invoices/invoice.entity';
import { PAY_HOW, PayHow } from './rider-pay.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const AMOUNT = { message: 'Enter an amount with at most 2 decimals.' };

export class RateDto {
  @ApiProperty({ enum: ['usual', ...PAY_HOW], description: 'usual: the way of the business' }) @IsIn(['usual', ...PAY_HOW]) how: PayHow | 'usual';
  @ApiPropertyOptional({ example: 1000, description: 'An amount for each delivery, or a percentage of its price' }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }, AMOUNT) @Min(0) @Max(1e9) value?: number;
}
export class PayRiderDto {
  @ApiPropertyOptional({ description: 'Only for deliveries of this branch' }) @IsOptional() @IsUUID() branchId?: string;
  @ApiProperty() @IsUUID() driverId: string;
  @ApiProperty({ description: 'What the screen said they are owed; refused when it changed meanwhile' }) @IsNumber({ maxDecimalPlaces: 2 }, AMOUNT) @Min(0.01, { message: 'The amount must be above zero.' }) @Max(1e12) amount: number;
  @ApiProperty({ enum: PAY_METHODS }) @IsIn(PAY_METHODS) method: PayMethod;
  @ApiProperty() @IsDay() paidOn: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim) reference?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(trim) note?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() confirmDuplicate?: boolean;
}
export class TakeBackDto {
  @ApiProperty() @IsString() @Transform(trim) @MinLength(3, { message: 'Say why.' }) @MaxLength(500) reason: string;
}
export class ListRiderPayQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() driverId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim) search?: string;
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @ApiPropertyOptional({ default: 20, maximum: 300 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(300) limit: number = 20;
}
