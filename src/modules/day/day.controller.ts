/** Closing the day (signed in): GET /day/close, what every rider still has and what waits for the office. */
import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { NeedsSwitch } from '../access/needs-switch.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { CloseDayService } from './close-day.service';

export class CloseDayQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
}

@ApiTags('Day')
@ApiBearerAuth()
@Controller('day')
export class DayController {
  constructor(private readonly days: CloseDayService) {}

  @Get('close') @NeedsSwitch('closeDay') @RequirePermission('cash.view', 'private.prices') @ApiOperation({ summary: 'What each rider still has, and what waits for the office. Pay and bills only for whoever may see them.' })
  close(@CurrentUser() user: AuthUser, @Query() q: CloseDayQuery) {
    return this.days.close(user, q);
  }
}
