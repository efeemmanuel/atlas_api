import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsISO4217CurrencyCode, IsNumber, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PAY_METHODS } from './billing.entity';
import { IsDay } from './days';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const trimLower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);
const BIG = 999_999_999_999;

/** Optional text of at most n letters. */
const Text = (n: number) => (target: object, key: string) => {
  for (const d of [ApiPropertyOptional(), IsOptional(), IsString(), Transform(trim), MaxLength(n)]) d(target, key);
};

export class BillLineDto {
  @ApiProperty({ example: 'Extra training day' }) @IsString() @Transform(trim) @Length(1, 200, { message: 'Say what each line is for.' })
  text: string;

  @ApiProperty({ example: 25000, description: 'Below zero for a discount' }) @IsNumber({ maxDecimalPlaces: 2 }) @Min(-BIG) @Max(BIG)
  amount: number;
}

export class ListInvoicesQuery {
  @ApiPropertyOptional({ enum: ['open', 'overdue', 'notice', 'paid', 'void'], description: 'notice = the business says it has paid' }) @IsOptional() @IsIn(['open', 'overdue', 'notice', 'paid', 'void'])
  status?: 'open' | 'overdue' | 'notice' | 'paid' | 'void';

  @ApiPropertyOptional() @IsOptional() @IsUUID()
  tenantId?: string;

  @ApiPropertyOptional({ description: 'Invoice number or business' }) @IsOptional() @IsString() @Transform(trim) @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit: number = 20;
}

export class ListAccountsQuery {
  @ApiPropertyOptional({ enum: ['billed', 'not_billed', 'owing'], description: 'not_billed = has a price but no invoices are made' }) @IsOptional() @IsIn(['billed', 'not_billed', 'owing'])
  state?: 'billed' | 'not_billed' | 'owing';

  @ApiPropertyOptional() @IsOptional() @IsString() @Transform(trim) @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit: number = 20;
}

export class InvoiceFieldsDto {
  @ApiProperty({ type: [BillLineDto] }) @IsArray() @ArrayMinSize(1, { message: 'Add at least one line.' }) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => BillLineDto)
  lines: BillLineDto[];

  @ApiProperty({ example: '2027-01-15' }) @IsDay()
  dueOn: string;

  @Text(1000)
  note?: string;
}
export class CreateInvoiceDto extends InvoiceFieldsDto {
  @ApiProperty() @IsUUID()
  tenantId: string;

  @ApiPropertyOptional({ description: 'Email it at once' }) @IsOptional() @IsBoolean()
  send?: boolean;
}

export class PaidNoticeDto {
  @ApiProperty() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(BIG)
  amount: number;

  @ApiProperty({ example: '2026-12-24' }) @IsDay()
  paidOn: string;

  @Text(100)
  reference?: string;

  @Text(500)
  note?: string;
}
export class RecordPaymentDto extends PaidNoticeDto {
  @ApiProperty({ enum: PAY_METHODS }) @IsIn(PAY_METHODS)
  method: string;
}

export class ReasonDto {
  @ApiProperty() @IsString() @Transform(trim) @Length(3, 500, { message: 'Say why, in a few words.' })
  reason: string;
}

export class AccountDto {
  @ApiPropertyOptional({ nullable: true, description: 'Null = no invoices are made by themselves' }) @ValidateIf((_, v) => v !== null) @IsDay()
  nextInvoiceOn: string | null;

  @ApiProperty({ type: [BillLineDto] }) @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => BillLineDto)
  extras: BillLineDto[];

  @ApiPropertyOptional({ nullable: true, description: 'Null = the owner' }) @IsOptional() @Transform(trimLower) @IsEmail({}, { message: 'Enter a valid email address.' }) @MaxLength(254)
  email?: string | null;

  @ApiProperty() @IsBoolean()
  neverSuspend: boolean;
}

export class BillingSettingsDto {
  @ApiProperty() @IsString() @Transform(trim) @Length(2, 150, { message: 'Enter the name to print on invoices.' })
  name: string;
  @Text(300) address?: string;
  @ApiPropertyOptional() @ValidateIf((_, v) => v !== undefined && v !== '') @Transform(trimLower) @IsEmail({}, { message: 'Enter a valid email address.' }) @MaxLength(254)
  email?: string;
  @Text(40) phone?: string;
  @Text(100) bankName?: string;
  @Text(150) accountName?: string;
  @Text(40) accountNumber?: string;
  @Text(1000) instructions?: string;

  @ApiProperty({ example: 'INV' }) @IsString() @Matches(/^[A-Z]{2,6}$/, { message: 'Invoice numbers start with 2 to 6 capital letters.' })
  prefix: string;
  @ApiProperty() @IsISO4217CurrencyCode()
  currency: string;
  @ApiProperty() @IsString() @MaxLength(60)
  timezone: string;
  @Text(30) taxName?: string;
  @ApiProperty() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100)
  taxRate: number;
  @ApiProperty() @IsInt() @Min(0) @Max(365)
  daysToPay: number;
  @ApiProperty() @IsInt() @Min(0) @Max(365)
  trialDays: number;
  @ApiProperty() @IsBoolean()
  emailInvoices: boolean;
  @ApiProperty() @IsInt() @Min(0) @Max(60)
  remindBefore: number;
  @ApiProperty() @IsInt() @Min(0) @Max(60)
  remindEvery: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsInt() @Min(0) @Max(365)
  suspendAfter?: number | null;
}
