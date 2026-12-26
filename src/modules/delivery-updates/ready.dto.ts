import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsDateString, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { CUSTOMER_ANSWERS, CustomerAnswer } from '../shipments/shipment.entity';

const Trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

export class CameDto {
  @ApiProperty({ description: 'Did the rider come?' }) @IsBoolean() came: boolean;
}

export class ReadyDto {
  @ApiProperty({ enum: CUSTOMER_ANSWERS }) @IsIn(CUSTOMER_ANSWERS) answer: CustomerAnswer;
  @ApiPropertyOptional({ description: 'Who receives it instead' }) @IsOptional() @IsString() @MaxLength(150) @Trim() person?: string;
  @ApiPropertyOptional({ example: '0803 111 2222' }) @IsOptional() @IsString() @MaxLength(20) @Matches(/^[+\d][\d ()-]{6,}$/, { message: 'Enter a phone number, like 0803 111 2222.' }) personPhone?: string;
  @ApiPropertyOptional({ example: '15:30', description: 'They leave at this time, in the time of the business' }) @IsOptional() @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Enter a time like 15:30.' }) time?: string;
  @ApiPropertyOptional({ example: '2027-01-08' }) @IsOptional() @IsDateString({ strict: true }) day?: string;
  @ApiPropertyOptional({ description: 'The right address, who to leave it with, or something to know' }) @IsOptional() @IsString() @MaxLength(300) @Trim() note?: string;
}

export class RegularDto {
  @ApiProperty({ description: 'Tell where it is every so many minutes' }) @IsBoolean() on: boolean;
}

export class ToTellDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
}
