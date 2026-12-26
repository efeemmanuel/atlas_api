/**
 * Roles and permissions routes (signed in, under /api/v1):
 *   GET    /permissions                               employees.view   grouped by area
 *   GET    /roles                                     employees.view
 *   POST   /roles                                     roles.manage
 *   GET    /roles/:id                                 employees.view
 *   PATCH  /roles/:id                                 roles.manage
 *   DELETE /roles/:id                                 roles.manage
 *   GET    /employees/:id/roles                       employees.view
 *   POST   /employees/:id/roles                       roles.manage  { roleId, scopeType, branchIds }
 *   PATCH  /employees/:id/roles/:assignmentId         roles.manage  change the branches
 *   DELETE /employees/:id/roles/:assignmentId         roles.manage
 *   GET    /auth/me/permissions, /auth/me/branches    anyone signed in
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from './access.service';
import { AssignRoleDto, ChooseWaitingDto, CreateRoleDto, UpdateAssignmentDto, UpdateRoleDto } from './dto/access.dto';
import { RequirePermission } from './require-permission.decorator';

@ApiTags('Roles and permissions')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED' })
@Controller()
export class AccessController {
  constructor(private readonly access: AccessService) {}

  @Get('auth/me/permissions')
  @ApiOperation({ summary: 'My permissions and the branches each covers ("all" or a list of branch IDs)' })
  myPermissions(@CurrentUser() user: AuthUser) {
    return this.access.myPermissions(user);
  }

  @Get('auth/me/branches')
  @ApiOperation({ summary: 'The branches I work in: their names, for choosing one in a form' })
  myBranches(@CurrentUser() user: AuthUser) {
    return this.access.myBranches(user);
  }

  @Get('permissions')
  @RequirePermission('employees.view')
  @ApiOperation({ summary: 'Every permission, grouped by area' })
  permissions() {
    return this.access.listPermissions();
  }

  @Get('roles')
  @RequirePermission('employees.view')
  @ApiOperation({ summary: 'Roles with how many employees have each' })
  listRoles(@CurrentUser() user: AuthUser) {
    return this.access.listRoles(user.tenantId);
  }

  @Post('roles')
  @RequirePermission('roles.manage')
  @ApiOperation({ summary: 'Create a role' })
  @ApiConflictResponse({ description: 'ROLE_NAME_TAKEN' })
  @ApiBadRequestResponse({ description: 'PERMISSION_UNKNOWN' })
  createRole(@CurrentUser() user: AuthUser, @Body() dto: CreateRoleDto) {
    return this.access.createRole(user, dto);
  }

  @Get('roles/:id')
  @RequirePermission('employees.view')
  @ApiOperation({ summary: 'One role with its permissions' })
  @ApiNotFoundResponse({ description: 'ROLE_NOT_FOUND' })
  getRole(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.access.getRole(user.tenantId, id);
  }

  @Patch('roles/:id')
  @RequirePermission('roles.manage')
  @ApiOperation({ summary: 'Rename a role or replace its permissions. Applies on each person\'s next request.' })
  @ApiUnprocessableEntityResponse({ description: 'ROLE_IS_SYSTEM' })
  updateRole(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateRoleDto) {
    return this.access.updateRole(user, id, dto);
  }

  @Post('roles/:id/waiting')
  @RequirePermission('roles.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'A role had part of permissions that were joined: choose which of them it gets. What is not named stays off.' })
  @ApiConflictResponse({ description: 'NOTHING_TO_CHOOSE' })
  chooseWaiting(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ChooseWaitingDto) {
    return this.access.chooseWaiting(user, id, dto.give);
  }

  @Delete('roles/:id')
  @RequirePermission('roles.manage')
  @ApiOperation({ summary: 'Delete a role nobody has' })
  @ApiUnprocessableEntityResponse({ description: 'ROLE_IN_USE or ROLE_IS_SYSTEM' })
  deleteRole(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.access.deleteRole(user, id);
  }

  @Get('employees/:id/roles')
  @RequirePermission('employees.view')
  @ApiOperation({ summary: "An employee's roles and their branches" })
  listAssignments(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.access.listAssignments(user.tenantId, id);
  }

  @Post('employees/:id/roles')
  @RequirePermission('roles.manage')
  @ApiOperation({ summary: 'Give an employee a role, for all branches or some' })
  @ApiConflictResponse({ description: 'ROLE_ALREADY_ASSIGNED' })
  @ApiBadRequestResponse({ description: 'SCOPE_BRANCHES_REQUIRED' })
  assign(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AssignRoleDto) {
    return this.access.assign(user, id, dto);
  }

  @Patch('employees/:id/roles/:assignmentId')
  @RequirePermission('roles.manage')
  @ApiOperation({ summary: 'Change which branches a role covers for this employee' })
  @ApiUnprocessableEntityResponse({ description: 'LAST_ADMIN' })
  updateAssignment(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
    @Body() dto: UpdateAssignmentDto,
  ) {
    return this.access.updateAssignment(user, id, assignmentId, dto);
  }

  @Delete('employees/:id/roles/:assignmentId')
  @RequirePermission('roles.manage')
  @ApiOperation({ summary: 'Take a role away from an employee' })
  @ApiUnprocessableEntityResponse({ description: 'LAST_ADMIN' })
  removeAssignment(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
  ) {
    return this.access.removeAssignment(user, id, assignmentId);
  }
}
