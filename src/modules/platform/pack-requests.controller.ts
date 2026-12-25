/**
 * Asking for another sector pack (under /api/v1).
 *
 *   GET  /pack-requests/options            settings.view     every pack: what the business has, and what the others bring and cost
 *   GET  /pack-requests                    settings.view
 *   POST /pack-requests, /:id/cancel       settings.manage
 *
 *   GET  /platform/pack-requests?tenantId= businesses.view   those waiting for an answer
 *   POST /platform/pack-requests/:id/approve, /:id/refuse    businesses.setup
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Platform, PlatformCan } from '../../common/decorators/platform.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { ApprovePackDto, AskForPackDto, RefusePackDto, WaitingRequestsQuery } from './dto/platform.dto';
import { PackRequestsService } from './pack-requests.service';

@ApiTags('Settings')
@ApiBearerAuth()
@Controller('pack-requests')
export class PackRequestsController {
  constructor(private readonly requests: PackRequestsService) {}

  @Get('options') @RequirePermission('settings.view')
  @ApiOperation({ summary: 'Every sector pack: what this business has, and what the others would bring and cost' })
  options(@CurrentUser() user: AuthUser) {
    return this.requests.options(user.tenantId);
  }
  @Get() @RequirePermission('settings.view')
  mine(@CurrentUser() user: AuthUser) {
    return this.requests.mine(user.tenantId);
  }
  @Post() @RequirePermission('settings.manage')
  @ApiOperation({ summary: 'Ask Atlas for another sector pack' })
  ask(@CurrentUser() user: AuthUser, @Body() dto: AskForPackDto) {
    return this.requests.ask(user, dto);
  }
  @Post(':id/cancel') @HttpCode(HttpStatus.OK) @RequirePermission('settings.manage')
  cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.requests.cancel(user, id);
  }
}

@ApiTags('Platform')
@ApiBearerAuth()
@Platform()
@Controller('platform/pack-requests')
export class PlatformPackRequestsController {
  constructor(private readonly requests: PackRequestsService) {}

  @PlatformCan('businesses.view') @Get()
  waiting(@Query() q: WaitingRequestsQuery) {
    return this.requests.waiting(q.tenantId);
  }
  @PlatformCan('businesses.setup') @Post(':id/approve') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Gives the pack; its price goes on the next bill' })
  approve(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ApprovePackDto) {
    return this.requests.approve(user, id, dto.price);
  }
  @PlatformCan('businesses.setup') @Post(':id/refuse') @HttpCode(HttpStatus.OK)
  refuse(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RefusePackDto) {
    return this.requests.refuse(user, id, dto.reason);
  }
}
