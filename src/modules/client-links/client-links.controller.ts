/**
 * A client's own page (under /api/v1).
 *   POST   /client-pages/:partnerId            their page of today, open for 48 hours  shipments.manage, and seeing prices and phones: the page shows both
 *   POST   /client-pages/:partnerId/renew      other addresses; the old ones and every sign-in stop
 *   DELETE /client-pages/:partnerId            cut off
 *   GET    /delivery-requests                  what clients sent and nobody answered  shipments.view
 *   POST   /delivery-requests/accept           makes the deliveries                   shipments.manage
 *   POST   /delivery-requests/:id/refuse       with a reason the client reads         shipments.manage
 *   GET    /client-page/:token                 no sign-in for 48 hours; after that { signIn: true }. Rate-limited, like all below
 *   POST   /client-page/:token/code            their phone number; a code goes to their email or phone
 *   POST   /client-page/:token/enter           the code: a session, sent back in x-client-session (several joined by a dot)
 *   DELETE /client-page/:token/session         sign out
 *   GET    /client-page/:token/days, /days/:day  the days before; signed in only
 *   GET    /client-page/:token/file            an Excel file: today, or ?from=&to= when signed in
 *   GET    /client-page/:token/deliveries/:id  one of them: the map, the steps, the code; POST .../ready, /came, /regular answer
 *   POST   /client-page/:token/deliveries/:id/share  a page of it, and the words, for their own customer
 *   POST   /client-page/:token/requests        send deliveries;  /requests/:id/withdraw takes one back
 */
import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { AccessService } from '../access/access.service';
import { NeedsSwitch } from '../access/needs-switch.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { CameDto, ReadyDto, RegularDto } from '../delivery-updates/ready.dto';
import { ClientAccessService } from './client-access';
import { AcceptRequestsDto, ClientFileQuery, DayParam, EnterDto, ListRequestsQuery, PhoneDto, RefuseRequestDto, SendRequestsDto } from './client-links.dto';
import { ClientLinksService } from './client-links.service';

const MANAGE = 'shipments.manage';
/** Who signed in, from the web app's own cookie. */
const SESSION = 'x-client-session';

@ApiTags('Client pages')
@ApiBearerAuth()
@Controller()
export class ClientLinksController {
  constructor(
    private readonly links: ClientLinksService,
    private readonly pages: ClientAccessService,
    private readonly access: AccessService,
  ) {}

  @Post('client-pages/:partnerId') @NeedsSwitch('clientPages') @HttpCode(HttpStatus.OK) @RequirePermission(MANAGE, 'partners.view', 'private.prices', 'private.customers')
  @ApiOperation({ summary: "The client's own page" })
  link(@CurrentUser() user: AuthUser, @Param('partnerId', ParseUUIDPipe) id: string) {
    return this.pages.link(user, id);
  }

  @Post('client-pages/:partnerId/renew') @NeedsSwitch('clientPages') @HttpCode(HttpStatus.OK) @RequirePermission(MANAGE, 'partners.view', 'private.prices', 'private.customers')
  @ApiOperation({ summary: 'Another address; the old one stops working' })
  renew(@CurrentUser() user: AuthUser, @Param('partnerId', ParseUUIDPipe) id: string) {
    return this.pages.renew(user, id);
  }

  @Delete('client-pages/:partnerId') @RequirePermission(MANAGE, 'partners.view', 'private.prices', 'private.customers')
  @ApiOperation({ summary: 'Close the page' })
  close(@CurrentUser() user: AuthUser, @Param('partnerId', ParseUUIDPipe) id: string) {
    return this.pages.close(user, id);
  }

  @Get('delivery-requests') @RequirePermission('shipments.view', 'partners.view')
  @ApiOperation({ summary: 'Deliveries clients sent that nobody answered yet' })
  async waiting(@CurrentUser() user: AuthUser, @Query() q: ListRequestsQuery) {
    return this.links.waiting(user.tenantId, q.branchId, await this.access.requireScope(user, 'shipments.view'));
  }

  @Post('delivery-requests/accept') @HttpCode(HttpStatus.OK) @RequirePermission(MANAGE, 'partners.view')
  @ApiOperation({ summary: 'Make deliveries of them: all, or none' })
  async accept(@CurrentUser() user: AuthUser, @Body() dto: AcceptRequestsDto) {
    return this.links.accept(user, dto, await this.access.requireScope(user, MANAGE));
  }

  @Post('delivery-requests/:id/refuse') @HttpCode(HttpStatus.OK) @RequirePermission(MANAGE, 'partners.view')
  @ApiOperation({ summary: 'Refuse one; the client reads why' })
  async refuse(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RefuseRequestDto) {
    return this.links.refuse(user, id, dto.reason, await this.access.requireScope(user, MANAGE));
  }
}

@ApiTags('Client page (no login)')
@Public()
@Throttle({ default: { limit: 60, ttl: 60_000 } })
@Controller('client-page/:token')
export class ClientPageController {
  constructor(private readonly links: ClientLinksService, private readonly access: ClientAccessService) {}

  @Get() @ApiOperation({ summary: "The client's day: numbers, deliveries, requests; money after signing in" })
  page(@Param('token') token: string, @Headers(SESSION) session?: string) {
    return this.links.page(token, session);
  }

  @Post('code') @HttpCode(HttpStatus.OK) @Throttle({ default: { limit: 5, ttl: 60_000 } }) @ApiOperation({ summary: 'Send a sign-in code to the client. The answer is the same for a wrong number' })
  askCode(@Param('token') token: string, @Body() dto: PhoneDto) {
    return this.access.askCode(token, dto.phone);
  }

  @Post('enter') @HttpCode(HttpStatus.OK) @Throttle({ default: { limit: 10, ttl: 60_000 } }) @ApiOperation({ summary: 'Sign in with the code' })
  enter(@Param('token') token: string, @Body() dto: EnterDto) {
    return this.access.enter(token, dto.code);
  }

  @Delete('session') @ApiOperation({ summary: 'Sign out' })
  leave(@Param('token') token: string, @Headers(SESSION) session?: string) {
    return this.access.leave(token, session);
  }

  @Get('days') @ApiOperation({ summary: 'The days before, in numbers' })
  days(@Param('token') token: string, @Headers(SESSION) session?: string) {
    return this.links.days(token, session);
  }

  @Get('days/:day') @ApiOperation({ summary: 'The deliveries of one day' })
  day(@Param('token') token: string, @Param() { day }: DayParam, @Headers(SESSION) session?: string) {
    return this.links.day(token, day, session);
  }

  @Get('file') @Throttle({ default: { limit: 10, ttl: 60_000 } }) @ApiOperation({ summary: 'Their deliveries as an Excel file' })
  async file(@Param('token') token: string, @Query() q: ClientFileQuery, @Headers(SESSION) session?: string) {
    const f = await this.links.file(token, q, session);
    return new StreamableFile(f.buffer, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', disposition: `attachment; filename="${f.name}"` });
  }

  @Get('deliveries/:id') @ApiOperation({ summary: 'One of their deliveries: where it is, what happened, its code' })
  follow(@Param('token') token: string, @Param('id', ParseUUIDPipe) id: string, @Headers(SESSION) session?: string) {
    return this.links.follow(token, id, session);
  }

  @Post('deliveries/:id/share') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'A page of this delivery and the words to send to their own customer' })
  share(@Param('token') token: string, @Param('id', ParseUUIDPipe) id: string, @Headers(SESSION) session?: string) {
    return this.links.share(token, id, session);
  }

  @Post('deliveries/:id/ready') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Can their customer receive it' })
  ready(@Param('token') token: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReadyDto, @Headers(SESSION) session?: string) {
    return this.links.ready(token, id, dto, session);
  }

  @Post('deliveries/:id/came') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'After a failed delivery: did the rider come?' })
  came(@Param('token') token: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CameDto, @Headers(SESSION) session?: string) {
    return this.links.came(token, id, dto.came, session);
  }

  @Post('deliveries/:id/regular') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Stop the messages about where it is, or start them again' })
  regular(@Param('token') token: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RegularDto, @Headers(SESSION) session?: string) {
    return this.links.regular(token, id, dto.on, session);
  }

  @Post('requests') @Throttle({ default: { limit: 20, ttl: 60_000 } }) @ApiOperation({ summary: 'Send deliveries to the business' })
  ask(@Param('token') token: string, @Body() dto: SendRequestsDto, @Headers(SESSION) session?: string) {
    return this.links.ask(token, dto.deliveries, session);
  }

  @Post('requests/:id/withdraw') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Take one back that nobody answered yet' })
  withdraw(@Param('token') token: string, @Param('id', ParseUUIDPipe) id: string, @Headers(SESSION) session?: string) {
    return this.links.withdraw(token, id, session);
  }
}
