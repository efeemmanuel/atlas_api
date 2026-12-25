/**
 * Early warnings (signed in, module "warnings").
 *   GET /warnings              warnings.view      open ones, or closed
 *   POST /warnings/look        warnings.manage    look again now
 *   POST /warnings/:id/handle  warnings.manage    close it with what was found
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Module, OnModuleInit, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { JobsService } from '../../common/jobs/jobs.service';
import { AccessModule } from '../access/access.module';
import { RequirePermission } from '../access/require-permission.decorator';
import { AnalyticsModule } from '../analytics/analytics.module';
import { NoticesModule } from '../notices/notices.module';
import { RequireModule } from '../settings/require-module.decorator';
import { EarlyWarning, WarningLook } from './warning.entity';
import { IntegrationsModule } from '../integrations/integrations.module';
import { EveningService, EveningSummary } from './evening.service';
import { WarningsService } from './warnings.service';

class ListWarningsQuery {
  @ApiPropertyOptional({ enum: ['open', 'closed'], default: 'open' }) @IsOptional() @IsIn(['open', 'closed']) status?: 'open' | 'closed';
  @ApiPropertyOptional() @IsOptional() @IsUUID() branchId?: string;
}
class HandleWarningDto {
  @ApiProperty({ description: 'What was found' }) @IsString() @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value)) @MinLength(5, { message: 'Write in a few words what you found.' }) @MaxLength(500) note: string;
}

@ApiTags('Early warnings')
@ApiBearerAuth()
@RequireModule('warnings')
@Controller('warnings')
export class WarningsController {
  constructor(private readonly warnings: WarningsService) {}

  @Get() @RequirePermission('warnings.view') @ApiOperation({ summary: 'What somebody should look at, found by fixed rules' })
  list(@CurrentUser() user: AuthUser, @Query() q: ListWarningsQuery) { return this.warnings.list(user, q); }

  @Post('look') @RequirePermission('warnings.manage') @HttpCode(HttpStatus.OK) @Throttle({ default: { limit: 4, ttl: 60_000 } }) @ApiOperation({ summary: 'Look again now, instead of tomorrow morning' })
  async look(@CurrentUser() user: AuthUser) { await this.warnings.look(user.tenantId); return this.warnings.list(user, {}); }

  @Post(':id/handle') @RequirePermission('warnings.manage') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Close it, saying what was found' })
  handle(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HandleWarningDto) { return this.warnings.handle(user, id, dto.note); }
}

@Module({
  imports: [TypeOrmModule.forFeature([EarlyWarning, WarningLook, EveningSummary]), AccessModule, AnalyticsModule, IntegrationsModule, NoticesModule],
  controllers: [WarningsController],
  providers: [WarningsService, EveningService],
  exports: [WarningsService],
})
export class WarningsModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService, private readonly warnings: WarningsService, private readonly evening: EveningService) {}

  onModuleInit() {
    this.jobs.every('warnings.evening', 5 * 60_000, () => this.evening.tellAll());
    this.jobs.every('warnings.look', 30 * 60_000, () => this.warnings.lookAtAll());
  }
}
