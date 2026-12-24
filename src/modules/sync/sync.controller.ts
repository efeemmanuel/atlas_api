/**
 * Offline sync routes (F25).
 *
 *   POST /sync                         signed in   staff actions queued offline (each checked like its online route)
 *   GET  /sync/attention               signed in   my rejected actions, for "Needs attention"
 *   GET  /sync/attention/office        signed in   the same, plus drivers' and receivers' for shipments I manage, with names
 *   POST /sync/actions/:key/dismiss    signed in   I've dealt with that one
 *   GET  /sync/reference?since=        signed in   data for working offline, within my branches
 *   POST /d/:token/sync                public      driver / receiver link actions queued offline
 *   GET  /d/:token/sync/attention      public
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { ReferenceQuery, SyncDto } from './dto/sync.dto';
import { ReferenceService } from './reference.service';
import { SyncService } from './sync.service';

@ApiTags('Offline sync')
@ApiBearerAuth()
@Controller('sync')
export class SyncController {
  constructor(
    private readonly sync: SyncService,
    private readonly reference: ReferenceService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Apply queued actions in order. Each key is applied at most once; each result says applied, rejected (with reason) or duplicate' })
  run(@CurrentUser() user: AuthUser, @Body() dto: SyncDto) {
    return this.sync.syncUser(user, dto.deviceId, dto.actions);
  }

  @Get('attention')
  @ApiOperation({ summary: 'Rejected actions waiting for me' })
  attention(@CurrentUser() user: AuthUser) {
    return this.sync.attention({ tenantId: user.tenantId, userId: user.userId });
  }

  @Get('attention/office')
  @ApiOperation({ summary: "Rejected actions of mine, and those sent through delivery links of shipments I manage" })
  office(@CurrentUser() user: AuthUser) {
    return this.sync.officeAttention(user);
  }

  @Post('actions/:key/dismiss')
  @HttpCode(HttpStatus.OK)
  dismiss(@CurrentUser() user: AuthUser, @Param('key') key: string) {
    return this.sync.dismiss(user, key);
  }

  @Get('reference')
  @ApiOperation({ summary: 'Products, locations, reasons, and open transfers and shipments in my branches' })
  ref(@CurrentUser() user: AuthUser, @Query() q: ReferenceQuery) {
    return this.reference.get(user, q.since);
  }
}

@ApiTags('Offline sync')
@Public()
@Throttle({ default: { limit: 20, ttl: 60_000 } })
@Controller('d/:token/sync')
export class LinkSyncController {
  constructor(private readonly sync: SyncService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Driver / receiver actions queued offline (confirm loading, receive). A code is checked when it syncs' })
  run(@Param('token') token: string, @Body() dto: SyncDto) {
    return this.sync.syncLink(token, dto.deviceId, dto.actions);
  }

  @Get('attention')
  attention(@Param('token') token: string) {
    return this.sync.attentionForLink(token);
  }
}
