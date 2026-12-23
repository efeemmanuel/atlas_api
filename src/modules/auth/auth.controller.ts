/**
 * AuthController: the HTTP routes for sign-up and sign-in.
 *
 * Controllers stay thin: read the request, call the service, return the result.
 * All rules live in AuthService.
 *
 * Routes (all under /api/v1):
 *   POST /auth/register         public
 *   POST /auth/login            public, rate-limited
 *   POST /auth/refresh          public (uses the refresh token)
 *   POST /auth/logout           signed in
 *   GET  /auth/me               signed in
 *   POST /auth/forgot-password  public, rate-limited
 *   POST /auth/reset-password   public, rate-limited
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Ip, Post } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, AuthUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { ChangePasswordDto, ForgotPasswordDto, LoginDto, RefreshTokenDto, RegisterDto, ResetPasswordDto } from './dto/auth.dto';
import { AuthResponse, AuthTokensResponse, MeResponse, MessageResponse } from './dto/auth-response.dto';
import { AuthService } from './auth.service';

// Stricter limit for routes attackers like to hammer: 5 requests per minute per IP.
const STRICT = { default: { limit: 5, ttl: 60_000 } };

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('register')
  @ApiOperation({ summary: 'Register a new business and its first user (becomes the owner)' })
  @ApiOkResponse({ type: AuthResponse })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED' })
  @ApiConflictResponse({ description: 'EMAIL_ALREADY_REGISTERED' })
  register(@Body() dto: RegisterDto, @Ip() ip: string): Promise<AuthResponse> {
    return this.auth.register(dto, ip);
  }

  @Public()
  @Throttle(STRICT)
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign in with email and password' })
  @ApiOkResponse({ type: AuthResponse })
  @ApiUnauthorizedResponse({ description: 'INVALID_CREDENTIALS' })
  @ApiForbiddenResponse({ description: 'ACCOUNT_DEACTIVATED, ACCOUNT_NOT_ACTIVATED, TENANT_SUSPENDED or PASSWORD_CHANGE_REQUIRED' })
  @ApiTooManyRequestsResponse({ description: 'TOO_MANY_ATTEMPTS (account locked) or TOO_MANY_REQUESTS (rate limit)' })
  login(@Body() dto: LoginDto, @Ip() ip: string): Promise<AuthResponse> {
    return this.auth.login(dto, ip);
  }

  @Public()
  @Throttle(STRICT)
  @Post('change-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Set a new password using the current one (required after a temporary password). Signs in.' })
  @ApiOkResponse({ type: AuthResponse })
  @ApiUnauthorizedResponse({ description: 'INVALID_CREDENTIALS' })
  @ApiBadRequestResponse({ description: 'PASSWORD_UNCHANGED or VALIDATION_FAILED' })
  changePassword(@Body() dto: ChangePasswordDto, @Ip() ip: string): Promise<AuthResponse> {
    return this.auth.changePassword(dto, ip);
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get a new access token (the refresh token is rotated)' })
  @ApiOkResponse({ type: AuthTokensResponse })
  @ApiUnauthorizedResponse({ description: 'REFRESH_TOKEN_INVALID' })
  refresh(@Body() dto: RefreshTokenDto, @Ip() ip: string): Promise<AuthTokensResponse> {
    return this.auth.refresh(dto.refreshToken, ip);
  }

  @ApiBearerAuth()
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign out this device' })
  @ApiOkResponse({ type: MessageResponse })
  logout(@CurrentUser() user: AuthUser, @Body() dto: RefreshTokenDto, @Ip() ip: string): Promise<MessageResponse> {
    return this.auth.logout(user.userId, dto.refreshToken, ip);
  }

  @ApiBearerAuth()
  @Get('me')
  @ApiOperation({ summary: 'The signed-in user and their business' })
  @ApiOkResponse({ type: MeResponse })
  @ApiUnauthorizedResponse({ description: 'UNAUTHENTICATED' })
  me(@CurrentUser() user: AuthUser): Promise<MeResponse> {
    return this.auth.me(user.userId);
  }

  @Public()
  @Throttle(STRICT)
  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Request a password reset link (same reply whether or not the email exists)' })
  @ApiOkResponse({ type: MessageResponse })
  forgotPassword(@Body() dto: ForgotPasswordDto, @Ip() ip: string): Promise<MessageResponse> {
    return this.auth.forgotPassword(dto, ip);
  }

  @Public()
  @Throttle(STRICT)
  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Set a new password using the reset token' })
  @ApiOkResponse({ type: MessageResponse })
  @ApiBadRequestResponse({ description: 'RESET_TOKEN_INVALID, PASSWORD_UNCHANGED or VALIDATION_FAILED' })
  resetPassword(@Body() dto: ResetPasswordDto, @Ip() ip: string): Promise<MessageResponse> {
    return this.auth.resetPassword(dto, ip);
  }
}
