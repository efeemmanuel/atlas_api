import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CustomFigureDto {
  @ApiProperty({ example: 'Cost per delivery' }) @IsString() @IsNotEmpty() @MaxLength(60) @Transform(trim)
  name: string;

  @ApiProperty({ example: '{deliveryCosts} / {delivered}', description: 'Standard figures in braces, numbers, + - * / and brackets' })
  @IsString() @IsNotEmpty() @MaxLength(300)
  formula: string;

  @ApiPropertyOptional({ enum: ['number', 'money', 'percent'] }) @IsOptional() @IsIn(['number', 'money', 'percent'])
  kind?: 'number' | 'money' | 'percent';

  @ApiPropertyOptional({ enum: ['up', 'down'], description: 'Whether a rise is good news' }) @IsOptional() @IsIn(['up', 'down'])
  good?: 'up' | 'down';

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) @Transform(trim)
  about?: string;
}

export class UpdateCustomFigureDto extends PartialType(CustomFigureDto) {}
