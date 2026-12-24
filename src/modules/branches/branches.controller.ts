/**
 * Routes (all signed in, under /api/v1):
 *   GET   /branches                  branches.view    list (search, status, page, limit)
 *   POST  /branches                  branches.manage  for all branches; Branch management module on
 *   GET   /branches/:id              branches.view
 *   PATCH /branches/:id              branches.manage
 *   POST  /branches/:id/activate     branches.manage
 *   POST  /branches/:id/deactivate   branches.manage
 *
 * People with a branch-limited role only see and change the branches in their scope.
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { BranchesService } from './branches.service';
import { CreateBranchDto, ListBranchesQuery, UpdateBranchDto } from './dto/branch.dto';

@ApiTags('Branches')
@ApiBearerAuth()
@Controller('branches')
export class BranchesController {
  constructor(
    private readonly branches: BranchesService,
    private readonly access: AccessService,
  ) {}

  /** Which branches this permission covers for the caller ("all" or a list of IDs). */
  private scope(user: AuthUser, permission: string) {
    return this.access.requireScope(user, permission);
  }

  @Get()
  @RequirePermission('branches.view')
  @ApiOperation({ summary: 'List branches you can see (default branch first)' })
  async list(@CurrentUser() user: AuthUser, @Query() query: ListBranchesQuery) {
    return this.branches.list(user.tenantId, query, await this.scope(user, 'branches.view'));
  }

  @Post()
  @RequireModule('branches')
  @RequirePermission('branches.manage')
  @ApiOperation({ summary: 'Create a branch (needs branches.manage for all branches, and Branch management on)' })
  @ApiConflictResponse({ description: 'BRANCH_CODE_TAKEN' })
  @ApiForbiddenResponse({ description: 'PERMISSION_DENIED or MODULE_DISABLED' })
  async create(@CurrentUser() user: AuthUser, @Body() dto: CreateBranchDto) {
    return this.branches.create(user, dto, await this.scope(user, 'branches.manage'));
  }

  @Get(':id')
  @RequirePermission('branches.view')
  @ApiOperation({ summary: 'One branch' })
  @ApiNotFoundResponse({ description: 'BRANCH_NOT_FOUND (also for branches outside your scope)' })
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.branches.get(user.tenantId, id, await this.scope(user, 'branches.view'));
  }

  @Patch(':id')
  @RequirePermission('branches.manage')
  @ApiOperation({ summary: 'Edit a branch. Send only the fields to change.' })
  @ApiNotFoundResponse({ description: 'BRANCH_NOT_FOUND' })
  @ApiConflictResponse({ description: 'BRANCH_CODE_TAKEN' })
  async update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateBranchDto) {
    return this.branches.update(user, id, dto, await this.scope(user, 'branches.manage'));
  }

  @Post(':id/activate')
  @RequirePermission('branches.deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Activate a branch' })
  @ApiConflictResponse({ description: 'BRANCH_ALREADY_ACTIVE' })
  async activate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.branches.activate(user, id, await this.scope(user, 'branches.deactivate'));
  }

  @Post(':id/deactivate')
  @RequirePermission('branches.deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Deactivate a branch: blocks new records, old ones stay visible' })
  @ApiConflictResponse({ description: 'BRANCH_ALREADY_INACTIVE' })
  @ApiUnprocessableEntityResponse({ description: 'BRANCH_IS_DEFAULT' })
  async deactivate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.branches.deactivate(user, id, await this.scope(user, 'branches.deactivate'));
  }
}
