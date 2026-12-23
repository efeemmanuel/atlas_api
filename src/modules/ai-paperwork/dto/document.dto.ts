/** Request DTOs for AI paperwork. Saving uses each record's normal body. */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { CaptureStatus } from '../../ai-orders/order-capture.entity';
import { DocumentKind } from '../document-capture.entity';

export class CaptureDocumentDto {
  @ApiProperty({ enum: DocumentKind }) @IsEnum(DocumentKind)
  kind: DocumentKind;

  @ApiPropertyOptional({ description: 'receipt: where the goods arrive' }) @IsOptional() @IsUUID()
  locationId?: string;

  @ApiPropertyOptional({ description: 'waybill and cost: the shipment' }) @IsOptional() @IsUUID()
  shipmentId?: string;
}

export class SaveWaybillDto {
  @ApiProperty({ example: 'GIG Logistics' }) @IsString() @MaxLength(150)
  providerName: string;

  @ApiPropertyOptional({ example: '0700 123 4567' }) @IsOptional() @IsString() @MaxLength(150)
  providerContact?: string;

  @ApiPropertyOptional({ example: 'GIG-WB-558120' }) @IsOptional() @IsString() @MaxLength(100)
  providerReference?: string;
}

export class ListDocumentsQuery {
  @ApiPropertyOptional({ enum: CaptureStatus }) @IsOptional() @IsEnum(CaptureStatus)
  status?: CaptureStatus;

  @ApiPropertyOptional({ enum: DocumentKind }) @IsOptional() @IsEnum(DocumentKind)
  kind?: DocumentKind;

  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit: number = 20;
}
