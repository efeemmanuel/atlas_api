/**
 * The words of messages, the same routes for a business (/templates) and for the Atlas team (/platform/templates).
 *   GET  /                      templates.view     every message, and whose words are in use
 *   GET  /kinds/:key            templates.view     one of them, its fields, its templates
 *   POST /kinds/:key/standard   templates.manage   back to the standard words
 *   POST /preview, /test        templates.manage   what it looks like; to yourself
 *   POST /, PUT /:id, POST /:id/use, DELETE /:id   templates.manage
 *   GET  /audience              templates.send     who your own messages can go to
 *   GET  /sends, /sends/:id     templates.view     what was sent by hand, and to whom
 *   POST /:id/send, /sends/:id/cancel              templates.send
 */
import { applyDecorators, Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Platform, PlatformCan } from '../../common/decorators/platform.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { ATLAS } from '../notices/notice.entity';
import { SendsService } from './sends.service';
import { AudienceQuery, ListSendsQuery, SaveTemplateDto, SendDto, WordsDto } from './templates.dto';
import { TemplatesService, Whose } from './templates.service';

/** For the Atlas team by their own permission; in a business, templates are part of its settings. */
const Can = (key: string) => applyDecorators(RequirePermission(key.endsWith('.view') ? 'settings.view' : 'settings.manage'), PlatformCan(key));
const Id = () => Param('id', ParseUUIDPipe);

export abstract class TemplateRoutes {
  protected abstract readonly atlas: boolean;
  constructor(protected readonly templates: TemplatesService, protected readonly sends: SendsService) {}
  private who = (user: AuthUser): Whose => ({ user, atlas: this.atlas, ws: this.atlas ? ATLAS : user.tenantId });

  @Can('templates.view') @Get() @ApiOperation({ summary: 'Every message Atlas sends, and whose words are in use' })
  list(@CurrentUser() user: AuthUser) { return this.templates.list(this.who(user)); }
  @Can('templates.view') @Get('kinds/:key')
  kind(@CurrentUser() user: AuthUser, @Param('key') key: string) { return this.templates.kind(this.who(user), key); }
  @Can('templates.manage') @Post('kinds/:key/standard') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Use the standard words again' })
  standard(@CurrentUser() user: AuthUser, @Param('key') key: string) { return this.templates.standard(this.who(user), key); }

  @Can('templates.manage') @Post('preview') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'What it looks like, and what is wrong with it. Saves nothing.' })
  preview(@CurrentUser() user: AuthUser, @Body() dto: WordsDto) { return this.templates.preview(this.who(user), dto); }
  @Can('templates.manage') @Throttle({ default: { ttl: 60_000, limit: 6 } }) @Post('test') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Send it to yourself, with sample values' })
  test(@CurrentUser() user: AuthUser, @Body() dto: WordsDto) { return this.templates.test(this.who(user), dto); }

  @Can('templates.send') @Get('audience') @ApiOperation({ summary: 'Who your own messages can go to' })
  audience(@CurrentUser() user: AuthUser, @Query() q: AudienceQuery) { return this.sends.audience(this.who(user), q); }
  @Can('templates.view') @Get('sends')
  sent(@CurrentUser() user: AuthUser, @Query() q: ListSendsQuery) { return this.sends.list(this.who(user), q); }
  @Can('templates.view') @Get('sends/:id')
  oneSent(@CurrentUser() user: AuthUser, @Id() id: string) { return this.sends.get(this.who(user), id); }
  @Can('templates.send') @Post('sends/:id/cancel') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Call it off before it goes' })
  cancel(@CurrentUser() user: AuthUser, @Id() id: string) { return this.sends.cancel(this.who(user), id); }

  @Can('templates.manage') @Post()
  add(@CurrentUser() user: AuthUser, @Body() dto: SaveTemplateDto) { return this.templates.save(this.who(user), null, dto); }
  @Can('templates.view') @Get(':id')
  get(@CurrentUser() user: AuthUser, @Id() id: string) { return this.templates.get(this.who(user), id); }
  @Can('templates.manage') @Put(':id')
  save(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: SaveTemplateDto) { return this.templates.save(this.who(user), id, dto); }
  @Can('templates.manage') @Post(':id/use') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'From now on this message goes out in these words' })
  use(@CurrentUser() user: AuthUser, @Id() id: string) { return this.templates.use(this.who(user), id); }
  @Can('templates.manage') @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Id() id: string) { return this.templates.remove(this.who(user), id); }
  @Can('templates.send') @Throttle({ default: { ttl: 60_000, limit: 6 } }) @Post(':id/send') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Send your own message, now or on a day' })
  send(@CurrentUser() user: AuthUser, @Id() id: string, @Body() dto: SendDto) { return this.sends.send(this.who(user), id, dto); }
}

@ApiTags('Message templates') @ApiBearerAuth()
@Controller('templates')
export class TemplatesController extends TemplateRoutes {
  protected readonly atlas = false;
  constructor(templates: TemplatesService, sends: SendsService) { super(templates, sends); }
}

@ApiTags('Platform: message templates') @ApiBearerAuth()
@Platform() @Controller('platform/templates')
export class PlatformTemplatesController extends TemplateRoutes {
  protected readonly atlas = true;
  constructor(templates: TemplatesService, sends: SendsService) { super(templates, sends); }
}
