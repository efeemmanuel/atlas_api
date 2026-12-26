/**
 * Ask Atlas (signed in, ai.ask).
 *   GET /assistant                ready-made questions, how things stand, and the AI
 *   POST /assistant/agree         yes to what goes to the AI (integrations.manage)
 *   POST /assistant/ask           a question: words (with an AI) and the tables behind them
 *   GET /assistant/questions      my own earlier ones        DELETE forgets them
 *   POST /assistant/questions/:id/helpful
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { AgreeDto, AskDto, HelpfulDto } from './assistant.dto';
import { AssistantService } from './assistant.service';

@ApiTags('Ask Atlas')
@ApiBearerAuth()
@Controller('assistant')
export class AssistantController {
  constructor(private readonly assistant: AssistantService) {}

  @Get() @RequirePermission('ai.ask') start(@CurrentUser() user: AuthUser) { return this.assistant.start(user); }

  @Post('agree') @RequirePermission('ai.ask', 'integrations.manage') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'The business agrees to what goes to the AI that Atlas provides' })
  agree(@CurrentUser() user: AuthUser, @Body() dto: AgreeDto) { return this.assistant.agree(user, dto.version); }

  @Post('ask') @RequirePermission('ai.ask') @HttpCode(HttpStatus.OK) @Throttle({ default: { limit: 20, ttl: 60_000 } }) @ApiOperation({ summary: 'Ask a question. Changes nothing' })
  ask(@CurrentUser() user: AuthUser, @Body() dto: AskDto) { return this.assistant.ask(user, dto); }

  @Get('questions') @RequirePermission('ai.ask') @ApiOperation({ summary: 'My own earlier questions, newest first' })
  mine(@CurrentUser() user: AuthUser, @Query('chatId', new ParseUUIDPipe({ optional: true })) chatId?: string) { return this.assistant.mine(user, chatId); }

  @Delete('questions') @RequirePermission('ai.ask') forget(@CurrentUser() user: AuthUser) { return this.assistant.forget(user); }

  @Post('questions/:id/helpful') @RequirePermission('ai.ask') @HttpCode(HttpStatus.OK)
  helpful(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HelpfulDto) { return this.assistant.helpful(user, id, dto.helpful); }
}
