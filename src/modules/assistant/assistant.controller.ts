/**
 * Ask Atlas (signed in, ai.ask unless it says otherwise).
 *   GET /assistant                ready-made questions, how things stand, and the AI
 *   POST /assistant/agree         yes to what goes to the AI (integrations.manage)
 *   POST /assistant/ask           a question: words (with an AI) and the tables behind them
 *   GET /assistant/questions      my own earlier ones        DELETE forgets them
 *   POST /assistant/questions/:id/helpful
 *
 * Help with typing, for whoever makes deliveries too (nothing is saved):
 *   GET  /assistant/tools         no permission       what reads deliveries and turns speech into words; words to agree to
 *   POST /assistant/tools/agree   integrations.manage
 *   POST /assistant/read          shipments.manage    a message into deliveries, to check
 *   POST /assistant/listen        shipments.manage   a recording into words
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { NeedsSwitch } from '../access/needs-switch.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import type { UploadInput } from '../integrations/senders.service';
import { AgreeDto, AgreeToolDto, AskDto, HelpfulDto, ReadDto } from './assistant.dto';
import { AssistantService } from './assistant.service';
import { ReadingService } from './reading.service';

const AUDIO_MAX_BYTES = 8 * 1024 * 1024;

@ApiTags('Ask Atlas')
@ApiBearerAuth()
@NeedsSwitch('askAtlas')
@Controller('assistant')
export class AssistantController {
  constructor(private readonly assistant: AssistantService, private readonly reading: ReadingService) {}

  @Get() @RequirePermission('ai.ask') start(@CurrentUser() user: AuthUser) { return this.assistant.start(user); }

  @Post('agree') @RequirePermission('ai.ask', 'integrations.manage') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'The business agrees to what goes to the AI that Atlas provides' })
  agree(@CurrentUser() user: AuthUser, @Body() dto: AgreeDto) { return this.assistant.agree(user, dto.version); }

  @Post('ask') @RequirePermission('ai.ask') @HttpCode(HttpStatus.OK) @Throttle({ default: { limit: 20, ttl: 60_000 } }) @ApiOperation({ summary: 'Ask a question. Changes nothing' })
  ask(@CurrentUser() user: AuthUser, @Body() dto: AskDto) { return this.assistant.ask(user, dto); }

  @Get('tools') tools(@CurrentUser() user: AuthUser) { return this.reading.tools(user); }

  @Post('tools/agree') @RequirePermission('integrations.manage') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'The business agrees to what goes to the AI that reads deliveries, or to the speech service' })
  agreeTool(@CurrentUser() user: AuthUser, @Body() dto: AgreeToolDto) { return this.reading.agree(user, dto.task, dto.version); }

  @Post('read') @RequirePermission('shipments.manage') @HttpCode(HttpStatus.OK) @Throttle({ default: { limit: 20, ttl: 60_000 } }) @ApiOperation({ summary: 'Read a message into deliveries for somebody to check. Saves nothing' })
  read(@CurrentUser() user: AuthUser, @Body() dto: ReadDto) { return this.reading.read(user, dto.text); }

  @Post('listen') @HttpCode(HttpStatus.OK) @Throttle({ default: { limit: 20, ttl: 60_000 } }) @UseInterceptors(FileInterceptor('file', { limits: { fileSize: AUDIO_MAX_BYTES } }))
  @ApiConsumes('multipart/form-data') @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } }) @ApiOperation({ summary: 'A recording into words (8 MB at most). It is not kept' })
  listen(@CurrentUser() user: AuthUser, @UploadedFile() file?: UploadInput) { return this.reading.listen(user, file); }

  @Get('questions') @RequirePermission('ai.ask') @ApiOperation({ summary: 'My own earlier questions, newest first' })
  mine(@CurrentUser() user: AuthUser, @Query('chatId', new ParseUUIDPipe({ optional: true })) chatId?: string) { return this.assistant.mine(user, chatId); }

  @Delete('questions') @RequirePermission('ai.ask') forget(@CurrentUser() user: AuthUser) { return this.assistant.forget(user); }

  @Post('questions/:id/helpful') @RequirePermission('ai.ask') @HttpCode(HttpStatus.OK)
  helpful(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HelpfulDto) { return this.assistant.helpful(user, id, dto.helpful); }
}
