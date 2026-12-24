/** Request DTOs for orders. */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsEnum, IsIn, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import { OrderStatus } from '../order.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const date = { strict: true };

export class OrderLineDto {
  @ApiProperty() @IsUUID()
  productId: string;

  @ApiPropertyOptional({ description: 'Required when Inventory is on' }) @IsOptional() @IsUUID()
  shipFromLocationId?: string;

  @ApiProperty({ example: 10 }) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001, { message: 'Quantity must be greater than zero.' })
  quantity: number;

  @ApiProperty({ example: 9500 }) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0, { message: "Unit price can't be negative." })
  unitPrice: number;
}

export class CreateOrderDto {
  @ApiProperty() @IsUUID()
  branchId: string;

  @ApiProperty() @IsUUID()
  customerPartnerId: string;

  @ApiPropertyOptional({ description: "One of the customer's addresses. Defaults to their default delivery address." })
  @IsOptional() @IsUUID()
  deliveryAddressId?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(150) @Transform(trim)
  deliveryContactName?: string;

  @ApiPropertyOptional({ example: '0803 123 4567' }) @IsOptional() @IsString() @MaxLength(20) @Transform(trim)
  deliveryContactPhone?: string;

  @ApiPropertyOptional({ example: '2026-12-23', description: 'Defaults to today' }) @IsOptional() @IsDateString(date)
  orderDate?: string;

  @ApiPropertyOptional({ example: '2026-12-27' }) @IsOptional() @IsDateString(date)
  expectedDeliveryFrom?: string;

  @ApiPropertyOptional({ example: '2026-12-29' }) @IsOptional() @IsDateString(date)
  expectedDeliveryTo?: string;

  @ApiPropertyOptional({ example: 'PO-7781' }) @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  customerReference?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) @Transform(trim)
  note?: string;

  @ApiProperty({ type: [OrderLineDto] })
  @IsArray() @ArrayMinSize(1, { message: 'Add at least one product.' }) @ArrayMaxSize(200)
  @ValidateNested({ each: true }) @Type(() => OrderLineDto)
  lines: OrderLineDto[];
}

/** Draft only. Every field optional; `lines`, if sent, replaces all lines. Branch and customer can't change. */
export class UpdateOrderDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  deliveryAddressId?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(150) @Transform(trim)
  deliveryContactName?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) @Transform(trim)
  deliveryContactPhone?: string;

  @ApiPropertyOptional() @IsOptional() @IsDateString(date)
  orderDate?: string;

  @ApiPropertyOptional() @IsOptional() @IsDateString(date)
  expectedDeliveryFrom?: string;

  @ApiPropertyOptional() @IsOptional() @IsDateString(date)
  expectedDeliveryTo?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  customerReference?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) @Transform(trim)
  note?: string;

  @ApiPropertyOptional({ type: [OrderLineDto] })
  @IsOptional() @IsArray() @ArrayMinSize(1, { message: 'Add at least one product.' }) @ArrayMaxSize(200)
  @ValidateNested({ each: true }) @Type(() => OrderLineDto)
  lines?: OrderLineDto[];
}

export class CancelOrderDto {
  @ApiPropertyOptional({ example: 'Customer changed their mind', description: 'Required (checked by the service)' })
  @IsOptional() @IsString() @MaxLength(500) @Transform(trim)
  reason?: string;
}

export const ORDER_SORTS = ['newest', 'oldest', 'order_date', 'total_desc', 'total_asc', 'delivery'] as const;

export class DecideDiscountDto {
  @ApiProperty() @IsBoolean() approve: boolean;
  @ApiPropertyOptional({ description: 'Needed to refuse' }) @ValidateIf((o) => !o.approve || o.note) @IsString() @IsNotEmpty({ message: 'Say why you refuse it.' }) @MaxLength(500) @Transform(trim) note?: string;
}

export class ListOrdersQuery {
  @ApiPropertyOptional({ enum: ['waiting', 'approved', 'refused'], description: 'Orders below the price' }) @IsOptional() @IsIn(['waiting', 'approved', 'refused'])
  discount?: 'waiting' | 'approved' | 'refused';

  @ApiPropertyOptional({ enum: OrderStatus }) @IsOptional() @IsEnum(OrderStatus)
  status?: OrderStatus;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  customerId?: string;

  @ApiPropertyOptional({ example: '2026-12-01', description: 'Order date from' }) @IsOptional() @IsDateString(date)
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31', description: 'Order date to (inclusive)' }) @IsOptional() @IsDateString(date)
  to?: string;

  @ApiPropertyOptional({ description: 'Matches the order number or customer reference' })
  @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  q?: string;

  @ApiPropertyOptional({ description: 'Several statuses, comma separated (instead of status)' }) @IsOptional() @IsString() @MaxLength(120)
  statuses?: string;

  @ApiPropertyOptional({ description: 'Total at least' }) @IsOptional() @Type(() => Number) @Min(0)
  minTotal?: number;

  @ApiPropertyOptional({ description: 'Total at most' }) @IsOptional() @Type(() => Number) @Min(0)
  maxTotal?: number;

  @ApiPropertyOptional({ enum: ORDER_SORTS, default: 'newest' }) @IsOptional() @IsIn(ORDER_SORTS)
  sort?: (typeof ORDER_SORTS)[number] = 'newest';

  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 50, maximum: 200 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200)
  limit: number = 50;
}

export class OrderSummaryQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;
}
