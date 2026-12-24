/** Request DTOs for handovers. */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsEnum, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { CreateProductionDto } from '../../production/dto/production.dto';
import { HandoverStage, HandoverStatus } from '../handover.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CountLineDto {
  @ApiProperty({ description: "The line's key from the handover (transfer line id, shipment line id, or 'main' for production)" })
  @IsString() @MaxLength(60)
  key: string;

  @ApiProperty({ example: 60 }) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0)
  quantity: number;

  @ApiPropertyOptional({ example: '5 cartons crushed', description: 'Transfer receipt: why less arrived than was sent' })
  @IsOptional() @IsString() @MaxLength(300) @Transform(trim)
  reason?: string;
}

export class StartHandoverDto {
  @ApiProperty({ enum: HandoverStage }) @IsEnum(HandoverStage)
  stage: HandoverStage;

  @ApiPropertyOptional({ description: 'Transfer stages' }) @IsOptional() @IsUUID()
  transferId?: string;

  @ApiPropertyOptional({ description: 'Shipment loading' }) @IsOptional() @IsUUID()
  shipmentId?: string;

  @ApiPropertyOptional({ type: CreateProductionDto, description: 'Production: the receipt details; quantity is the maker’s count' })
  @IsOptional() @ValidateNested() @Type(() => CreateProductionDto)
  production?: CreateProductionDto;

  @ApiProperty({ type: [CountLineDto], description: "The maker's count" })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => CountLineDto)
  lines: CountLineDto[];
}

export class CountDto {
  @ApiProperty({ type: [CountLineDto] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => CountLineDto)
  lines: CountLineDto[];
}

export class SettleDto extends CountDto {
  @ApiProperty({ example: 'Counted with both of them there; one carton was under the pallet' }) @IsString() @MinLength(3, { message: 'Say what you found.' }) @MaxLength(500) @Transform(trim)
  note: string;
}

export class SwapDto {
  @ApiProperty({ example: 'I am unloading another truck' }) @IsString() @MinLength(3, { message: 'Say why, in a few words.' }) @MaxLength(300) @Transform(trim)
  reason: string;
}

export class CancelHandoverDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(trim)
  reason?: string;
}

export class ListHandoversQuery {
  @ApiPropertyOptional({ enum: HandoverStatus }) @IsOptional() @IsEnum(HandoverStatus)
  status?: HandoverStatus;

  @ApiPropertyOptional({ enum: HandoverStage }) @IsOptional() @IsEnum(HandoverStage)
  stage?: HandoverStage;

  @ApiPropertyOptional({ description: 'Handovers of one transfer or shipment' }) @IsOptional() @IsUUID()
  sourceId?: string;

  @ApiPropertyOptional({ description: 'Only handovers waiting for me (to check, or to recount)' })
  @IsOptional() @Transform(({ value }) => value === true || value === 'true')
  mine?: boolean;

  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 50, maximum: 200 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200)
  limit: number = 50;
}
