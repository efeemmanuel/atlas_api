/**
 * AuthController: the HTTP routes for signing in.
 *
 * Controllers stay thin: read the request, call the service, return the result.
 * All rules live in AuthService.
 *
 * Routes (all under /api/v1):
 *   POST /auth/login            public, rate-limited
 *   POST /auth/refresh          public (uses the refresh token)
 *   POST /auth/logout           signed in
 *   GET  /auth/me               signed in
 *   POST /auth/forgot-password  public, rate-limited
 *   POST /auth/reset-password   public, rate-limited
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Ip, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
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
import { AppCodeDto, ChangePasswordDto, ForgotPasswordDto, LoginDto, OwnPasswordDto, RefreshTokenDto, ResetPasswordDto } from './dto/auth.dto';
import { AuthResponse, AuthTokensResponse, MeResponse, MessageResponse } from './dto/auth-response.dto';
import { AuthService } from './auth.service';

// Stricter limit for routes attackers like to hammer: 5 requests per minute per IP.
const STRICT = { default: { limit: 5, ttl: 60_000 } };

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Throttle(STRICT)
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign in with email and password' })
  @ApiOkResponse({ type: AuthResponse })
  @ApiUnauthorizedResponse({ description: 'INVALID_CREDENTIALS' })
  @ApiForbiddenResponse({ description: 'CODE_BY_EMAIL or CODE_FROM_APP (send the same again with `code`), ACCOUNT_DEACTIVATED, ACCOUNT_NOT_ACTIVATED, TENANT_SUSPENDED or PASSWORD_CHANGE_REQUIRED' })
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
    return this.auth.me(user);
  }

  // ---- their own sign-in: phones and computers, and the authenticator app
  @ApiBearerAuth() @Get('security')
  @ApiOperation({ summary: 'Where I am signed in, and whether I use an authenticator app' })
  security(@CurrentUser() user: AuthUser) {
    return this.auth.security(user);
  }
  @ApiBearerAuth() @Delete('devices/:id')
  @ApiOperation({ summary: 'Sign one phone or computer out, and forget it' })
  forget(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.auth.forgetDevice(user, id);
  }
  @ApiBearerAuth() @Delete('devices')
  @ApiOperation({ summary: 'Sign out everywhere but here' })
  forgetOthers(@CurrentUser() user: AuthUser) {
    return this.auth.forgetDevice(user);
  }
  @ApiBearerAuth() @Throttle(STRICT) @Post('app/start') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'A key for an authenticator app; it counts after app/on' })
  appStart(@CurrentUser() user: AuthUser, @Body() dto: OwnPasswordDto, @Ip() ip: string) {
    return this.auth.appStart(user, dto.password, ip);
  }
  @ApiBearerAuth() @Throttle(STRICT) @Post('app/on') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'A code from the app: from now on it is asked at sign-in' })
  appOn(@CurrentUser() user: AuthUser, @Body() dto: AppCodeDto) {
    return this.auth.appOn(user, dto.code);
  }
  @ApiBearerAuth() @Throttle(STRICT) @Post('app/off') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Back to codes by email' })
  appOff(@CurrentUser() user: AuthUser, @Body() dto: OwnPasswordDto, @Ip() ip: string) {
    return this.auth.appOff(user, dto.password, ip);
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
