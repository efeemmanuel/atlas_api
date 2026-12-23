/**
 * Task routes (signed in, under /api/v1). No module switch: every business has tasks.
 *
 *   GET    /tasks                 what you may see, filtered, sorted and paged
 *   GET    /tasks/summary         counts for the chips and cards (mine, overdue, due today...)
 *   GET    /tasks/people?q=       active people to give a task to                     tasks.manage
 *   GET    /tasks/:id
 *   POST   /tasks                                                                     tasks.manage
 *   PATCH  /tasks/:id             tasks.manage, or the person it is given to (status only)
 *   DELETE /tasks/:id                                                                 tasks.manage
 */
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { CreateTaskDto, ListTasksQuery, UpdateTaskDto } from './dto/task.dto';
import { TasksService } from './tasks.service';

class SummaryQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID()
  branchId?: string;
}
class PeopleQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ default: 30, maximum: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50)
  limit: number = 30;
}

@ApiTags('Tasks')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED' })
@Controller('tasks')
export class TasksController {
  constructor(private readonly tasks: TasksService) {}

  @Get()
  @ApiOperation({ summary: 'Tasks you may see: given to you, made by you, or in your branches (tasks.view)' })
  list(@CurrentUser() user: AuthUser, @Query() q: ListTasksQuery) {
    return this.tasks.list(user, q);
  }

  @Get('summary')
  @ApiOperation({ summary: 'Counts: mine, overdue, due today, high priority, unassigned, by status' })
  summary(@CurrentUser() user: AuthUser, @Query() q: SummaryQuery) {
    return this.tasks.summary(user, q.branchId);
  }

  @Get('people')
  @RequirePermission('tasks.manage')
  @ApiOperation({ summary: 'Active people to give a task to' })
  people(@CurrentUser() user: AuthUser, @Query() q: PeopleQuery) {
    return this.tasks.people(user.tenantId, q.q?.trim(), q.limit);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.tasks.get(user, id);
  }

  @Post()
  @RequirePermission('tasks.manage')
  @ApiOperation({ summary: 'Add a task (optionally for a record: an order, shipment, customer...)' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateTaskDto) {
    return this.tasks.create(user, dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change a task. Without tasks.manage, only its assignee may move its status.' })
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateTaskDto) {
    return this.tasks.update(user, id, dto);
  }

  @Delete(':id')
  @RequirePermission('tasks.manage')
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.tasks.remove(user, id);
  }
}
