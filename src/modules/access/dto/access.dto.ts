/** Request DTOs for roles and role assignments. */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsEnum, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { ScopeType } from '../entities/role-assignment.entity';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateRoleDto {
  @ApiProperty({ example: 'Dispatcher' })
  @IsString() @IsNotEmpty({ message: 'Role name is required.' }) @MaxLength(80) @Transform(trim)
  name: string;

  @ApiPropertyOptional({ example: 'Plans and dispatches deliveries' })
  @IsOptional() @IsString() @MaxLength(300) @Transform(trim)
  description?: string;

  @ApiProperty({ example: ['employees.view'], description: 'See GET /permissions for the list.' })
  @IsArray() @ArrayMaxSize(200) @IsString({ each: true })
  permissions: string[];
}

export class UpdateRoleDto {
  @ApiPropertyOptional({ example: 'Senior Dispatcher' })
  @IsOptional() @IsString() @IsNotEmpty({ message: 'Role name cannot be blank.' }) @MaxLength(80) @Transform(trim)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(300) @Transform(trim)
  description?: string;

  @ApiPropertyOptional({ description: 'Replaces the whole list.' })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @IsString({ each: true })
  permissions?: string[];
}

export class ChooseWaitingDto {
  @ApiProperty({ example: ['fleet.manage'], description: 'Out of what waits on the role (GET /roles, waiting). Empty: none of them.' })
  @IsArray() @ArrayMaxSize(200) @IsString({ each: true })
  give: string[];
}

export class AssignRoleDto {
  @ApiProperty() @IsUUID()
  roleId: string;

  @ApiProperty({ enum: ScopeType, description: 'tenant = all branches; branches = only branchIds' })
  @IsEnum(ScopeType)
  scopeType: ScopeType;

  @ApiPropertyOptional({ type: [String], description: 'Required when scopeType is "branches".' })
  @IsOptional() @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true })
  branchIds?: string[];
}

export class UpdateAssignmentDto {
  @ApiProperty({ enum: ScopeType })
  @IsEnum(ScopeType)
  scopeType: ScopeType;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional() @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true })
  branchIds?: string[];
}
