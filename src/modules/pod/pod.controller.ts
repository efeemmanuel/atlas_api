/**
 * Proof of delivery routes (under /api/v1).
 *
 * Staff (signed in, "Shipments" module on):
 *   POST /shipments/:id/links                    pod.record      { role: driver | receiver } -> token + url (shown once)
 *   GET  /shipments/:id/proof                    shipments.view  custody records, proof, loaded vs received
 *   POST /shipments/:id/custody/:recordId/correct pod.record     a new linked record; the original stays
 *
 * Link holders (no login; the token is the key; rate-limited):
 *   GET  /delivery-links/:token
 *   POST /delivery-links/:token/confirm-loading   driver only
 *   POST /delivery-links/:token/position          driver only, while the goods are on the road
 *   POST /delivery-links/:token/send-code
 *   POST /delivery-links/:token/receive
 *   POST /delivery-links/:token/failed            driver only: nobody there, refused, ...
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { AgreeDto } from '../consent/consent.dto';
import { ConfirmLoadingDto, CorrectionDto, CouldNotDeliverDto, IssueLinkDto, PositionDto, ReceiveDto } from './dto/pod.dto';
import { AnswerDto, ReportDto } from '../road/road.dto';
import { PodService } from './pod.service';

@ApiTags('Proof of delivery')
@ApiBearerAuth()
@Controller('shipments/:id')
export class PodStaffController {
  constructor(
    private readonly pod: PodService,
    private readonly access: AccessService,
  ) {}

  @Post('links')
  @RequirePermission('pod.record')
  @ApiOperation({ summary: 'A delivery link for the driver or receiver (closes any earlier open link of that role)' })
  async issue(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: IssueLinkDto) {
    return this.pod.issueLink(user, id, dto.role, await this.access.requireScope(user, 'pod.record'), dto.send);
  }

  @Get('proof')
  @RequirePermission('shipments.view')
  @ApiOperation({ summary: 'Custody records, proof and loaded-vs-received differences' })
  async proof(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.pod.proof(user.tenantId, id, await this.access.requireScope(user, 'shipments.view'));
  }

  @Post('custody/:recordId/correct')
  @RequirePermission('pod.correct')
  @ApiOperation({ summary: 'Correct a custody record (adds a new linked record; the original never changes)' })
  async correct(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('recordId', ParseUUIDPipe) recordId: string, @Body() dto: CorrectionDto) {
    return this.pod.correct(user, id, recordId, dto, await this.access.requireScope(user, 'pod.correct'));
  }
}

@ApiTags('Delivery links (no login)')
@Public()
@Throttle({ default: { limit: 20, ttl: 60_000 } })
@Controller('delivery-links/:token')
export class DeliveryLinksController {
  constructor(private readonly pod: PodService) {}

  @Get()
  @ApiOperation({ summary: 'What this link opens: one shipment and its lines' })
  open(@Param('token') token: string) {
    return this.pod.open(token);
  }

  @Post('confirm-loading')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Driver confirms loaded quantities' })
  confirmLoading(@Param('token') token: string, @Body() dto: ConfirmLoadingDto) {
    return this.pod.confirmLoading(token, dto);
  }

  @Post('agree')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'The driver agrees to share their position' })
  agree(@Param('token') token: string, @Body() dto: AgreeDto) {
    return this.pod.agree(token, dto.version);
  }

  /** Sent every half minute. The limit is per internet address, which many phones on one network share. */
  @Post('position')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  @ApiOperation({ summary: "Where the driver's phone is, for the command centre" })
  position(@Param('token') token: string, @Body() dto: PositionDto) {
    return this.pod.position(token, dto);
  }

  @Post('report')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'SOS, a breakdown, an accident, a checkpoint, a bad road: the office hears at once' })
  report(@Param('token') token: string, @Body() dto: ReportDto) {
    return this.pod.report(token, dto);
  }

  @Post('questions/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'The driver says why they stopped or took another road' })
  answer(@Param('token') token: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AnswerDto) {
    return this.pod.answer(token, id, dto);
  }

  @Post('send-code')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @ApiOperation({ summary: "Send the receiver their 4-digit code by SMS" })
  sendCode(@Param('token') token: string) {
    return this.pod.sendCode(token);
  }

  @Post('failed')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "The driver was there but couldn't deliver: why, from where, and a photo" })
  failed(@Param('token') token: string, @Body() dto: CouldNotDeliverDto) {
    return this.pod.failed(token, dto);
  }

  @Post('receive')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Receiver confirms quantities with proof; the shipment is delivered' })
  receive(@Param('token') token: string, @Body() dto: ReceiveDto) {
    return this.pod.receive(token, dto);
  }
}
