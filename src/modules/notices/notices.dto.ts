import { ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsOptional, IsUUID } from 'class-validator';

export class ReadNoticesDto {
  @ApiPropertyOptional({ type: [String], description: 'Left out: all of them' }) @IsOptional() @IsArray() @ArrayMaxSize(100) @IsUUID(undefined, { each: true })
  ids?: string[];
}
