/**
 * AI order capture routes (signed in, under /api/v1). Needs the "AI order capture" module on and an
 * AI provider connected (Settings → Integrations).
 *
 *   POST /order-captures              ai.orders     multipart: text and/or image (JPG/PNG/WEBP, 5 MB)
 *   GET  /order-captures?status=      ai.orders
 *   GET  /order-captures/:id          ai.orders
 *   POST /order-captures/:id/save     ai.orders + orders.create   body = normal new-order body → Draft order
 *   POST /order-captures/:id/discard  ai.orders
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags, ApiUnprocessableEntityResponse } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { CreateOrderDto } from '../orders/dto/order.dto';
import { RequireModule } from '../settings/require-module.decorator';
import { AiOrdersService, CaptureImage } from './ai-orders.service';
import { CaptureMessageDto, ListCapturesQuery } from './dto/capture.dto';

@ApiTags('AI order capture')
@ApiBearerAuth()
@RequireModule('ai_orders')
@RequirePermission('ai.orders')
@Controller('order-captures')
export class AiOrdersController {
  constructor(
    private readonly captures: AiOrdersService,
    private readonly access: AccessService,
  ) {}

  private scope(user: AuthUser) {
    return this.access.requireScope(user, 'ai.orders');
  }

  @Post()
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: 5 * 1024 * 1024 } }))
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiBody({ schema: { type: 'object', properties: { text: { type: 'string' }, image: { type: 'string', format: 'binary' } } } })
  @ApiOperation({ summary: 'AI reads the message and drafts an order for review (nothing is saved as an order)' })
  @ApiUnprocessableEntityResponse({ description: 'AI_UNREADABLE: create the order by hand' })
  capture(@CurrentUser() user: AuthUser, @Body() dto: CaptureMessageDto, @UploadedFile() image?: CaptureImage) {
    return this.captures.capture(user, dto.text || undefined, image);
  }

  @Get()
  async list(@CurrentUser() user: AuthUser, @Query() q: ListCapturesQuery) {
    return this.captures.list(user, q, await this.scope(user));
  }

  @Get(':id')
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.captures.get(user, id, await this.scope(user));
  }

  @Post(':id/save')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Save the reviewed order as a Draft (source: AI). Confirm it as usual afterwards' })
  async save(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateOrderDto) {
    const orderScope = await this.access.requireScope(user, 'orders.create');
    return this.captures.save(user, id, dto, await this.scope(user), orderScope);
  }

  @Post(':id/discard')
  @HttpCode(HttpStatus.OK)
  async discard(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.captures.discard(user, id, await this.scope(user));
  }
}
