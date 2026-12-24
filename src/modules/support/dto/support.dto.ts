import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { SupportKind, SupportStatus } from '../support.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class SupportMessageDto {
  @ApiProperty() @Transform(trim) @IsString() @MinLength(1, { message: 'Write a message.' }) @MaxLength(5000)
  message: string;
}

export class CreateSupportRequestDto extends SupportMessageDto {
  @ApiProperty({ example: 'Shipment page shows an error' })
  @Transform(trim) @IsString() @MinLength(3, { message: 'Give your request a short subject.' }) @MaxLength(150)
  subject: string;

  @ApiProperty({ enum: SupportKind }) @IsEnum(SupportKind)
  kind: SupportKind;

  @ApiPropertyOptional() @IsOptional() @IsBoolean()
  urgent?: boolean;
}

export class ListSupportQuery {
  @ApiPropertyOptional({ enum: SupportStatus }) @IsOptional() @IsEnum(SupportStatus)
  status?: SupportStatus;

  @ApiPropertyOptional({ enum: SupportKind }) @IsOptional() @IsEnum(SupportKind)
  kind?: SupportKind;

  @ApiPropertyOptional({ description: 'Subject, number or (for Atlas) business name' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit: number = 20;
}

export class PlatformSupportQuery extends ListSupportQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  tenantId?: string;
}
