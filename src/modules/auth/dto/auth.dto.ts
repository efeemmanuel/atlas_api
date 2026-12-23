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

export class RegisterDto {
  @ApiProperty({ example: 'Chi Foods Ltd', description: 'The business name' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Business name is required.' })
  @MaxLength(150)
  businessName: string;

  @ApiProperty({ example: 'NG', description: 'ISO 3166-1 alpha-2 country code' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @IsISO31661Alpha2({ message: 'Country must be a 2-letter code, e.g. NG.' })
  country: string;

  @ApiProperty({ example: 'Ada Okafor' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Your full name is required.' })
  @MaxLength(150)
  fullName: string;

  @ApiProperty({ example: 'ada@chifoods.com' })
  @Transform(trimLower)
  @IsEmail({}, { message: 'Enter a valid email address.' })
  @MaxLength(254)
  email: string;

  @ApiProperty({ example: 'Lagos2026secure', description: PASSWORD_MESSAGE })
  @IsString()
  @Matches(PASSWORD_RULE, { message: PASSWORD_MESSAGE })
  password: string;

  @ApiPropertyOptional({ example: '+2348031234567' })
  @IsOptional()
  @Transform(trim)
  @Matches(/^\+?[0-9 ]{7,20}$/, { message: 'Enter a valid phone number, e.g. +234 803 123 4567.' })
  phone?: string;
}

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
