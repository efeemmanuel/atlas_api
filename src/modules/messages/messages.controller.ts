/**
 * Messages people write from the command center (signed in, under /api/v1; "Shipments" on).
 *   GET  /messages/people, /customers   messages.send     who it can go to
 *   GET  /messages/compose              messages.send     ways, deliveries, and the ready messages filled in
 *   POST /messages                      messages.send
 *   GET  /messages/:id                  whoever it was sent to, or who wrote it
 *   POST /messages/:id/reply            whoever it was sent to
 * Ready messages, for a business (/ready-messages) and the Atlas team (/platform/ready-messages): templates.view, templates.manage
 */
import { applyDecorators, Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Platform, PlatformCan } from '../../common/decorators/platform.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { ATLAS } from '../notices/notice.entity';
import { ComposeQuery, PeopleQuery, ReadyDto, ReplyDto, SendMessageDto } from './messages.dto';
import { MessagesService } from './messages.service';

@ApiTags('Messages') @ApiBearerAuth()
@Controller('messages')
export class MessagesController {
  constructor(private readonly messages: MessagesService, private readonly access: AccessService) {}

  @Get('people') @RequirePermission('shipments.dispatch')
  people(@CurrentUser() user: AuthUser, @Query() q: PeopleQuery) { return this.messages.people(user, q.q, q.limit); }

  @Get('customers') @RequirePermission('shipments.dispatch')
  async customers(@CurrentUser() user: AuthUser, @Query() q: PeopleQuery) { return this.messages.customers(user.tenantId, await this.access.requireScope(user, 'shipments.dispatch'), q.q, q.limit); }

  @Get('compose') @RequirePermission('shipments.dispatch') @ApiOperation({ summary: 'What the form needs: ways that work, deliveries, ready messages filled in' })
  async compose(@CurrentUser() user: AuthUser, @Query() q: ComposeQuery) { return this.messages.compose(user, q.to, await this.access.requireScope(user, 'shipments.dispatch'), q.shipmentId, q.customerId); }

  @Post() @HttpCode(HttpStatus.OK) @RequirePermission('shipments.dispatch') @Throttle({ default: { ttl: 60_000, limit: 20 } }) @ApiOperation({ summary: 'To one customer, or to colleagues' })
  async send(@CurrentUser() user: AuthUser, @Body() dto: SendMessageDto) { return this.messages.send(user, dto, await this.access.requireScope(user, 'shipments.dispatch')); }

  @Get(':id') @ApiOperation({ summary: 'A message that was sent to you, or that you wrote' })
  open(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.messages.open(user, id); }

  @Post(':id/reply') @HttpCode(HttpStatus.OK) @Throttle({ default: { ttl: 60_000, limit: 20 } }) @ApiOperation({ summary: 'Answer whoever wrote it' })
  reply(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReplyDto) { return this.messages.reply(user, id, dto.text); }
}

/** For the Atlas team by their own permission; in a business, templates are part of its settings. */
const Can = (key: string) => applyDecorators(RequirePermission(key.endsWith('.view') ? 'settings.view' : 'settings.manage'), PlatformCan(key));

export abstract class ReadyRoutes {
  protected abstract readonly atlas: boolean;
  constructor(protected readonly messages: MessagesService) {}
  private ws = (user: AuthUser) => (this.atlas ? ATLAS : user.tenantId);

  @Can('templates.view') @Get()
  list(@CurrentUser() user: AuthUser) { return this.messages.readyScreen(this.ws(user)); }
  @Can('templates.manage') @Post()
  add(@CurrentUser() user: AuthUser, @Body() dto: ReadyDto) { return this.messages.saveReady(user, this.ws(user), null, dto); }
  @Can('templates.manage') @Put(':which') @ApiOperation({ summary: 'Its id, or the key of one Atlas comes with' })
  save(@CurrentUser() user: AuthUser, @Param('which') which: string, @Body() dto: ReadyDto) { return this.messages.saveReady(user, this.ws(user), which, dto); }
  @Can('templates.manage') @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.messages.removeReady(user, this.ws(user), id); }
}

@ApiTags('Message templates') @ApiBearerAuth()
@Controller('ready-messages')
export class ReadyController extends ReadyRoutes {
  protected readonly atlas = false;
  constructor(messages: MessagesService) { super(messages); }
}
@ApiTags('Platform: message templates') @ApiBearerAuth() @Platform()
@Controller('platform/ready-messages')
export class PlatformReadyController extends ReadyRoutes {
  protected readonly atlas = true;
  constructor(messages: MessagesService) { super(messages); }
}
