/**
 * Employee and invitation routes (under /api/v1).
 *
 * Employees (signed in; each route needs the permission shown):
 *   GET   /employees                    employees.view  list (search, status, page, limit)
 *   GET   /employees/:id                employees.view
 *   POST  /employees                    employees.invite  add now with a temporary password
 *   PATCH /employees/:id                employees.edit  name and phone
 *   POST  /employees/:id/deactivate     employees.deactivate
 *   POST  /employees/:id/reactivate     employees.deactivate
 *
 * Invitations:
 *   POST  /employees/invite             send an invitation
 *   GET   /invitations                  employees.view  list (status filter)
 *   POST  /invitations/:id/resend       employees.invite
 *   POST  /invitations/:id/revoke       employees.invite
 *   GET   /invitations/accept/:token    PUBLIC: what the accept page shows
 *   POST  /invitations/accept           PUBLIC: set a password and sign in
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Ip, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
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
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import {
  AcceptInvitationDto,
  CreateEmployeeDto,
  InviteEmployeeDto,
  ListEmployeesQuery,
  ListInvitationsQuery,
  UpdateEmployeeDto,
} from './dto/employee.dto';
import { RequirePermission } from '../access/require-permission.decorator';
import { EmployeesService } from './employees.service';

@ApiTags('Employees')
@ApiBearerAuth()
@Controller('employees')
export class EmployeesController {
  constructor(private readonly employees: EmployeesService) {}

  @Get('summary')
  @RequirePermission('employees.view')
  @ApiOperation({ summary: 'Employee counts by status, and invitations waiting' })
  summary(@CurrentUser() user: AuthUser) {
    return this.employees.summary(user.tenantId);
  }

  @Get()
  @RequirePermission('employees.view')
  @ApiOperation({ summary: 'List employees' })
  list(@CurrentUser() user: AuthUser, @Query() query: ListEmployeesQuery) {
    return this.employees.list(user.tenantId, query, user.hidden);
  }

  @Post('invite')
  @RequirePermission('employees.invite')
  @ApiOperation({ summary: 'Invite someone by email. The link lasts 7 days. Naming a role needs roles.manage. emailSent says if the email went out.' })
  @ApiConflictResponse({ description: 'EMAIL_ALREADY_REGISTERED or INVITATION_PENDING' })
  @ApiForbiddenResponse({ description: 'PERMISSION_DENIED' })
  invite(@CurrentUser() user: AuthUser, @Body() dto: InviteEmployeeDto) {
    return this.employees.invite(user, dto);
  }

  @Get(':id')
  @RequirePermission('employees.view')
  @ApiOperation({ summary: 'One employee' })
  @ApiNotFoundResponse({ description: 'EMPLOYEE_NOT_FOUND' })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.employees.get(user.tenantId, id);
  }

  @Post()
  @RequirePermission('employees.invite')
  @ApiOperation({
    summary: 'Add an employee now with a temporary password',
    description: 'The temporary password is returned once. The employee must set a new one at first sign-in.',
  })
  @ApiConflictResponse({ description: 'EMAIL_ALREADY_REGISTERED' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateEmployeeDto) {
    return this.employees.create(user, dto);
  }

  @Patch(':id')
  @RequirePermission('employees.edit')
  @ApiOperation({ summary: 'Edit name or phone' })
  @ApiNotFoundResponse({ description: 'EMPLOYEE_NOT_FOUND' })
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateEmployeeDto) {
    return this.employees.update(user, id, dto);
  }

  @Post(':id/deactivate')
  @RequirePermission('employees.deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Deactivate: blocks sign-in and signs out everywhere' })
  @ApiUnprocessableEntityResponse({ description: 'CANNOT_DEACTIVATE_SELF or LAST_ADMIN' })
  @ApiConflictResponse({ description: 'EMPLOYEE_ALREADY_DEACTIVATED' })
  deactivate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.employees.deactivate(user, id);
  }

  @Post(':id/reactivate')
  @RequirePermission('employees.deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reactivate a deactivated employee' })
  @ApiConflictResponse({ description: 'EMPLOYEE_ALREADY_ACTIVE' })
  reactivate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.employees.reactivate(user, id);
  }
}

@ApiTags('Invitations')
@Controller('invitations')
export class InvitationsController {
  constructor(private readonly employees: EmployeesService) {}

  @Get()
  @RequirePermission('employees.view')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List invitations' })
  list(@CurrentUser() user: AuthUser, @Query() query: ListInvitationsQuery) {
    return this.employees.listInvitations(user.tenantId, query);
  }

  @Post(':id/resend')
  @RequirePermission('employees.invite')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send a new link with a fresh 7 days. emailSent says if the email went out.' })
  @ApiConflictResponse({ description: 'INVITATION_CLOSED or EMAIL_ALREADY_REGISTERED' })
  resend(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.employees.resendInvitation(user, id);
  }

  @Post(':id/revoke')
  @RequirePermission('employees.invite')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel an invitation' })
  @ApiConflictResponse({ description: 'INVITATION_CLOSED' })
  revoke(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.employees.revokeInvitation(user, id);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Get('accept/:token')
  @ApiOperation({ summary: 'Public: business name and email for the accept page' })
  @ApiBadRequestResponse({ description: 'INVITATION_INVALID' })
  preview(@Param('token') token: string) {
    return this.employees.previewInvitation(token);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Public: accept the invitation, set a password and sign in' })
  @ApiBadRequestResponse({ description: 'INVITATION_INVALID or VALIDATION_FAILED' })
  accept(@Body() dto: AcceptInvitationDto, @Ip() ip: string) {
    return this.employees.acceptInvitation(dto, ip);
  }
}
