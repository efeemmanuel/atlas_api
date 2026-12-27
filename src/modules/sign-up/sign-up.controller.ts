/**
 * A company joining by itself (under /api/v1).
 *
 *   GET  /sign-up               public   is it open, the trial, the terms
 *   POST /sign-up               public   what they typed; a code goes to their email
 *   POST /sign-up/:id/again     public   another code
 *   POST /sign-up/:id/confirm   public   the code: signs them in, or { waiting: true }
 *
 *   GET, PUT /platform/sign-up/settings            businesses.view, businesses.setup
 *   GET  /platform/sign-up/waiting                 businesses.create
 *   POST /platform/sign-up/:id/approve, /decline   businesses.create
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Ip, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Platform, PlatformCan } from '../../common/decorators/platform.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { ConfirmSignUpDto, SignUpSettingsDto, StartSignUpDto } from './sign-up.dto';
import { SignUpService } from './sign-up.service';

const STRICT = { default: { limit: 5, ttl: 60_000 } };
const Id = () => Param('id', ParseUUIDPipe);

@ApiTags('Sign up')
@Controller('sign-up')
export class SignUpController {
  constructor(private readonly signUps: SignUpService) {}

  @Public() @Get()
  page() {
    return this.signUps.page();
  }
  @Public() @Throttle(STRICT) @Post() @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Start: a 6-digit code goes to the email. The answer is the same when the email already has an account.' })
  start(@Body() dto: StartSignUpDto, @Ip() ip: string) {
    return this.signUps.start(dto, ip);
  }
  @Public() @Throttle(STRICT) @Post(':id/again') @HttpCode(HttpStatus.OK)
  again(@Id() id: string) {
    return this.signUps.again(id);
  }
  @Public() @Throttle({ default: { limit: 10, ttl: 60_000 } }) @Post(':id/confirm') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'The code makes the business and signs its owner in, or answers { waiting: true }' })
  confirm(@Id() id: string, @Body() dto: ConfirmSignUpDto, @Ip() ip: string) {
    return this.signUps.confirm(id, dto.code, ip, dto.deviceName);
  }
}

@ApiTags('Platform')
@ApiBearerAuth()
@Platform()
@Controller('platform/sign-up')
export class PlatformSignUpController {
  constructor(private readonly signUps: SignUpService) {}

  @PlatformCan('businesses.view') @Get('settings')
  settings() {
    return this.signUps.settings();
  }
  @PlatformCan('businesses.setup') @Put('settings')
  save(@CurrentUser() user: AuthUser, @Body() dto: SignUpSettingsDto) {
    return this.signUps.saveSettings(user, dto);
  }
  @PlatformCan('businesses.create') @Get('waiting')
  waiting() {
    return this.signUps.waiting();
  }
  @PlatformCan('businesses.create') @Post(':id/approve') @HttpCode(HttpStatus.OK)
  approve(@CurrentUser() user: AuthUser, @Id() id: string) {
    return this.signUps.approve(user, id);
  }
  @PlatformCan('businesses.create') @Post(':id/decline') @HttpCode(HttpStatus.OK)
  decline(@CurrentUser() user: AuthUser, @Id() id: string) {
    return this.signUps.decline(user, id);
  }
}
