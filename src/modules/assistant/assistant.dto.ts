import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength, Min, ValidateIf } from 'class-validator';

export class AskDto {
  @ApiPropertyOptional({ example: 'Who still has my cash?' }) @ValidateIf((x: AskDto) => !x.ready) @IsString() @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value)) @IsNotEmpty({ message: 'Type a question first.' }) @MaxLength(500) question?: string;
  @ApiPropertyOptional({ description: 'The key of a ready-made question. These also work without an AI' }) @IsOptional() @IsString() @MaxLength(40) ready?: string;
  @ApiPropertyOptional({ description: 'The question this one follows on' }) @IsOptional() @IsUUID() chatId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
}
export class HelpfulDto {
  @ApiProperty() @IsBoolean() helpful: boolean;
}
export class AgreeDto {
  @ApiProperty({ description: 'The version of the words about what goes to the AI' }) @IsInt() @Min(0) version: number;
}
