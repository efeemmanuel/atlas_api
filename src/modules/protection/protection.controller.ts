/**
 * Theft protection (signed in, under /api/v1).
 *
 *   GET  /losses, /losses/summary        what you may see: your branches, and whatever you had a hand in or can take the next step on
 *   POST /losses/photos                  inventory.adjust  one photo, before the report itself
 *   POST /losses                         inventory.adjust  report; what would go out is held
 *   POST /losses/:id/confirm             the service decides who (losses.confirm, not whoever reported it)
 *   POST /losses/:id/decide              the service decides who (losses.approve, from outside the branch if that rule is on)
 *   POST /losses/:id/cancel              whoever reported it, until somebody confirmed it
 *   GET  /protection/readiness           settings.manage
 */
import { Body, Controller, Get, Header, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { MAX_PHOTO_BYTES } from '../../common/image-type';
import { LossesService } from './losses.service';
import { ConfirmLossDto, DecideLossDto, ListLossesQuery, LossSummaryQuery, ReportLossDto } from './protection.dto';
import { ProtectionService } from './protection.service';

@ApiTags('Theft protection')
@ApiBearerAuth()
@Controller()
export class ProtectionController {
  constructor(
    private readonly losses: LossesService,
    private readonly protection: ProtectionService,
    private readonly access: AccessService,
  ) {}

  @Get('protection/readiness')
  @RequirePermission('settings.manage')
  @ApiOperation({ summary: 'Are there enough people in each branch for the rules as they are set' })
  readiness(@CurrentUser() user: AuthUser) {
    return this.protection.readiness(user.tenantId);
  }

  @Get('losses')
  @RequireModule('stock_records')
  @ApiOperation({ summary: 'Reported damage, losses and finds, newest first' })
  list(@CurrentUser() user: AuthUser, @Query() q: ListLossesQuery) {
    return this.losses.list(user, q);
  }

  @Get('losses/summary')
  @RequireModule('stock_records')
  @ApiOperation({ summary: 'How many wait for you, are open, and were decided in the last 30 days' })
  summary(@CurrentUser() user: AuthUser, @Query() q: LossSummaryQuery) {
    return this.losses.summary(user, q.branchId);
  }

  @Post('losses/photos')
  @RequireModule('stock_records')
  @RequirePermission('inventory.adjust')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_PHOTO_BYTES + 1, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiOperation({ summary: 'A photo for a report that is still being filled in' })
  photo(@CurrentUser() user: AuthUser, @UploadedFile() file?: { buffer: Buffer; size: number }) {
    return this.losses.addPhoto(user, file);
  }

  @Post('losses')
  @RequireModule('stock_records')
  @RequirePermission('inventory.adjust')
  @ApiOperation({ summary: 'Report damage, a loss or goods found. Stock changes only when somebody else approves' })
  async report(@CurrentUser() user: AuthUser, @Body() dto: ReportLossDto) {
    return this.losses.report(user, dto, await this.access.requireScope(user, 'inventory.adjust'));
  }

  @Get('losses/:id')
  @RequireModule('stock_records')
  @ApiOperation({ summary: 'One report, and what you can do about it' })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.losses.get(user, id);
  }

  @Get('losses/:id/photos/:photoId')
  @RequireModule('stock_records')
  @Header('Cache-Control', 'private, max-age=3600')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({ summary: 'A photo of a report' })
  async image(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('photoId', ParseUUIDPipe) photoId: string) {
    const p = await this.losses.photo(user, id, photoId);
    return new StreamableFile(p.data, { type: p.mimeType });
  }

  @Post('losses/:id/confirm')
  @RequireModule('stock_records')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'You looked at the goods: is it true or not' })
  confirm(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ConfirmLossDto) {
    return this.losses.confirm(user, id, dto);
  }

  @Post('losses/:id/decide')
  @RequireModule('stock_records')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve (stock changes) or refuse (what was held is free again)' })
  decide(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DecideLossDto) {
    return this.losses.decide(user, id, dto);
  }

  @Post('losses/:id/cancel')
  @RequireModule('stock_records')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Take back your own report, until somebody confirmed it' })
  cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.losses.cancel(user, id);
  }
}
