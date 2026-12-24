/**
 * Request DTOs: the exact shape each auth endpoint accepts.
 *
 * - class-validator rejects bad input before it reaches the service.
 * - @Transform trims spaces and lowercases emails, so "  Ada@X.com " == "ada@x.com".
 * - @ApiProperty feeds the Swagger documentation.
 * - The global ValidationPipe uses whitelist + forbidNonWhitelisted, so any
 *   extra field (e.g. someone sending "tenantId" or "isOwner") is rejected.
 */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsISO31661Alpha2, IsNotEmpty, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const trimLower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);

// At least 10 characters, with at least one letter and one number.
export const PASSWORD_RULE = /^(?=.*[A-Za-z])(?=.*\d).{10,128}$/;
export const PASSWORD_MESSAGE = 'Password must be 10-128 characters and include at least one letter and one number.';

export class LoginDto {
  @ApiProperty({ example: 'ada@chifoods.com' })
  @Transform(trimLower)
  @IsEmail({}, { message: 'Enter a valid email address.' })
  email: string;

  @ApiProperty({ example: 'Lagos2026secure' })
  @IsString()
  @IsNotEmpty({ message: 'Password is required.' })
  @MaxLength(128)
  password: string;
}

export class RefreshTokenDto {
  @ApiProperty({ description: 'The refresh token returned by login or a previous refresh' })
  @IsString()
  @IsNotEmpty()
  refreshToken: string;
}

export class ForgotPasswordDto {
  @ApiProperty({ example: 'ada@chifoods.com' })
  @Transform(trimLower)
  @IsEmail({}, { message: 'Enter a valid email address.' })
  email: string;
}

export class ResetPasswordDto {
  @ApiProperty({ description: 'The token from the reset link' })
  @IsString()
  @IsNotEmpty()
  token: string;

  @ApiProperty({ example: 'NewLagos2026secure', description: PASSWORD_MESSAGE })
  @IsString()
  @Matches(PASSWORD_RULE, { message: PASSWORD_MESSAGE })
  newPassword: string;
}

export class ChangePasswordDto {
  @ApiProperty({ example: 'tunde@chifoods.com' })
  @Transform(trimLower)
  @IsEmail({}, { message: 'Enter a valid email address.' })
  email: string;

  @ApiProperty({ description: 'Your current (or temporary) password' })
  @IsString()
  @IsNotEmpty({ message: 'Current password is required.' })
  currentPassword: string;

  @ApiProperty({ example: 'NewLagos2026secure', description: PASSWORD_MESSAGE })
  @IsString()
  @Matches(PASSWORD_RULE, { message: PASSWORD_MESSAGE })
  newPassword: string;
}
