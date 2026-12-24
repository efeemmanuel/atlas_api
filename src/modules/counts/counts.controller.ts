/**
 * Stock counts (needs the "Stock counts" feature). Routes without a permission are for whoever counts and whoever decides as well: the service shows
 * each person only the sheets that concern them.
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { download, FileFormatParam, MAX_UPLOAD_BYTES } from '../../common/bulk/bulk-routes';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { CountFilesService } from './count-files.service';
import { AddLineDto, ApproveCountDto, CancelCountDto, CountPeopleQuery, CountSummaryQuery, ListCountsQuery, RecountDto, SaveLinesDto, StartCountDto, SubmitCountDto } from './counts.dto';
import { CountsService } from './counts.service';

const Id = (name = 'id') => Param(name, ParseUUIDPipe);
const as = (format?: string) => (format === 'csv' ? FileFormatParam.CSV : FileFormatParam.XLSX);

@ApiTags('Stock counts')
@ApiBearerAuth()
@RequireModule('counts')
@Controller('stock-counts')
export class CountsController {
  constructor(
    private readonly counts: CountsService,
    private readonly files: CountFilesService,
  ) {}

  @Get() @ApiOperation({ summary: 'Stock counts, or only those that concern you' })
  list(@CurrentUser() user: AuthUser, @Query() q: ListCountsQuery) { return this.counts.list(user, q); }
  @Get('summary') summary(@CurrentUser() user: AuthUser, @Query() q: CountSummaryQuery) { return this.counts.summary(user, q.branchId); }
  @RequirePermission('counts.start') @Get('people') @ApiOperation({ summary: 'Who may count at a warehouse' })
  people(@CurrentUser() user: AuthUser, @Query() q: CountPeopleQuery) { return this.counts.people(user, q.locationId, q.q, q.limit); }
  @RequirePermission('counts.export') @Get('file')
  async listFile(@CurrentUser() user: AuthUser, @Query() q: Record<string, string>) { return download(await this.files.list(user, as(q.format), q)); }
  @RequirePermission('counts.start') @Post() @ApiOperation({ summary: 'Start a count: the sheet is filled with what Atlas has there' })
  start(@CurrentUser() user: AuthUser, @Body() dto: StartCountDto) { return this.counts.start(user, dto); }

  @Get(':id') get(@CurrentUser() user: AuthUser, @Id() id: string) { return this.counts.get(user, id); }
  @Put(':id/lines') @ApiOperation({ summary: 'Save counted lines. Stock does not change.' })
  save(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: SaveLinesDto) { return this.counts.save(user, id, dto.lines); }
  @Post(':id/lines') @ApiOperation({ summary: 'Something found that was not on the sheet' })
  add(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: AddLineDto) { return this.counts.addLine(user, id, dto); }
  @Delete(':id/lines/:lineId') remove(@CurrentUser() user: AuthUser, @Id() id: string, @Id('lineId') lineId: string) { return this.counts.removeLine(user, id, lineId); }
  @Get(':id/file') async sheet(@CurrentUser() user: AuthUser, @Id() id: string, @Query('format') format?: string) { return download(await this.files.sheet(user, id, as(format))); }
  @Post(':id/file') @HttpCode(HttpStatus.OK) @ApiConsumes('multipart/form-data') @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } })) @ApiOperation({ summary: 'Bring back a sheet filled in with Excel' })
  bring(@CurrentUser() user: AuthUser, @Id() id: string, @UploadedFile() file?: Express.Multer.File) { return this.files.bring(user, id, file); }

  @Post(':id/submit') @HttpCode(HttpStatus.OK) submit(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: SubmitCountDto) { return this.counts.submit(user, id, dto); }
  @Post(':id/take-back') @HttpCode(HttpStatus.OK) takeBack(@CurrentUser() user: AuthUser, @Id() id: string) { return this.counts.takeBack(user, id); }
  @Post(':id/recount') @HttpCode(HttpStatus.OK) recount(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: RecountDto) { return this.counts.recount(user, id, dto); }
  @Post(':id/approve') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Put the stock right. Never by somebody who counted it.' })
  approve(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: ApproveCountDto) { return this.counts.approve(user, id, dto.note); }
  @RequirePermission('counts.start') @Post(':id/cancel') @HttpCode(HttpStatus.OK) cancel(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: CancelCountDto) { return this.counts.cancel(user, id, dto.reason); }
}
