/** Request DTOs for shipments. */
import { ApiProperty, ApiPropertyOptional, OmitType, PickType } from '@nestjs/swagger';
import { VehicleType } from '../../vehicles/entities/vehicle.entity';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsDefined, IsEmail, IsEnum, IsIn, IsInt, IsLatitude, IsLongitude, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';
import { Provision, ReasonKind, ShipmentStatus } from '../shipment.entity';

import { FEE_FROM, FeeFrom } from '../../cash/cash.entity';
import { PaidDto } from '../../cash/cash.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const date = { strict: true };

export class PlaceDto {
  @ApiProperty({ example: '14 Allen Avenue' }) @IsString() @IsNotEmpty({ message: 'Enter the address.' }) @MaxLength(200) @Transform(trim)
  line1: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  city?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  state?: string;

  @ApiPropertyOptional() @IsOptional() @IsLatitude()
  latitude?: number;

  @ApiPropertyOptional() @IsOptional() @IsLongitude()
  longitude?: number;
}
export class ItemDto {
  @ApiProperty({ example: 'Box of shoes' }) @IsString() @IsNotEmpty({ message: 'Say what is delivered.' }) @MaxLength(150) @Transform(trim)
  description: string;

  @ApiProperty({ example: 2 }) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001, { message: 'Quantity must be greater than zero.' }) @Max(1e9)
  quantity: number;
}
/** Somebody from outside: what they drive and who they are; and who goes along. Left out = stays as it is, null = taken away. */
export class TruckDto {
  @ApiPropertyOptional({ example: 'KJA-482XB' }) @IsOptional() @IsString() @MaxLength(20) @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  truckPlate?: string | null;

  @ApiPropertyOptional({ enum: VehicleType }) @IsOptional() @IsEnum(VehicleType)
  truckType?: VehicleType | null;

  @ApiPropertyOptional({ example: 'Sani Umar' }) @IsOptional() @IsString() @MaxLength(150) @Transform(trim)
  truckDriver?: string | null;

  @ApiPropertyOptional({ example: '08031234567' }) @IsOptional() @IsString() @MaxLength(20) @Transform(trim)
  truckDriverPhone?: string | null;

  @ApiPropertyOptional({ example: 'sani@example.com' }) @IsOptional() @IsEmail({}, { message: "Enter the rider's email like name@example.com." }) @MaxLength(254) @Transform(trim)
  truckDriverEmail?: string | null;

  @ApiPropertyOptional({ description: 'The user who follows the load (GET /following/people)' }) @IsOptional() @IsUUID()
  followedBy?: string | null;
}

/** Whoever carries it, when it isn't a driver of the business: a name, and a phone or an email for their link. Nothing about them is kept anywhere else. */
export class RiderDto extends OmitType(TruckDto, ['truckDriver', 'followedBy'] as const) {
  @ApiProperty({ example: 'Sani Umar' }) @IsString() @IsNotEmpty({ message: 'Enter who carries it.' }) @MaxLength(150) @Transform(trim)
  truckDriver: string;

  @ApiPropertyOptional({ example: 'GIG Logistics', description: 'Who they ride for, if anybody' }) @IsOptional() @IsString() @MaxLength(150) @Transform(trim)
  providerName?: string;
}

export class CreateDeliveryDto {
  @ApiProperty() @IsUUID()
  branchId: string;

  @ApiPropertyOptional({ description: 'Who asked for it' }) @IsOptional() @IsUUID()
  customerId?: string;

  @ApiPropertyOptional({ type: PlaceDto }) @IsOptional() @ValidateNested() @Type(() => PlaceDto)
  pickup?: PlaceDto;

  @ApiProperty({ type: PlaceDto }) @IsDefined({ message: 'Enter where it goes.' }) @ValidateNested() @Type(() => PlaceDto)
  address: PlaceDto;

  @ApiProperty() @IsString() @IsNotEmpty({ message: 'Enter who receives it.' }) @MaxLength(150) @Transform(trim)
  receiverName: string;

  @ApiPropertyOptional({ example: '0803 123 4567' }) @IsOptional() @IsString() @MaxLength(20) @Transform(trim)
  receiverPhone?: string;

  @ApiPropertyOptional() @IsOptional() @IsEmail() @MaxLength(254)
  receiverEmail?: string;

  @ApiProperty({ type: [ItemDto] }) @IsArray() @ArrayMinSize(1, { message: 'Add at least one item.' }) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => ItemDto)
  items: ItemDto[];

  @ApiPropertyOptional({ example: '2026-12-24' }) @IsOptional() @IsDateString(date)
  deliverOn?: string;

  @ApiPropertyOptional({ example: 3000, description: 'What the delivery costs' }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(1e11)
  charge?: number;

  @ApiPropertyOptional({ enum: FEE_FROM, description: 'Who pays it: the receiver on top of the goods, out of the money for the goods, the client later, or it is paid already' }) @IsOptional() @IsIn(FEE_FROM)
  feeFrom?: FeeFrom;

  @ApiPropertyOptional({ example: 20000, description: 'Collected from the receiver for the goods; owed to the client' }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(1e11)
  collectGoods?: number;

  @ApiPropertyOptional({ description: 'With vehicleId: gives it to this rider straight away (needs shipments.assign)' }) @IsOptional() @IsUUID()
  driverId?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  vehicleId?: string;

  @ApiPropertyOptional({ type: RiderDto, description: 'Instead of driverId: somebody from outside carries it (needs shipments.assign)' }) @IsOptional() @ValidateNested() @Type(() => RiderDto)
  rider?: RiderDto;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) @Transform(trim)
  note?: string;
}
/** One row of a list: the client, the pickup, the day and who pays are the same for all of them. */
export class ManyRowDto extends PickType(CreateDeliveryDto, ['address', 'receiverName', 'receiverPhone', 'items', 'charge', 'collectGoods', 'note'] as const) {}
export class CreateManyDto extends PickType(CreateDeliveryDto, ['branchId', 'customerId', 'pickup', 'deliverOn', 'feeFrom'] as const) {
  @ApiProperty({ type: [ManyRowDto] }) @IsArray() @ArrayMinSize(1, { message: 'Add at least one delivery.' }) @ArrayMaxSize(100, { message: 'At most 100 deliveries at a time.' }) @ValidateNested({ each: true }) @Type(() => ManyRowDto)
  deliveries: ManyRowDto[];
}
export class UsualQuery {
  @ApiProperty() @IsUUID()
  customerId: string;
}
/** Either a saved delivery, or the branch and the places of one that is still being typed. */
export class BestRiderQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  shipmentId?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;

  @ApiPropertyOptional({ example: '2026-12-24' }) @IsOptional() @IsDateString(date)
  date?: string;

  @ApiPropertyOptional({ description: 'Where it goes' }) @IsOptional() @IsLatitude()
  latitude?: number;

  @ApiPropertyOptional() @IsOptional() @IsLongitude()
  longitude?: number;

  @ApiPropertyOptional({ description: 'Where it is picked up; left out, the branch' }) @IsOptional() @IsLatitude()
  fromLatitude?: number;

  @ApiPropertyOptional() @IsOptional() @IsLongitude()
  fromLongitude?: number;
}
export class PlaceAskedDto {
  @ApiPropertyOptional({ example: 'Opposite the yellow church' }) @IsOptional() @IsString() @MaxLength(200) @Transform(trim)
  line1?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  city?: string;

  @ApiPropertyOptional({ description: "The receiver's, when there is no address yet" }) @IsOptional() @IsString() @MaxLength(20) @Transform(trim)
  phone?: string;
}
export class FindPlacesDto {
  @ApiProperty({ type: [PlaceAskedDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => PlaceAskedDto)
  places: PlaceAskedDto[];
}
export class BeforeQuery {
  @ApiProperty({ example: '0803 123 4567' }) @IsString() @IsNotEmpty() @MaxLength(20) @Transform(trim)
  phone: string;
}
/** Until it leaves. Replaces everything; the branch stays, and the driver is changed with assign. */
export class UpdateDeliveryDto extends OmitType(CreateDeliveryDto, ['branchId', 'driverId', 'vehicleId', 'rider'] as const) {
  /** When the form was opened (the record's updatedAt). Somebody saved since: 409 CHANGED_MEANWHILE. */
  @ApiPropertyOptional({ description: "The record's updatedAt when the form was opened" }) @IsOptional() @IsDateString()
  updatedAt?: string;
}

export const DAY_VIEWS = ['waiting', 'on_road', 'delivered', 'late', 'failed'] as const;
export class DayQuery {
  @ApiPropertyOptional({ example: '2026-12-24', description: "Default: today, in the business's timezone" }) @IsOptional() @IsDateString(date)
  day?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;

  @ApiPropertyOptional({ description: 'Number, receiver, client, rider or address' }) @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  q?: string;

  @ApiPropertyOptional({ enum: DAY_VIEWS }) @IsOptional() @IsIn(DAY_VIEWS)
  show?: (typeof DAY_VIEWS)[number];
}

export class UpdateShipmentDto {
  /** When the form was opened (the record's updatedAt). Somebody saved since: 409 CHANGED_MEANWHILE. */
  @ApiPropertyOptional({ description: "The record's updatedAt when the form was opened" }) @IsOptional() @IsDateString()
  updatedAt?: string;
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

export class ChangeTruckDto extends TruckDto {
  @ApiPropertyOptional({ example: 'The first vehicle broke down at Ore' }) @IsOptional() @IsString() @MaxLength(300) @Transform(trim)
  note?: string;
}

export class AssignShipmentDto extends TruckDto {
  @ApiProperty({ enum: Provision }) @IsEnum(Provision)
  provision: Provision;

  @ApiPropertyOptional({ description: 'Internal' }) @IsOptional() @IsUUID()
  driverId?: string;

  @ApiPropertyOptional({ description: 'Internal' }) @IsOptional() @IsUUID()
  vehicleId?: string;

  @ApiPropertyOptional({ example: 'GIG Logistics', description: 'External; the name of the rider when left out' }) @IsOptional() @IsString() @MaxLength(150) @Transform(trim)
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
  @ApiPropertyOptional({ type: [QuantityLineDto], description: 'Loaded per delivery line; lines left out are loaded in full' })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => QuantityLineDto)
  lines?: QuantityLineDto[];
}

export class DeliverShipmentDto {
  @ApiPropertyOptional({ type: [QuantityLineDto], description: 'Delivered per delivery line; lines left out are delivered in full' })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => QuantityLineDto)
  lines?: QuantityLineDto[];

  @ApiPropertyOptional({ description: 'Needed when the delivery is late (GET /shipment-reasons?kind=delay)' }) @IsOptional() @IsUUID()
  delayReasonId?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(trim)
  delayNote?: string;

  @ApiPropertyOptional({ type: PaidDto, description: 'What the receiver paid, when there was something to collect' }) @IsOptional() @ValidateNested() @Type(() => PaidDto)
  paid?: PaidDto;
}

export class DeliverWithoutCodeDto extends DeliverShipmentDto {
  @ApiProperty({ example: "Their phone is off; the shop's manager received the goods" }) @IsString() @IsNotEmpty({ message: 'Say why there is no code.' }) @MaxLength(300) @Transform(trim)
  reason: string;
}

export class FailShipmentDto {
  @ApiPropertyOptional({ description: 'GET /shipment-reasons?kind=failure (required; checked by the service)' }) @IsOptional() @IsUUID()
  reasonId?: string;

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
  @ApiPropertyOptional({ example: 'DEL-0001', description: 'Delivery number or receiver' }) @IsOptional() @IsString() @MaxLength(100) @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  q?: string;

  @ApiPropertyOptional({ enum: ShipmentStatus }) @IsOptional() @IsEnum(ShipmentStatus)
  status?: ShipmentStatus;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  driverId?: string;

  @ApiPropertyOptional({ description: 'The client who sent it' }) @IsOptional() @IsUUID()
  customerId?: string;

  @ApiPropertyOptional({ description: 'Open deliveries past their delivery window' })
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

  @ApiPropertyOptional({ enum: ['internal', 'external'], description: 'Own rider or an outside provider' }) @IsOptional() @IsIn(['internal', 'external'])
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
