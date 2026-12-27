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
import { IsBoolean, IsEmail, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

const trimLower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);

// At least 10 characters, with at least one letter and one number.
export const PASSWORD_RULE = /^(?=.*[A-Za-z])(?=.*\d).{10,128}$/;
export const PASSWORD_MESSAGE = 'Password must be 10-128 characters and include at least one letter and one number.';

const digits = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.replace(/\s/g, '') : value);

/** The second step (second-step.service.ts). `device` and `deviceName` are added by the web app itself. */
export class StepDto {
  @ApiPropertyOptional({ example: '482913', description: 'The code by email or from the app; without it the answer says which one is needed' })
  @IsOptional() @IsString() @Transform(digits) @Matches(/^\d{6}$/, { message: 'Type the 6 digits.' })
  code?: string;

  @ApiPropertyOptional({ description: 'No code on this phone or computer for 30 days' })
  @IsOptional() @IsBoolean()
  remember?: boolean;

  @ApiPropertyOptional({ description: 'The key this phone or computer got at an earlier sign-in' })
  @IsOptional() @IsString() @MaxLength(100)
  device?: string;

  @ApiPropertyOptional({ example: 'Chrome on Android' })
  @IsOptional() @IsString() @MaxLength(60)
  deviceName?: string;
}

export class AppCodeDto {
  @ApiProperty({ example: '482913' })
  @IsString() @Transform(digits) @Matches(/^\d{6}$/, { message: 'Type the 6 digits.' })
  code: string;
}

export class OwnPasswordDto {
  @ApiProperty({ description: 'Their password, so somebody at an open screen can not change this' })
  @IsString() @IsNotEmpty({ message: 'Type your password.' }) @MaxLength(128)
  password: string;
}

export class LoginDto extends StepDto {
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

export class ChangePasswordDto extends StepDto {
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
