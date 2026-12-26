/**
 * A client's own page (under /api/v1).
 *   POST   /client-pages/:partnerId            their page, made the first time       shipments.manage, and seeing prices and phones: the page shows both
 *   POST   /client-pages/:partnerId/renew      another address; the old one stops
 *   DELETE /client-pages/:partnerId            closed
 *   GET    /delivery-requests                  what clients sent and nobody answered  shipments.view
 *   POST   /delivery-requests/accept           makes the deliveries                   shipments.manage
 *   POST   /delivery-requests/:id/refuse       with a reason the client reads         shipments.manage
 *   GET    /client-page/:token                 no sign-in; the token is the key; rate-limited
 *   GET    /client-page/:token/deliveries/:id  one of them on the map
 *   POST   /client-page/:token/deliveries/:id/share  an address to send to whoever asks where it is
 *   POST   /client-page/:token/requests        send deliveries;  /requests/:id/withdraw takes one back
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { AcceptRequestsDto, ListRequestsQuery, RefuseRequestDto, SendRequestsDto } from './client-links.dto';
import { ClientLinksService } from './client-links.service';

const MANAGE = 'shipments.manage';

@ApiTags('Client pages')
@ApiBearerAuth()
@Controller()
export class ClientLinksController {
  constructor(
    private readonly links: ClientLinksService,
    private readonly access: AccessService,
  ) {}

  @Post('client-pages/:partnerId') @HttpCode(HttpStatus.OK) @RequirePermission(MANAGE, 'partners.view', 'private.prices', 'private.customers')
  @ApiOperation({ summary: "The client's own page" })
  link(@CurrentUser() user: AuthUser, @Param('partnerId', ParseUUIDPipe) id: string) {
    return this.links.link(user, id);
  }

  @Post('client-pages/:partnerId/renew') @HttpCode(HttpStatus.OK) @RequirePermission(MANAGE, 'partners.view', 'private.prices', 'private.customers')
  @ApiOperation({ summary: 'Another address; the old one stops working' })
  renew(@CurrentUser() user: AuthUser, @Param('partnerId', ParseUUIDPipe) id: string) {
    return this.links.renew(user, id);
  }

  @Delete('client-pages/:partnerId') @RequirePermission(MANAGE, 'partners.view', 'private.prices', 'private.customers')
  @ApiOperation({ summary: 'Close the page' })
  close(@CurrentUser() user: AuthUser, @Param('partnerId', ParseUUIDPipe) id: string) {
    return this.links.close(user, id);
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
  constructor(private readonly links: ClientLinksService) {}

  @Get() @ApiOperation({ summary: "The client's deliveries, requests and money" })
  page(@Param('token') token: string) {
    return this.links.page(token);
  }

  @Get('deliveries/:id') @ApiOperation({ summary: 'Where one of their deliveries is' })
  follow(@Param('token') token: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.links.follow(token, id);
  }

  @Post('deliveries/:id/share') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'A page to send to whoever asks where it is: without the delivery code' })
  share(@Param('token') token: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.links.share(token, id);
  }

  @Post('requests') @Throttle({ default: { limit: 20, ttl: 60_000 } }) @ApiOperation({ summary: 'Send deliveries to the business' })
  ask(@Param('token') token: string, @Body() dto: SendRequestsDto) {
    return this.links.ask(token, dto.deliveries);
  }

  @Post('requests/:id/withdraw') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Take one back that nobody answered yet' })
  withdraw(@Param('token') token: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.links.withdraw(token, id);
  }
}
