/** Request DTOs for AI order capture. Saving uses the normal CreateOrderDto. */
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { CaptureStatus } from '../order-capture.entity';

export class CaptureMessageDto {
  @ApiPropertyOptional({ example: 'Good morning, pls send 50 ctn Indomie chicken and 20 bags semovita to our Ikeja shop. Mama Ngozi Stores' })
  @IsOptional() @IsString() @MaxLength(5000) @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  text?: string;
}

export class ListCapturesQuery {
  @ApiPropertyOptional({ enum: CaptureStatus }) @IsOptional() @IsEnum(CaptureStatus)
  status?: CaptureStatus;

  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit: number = 20;
}
