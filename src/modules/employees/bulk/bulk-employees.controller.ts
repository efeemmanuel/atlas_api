/**
 * Bulk employee routes (signed in, under /api/v1; needs employees.invite and employees.deactivate):
 *   GET  /employees/bulk/template?format=csv|xlsx   download the template
 *   POST /employees/bulk                            upload a file (field "file"); returns the job (preview ready)
 *   GET  /employees/bulk/:id                             status and counts
 *   GET  /employees/bulk/:id/rows?status=invalid         the preview / per-row results
 *   POST /employees/bulk/:id/confirm                     run the valid rows
 *   POST /employees/bulk/:id/cancel                      before or during the run
 *   GET  /employees/bulk/:id/result?format=csv|xlsx      download what happened to each row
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
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiOperation,
  ApiProduces,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../access/require-permission.decorator';
import { BulkEmployeesService } from './bulk-employees.service';
import { BulkRowStatus } from '../../../common/bulk/bulk-job.entity';
import { FileFormatParam as FileFormat, MAX_UPLOAD_BYTES, download } from '../../../common/bulk/bulk-routes';

@ApiTags('Employees: bulk')
@ApiBearerAuth()
@RequirePermission('employees.invite', 'employees.deactivate') // bulk can invite and deactivate
@Controller()
export class BulkEmployeesController {
  constructor(private readonly bulk: BulkEmployeesService) {}

  @Get('employees/bulk/template')
  @ApiOperation({ summary: 'Download the bulk template (columns: action, email, full_name, phone, role, branches)' })
  @ApiQuery({ name: 'format', enum: FileFormat, required: false })
  @ApiProduces('text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  async template(@Query('format', new ParseEnumPipe(FileFormat, { optional: true })) format = FileFormat.CSV) {
    return download(await this.bulk.template(format));
  }

  @Post('employees/bulk')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  @ApiOperation({
    summary: 'Upload a .csv or .xlsx file. Every row is checked; nothing changes until you confirm.',
    description: 'action = invite | activate | deactivate | resend_invite. branches = "LAG;ABJ" or "ALL". Max 2,000 rows.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiBadRequestResponse({ description: 'FILE_MISSING, FILE_TYPE_INVALID, FILE_UNREADABLE, FILE_EMPTY, FILE_TOO_LARGE or FILE_COLUMNS_MISSING' })
  upload(@CurrentUser() user: AuthUser, @UploadedFile() file?: Express.Multer.File) {
    return this.bulk.upload(user, file);
  }

  @Get('employees/bulk/:id')
  @ApiOperation({ summary: 'Job status and counts (poll this while it runs)' })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.bulk.get(user.tenantId, id);
  }

  @Get('employees/bulk/:id/rows')
  @ApiOperation({ summary: 'Rows with their status and error, e.g. ?status=invalid for the preview' })
  @ApiQuery({ name: 'status', enum: BulkRowStatus, required: false })
  rows(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('status', new ParseEnumPipe(BulkRowStatus, { optional: true })) status?: BulkRowStatus,
  ) {
    return this.bulk.listRows(user.tenantId, id, status);
  }

  @Post('employees/bulk/:id/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Run the valid rows. Returns at once with status "running".' })
  @ApiConflictResponse({ description: 'BULK_JOB_NOT_READY, BULK_JOB_RUNNING or BULK_JOB_NO_VALID_ROWS' })
  confirm(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.bulk.confirm(user, id);
  }

  @Post('employees/bulk/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel before or during the run. Rows not yet run are skipped.' })
  @ApiConflictResponse({ description: 'BULK_JOB_FINISHED' })
  cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.bulk.cancel(user, id);
  }

  @Get('employees/bulk/:id/result')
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
