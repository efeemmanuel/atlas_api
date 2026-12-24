/**
 * The people who run Atlas and their roles (under /api/v1/platform).
 *
 *   GET, POST /team   GET, PATCH /team/:id   POST /team/:id/reset, /turn-off, /turn-on
 *   GET /permissions   GET, POST /roles   GET, PATCH, DELETE /roles/:id
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Platform, PlatformCan } from '../../common/decorators/platform.decorator';
import { CreateMemberDto, CreatePlatformRoleDto, TeamQuery, UpdateMemberDto, UpdatePlatformRoleDto } from './dto/team.dto';
import { PlatformTeamService } from './platform-team.service';

const Id = () => Param('id', ParseUUIDPipe);

@ApiTags('Platform')
@ApiBearerAuth()
@Platform()
@Controller('platform')
export class PlatformTeamController {
  constructor(private readonly team: PlatformTeamService) {}

  @PlatformCan('team.view') @Get('team')
  list(@Query() q: TeamQuery) {
    return this.team.list(q.q);
  }
  @PlatformCan('team.manage') @Post('team')
  @ApiOperation({ summary: 'Add someone. The answer holds a temporary password, shown once.' })
  add(@CurrentUser() user: AuthUser, @Body() dto: CreateMemberDto) {
    return this.team.add(user, dto);
  }
  @PlatformCan('team.view') @Get('team/:id')
  get(@Id() id: string) {
    return this.team.get(id);
  }
  @PlatformCan('team.manage') @Patch('team/:id')
  update(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: UpdateMemberDto) {
    return this.team.update(user, id, dto);
  }
  @PlatformCan('team.manage') @Post('team/:id/reset') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'For a lost password or phone: a new temporary password, shown once' })
  reset(@CurrentUser() user: AuthUser, @Id() id: string) {
    return this.team.reset(user, id);
  }
  @PlatformCan('team.manage') @Post('team/:id/turn-off') @HttpCode(HttpStatus.OK)
  turnOff(@CurrentUser() user: AuthUser, @Id() id: string) {
    return this.team.setActive(user, id, false);
  }
  @PlatformCan('team.manage') @Post('team/:id/turn-on') @HttpCode(HttpStatus.OK)
  turnOn(@CurrentUser() user: AuthUser, @Id() id: string) {
    return this.team.setActive(user, id, true);
  }

  @PlatformCan('team.view') @Get('permissions')
  permissions() {
    return this.team.permissions();
  }
  @PlatformCan('team.view') @Get('roles')
  roles() {
    return this.team.roles();
  }
  @PlatformCan('team.roles') @Post('roles')
  createRole(@CurrentUser() user: AuthUser, @Body() dto: CreatePlatformRoleDto) {
    return this.team.createRole(user, dto);
  }
  @PlatformCan('team.view') @Get('roles/:id')
  role(@Id() id: string) {
    return this.team.role(id);
  }
  @PlatformCan('team.roles') @Patch('roles/:id')
  updateRole(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: UpdatePlatformRoleDto) {
    return this.team.updateRole(user, id, dto);
  }
  @PlatformCan('team.roles') @Delete('roles/:id')
  deleteRole(@CurrentUser() user: AuthUser, @Id() id: string) {
    return this.team.deleteRole(user, id);
  }
}
