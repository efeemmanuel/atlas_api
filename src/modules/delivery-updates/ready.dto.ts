import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsDateString, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class ReadyDto {
  @ApiProperty({ enum: ['yes', 'another_day', 'wrong_address'] }) @IsIn(['yes', 'another_day', 'wrong_address']) answer: 'yes' | 'another_day' | 'wrong_address';
  @ApiPropertyOptional({ example: '2027-01-08' }) @IsOptional() @IsDateString({ strict: true }) day?: string;
  @ApiPropertyOptional({ description: 'The right address, or something to know' }) @IsOptional() @IsString() @MaxLength(300) @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value)) note?: string;
}
