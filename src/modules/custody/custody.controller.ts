/**
 * Chain of custody routes (signed in, under /api/v1). Needs the "Inventory" module on.
 *
 *   GET  /handovers?status=&stage=&sourceId=&mine=true     handovers.make or handovers.check
 *   POST /handovers                              handovers.make   start + the maker's count
 *   GET  /handovers/:id                          (figures hidden until confirmed)
 *   POST /handovers/:id/check                    handovers.check  blind count by a different person
 *   POST /handovers/:id/recount                  handovers.make   the maker's recount (round 2+)
 *   POST /handovers/:id/cancel                   handovers.make   { reason }
 *   GET  /chain/batch/:id | /chain/order/:id     chain.view
 *   GET  /chain/verify                           chain.view       tamper check
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiConflictResponse, ApiForbiddenResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { ChainViewService } from './chain-view.service';
import { ChainService } from './chain.service';
import { CancelHandoverDto, CountDto, ListHandoversQuery, StartHandoverDto } from './dto/handover.dto';
import { HandoversService } from './handovers.service';

@ApiTags('Chain of custody')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED, MODULE_DISABLED or SAME_PERSON' })
@RequireModule('inventory')
@Controller()
export class CustodyController {
  constructor(
    private readonly handovers: HandoversService,
    private readonly chainView: ChainViewService,
    private readonly chain: ChainService,
    private readonly access: AccessService,
  ) {}

  /** Makers and checkers both see the list; scope from whichever they hold. */
  private async anyScope(user: AuthUser) {
    return this.access.requireScope(user, 'handovers.make').catch(() => this.access.requireScope(user, 'handovers.check'));
  }

  @Get('handovers')
  @ApiOperation({ summary: 'Handovers in your branches. mine=true: waiting for you to count' })
  async list(@CurrentUser() user: AuthUser, @Query() q: ListHandoversQuery) {
    return this.handovers.list(user, q, await this.anyScope(user));
  }

  @Post('handovers')
  @RequirePermission('handovers.make')
  @ApiOperation({ summary: "Start a handover with the maker's count (no stock moves yet)" })
  async start(@CurrentUser() user: AuthUser, @Body() dto: StartHandoverDto) {
    return this.handovers.start(user, dto, await this.access.requireScope(user, 'handovers.make'));
  }

  @Get('handovers/:id')
  @ApiOperation({ summary: "One handover. Other people's figures are hidden until it is confirmed" })
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.handovers.get(user, id, await this.anyScope(user));
  }

  @Post('handovers/:id/check')
  @RequirePermission('handovers.check')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Blind count by a different person. Agree: stock moves. Differ: both recount' })
  @ApiConflictResponse({ description: 'COUNTS_DIFFER (recount round opened) or NOT_YOUR_TURN' })
  async check(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CountDto) {
    return this.handovers.count(user, id, dto.lines, 'checker', await this.access.requireScope(user, 'handovers.check'));
  }

  @Post('handovers/:id/recount')
  @RequirePermission('handovers.make')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "The maker's recount after a mismatch" })
  async recount(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CountDto) {
    return this.handovers.count(user, id, dto.lines, 'maker', await this.access.requireScope(user, 'handovers.make'));
  }

  @Post('handovers/:id/cancel')
  @RequirePermission('handovers.make')
  @HttpCode(HttpStatus.OK)
  async cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelHandoverDto) {
    return this.handovers.cancel(user, id, dto.reason, await this.access.requireScope(user, 'handovers.make'));
  }

  @Get('chain/verify')
  @RequirePermission('chain.view')
  @ApiOperation({ summary: 'Tamper check: rebuilds every fingerprint from the records as they are now' })
  verify(@CurrentUser() user: AuthUser) {
    return this.chain.verify(user.tenantId);
  }

  @Get('chain/batch/:id')
  @RequirePermission('chain.view')
  @ApiOperation({ summary: 'A batch from production or purchase to delivery, with gaps' })
  async batch(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.chainView.batch(user.tenantId, id, await this.access.requireScope(user, 'chain.view'));
  }

  @Get('chain/order/:id')
  @RequirePermission('chain.view')
  @ApiOperation({ summary: 'An order from loading to delivery, with gaps' })
  async order(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.chainView.order(user.tenantId, id, await this.access.requireScope(user, 'chain.view'));
  }
}
