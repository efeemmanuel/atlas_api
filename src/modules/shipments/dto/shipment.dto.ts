/** Request DTOs for shipments. */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsEmail, IsEnum, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';
import { Provision, ReasonKind, ShipmentStatus } from '../shipment.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const date = { strict: true };

export class ShipmentLineDto {
  @ApiProperty({ description: 'An order line or transfer line id' }) @IsUUID()
  sourceLineId: string;

  @ApiProperty({ example: 20 }) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001, { message: 'Quantity must be greater than zero.' })
  quantity: number;
}

export class CreateShipmentDto {
  @ApiPropertyOptional({ description: 'Exactly one of orderId / transferId' }) @IsOptional() @IsUUID()
  orderId?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  transferId?: string;

  @ApiPropertyOptional({ type: [ShipmentLineDto], description: 'Defaults to everything left to ship' })
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => ShipmentLineDto)
  lines?: ShipmentLineDto[];

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(150) @Transform(trim)
  receiverName?: string;

  @ApiPropertyOptional({ example: '0803 123 4567' }) @IsOptional() @IsString() @MaxLength(20) @Transform(trim)
  receiverPhone?: string;

  @ApiPropertyOptional() @IsOptional() @IsEmail() @MaxLength(254)
  receiverEmail?: string;

  @ApiPropertyOptional({ example: '2026-12-24T08:00:00+01:00' }) @IsOptional() @IsDateString()
  plannedDispatchAt?: string;

  @ApiPropertyOptional({ example: '2026-12-24' }) @IsOptional() @IsDateString(date)
  expectedDeliveryFrom?: string;

  @ApiPropertyOptional({ example: '2026-12-26' }) @IsOptional() @IsDateString(date)
  expectedDeliveryTo?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) @Transform(trim)
  note?: string;
}

/** Draft only. `lines`, if sent, replaces all lines. */
export class UpdateShipmentDto {
  @ApiPropertyOptional({ type: [ShipmentLineDto] })
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => ShipmentLineDto)
  lines?: ShipmentLineDto[];

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(150) @Transform(trim)
  receiverName?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) @Transform(trim)
  receiverPhone?: string;

  @ApiPropertyOptional() @IsOptional() @IsEmail() @MaxLength(254)
  receiverEmail?: string;

  @ApiPropertyOptional() @IsOptional() @IsDateString()
  plannedDispatchAt?: string;

  @ApiPropertyOptional() @IsOptional() @IsDateString(date)
  expectedDeliveryFrom?: string;

  @ApiPropertyOptional() @IsOptional() @IsDateString(date)
  expectedDeliveryTo?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) @Transform(trim)
  note?: string;
}

export class AssignShipmentDto {
  @ApiProperty({ enum: Provision }) @IsEnum(Provision)
  provision: Provision;

  @ApiPropertyOptional({ description: 'Internal' }) @IsOptional() @IsUUID()
  driverId?: string;

  @ApiPropertyOptional({ description: 'Internal' }) @IsOptional() @IsUUID()
  vehicleId?: string;

  @ApiPropertyOptional({ example: 'GIG Logistics', description: 'External' }) @IsOptional() @IsString() @MaxLength(150) @Transform(trim)
  providerName?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(150) @Transform(trim)
  providerContact?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  providerReference?: string;
}

export class QuantityLineDto {
  @ApiProperty() @IsUUID()
  lineId: string;

  @ApiProperty({ example: 20 }) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0)
  quantity: number;
}

export class DispatchShipmentDto {
  @ApiPropertyOptional({ type: [QuantityLineDto], description: 'Loaded per shipment line; lines left out are loaded in full' })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => QuantityLineDto)
  lines?: QuantityLineDto[];
}

export class DeliverShipmentDto {
  @ApiPropertyOptional({ type: [QuantityLineDto], description: 'Delivered per shipment line; lines left out are delivered in full' })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => QuantityLineDto)
  lines?: QuantityLineDto[];

  @ApiPropertyOptional({ description: 'Needed when the delivery is late (GET /shipment-reasons?kind=delay)' }) @IsOptional() @IsUUID()
  delayReasonId?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(trim)
  delayNote?: string;
}

export class FailShipmentDto {
  @ApiPropertyOptional({ description: 'GET /shipment-reasons?kind=failure (required; checked by the service)' }) @IsOptional() @IsUUID()
  reasonId?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(trim)
  note?: string;
}

export class ReturnShipmentDto {
  @ApiPropertyOptional({ description: 'Where the goods go back into stock (required unless writeOff)' }) @IsOptional() @IsUUID()
  locationId?: string;

  @ApiPropertyOptional({ default: false, description: 'true = goods are written off, nothing goes back into stock' })
  @IsOptional() @IsBoolean()
  writeOff?: boolean;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(trim)
  note?: string;
}

export class DelayReasonDto {
  @ApiProperty() @IsUUID()
  reasonId: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(trim)
  note?: string;
}

export class NoteDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(trim)
  note?: string;
}

export class ReasonsQuery {
  @ApiPropertyOptional({ enum: ReasonKind }) @IsOptional() @IsEnum(ReasonKind)
  kind?: ReasonKind;
}

export class CreateShipmentReasonDto {
  @ApiProperty({ enum: ReasonKind }) @IsEnum(ReasonKind)
  kind: ReasonKind;

  @ApiProperty({ example: 'Road closed' }) @IsString() @MaxLength(80) @Transform(trim)
  name: string;
}

export const SHIPMENT_SORTS = ['newest', 'oldest', 'delivery', 'number'] as const;

export class ListShipmentsQuery {
  @ApiPropertyOptional({ example: 'SHP-0001', description: 'Shipment number or receiver' }) @IsOptional() @IsString() @MaxLength(100) @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  q?: string;

  @ApiPropertyOptional({ enum: ShipmentStatus }) @IsOptional() @IsEnum(ShipmentStatus)
  status?: ShipmentStatus;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  driverId?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  orderId?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  transferId?: string;

  @ApiPropertyOptional({ description: 'Open shipments past their delivery window' })
  @IsOptional() @Transform(({ value }) => value === true || value === 'true') @IsBoolean()
  late?: boolean;

  @ApiPropertyOptional({ example: '2026-12-01', description: 'Created from' }) @IsOptional() @IsDateString(date)
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31', description: 'Created to (inclusive)' }) @IsOptional() @IsDateString(date)
  to?: string;

  @ApiPropertyOptional({ description: 'Several statuses, comma separated' }) @IsOptional() @IsString() @MaxLength(160)
  statuses?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  vehicleId?: string;

  @ApiPropertyOptional({ enum: ['internal', 'external'], description: 'Own driver or an outside provider' }) @IsOptional() @IsIn(['internal', 'external'])
  carrier?: 'internal' | 'external';

  @ApiPropertyOptional({ enum: SHIPMENT_SORTS, default: 'newest' }) @IsOptional() @IsIn(SHIPMENT_SORTS)
  sort?: (typeof SHIPMENT_SORTS)[number] = 'newest';

  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 50, maximum: 200 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200)
  limit: number = 50;
}

export class SummaryQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;
}
