/** Request DTOs for employees and invitations. */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { UserStatus } from '../../auth/entities/user.entity';
import { PASSWORD_MESSAGE, PASSWORD_RULE } from '../../auth/dto/auth.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const trimLower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);

export class AccessDto {
  @ApiPropertyOptional({ example: ['Dispatcher'], description: 'Role names. Applied when roles arrive (Module 5).' })
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(80, { each: true })
  roles?: string[];

  @ApiPropertyOptional({ example: ['LAG'], description: 'Branch codes, or ["ALL"].' })
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) @MaxLength(10, { each: true })
  branches?: string[];
}

class PersonDto {
  @ApiProperty({ example: 'Tunde Bello' })
  @IsString() @IsNotEmpty({ message: 'Full name is required.' }) @MaxLength(150) @Transform(trim)
  fullName: string;

  @ApiProperty({ example: 'tunde@chifoods.com' })
  @Transform(trimLower) @IsEmail({}, { message: 'Enter a valid email address.' }) @MaxLength(254)
  email: string;

  @ApiPropertyOptional({ example: '0803 123 4567' })
  @IsOptional() @IsString() @MaxLength(25)
  phone?: string;
}

export class InviteEmployeeDto extends PersonDto {
  @ApiPropertyOptional({ type: AccessDto })
  @IsOptional() @ValidateNested() @Type(() => AccessDto)
  access?: AccessDto;
}

export class CreateEmployeeDto extends PersonDto {
  @ApiPropertyOptional({ description: `Leave out to generate one. ${PASSWORD_MESSAGE}` })
  @IsOptional() @IsString() @Matches(PASSWORD_RULE, { message: PASSWORD_MESSAGE })
  temporaryPassword?: string;
}

export class UpdateEmployeeDto {
  @ApiPropertyOptional({ example: 'Tunde Bello' })
  @IsOptional() @IsString() @IsNotEmpty({ message: 'Full name cannot be blank.' }) @MaxLength(150) @Transform(trim)
  fullName?: string;

  @ApiPropertyOptional({ example: '0803 123 4567', description: 'Send "" to clear it.' })
  @IsOptional() @IsString() @MaxLength(25)
  phone?: string;
}

class PageQuery {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit: number = 20;
}

export class ListEmployeesQuery extends PageQuery {
  @ApiPropertyOptional({ enum: ['name', 'newest', 'last_login'] }) @IsOptional() @IsIn(['name', 'newest', 'last_login'])
  sort?: string;

  @ApiPropertyOptional({ description: 'Matches name or email' })
  @IsOptional() @IsString() @MaxLength(100) @Transform(trim)
  search?: string;

  @ApiPropertyOptional({ enum: [UserStatus.ACTIVE, UserStatus.DEACTIVATED] })
  @IsOptional() @IsEnum(UserStatus)
  status?: UserStatus;
}

export class ListInvitationsQuery extends PageQuery {
  @ApiPropertyOptional({ enum: ['pending', 'accepted', 'revoked', 'expired'] })
  @IsOptional() @IsIn(['pending', 'accepted', 'revoked', 'expired'])
  status?: string;
}

export class AcceptInvitationDto {
  @ApiProperty({ description: 'The token from the invitation link' })
  @IsString() @IsNotEmpty()
  token: string;

  @ApiProperty({ example: 'Lagos2026secure', description: PASSWORD_MESSAGE })
  @IsString() @Matches(PASSWORD_RULE, { message: PASSWORD_MESSAGE })
  password: string;

  @ApiPropertyOptional({ example: 'Chrome on Android', description: 'Added by the web app' }) @IsOptional() @IsString() @MaxLength(60)
  deviceName?: string;
}
