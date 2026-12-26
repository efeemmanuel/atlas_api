import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsDateString, IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { FEE_FROM, FeeFrom } from '../cash/cash.entity';
import { CreateDeliveryDto } from '../shipments/dto/shipment.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** What a client may say. The price, the rider and the branch are the office's. */
export class RequestDto extends PickType(CreateDeliveryDto, ['pickup', 'address', 'receiverName', 'items', 'deliverOn', 'feeFrom', 'collectGoods', 'note'] as const) {
  @ApiProperty({ example: '0803 123 4567' }) @Transform(trim) @IsString() @IsNotEmpty({ message: "Enter the receiver's phone number, so the rider can call them." }) @MaxLength(20)
  receiverPhone: string;
}
export class SendRequestsDto {
  @ApiProperty({ type: [RequestDto] }) @IsArray() @ArrayMinSize(1, { message: 'Add at least one delivery.' }) @ArrayMaxSize(30, { message: 'At most 30 deliveries at a time.' }) @ValidateNested({ each: true }) @Type(() => RequestDto)
  deliveries: RequestDto[];
}
export class ListRequestsQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
}
export class AcceptRequestsDto {
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ArrayUnique() @IsUUID('4', { each: true }) ids: string[];
  @ApiProperty({ description: 'The branch that delivers them' }) @IsUUID() branchId: string;
  @ApiPropertyOptional({ example: 3000, description: 'The price of each' }) @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(1e11) charge?: number;
  @ApiPropertyOptional({ enum: FEE_FROM, description: 'Left out: as the client asked' }) @IsOptional() @IsIn(FEE_FROM) feeFrom?: FeeFrom;
  @ApiPropertyOptional({ description: 'Left out: the day the client asked for' }) @IsOptional() @IsDateString({ strict: true }) deliverOn?: string;
}
export class RefuseRequestDto {
  @ApiProperty() @Transform(trim) @IsString() @IsNotEmpty({ message: 'Say why, so the client knows.' }) @MaxLength(300) reason: string;
}
/** To sign in. */
export class PhoneDto {
  @ApiProperty({ example: '0803 123 4567' }) @Transform(trim) @IsString() @IsNotEmpty({ message: 'Enter your phone number.' }) @MaxLength(25) phone: string;
}
export class EnterDto {
  @ApiProperty({ example: '482913' }) @Transform(trim) @Matches(/^\d{6}$/, { message: 'The code has 6 digits.' }) code: string;
}
export class ClientFileQuery {
  @ApiPropertyOptional({ description: 'Left out: today' }) @IsOptional() @IsDateString({ strict: true }) from?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString({ strict: true }) to?: string;
}
export class DayParam {
  @ApiProperty({ example: '2026-12-24' }) @IsDateString({ strict: true }) day: string;
  @IsOptional() @IsString() token?: string;
}
