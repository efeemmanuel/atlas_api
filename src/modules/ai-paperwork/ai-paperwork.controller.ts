/**
 * AI paperwork routes (signed in, under /api/v1). Needs the "AI paperwork reading" module on and an
 * AI provider connected (Settings → Integrations).
 *
 *   POST /document-captures                 ai.paperwork   multipart: file + kind + locationId | shipmentId
 *   GET  /document-captures?status=&kind=   ai.paperwork
 *   GET  /document-captures/:id             ai.paperwork
 *   POST /document-captures/:id/receipt     ai.paperwork + inventory.receive   body = new goods receipt → Draft
 *   POST /document-captures/:id/waybill     ai.paperwork + shipments.manage    carrier details on the shipment
 *   POST /document-captures/:id/cost        ai.paperwork + costs.record        body = new delivery cost
 *   POST /document-captures/:id/discard     ai.paperwork
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags, ApiUnprocessableEntityResponse } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { CreateCostDto } from '../costs/dto/cost.dto';
import { CreateReceiptDto } from '../inventory/dto/inventory.dto';
import { UPLOAD_MAX_BYTES } from '../integrations/senders.service';
import { RequireModule } from '../settings/require-module.decorator';
import { AiPaperworkService, UploadedDocument } from './ai-paperwork.service';
import { CaptureDocumentDto, ListDocumentsQuery, SaveWaybillDto } from './dto/document.dto';

@ApiTags('AI paperwork')
@ApiBearerAuth()
@RequireModule('ai_paperwork')
@RequirePermission('ai.paperwork')
@Controller('document-captures')
export class AiPaperworkController {
  constructor(
    private readonly paperwork: AiPaperworkService,
    private readonly access: AccessService,
  ) {}

  private scope(user: AuthUser, permission = 'ai.paperwork') {
    return this.access.requireScope(user, permission);
  }

  @Post()
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_MAX_BYTES } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'kind'],
      properties: { file: { type: 'string', format: 'binary' }, kind: { type: 'string', enum: ['receipt', 'waybill', 'cost'] }, locationId: { type: 'string' }, shipmentId: { type: 'string' } },
    },
  })
  @ApiOperation({ summary: 'AI reads a supplier invoice / delivery note, waybill or expense receipt and drafts the record for review' })
  @ApiUnprocessableEntityResponse({ description: 'AI_UNREADABLE: enter it by hand' })
  async capture(@CurrentUser() user: AuthUser, @Body() dto: CaptureDocumentDto, @UploadedFile() file?: UploadedDocument) {
    return this.paperwork.capture(user, dto, file, await this.scope(user));
  }

  @Get()
  async list(@CurrentUser() user: AuthUser, @Query() q: ListDocumentsQuery) {
    return this.paperwork.list(user, q, await this.scope(user));
  }

  @Get(':id')
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.paperwork.get(user, id, await this.scope(user));
  }

  @Post(':id/receipt')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Save as a Draft goods receipt (post it as usual afterwards)' })
  async receipt(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateReceiptDto) {
    const receive = await this.scope(user, 'inventory.receive');
    return this.paperwork.saveReceipt(user, id, dto, await this.scope(user), receive);
  }

  @Post(':id/waybill')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Set the shipment's external carrier from the waybill" })
  async waybill(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveWaybillDto) {
    const manage = await this.scope(user, 'shipments.manage');
    return this.paperwork.saveWaybill(user, id, dto, await this.scope(user), manage);
  }

  @Post(':id/cost')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Add the expense as a delivery cost on the shipment' })
  async cost(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateCostDto) {
    const record = await this.scope(user, 'costs.record');
    return this.paperwork.saveCost(user, id, dto, await this.scope(user), record);
  }

  @Post(':id/discard')
  @HttpCode(HttpStatus.OK)
  async discard(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.paperwork.discard(user, id, await this.scope(user));
  }
}
