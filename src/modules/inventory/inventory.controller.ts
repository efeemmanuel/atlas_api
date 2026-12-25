/**
 * Inventory routes (signed in, under /api/v1). Every route needs the "Inventory" module on.
 * Only locations in the caller's branches are visible.
 *
 * Stock
 *   GET  /stock?locationId=&productId=&batchId=&lowStock=&includeEmpty=   inventory.view
 *   GET  /stock/summary?productId=                                       inventory.view   totals per location
 *   GET  /stock/movements?productId=&locationId=&batchId=&type=&from=&to= inventory.view   the ledger
 *   GET  /stock/suggest-batch?productId=&locationId=&quantity=           inventory.view   first expiry first out
 *   POST /stock/opening-balances                                         inventory.adjust (once per location)
 *   POST /stock/came-in                                                  inventory.receive  goods in, at once
 *   POST /stock/put-right                                                inventory.adjust   a count, damage or loss, at once
 *   GET  /stock/verify?locationId=                                       inventory.adjust, all branches
 * Batches
 *   GET  /batches?productId=&expiringBefore=                             inventory.view
 *   GET  /batches/:id/trace                                              inventory.view
 *   POST /batches/:id/recall                                             inventory.adjust, all branches
 * Goods receipts
 *   GET  /goods-receipts, /goods-receipts/:id                            inventory.view
 *   POST /goods-receipts                                                 inventory.receive (draft)
 *   PATCH /goods-receipts/:id                                            inventory.receive (draft only)
 *   POST /goods-receipts/:id/post | void                                 inventory.receive
 * Adjustments
 *   GET  /stock-adjustments, /stock-adjustments/:id                      inventory.view
 *   POST /stock-adjustments                                              inventory.adjust (posted at once; a count is refused while Stock counts is on)
 *   GET  /adjustment-reasons                                             inventory.view
 *   POST, PATCH /adjustment-reasons(/:id)                                settings.manage
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiConflictResponse, ApiForbiddenResponse, ApiOperation, ApiTags, ApiUnprocessableEntityResponse } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessErrors } from '../access/access.errors';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { SettingsService } from '../settings/settings.service';
import { RequireModule } from '../settings/require-module.decorator';
import { AdjustmentsService } from './adjustments.service';
import {
  BatchesQuery,
  CreateAdjustmentDto,
  CreateReasonDto,
  CreateReceiptDto,
  ListAdjustmentsQuery,
  ListReceiptsQuery,
  MovementsQuery,
  OpeningBalancesDto,
  PutRightDto,
  RecallDto,
  StockOverviewQuery, StockQuery,
  SuggestBatchQuery,
  SummaryQuery,
  UpdateReasonDto,
  UpdateReceiptDto,
  VerifyQuery,
  VoidReceiptDto,
} from './dto/inventory.dto';
import { JobsService } from '../../common/jobs/jobs.service';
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
    private readonly jobs: JobsService,
  ) {}

  private scope(user: AuthUser, permission: string) {
    return this.access.requireScope(user, permission);
  }

  /** For actions that affect every branch (recall, verify): a branch-limited role isn't enough. */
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

  @Get('stock/suggest-batch')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Which batches to take, earliest expiry first (expired and recalled skipped)' })
  async suggest(@CurrentUser() user: AuthUser, @Query() q: SuggestBatchQuery) {
    return this.queries.suggestBatch(user.tenantId, q, await this.scope(user, VIEW));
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
  @ApiOperation({ summary: 'Goods came in: in stock at once. For a business without processes or separate stock records.' })
  async cameIn(@CurrentUser() user: AuthUser, @Body() dto: CreateReceiptDto) {
    await this.settings.assertPlainStock(user.tenantId);
    return this.receipts.cameIn(user, dto, await this.scope(user, RECEIVE));
  }

  @Post('stock/put-right')
  @RequirePermission(ADJUST)
  @ApiOperation({ summary: 'How many there really are, or how many were damaged or lost. For a business without processes or separate stock records.' })
  async putRight(@CurrentUser() user: AuthUser, @Body() { locationId, type, note, ...line }: PutRightDto) {
    await this.settings.assertPlainStock(user.tenantId);
    await this.settings.assertMayAdjustAlone(user.tenantId, type);
    return this.adjustments.create(user, { locationId, type, note, reasonId: await this.adjustments.usualReason(user.tenantId, type), lines: [line] }, await this.scope(user, ADJUST));
  }

  @Get('stock/verify')
  @RequirePermission('inventory.verify')
  @ApiOperation({ summary: 'Check every balance against the ledger (needs all branches)' })
  async verify(@CurrentUser() user: AuthUser, @Query() q: VerifyQuery) {
    await this.requireAllBranches(user, 'inventory.verify');
    return this.queries.verify(user.tenantId, q.locationId);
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

  // ---------------------------------------------------------- goods receipts

  @Get('goods-receipts')
  @RequireModule('stock_records')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Goods receipts, newest first' })
  async receiptsList(@CurrentUser() user: AuthUser, @Query() q: ListReceiptsQuery) {
    return this.receipts.list(user.tenantId, q, await this.scope(user, VIEW));
  }

  @Post('goods-receipts')
  @RequireModule('stock_records')
  @RequirePermission(RECEIVE)
  @ApiOperation({ summary: 'Create a draft goods receipt (nothing in stock until posted)' })
  async receiptCreate(@CurrentUser() user: AuthUser, @Body() dto: CreateReceiptDto) {
    return this.receipts.create(user, dto, await this.scope(user, RECEIVE));
  }

  @Get('goods-receipts/:id')
  @RequireModule('stock_records')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'One goods receipt with its lines' })
  async receiptGet(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.receipts.get(user.tenantId, id, await this.scope(user, VIEW));
  }

  @Patch('goods-receipts/:id')
  @RequireModule('stock_records')
  @RequirePermission(RECEIVE)
  @ApiOperation({ summary: 'Edit a draft. Sending lines replaces all lines.' })
  @ApiConflictResponse({ description: 'RECEIPT_NOT_DRAFT' })
  async receiptUpdate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateReceiptDto) {
    return this.receipts.update(user, id, dto, await this.scope(user, RECEIVE));
  }

  @Post('goods-receipts/:id/post')
  @RequireModule('stock_records')
  @RequirePermission(RECEIVE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Post the receipt: adds the stock' })
  @ApiUnprocessableEntityResponse({ description: 'BATCH_DETAILS_MISMATCH, BATCH_RECALLED, LOCATION_INACTIVE' })
  async receiptPost(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.receipts.post(user, id, await this.scope(user, RECEIVE));
  }

  @Post('goods-receipts/:id/void')
  @RequireModule('stock_records')
  @RequirePermission('inventory.void')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Void: cancels a draft, or reverses a posted receipt' })
  @ApiUnprocessableEntityResponse({ description: 'VOID_WOULD_GO_NEGATIVE' })
  async receiptVoid(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VoidReceiptDto) {
    const scope = await this.scope(user, 'inventory.void');
    const { postedBy, status } = await this.receipts.get(user.tenantId, id, scope);
    if (status === 'posted') await this.settings.assertSomebodyElseVoids(user, [postedBy]);
    const voided = await this.receipts.void(user, id, dto.reason, scope);
    if (status === 'posted') await this.jobs.add('protection.voided', { tenantId: user.tenantId, by: user.userId, number: voided.number, reason: dto.reason ?? '', href: `/goods-receipts/${id}` }, { tenantId: user.tenantId });
    return voided;
  }

  // ------------------------------------------------------------- adjustments

  @Get('stock-adjustments')
  @RequireModule('stock_records')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Stock adjustments, newest first' })
  async adjustmentsList(@CurrentUser() user: AuthUser, @Query() q: ListAdjustmentsQuery) {
    return this.adjustments.list(user.tenantId, q, await this.scope(user, VIEW));
  }

  @Post('stock-adjustments')
  @RequireModule('stock_records')
  @RequirePermission(ADJUST)
  @ApiOperation({ summary: 'Count, damage, loss or found. Posted at once; stock never goes below zero.' })
  @ApiUnprocessableEntityResponse({ description: 'NEGATIVE_STOCK_NOT_ALLOWED' })
  async adjustmentCreate(@CurrentUser() user: AuthUser, @Body() dto: CreateAdjustmentDto) {
    await this.settings.assertMayAdjustAlone(user.tenantId, dto.type);
    return this.adjustments.create(user, dto, await this.scope(user, ADJUST));
  }

  @Get('stock-adjustments/:id')
  @RequireModule('stock_records')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'One adjustment with its lines' })
  async adjustmentGet(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.adjustments.get(user.tenantId, id, await this.scope(user, VIEW));
  }

  @Get('adjustment-reasons')
  @RequireModule('stock_records')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Adjustment reasons for this business (defaults created the first time)' })
  reasons(@CurrentUser() user: AuthUser) {
    return this.adjustments.listReasons(user.tenantId);
  }

  @Post('adjustment-reasons')
  @RequireModule('stock_records')
  @RequirePermission('settings.lists')
  @ApiOperation({ summary: 'Add an adjustment reason' })
  reasonCreate(@CurrentUser() user: AuthUser, @Body() dto: CreateReasonDto) {
    return this.adjustments.createReason(user, dto);
  }

  @Patch('adjustment-reasons/:id')
  @RequireModule('stock_records')
  @RequirePermission('settings.lists')
  @ApiOperation({ summary: 'Rename or switch off an adjustment reason' })
  reasonUpdate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateReasonDto) {
    return this.adjustments.updateReason(user, id, dto);
  }
}
