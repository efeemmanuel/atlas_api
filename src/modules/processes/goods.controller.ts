/** The goods of a process: counts, approvals, joining and closing. Whether somebody may do it in the branch of the count is checked by the service. */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { ApproveCountDto, CloseDto, CountDto, JoinDto, MoveDto, PaidDto, RestDto, WhyDto } from './goods.dto';
import { GoodsService } from './goods.service';

const Id = (name = 'id') => Param(name, ParseUUIDPipe);

@ApiTags('Goods of a process')
@ApiBearerAuth()
@RequireModule('plans')
@Controller('process-runs/:id')
export class GoodsController {
  constructor(private readonly goods: GoodsService) {}

  @Post('counts/:countId/count') @HttpCode(HttpStatus.OK) @RequirePermission('processes.count')
  @ApiOperation({ summary: 'Write down what was counted. What should be there is never sent to whoever counts' })
  count(@CurrentUser() user: AuthUser, @Id() id: string, @Id('countId') countId: string, @Body() dto: CountDto) { return this.goods.count(user, id, countId, dto); }

  @Post('counts/:countId/approve') @HttpCode(HttpStatus.OK) @RequirePermission('processes.approve')
  @ApiOperation({ summary: 'Agree with a count. Only now does stock move' })
  approve(@CurrentUser() user: AuthUser, @Id() id: string, @Id('countId') countId: string, @Body() dto: ApproveCountDto) { return this.goods.approve(user, id, countId, dto); }

  @Post('counts/:countId/send-back') @HttpCode(HttpStatus.OK) @RequirePermission('processes.approve')
  sendBack(@CurrentUser() user: AuthUser, @Id() id: string, @Id('countId') countId: string, @Body() dto: WhyDto) { return this.goods.sendBack(user, id, countId, dto.why); }

  @Post('counts/:countId/drop') @HttpCode(HttpStatus.OK) @RequirePermission('processes.update')
  drop(@CurrentUser() user: AuthUser, @Id() id: string, @Id('countId') countId: string) { return this.goods.drop(user, id, countId); }

  @Post('counts/:countId/paid') @HttpCode(HttpStatus.OK) @RequirePermission('processes.close')
  @ApiOperation({ summary: 'Whoever pays for missing goods has paid, or not after all' })
  paid(@CurrentUser() user: AuthUser, @Id() id: string, @Id('countId') countId: string, @Body() dto: PaidDto) { return this.goods.paid(user, id, countId, dto.paid); }

  @Post('move') @HttpCode(HttpStatus.OK) @RequirePermission('processes.update')
  move(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: MoveDto) { return this.goods.move(user, id, dto); }

  @Post('rest') @HttpCode(HttpStatus.OK) @RequirePermission('processes.update')
  @ApiOperation({ summary: 'Count the rest of an order that left in part' })
  rest(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: RestDto) { return this.goods.rest(user, id, dto.orderId); }

  @Get('joinable') @RequirePermission('processes.start')
  joinable(@CurrentUser() user: AuthUser, @Id() id: string) { return this.goods.joinable(user, id); }

  @Post('join') @HttpCode(HttpStatus.OK) @RequirePermission('processes.start')
  @ApiOperation({ summary: 'Bring what another process has left into this one' })
  join(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: JoinDto) { return this.goods.join(user, id, dto.runId); }

  @Post('close') @HttpCode(HttpStatus.OK) @RequirePermission('processes.close')
  close(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: CloseDto) { return this.goods.close(user, id, dto.note ?? null); }
}
