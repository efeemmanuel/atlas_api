/**
 * Bulk vehicle import routes (signed in, under /api/v1; needs vehicles.manage and the Fleet and drivers module).
 * Only branches in your scope can be used:
 *   GET  /vehicles/bulk/template?format=csv|xlsx    download the template
 *   POST /vehicles/bulk                             upload a file (field "file"); returns the job (preview ready)
 *   GET  /vehicles/bulk/:id                         status and counts
 *   GET  /vehicles/bulk/:id/rows?status=invalid     the preview / per-row results
 *   POST /vehicles/bulk/:id/confirm                 create the valid rows
 *   POST /vehicles/bulk/:id/cancel                  before or during the run
 *   GET  /vehicles/bulk/:id/result?format=csv|xlsx  download what happened to each row
 */
import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { BulkRowStatus } from '../../../common/bulk/bulk-job.entity';
import { FileFormatParam as FileFormat, MAX_UPLOAD_BYTES, download } from '../../../common/bulk/bulk-routes';
import { AuthUser, CurrentUser } from '../../../common/decorators/current-user.decorator';
import { AccessService } from '../../access/access.service';
import { RequirePermission } from '../../access/require-permission.decorator';
import { RequireModule } from '../../settings/require-module.decorator';
import { BulkVehiclesService } from './bulk-vehicles.service';

@ApiTags('Vehicles: bulk import')
@ApiBearerAuth()
@RequireModule('fleet')
@RequirePermission('vehicles.manage')
@Controller('vehicles/bulk')
export class BulkVehiclesController {
  constructor(
    private readonly bulk: BulkVehiclesService,
    private readonly access: AccessService,
  ) {}

  private scope(user: AuthUser) {
    return this.access.requireScope(user, 'vehicles.manage');
  }

  @Get('template')
  @ApiOperation({ summary: 'Download the vehicle import template' })
  @ApiQuery({ name: 'format', enum: FileFormat, required: false })
  async template(@Query('format', new ParseEnumPipe(FileFormat, { optional: true })) format = FileFormat.CSV) {
    return download(await this.bulk.template(format));
  }

  @Post()
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  @ApiOperation({ summary: 'Upload a .csv or .xlsx file. Every row is checked; nothing is created until you confirm. Max 2,000 rows.' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } })
  async upload(@CurrentUser() user: AuthUser, @UploadedFile() file?: Express.Multer.File) {
    return this.bulk.upload(user, file, await this.scope(user));
  }

  @Get(':id')
  @ApiOperation({ summary: 'Job status and counts' })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.bulk.get(user.tenantId, id);
  }

  @Get(':id/rows')
  @ApiOperation({ summary: 'Rows with their status and error, e.g. ?status=invalid' })
  @ApiQuery({ name: 'status', enum: BulkRowStatus, required: false })
  rows(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('status', new ParseEnumPipe(BulkRowStatus, { optional: true })) status?: BulkRowStatus,
  ) {
    return this.bulk.listRows(user.tenantId, id, status);
  }

  @Post(':id/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Create the valid rows. Returns at once with status "running".' })
  async confirm(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.bulk.confirm(user, id, await this.scope(user));
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel before or during the run' })
  cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.bulk.cancel(user, id);
  }

  @Get(':id/result')
  @ApiOperation({ summary: 'Download every row with what happened to it' })
  @ApiQuery({ name: 'format', enum: FileFormat, required: false })
  async result(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('format', new ParseEnumPipe(FileFormat, { optional: true })) format = FileFormat.CSV,
  ) {
    return download(await this.bulk.result(user.tenantId, id, format));
  }
}
