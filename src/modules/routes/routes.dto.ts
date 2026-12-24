import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { IsDay } from '../billing/days';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class StopDto {
  @ApiProperty() @IsUUID() shipmentId: string;
  @ApiProperty({ enum: ['pickup', 'drop'] }) @IsIn(['pickup', 'drop']) kind: 'pickup' | 'drop';
}
export class PlanRouteDto {
  @ApiProperty() @IsDay() day: string;
  @ApiProperty({ example: '08:00', description: "In the business's own time" }) @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Enter a time like 08:00.' }) time: string;
  @ApiProperty({ description: 'The warehouse it leaves from' }) @IsUUID() startLocationId: string;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() comesBack?: boolean;
  @ApiPropertyOptional({ default: 15 }) @IsOptional() @IsInt() @Min(0) @Max(240) stopMinutes?: number;
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMinSize(1, { message: 'Choose at least one shipment.' }) @ArrayMaxSize(40, { message: 'At most 40 shipments on one route.' }) @ArrayUnique() @IsUUID(undefined, { each: true }) shipmentIds: string[];
  @ApiPropertyOptional({ type: [StopDto], description: 'Your own order. Left out: the order that takes the least time' }) @IsOptional() @IsArray() @ArrayMaxSize(80) @ValidateNested({ each: true }) @Type(() => StopDto) order?: StopDto[];
}
export class PreviewRouteDto extends PlanRouteDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID() vehicleId?: string;
  @ApiPropertyOptional({ description: 'The route being changed' }) @IsOptional() @IsUUID() routeId?: string;
}
export class SaveRouteDto extends PlanRouteDto {
  @ApiProperty() @IsUUID() driverId: string;
  @ApiProperty() @IsUUID() vehicleId: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) @Transform(trim) note?: string;
  @ApiPropertyOptional({ description: 'Accepted as Atlas suggested it' }) @IsOptional() @IsBoolean() suggested?: boolean;
}
export class SuggestRoutesDto {
  @ApiProperty() @IsDay() day: string;
  @ApiProperty({ example: '08:00' }) @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Enter a time like 08:00.' }) time: string;
  @ApiProperty({ description: 'The warehouse the routes leave from' }) @IsUUID() startLocationId: string;
  @ApiPropertyOptional({ default: 15 }) @IsOptional() @IsInt() @Min(0) @Max(240) stopMinutes?: number;
  @ApiPropertyOptional({ default: 8, description: 'The longest a vehicle may be out' }) @IsOptional() @IsInt() @Min(1) @Max(14) hours?: number;
}
export class ListRoutesQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() driverId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() vehicleId?: string;
  @ApiPropertyOptional({ enum: ['planned', 'on_road', 'done', 'cancelled'] }) @IsOptional() @IsIn(['planned', 'on_road', 'done', 'cancelled']) status?: string;
  @ApiPropertyOptional() @IsOptional() @IsDay() from?: string;
  @ApiPropertyOptional() @IsOptional() @IsDay() to?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim) search?: string;
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @ApiPropertyOptional({ default: 20, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit: number = 20;
}
export class WaitingQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
  @ApiPropertyOptional({ description: 'Also what is on this route now' }) @IsOptional() @IsUUID() routeId?: string;
}
