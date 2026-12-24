/** Request DTOs for alerts and alert rules. */
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { AlertRule, AlertStatus } from '../alert.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class ListAlertsQuery {
  @ApiPropertyOptional({ enum: AlertStatus, description: 'Default: open and acknowledged' }) @IsOptional() @IsEnum(AlertStatus)
  status?: AlertStatus;

  @ApiPropertyOptional({ enum: AlertRule }) @IsOptional() @IsEnum(AlertRule)
  rule?: AlertRule;

  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 50, maximum: 200 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200)
  limit: number = 50;
}

export class CloseAlertDto {
  @ApiPropertyOptional({ example: 'Reordered 100 cartons from Golden Grains' }) @IsOptional() @IsString() @MaxLength(500) @Transform(trim)
  note?: string;
}

class Toggle {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() enabled?: boolean;
}
class WithDays extends Toggle {
  @ApiPropertyOptional({ minimum: 1, maximum: 365 }) @IsOptional() @IsInt() @Min(1) @Max(365) days?: number;
}
class Adjustment extends Toggle {
  @ApiPropertyOptional({ minimum: 1 }) @IsOptional() @IsInt() @Min(1) units?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: 100 }) @IsOptional() @IsInt() @Min(1) @Max(100) percent?: number;
}
class VehicleDue extends WithDays {
  @ApiPropertyOptional({ minimum: 1 }) @IsOptional() @IsInt() @Min(1) km?: number;
}

/** Only the parts sent change. */
export class UpdateAlertRulesDto {
  @ApiPropertyOptional({ type: Toggle }) @IsOptional() @ValidateNested() @Type(() => Toggle) newSale?: Toggle;
  @ApiPropertyOptional({ type: Toggle }) @IsOptional() @ValidateNested() @Type(() => Toggle) lowStock?: Toggle;
  @ApiPropertyOptional({ type: WithDays }) @IsOptional() @ValidateNested() @Type(() => WithDays) expiryRisk?: WithDays;
  @ApiPropertyOptional({ type: Adjustment }) @IsOptional() @ValidateNested() @Type(() => Adjustment) unusualAdjustment?: Adjustment;
  @ApiPropertyOptional({ type: Toggle }) @IsOptional() @ValidateNested() @Type(() => Toggle) deliveryShortage?: Toggle;
  @ApiPropertyOptional({ type: Toggle }) @IsOptional() @ValidateNested() @Type(() => Toggle) shipmentLate?: Toggle;
  @ApiPropertyOptional({ type: VehicleDue }) @IsOptional() @ValidateNested() @Type(() => VehicleDue) vehicleDue?: VehicleDue;
  @ApiPropertyOptional({ type: WithDays }) @IsOptional() @ValidateNested() @Type(() => WithDays) licenceDue?: WithDays;
}
