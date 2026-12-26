/** ExportsModule: every list as a file, each with its own permission. */
import { Controller, Get, Module, Param, ParseEnumPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { download, FileFormatParam } from '../../common/bulk/bulk-routes';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessModule } from '../access/access.module';
import { DriversModule } from '../drivers/drivers.module';
import { EmployeesModule } from '../employees/employees.module';
import { RoutesModule } from '../routes/routes.module';
import { CashModule } from '../cash/cash.module';
import { InvoicesModule } from '../invoices/invoices.module';
import { PartnersModule } from '../partners/partners.module';
import { ShipmentsModule } from '../shipments/shipments.module';
import { VehiclesModule } from '../vehicles/vehicles.module';
import { ExportName, EXPORTS } from './export-kinds';
import { ExportsService } from './exports.service';

@ApiTags('Exports')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED' })
@Controller('exports')
export class ExportsController {
  constructor(private readonly exports: ExportsService) {}

  @Get(':name')
  @ApiOperation({ summary: 'A list as an Excel or CSV file (format=xlsx|csv, plus the filters of that list). Needs "<area>.export" and "<area>.view".' })
  async file(
    @CurrentUser() user: AuthUser,
    @Param('name', new ParseEnumPipe(Object.fromEntries(EXPORTS.map((n) => [n, n])))) name: ExportName,
    @Query() { format, ...filters }: Record<string, string>,
  ) {
    return download(await this.exports.file(user, name, format === 'csv' ? FileFormatParam.CSV : FileFormatParam.XLSX, filters));
  }
}

@Module({
  imports: [AccessModule, PartnersModule, ShipmentsModule, DriversModule, VehiclesModule, EmployeesModule, CashModule, InvoicesModule, RoutesModule],
  controllers: [ExportsController],
  providers: [ExportsService],
  exports: [ExportsService],
})
export class ExportsModule {}
