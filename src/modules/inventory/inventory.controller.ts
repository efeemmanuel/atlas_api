/**
 * Inventory routes (signed in, under /api/v1). Every route needs the "Inventory" module on.
 * Only locations in the caller's branches are visible.
 *
 * Stock
 *   GET  /stock?locationId=&productId=&batchId=&lowStock=&includeEmpty=   inventory.view
 *   GET  /stock/summary?productId=                                       inventory.view   totals per location
 *   GET  /stock/movements?productId=&locationId=&batchId=&type=&from=&to= inventory.view   the ledger
 *   POST /stock/opening-balances                                         inventory.adjust (once per location)
 *   POST /stock/came-in                                                  inventory.receive  goods in, at once
 *   POST /stock/put-right                                                inventory.adjust   a count, damage or loss, at once
 * Batches
 *   GET  /batches?productId=&expiringBefore=                             inventory.view
 *   GET  /batches/:id/trace                                              inventory.view
 *   POST /batches/:id/recall                                             inventory.adjust, all branches
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiConflictResponse, ApiForbiddenResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessErrors } from '../access/access.errors';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { SettingsService } from '../settings/settings.service';
import { RequireModule } from '../settings/require-module.decorator';
import { AdjustmentsService } from './adjustments.service';
import {
  BatchesQuery,
  CreateReceiptDto,
  MovementsQuery,
  OpeningBalancesDto,
  PutRightDto,
  RecallDto,
  StockOverviewQuery, StockQuery,
  SummaryQuery,
} from './dto/inventory.dto';
import { ReceiptsService } from './receipts.service';
import { StockQueriesService } from './stock-queries.service';
import { StockService } from './stock.service';

const VIEW = 'inventory.view';
const RECEIVE = 'inventory.receive';
const ADJUST = 'inventory.adjust';

@ApiTags('Inventory')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED or MODULE_DISABLED' })
@RequireModule('inventory')
@Controller()
export class InventoryController {
  constructor(
    private readonly queries: StockQueriesService,
    private readonly stock: StockService,
    private readonly receipts: ReceiptsService,
    private readonly adjustments: AdjustmentsService,
    private readonly access: AccessService,
    private readonly settings: SettingsService,
  ) {}

  private scope(user: AuthUser, permission: string) {
    return this.access.requireScope(user, permission);
  }

  /** For actions that affect every branch (recall): a branch-limited role isn't enough. */
  private async requireAllBranches(user: AuthUser, permission: string) {
    if ((await this.scope(user, permission)) !== 'all') throw AccessErrors.permissionDenied(permission);
  }

  // ------------------------------------------------------------------- stock

  @Get('stock')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Stock per product, location and batch (with low-stock flag)' })
  async list(@CurrentUser() user: AuthUser, @Query() q: StockQuery) {
    return this.queries.stock(user.tenantId, q, await this.scope(user, VIEW));
  }

  @Get('stock/overview')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Stock counts: products in stock, units, low, expired, expiring in 30 days, recalled' })
  async overview(@CurrentUser() user: AuthUser, @Query() q: StockOverviewQuery) {
    return this.queries.overview(user.tenantId, q.locationId, await this.scope(user, VIEW));
  }

  @Get('stock/summary')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: "One product's totals per location" })
  async summary(@CurrentUser() user: AuthUser, @Query() q: SummaryQuery) {
    return this.queries.summary(user.tenantId, q.productId, await this.scope(user, VIEW));
  }

  @Get('stock/movements')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'The stock ledger, newest first' })
  async movements(@CurrentUser() user: AuthUser, @Query() q: MovementsQuery) {
    return this.queries.ledger(user.tenantId, q, await this.scope(user, VIEW));
  }

  @Post('stock/opening-balances')
  @RequirePermission('inventory.opening')
  @ApiOperation({ summary: 'First stock at a location (once per location)' })
  @ApiConflictResponse({ description: 'OPENING_BALANCE_EXISTS' })
  async opening(@CurrentUser() user: AuthUser, @Body() dto: OpeningBalancesDto) {
    return this.adjustments.opening(user, dto, await this.scope(user, 'inventory.opening'));
  }

  @Post('stock/came-in')
  @RequirePermission(RECEIVE)
  @ApiOperation({ summary: 'Goods came in: in stock at once. For a business without processes.' })
  async cameIn(@CurrentUser() user: AuthUser, @Body() dto: CreateReceiptDto) {
    await this.settings.assertPlainStock(user.tenantId);
    return this.receipts.cameIn(user, dto, await this.scope(user, RECEIVE));
  }

  @Post('stock/put-right')
  @RequirePermission(ADJUST)
  @ApiOperation({ summary: 'How many there really are, or how many were damaged or lost. For a business without processes.' })
  async putRight(@CurrentUser() user: AuthUser, @Body() { locationId, type, note, ...line }: PutRightDto) {
    await this.settings.assertPlainStock(user.tenantId);
    return this.adjustments.create(user, { locationId, type, note, reasonId: await this.adjustments.usualReason(user.tenantId, type), lines: [line] }, await this.scope(user, ADJUST));
  }

  // ----------------------------------------------------------------- batches

  @Get('batches')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Batches, earliest expiry first, with stock on hand in your branches' })
  async batches(@CurrentUser() user: AuthUser, @Query() q: BatchesQuery) {
    return this.queries.listBatches(user.tenantId, q, await this.scope(user, VIEW));
  }

  @Get('batches/:id/trace')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Every movement of a batch in order ("Another location" outside your branches)' })
  async trace(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.queries.trace(user.tenantId, id, await this.scope(user, VIEW));
  }

  @Post('batches/:id/recall')
  @RequirePermission('inventory.recall')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Recall a batch: it can no longer be received, reserved or shipped (needs all branches)' })
  async recall(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RecallDto) {
    await this.requireAllBranches(user, 'inventory.recall');
    return this.stock.recall(user, id, dto.reason);
  }
}
