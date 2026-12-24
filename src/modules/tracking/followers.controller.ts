/**
 * Going along with a load (signed in, under /api/v1).
 *   GET  /following               no permission: the loads you were asked to go along with
 *   POST /following/position      no permission: where your phone is, for those loads
 *   GET  /following/people?q=     shipments.assign   names of who could go along
 *   GET  /shipments/:id/where     shipments.view     where the goods are now, and how old the news is
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { PositionDto } from '../pod/dto/pod.dto';
import { RequireModule } from '../settings/require-module.decorator';
import { FollowersService } from './followers.service';

export class PeopleQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80)
  q?: string;

  @ApiPropertyOptional({ default: 30 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(30)
  limit = 30;
}

@ApiTags('Going along with a load')
@ApiBearerAuth()
@RequireModule('shipments')
@Controller()
export class FollowersController {
  constructor(
    private readonly followers: FollowersService,
    private readonly access: AccessService,
  ) {}

  @Get('following')
  @ApiOperation({ summary: 'The loads you go along with' })
  mine(@CurrentUser() user: AuthUser) {
    return this.followers.mine(user);
  }

  @Post('following/position')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Where your phone is' })
  position(@CurrentUser() user: AuthUser, @Body() dto: PositionDto) {
    return this.followers.position(user, dto);
  }

  @Get('following/people')
  @RequirePermission('shipments.assign')
  @ApiOperation({ summary: 'Who could go along' })
  people(@CurrentUser() user: AuthUser, @Query() { q, limit }: PeopleQuery) {
    return this.followers.people(user.tenantId, q, limit);
  }

  @Get('shipments/:id/where')
  @RequirePermission('shipments.view')
  @ApiOperation({ summary: 'Where the goods are now' })
  async where(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.followers.where(user.tenantId, id, await this.access.requireScope(user, 'shipments.view'));
  }
}
