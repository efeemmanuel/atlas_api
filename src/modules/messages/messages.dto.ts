import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min } from 'class-validator';
import { AUDIENCE, MessageTo } from './message.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class PeopleQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(({ value }) => Number(value)) @IsInt() @Min(1) @Max(50) limit?: number;
}
export class ComposeQuery {
  @ApiProperty({ enum: AUDIENCE }) @IsIn([...AUDIENCE]) to: MessageTo;
  @ApiPropertyOptional() @IsOptional() @IsUUID() shipmentId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() customerId?: string;
}
export class SendMessageDto {
  @ApiProperty({ enum: AUDIENCE }) @IsIn([...AUDIENCE]) to: MessageTo;
  @ApiPropertyOptional() @IsOptional() @IsUUID() shipmentId?: string;
  @ApiPropertyOptional({ description: 'To a customer' }) @IsOptional() @IsUUID() customerId?: string;
  @ApiPropertyOptional({ enum: ['whatsapp', 'email', 'sms'] }) @IsOptional() @IsIn(['whatsapp', 'email', 'sms']) channel?: 'whatsapp' | 'email' | 'sms';
  @ApiPropertyOptional({ description: 'To colleagues' }) @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(20, { message: 'Choose 20 people at most.' }) @IsUUID(undefined, { each: true }) userIds?: string[];
  @ApiPropertyOptional({ description: 'Colleagues also get it by email' }) @IsOptional() @IsBoolean() email?: boolean;
  @ApiProperty() @IsString() @Transform(trim) @Length(3, 500, { message: 'Write a message of 3 to 500 letters.' }) text: string;
}
export class ReplyDto {
  @ApiProperty() @IsString() @Transform(trim) @Length(3, 500, { message: 'Write a message of 3 to 500 letters.' }) text: string;
}
export class ReadyDto {
  @ApiProperty({ enum: AUDIENCE }) @IsIn([...AUDIENCE]) audience: MessageTo;
  @ApiProperty() @IsString() @Transform(trim) @Length(2, 60, { message: 'Give it a name of 2 to 60 letters.' }) name: string;
  @ApiProperty() @IsString() @Transform(trim) @Length(3, 400, { message: 'Write a message of 3 to 400 letters.' }) text: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() hidden?: boolean;
}
