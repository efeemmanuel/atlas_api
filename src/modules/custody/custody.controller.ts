/**
 * Chain of custody routes (signed in, under /api/v1). Needs the "Inventory" module on.
 *
 *   GET  /handovers?status=&stage=&sourceId=&mine=true     handovers.make or handovers.check
 *   POST /handovers                              handovers.make   start + the maker's count
 *   GET  /handovers/:id                          (figures hidden until confirmed)
 *   POST /handovers/:id/check                    handovers.check  blind count by a different person
 *   POST /handovers/:id/recount                  handovers.make   the maker's recount (round 2+)
 *   POST /handovers/:id/settle                   handovers.decide the supervisor's count, after the others stayed different
 *   POST /handovers/:id/swap                     the person picked, or handovers.decide   { reason }
 *   POST /handovers/:id/cancel                   handovers.make, or handovers.decide once the counts differed   { reason }
 *   GET  /handovers/readiness                    settings.manage  are there enough people in each branch
 *   GET  /chain/batch/:id | /chain/order/:id     chain.view
 *   GET  /chain/verify                           chain.view       tamper check
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiConflictResponse, ApiForbiddenResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService, BranchScope } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { ChainViewService } from './chain-view.service';
import { CountersService } from './counters.service';
import { ChainService } from './chain.service';
import { CancelHandoverDto, CountDto, ListHandoversQuery, SettleDto, StartHandoverDto, SwapDto } from './dto/handover.dto';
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
    private readonly counters: CountersService,
  ) {}

  /** Makers and checkers both see the list; scope from whichever they hold. */
  private async anyScope(user: AuthUser): Promise<BranchScope> {
    const may = await this.access.getAccess(user.tenantId, user.userId);
    const scopes = ['handovers.make', 'handovers.check', 'handovers.decide'].map((k) => may.get(k)).filter((x) => !!x);
    if (!scopes.length) return this.access.requireScope(user, 'handovers.make');
    return scopes.includes('all') ? 'all' : [...new Set(scopes.flat() as string[])];
  }

  @Get('handovers')
  @RequireModule('stock_records')
  @ApiOperation({ summary: 'Handovers in your branches. mine=true: waiting for you to count' })
  async list(@CurrentUser() user: AuthUser, @Query() q: ListHandoversQuery) {
    return this.handovers.list(user, q, await this.anyScope(user));
  }

  @Post('handovers')
  @RequireModule('stock_records')
  @RequirePermission('handovers.make')
  @ApiOperation({ summary: "Start a handover with the maker's count (no stock moves yet)" })
  async start(@CurrentUser() user: AuthUser, @Body() dto: StartHandoverDto) {
    return this.handovers.start(user, dto, await this.access.requireScope(user, 'handovers.make'));
  }

  @Get('handovers/readiness')
  @RequireModule('stock_records')
  @RequirePermission('settings.manage')
  @ApiOperation({ summary: 'Are there enough people to count in each branch, under the rules as they are set' })
  readiness(@CurrentUser() user: AuthUser) {
    return this.counters.readiness(user.tenantId);
  }

  @Get('handovers/:id')
  @RequireModule('stock_records')
  @ApiOperation({ summary: "One handover. Other people's figures are hidden until it is confirmed" })
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.handovers.get(user, id, await this.anyScope(user));
  }

  @Post('handovers/:id/check')
  @RequireModule('stock_records')
  @RequirePermission('handovers.check')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Blind count by a different person. Agree: stock moves. Differ: both recount' })
  @ApiConflictResponse({ description: 'COUNTS_DIFFER (recount round opened) or NOT_YOUR_TURN' })
  async check(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CountDto) {
    return this.handovers.count(user, id, dto.lines, 'checker', await this.access.requireScope(user, 'handovers.check'));
  }

  @Post('handovers/:id/recount')
  @RequireModule('stock_records')
  @RequirePermission('handovers.make')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "The maker's recount after a mismatch" })
  async recount(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CountDto) {
    return this.handovers.count(user, id, dto.lines, 'maker', await this.access.requireScope(user, 'handovers.make'));
  }

  @Post('handovers/:id/settle')
  @RequireModule('stock_records')
  @RequirePermission('handovers.decide')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'A supervisor counts too, blind; that count decides and the owners are told' })
  async settle(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SettleDto) {
    return this.handovers.settle(user, id, dto.lines, dto.note, await this.access.requireScope(user, 'handovers.decide'));
  }

  @Post('handovers/:id/swap')
  @RequireModule('stock_records')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Have somebody else picked to check' })
  async swap(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SwapDto) {
    return this.handovers.swap(user, id, dto.reason, await this.anyScope(user));
  }

  @Post('handovers/:id/cancel')
  @RequireModule('stock_records')
  @HttpCode(HttpStatus.OK)
  async cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelHandoverDto) {
    return this.handovers.cancel(user, id, dto.reason, await this.anyScope(user));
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
