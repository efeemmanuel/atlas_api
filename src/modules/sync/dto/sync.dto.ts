/** Request DTOs for offline sync. Each action's payload is checked against its online route's DTO. */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsIn, IsObject, IsOptional, IsString, Matches, MaxLength, ValidateNested } from 'class-validator';

export const USER_ACTIONS = [
  'goods_receipt.create',
  'goods_receipt.post',
  'stock_adjustment.create',
  'transfer.dispatch',
  'transfer.receive',
  'shipment.ready',
  'shipment.in_transit',
  'shipment.deliver',
  'shipment.fail',
] as const;
export const LINK_ACTIONS = ['delivery_link.receive', 'delivery_link.confirm_loading'] as const;

export class SyncActionDto {
  @ApiProperty({ example: '6f1c2a9e-8f7b-4c1d-9a33-2b7e5d0c4f10', description: 'Made on the device; the same key is never applied twice' })
  @IsString() @Matches(/^[A-Za-z0-9_-]{8,100}$/, { message: 'key must be 8 to 100 letters, numbers, - or _.' })
  key: string;

  @ApiProperty({ enum: [...USER_ACTIONS, ...LINK_ACTIONS] })
  @IsIn([...USER_ACTIONS, ...LINK_ACTIONS])
  type: string;

  @ApiProperty({ example: '2026-12-23T09:41:00+01:00', description: 'When it happened on the device' })
  @IsDateString()
  happenedAt: string;

  @ApiProperty({ example: { id: 'transfer id', lines: [] }, description: '"id" = the record acted on (when there is one); the rest is the online route\'s body' })
  @IsObject()
  payload: Record<string, unknown>;
}

export class SyncDto {
  @ApiPropertyOptional({ example: 'tab-lagos-wh-02' }) @IsOptional() @IsString() @MaxLength(100)
  deviceId?: string;

  @ApiProperty({ type: [SyncActionDto], description: 'In the order they happened. Up to 100.' })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => SyncActionDto)
  actions: SyncActionDto[];
}

export class ReferenceQuery {
  @ApiPropertyOptional({ description: 'Only products and locations changed after this time' }) @IsOptional() @IsDateString()
  since?: string;
}
