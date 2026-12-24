import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { type Align, BLOCKS, type Block, FONTS } from './design';
import { AUDIENCES, type Audience } from './template.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const Colour = () => Matches(/^#[0-9a-fA-F]{6}$/, { message: 'Choose a colour like #1a2b3c.' });

export class BlockDto implements Block {
  @ApiProperty({ enum: BLOCKS }) @IsIn(BLOCKS) type: Block['type'];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(4000) text?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) link?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) url?: string;
  @ApiPropertyOptional() @IsOptional() @IsIn(['left', 'center', 'right']) align?: Align;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() small?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(10) @Max(100) width?: number;
}

export class DesignDto {
  @ApiProperty() @Colour() page: string;
  @ApiProperty() @Colour() card: string;
  @ApiProperty() @Colour() ink: string;
  @ApiProperty({ nullable: true, description: 'Null = the brand colour' }) @ValidateIf((_, v) => v !== null) @Colour() accent: string | null;
  @ApiProperty({ enum: FONTS }) @IsIn(FONTS) font: (typeof FONTS)[number];
  @ApiProperty({ type: [BlockDto] }) @IsArray() @ArrayMinSize(1, { message: 'Add at least one block.' }) @ArrayMaxSize(60) @ValidateNested({ each: true }) @Type(() => BlockDto) blocks: BlockDto[];
}

export class WordsDto {
  @ApiProperty({ example: 'invoice' }) @IsString() @MaxLength(40) kind: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(200) subject?: string;
  @ApiPropertyOptional({ description: 'Made of blocks' }) @IsOptional() @ValidateNested() @Type(() => DesignDto) design?: DesignDto;
  @ApiPropertyOptional({ description: 'Or: HTML written by hand (the text, for an SMS)' }) @IsOptional() @IsString() @MaxLength(60_000, { message: 'This is too long for an email. Keep it under 60,000 characters.' }) body?: string;
}

export class SaveTemplateDto extends WordsDto {
  @ApiProperty({ example: 'Christmas invoice' }) @Transform(trim) @IsString() @MinLength(2, { message: 'Give the template a name.' }) @MaxLength(100) name: string;
}

export class SendDto {
  @ApiProperty({ enum: AUDIENCES }) @IsIn(AUDIENCES) audience: Audience;
  @ApiPropertyOptional({ description: 'Leave out for all of them' }) @IsOptional() @IsArray() @ArrayMinSize(1, { message: 'Choose who gets it.' }) @ArrayMaxSize(500) @ArrayUnique() @IsUUID('all', { each: true }) ids?: string[];
  @ApiPropertyOptional({ description: 'Leave out to send it now' }) @IsOptional() @IsISO8601({ strict: true }, { message: 'Choose a real date and time.' }) at?: string;
}

export class AudienceQuery {
  @ApiProperty({ enum: AUDIENCES }) @IsIn(AUDIENCES) audience: Audience;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional({ default: 30 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit: number = 30;
}

export class ListSendsQuery {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @ApiPropertyOptional({ default: 20 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit: number = 20;
}
