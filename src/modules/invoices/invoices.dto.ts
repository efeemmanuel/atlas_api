import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayNotEmpty, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { IsDay } from '../billing/days';
import { INVOICE_STATUSES, InvoiceStatus, PAY_METHODS, PayMethod, SEND_WAYS, SEND_WHATS, SendWay, SendWhat } from './invoice.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const CASH = { maxDecimalPlaces: 2 };

export class InvoiceOrderLineDto {
  @ApiProperty() @IsUUID() orderLineId: string;
  @ApiProperty() @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) quantity: number;
}
export class InvoiceExtraDto {
  @ApiProperty({ example: 'Delivery to Kano' }) @IsString() @Transform(trim) @MinLength(1, { message: 'Say what each line is for.' }) @MaxLength(250) text: string;
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) quantity?: number;
  @ApiProperty({ description: 'For one' }) @IsNumber(CASH, { message: 'Enter an amount with at most 2 decimals.' }) @Min(0.01, { message: 'An amount must be above zero.' }) @Max(1e11) unitPrice: number;
}
export class InvoiceDeliveryDto {
  @ApiProperty() @IsUUID() shipmentId: string;
  @ApiPropertyOptional({ description: "Another price than the delivery has; the delivery gets it too" }) @IsOptional() @IsNumber(CASH, { message: 'Enter an amount with at most 2 decimals.' }) @Min(0.01, { message: 'An amount must be above zero.' }) @Max(1e11) price?: number;
}
export class MakeInvoiceDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID() orderId?: string;
  @ApiPropertyOptional({ description: 'Without an order' }) @IsOptional() @IsUUID() customerPartnerId?: string;
  @ApiPropertyOptional({ description: 'Without an order' }) @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional({ type: [InvoiceOrderLineDto], description: 'Left out: all that was delivered and not invoiced yet, or the whole order while nothing was delivered' })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ArrayUnique((x: InvoiceOrderLineDto) => x?.orderLineId) @ValidateNested({ each: true }) @Type(() => InvoiceOrderLineDto) lines?: InvoiceOrderLineDto[];
  @ApiPropertyOptional({ type: [InvoiceDeliveryDto], description: 'Deliveries to charge for, all of one customer and branch' })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ArrayUnique((x: InvoiceDeliveryDto) => x?.shipmentId) @ValidateNested({ each: true }) @Type(() => InvoiceDeliveryDto) deliveries?: InvoiceDeliveryDto[];
  @ApiPropertyOptional({ type: [InvoiceExtraDto] }) @IsOptional() @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => InvoiceExtraDto) extras?: InvoiceExtraDto[];
  @ApiPropertyOptional() @IsOptional() @IsDay() issuedOn?: string;
  @ApiPropertyOptional() @IsOptional() @IsDay() dueOn?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) @Transform(trim) note?: string;
}

export class RecordPaymentDto {
  @ApiProperty() @IsUUID() customerPartnerId: string;
  @ApiPropertyOptional({ description: 'Pay this one first; what is over goes to the oldest' }) @IsOptional() @IsUUID() invoiceId?: string;
  @ApiProperty() @IsNumber(CASH, { message: 'Enter an amount with at most 2 decimals.' }) @Min(0.01, { message: 'The amount must be above zero.' }) @Max(1e12) amount: number;
  @ApiProperty({ enum: PAY_METHODS }) @IsIn(PAY_METHODS) method: PayMethod;
  @ApiProperty() @IsDay() paidOn: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim) reference?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(trim) note?: string;
  @ApiPropertyOptional({ description: 'Save although another payment has this reference' }) @IsOptional() @IsBoolean() confirmDuplicate?: boolean;
  @ApiPropertyOptional({ enum: SEND_WAYS, isArray: true, description: 'Send the customer a receipt for `invoiceId`' }) @IsOptional() @IsArray() @ArrayUnique() @IsIn(SEND_WAYS, { each: true }) receiptBy?: SendWay[];
}
export class ShareInvoiceDto {
  @ApiProperty({ enum: SEND_WHATS }) @IsIn(SEND_WHATS) what: SendWhat;
}
export class SendInvoiceDto extends ShareInvoiceDto {
  @ApiProperty({ enum: SEND_WAYS, isArray: true }) @IsArray() @ArrayNotEmpty({ message: 'Choose how to send it.' }) @ArrayUnique() @IsIn(SEND_WAYS, { each: true }) by: SendWay[];
}
export class ReasonDto {
  @ApiProperty() @IsString() @Transform(trim) @MinLength(1, { message: 'Say why.' }) @MaxLength(500) reason: string;
}

class PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() customerPartnerId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim) search?: string;
  @ApiPropertyOptional() @IsOptional() @IsDay() from?: string;
  @ApiPropertyOptional() @IsOptional() @IsDay() to?: string;
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @ApiPropertyOptional({ default: 20, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit: number = 20;
}
export class ListInvoicesQuery extends PageQuery {
  @ApiPropertyOptional({ enum: [...INVOICE_STATUSES, 'overdue'] }) @IsOptional() @IsIn([...INVOICE_STATUSES, 'overdue']) status?: InvoiceStatus | 'overdue';
  @ApiPropertyOptional() @IsOptional() @IsUUID() orderId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() shipmentId?: string;
}
export class ListPaymentsQuery extends PageQuery {
  @ApiPropertyOptional({ enum: PAY_METHODS }) @IsOptional() @IsIn(PAY_METHODS) method?: PayMethod;
}
export class BranchQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
}
export class ToInvoiceQuery extends PageQuery {}
export class DeliveriesQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() customerPartnerId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional({ description: 'Start from this delivery: its customer and branch' }) @IsOptional() @IsUUID() shipmentId?: string;
}

class AllInvoiceSettings {
  @ApiProperty() @IsString() @MaxLength(30) @Transform(trim) taxName: string;
  @ApiProperty() @IsNumber(CASH) @Min(0) @Max(50) taxRate: number;
  @ApiProperty() @IsInt() @Min(0) @Max(365) daysToPay: number;
  @ApiProperty() @IsString() @MaxLength(100) @Transform(trim) bankName: string;
  @ApiProperty() @IsString() @MaxLength(150) @Transform(trim) accountName: string;
  @ApiProperty() @IsString() @MaxLength(40) @Transform(trim) accountNumber: string;
  @ApiProperty() @IsString() @MaxLength(500) @Transform(trim) instructions: string;
}
export class InvoiceSettingsDto extends PartialType(AllInvoiceSettings) {}
