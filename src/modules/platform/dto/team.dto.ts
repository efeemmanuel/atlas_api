import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayNotEmpty, ArrayUnique, IsArray, IsEmail, IsOptional, IsString, IsUUID, Length, MaxLength } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateMemberDto {
  @ApiProperty({ example: 'Ngozi Eze' }) @IsString() @Transform(trim) @Length(2, 150, { message: 'Enter their full name.' })
  fullName: string;

  @ApiProperty({ example: 'ngozi@example.com' }) @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value)) @IsEmail({}, { message: 'Enter a valid email address.' }) @MaxLength(254)
  email: string;

  @ApiProperty({ type: [String] }) @IsArray() @ArrayNotEmpty({ message: 'Choose at least one role.' }) @ArrayUnique() @IsUUID(undefined, { each: true })
  roleIds: string[];
}

export class UpdateMemberDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Transform(trim) @Length(2, 150, { message: 'Enter their full name.' })
  fullName?: string;

  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayNotEmpty({ message: 'Choose at least one role.' }) @ArrayUnique() @IsUUID(undefined, { each: true })
  roleIds?: string[];
}

export class TeamQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  q?: string;
}

export class CreatePlatformRoleDto {
  @ApiProperty({ example: 'Finance' }) @IsString() @Transform(trim) @Length(2, 80, { message: 'Enter a name for the role.' })
  name: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) @Transform(trim)
  description?: string;

  @ApiProperty({ type: [String], description: 'Keys from GET /platform/permissions' }) @IsArray() @ArrayNotEmpty({ message: 'Tick at least one permission.' }) @IsString({ each: true })
  permissions: string[];
}
export class UpdatePlatformRoleDto extends PartialType(CreatePlatformRoleDto) {}
