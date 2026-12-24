/** MatchingModule: goods in must equal goods out (the "Goods matching" screen). Part of the inventory feature. */
import { Controller, Get, Module, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { download, FileFormatParam } from '../../common/bulk/bulk-routes';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessModule } from '../access/access.module';
import { RequirePermission } from '../access/require-permission.decorator';
import { ProductsModule } from '../products/products.module';
import { RequireModule } from '../settings/require-module.decorator';
import { SettingsModule } from '../settings/settings.module';
import { ListMatchingQuery, MatchingRecordsQuery, MatchingScope } from './matching.dto';
import { MatchingService } from './matching.service';

@ApiTags('Goods matching')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED or MODULE_DISABLED' })
@RequireModule('inventory')
@RequirePermission('chain.view')
@Controller('matching')
export class MatchingController {
  constructor(private readonly matching: MatchingService) {}

  @Get() @ApiOperation({ summary: 'Per product: everything that came in, and where it is now' })
  list(@CurrentUser() user: AuthUser, @Query() q: ListMatchingQuery) { return this.matching.list(user, q); }
  @Get('batches') @ApiOperation({ summary: 'The same per batch, for one product (productId)' })
  batches(@CurrentUser() user: AuthUser, @Query() q: ListMatchingQuery) { return this.matching.list(user, q, 'batch'); }
  @Get('summary') @ApiOperation({ summary: 'The whole sum, for all products, one product or one batch, and where goods went missing' })
  summary(@CurrentUser() user: AuthUser, @Query() q: MatchingScope) { return this.matching.summary(user, q); }
  @Get('records') @ApiOperation({ summary: 'The records behind one part of the sum' })
  records(@CurrentUser() user: AuthUser, @Query() q: MatchingRecordsQuery) { return this.matching.records(user, q); }
  @RequirePermission('chain.export') @Get('file') @ApiOperation({ summary: 'The list as an Excel or CSV file' })
  async file(@CurrentUser() user: AuthUser, @Query() q: Record<string, string>) { return download(await this.matching.file(user, q.format === 'csv' ? FileFormatParam.CSV : FileFormatParam.XLSX, q)); }
}

@Module({
  imports: [AccessModule, ProductsModule, SettingsModule],
  controllers: [MatchingController],
  providers: [MatchingService],
  exports: [MatchingService],
})
export class MatchingModule {}
