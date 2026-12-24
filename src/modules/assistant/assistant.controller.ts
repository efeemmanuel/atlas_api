/**
 * Ask Atlas (signed in, module "assistant", ai.ask).
 *   GET /assistant                ready-made questions, and whether an AI is connected
 *   POST /assistant/ask           a question: words (when an AI is connected) and the tables behind them
 *   GET /assistant/questions      my own earlier ones        DELETE forgets them
 *   POST /assistant/questions/:id/helpful
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { AskDto, HelpfulDto } from './assistant.dto';
import { AssistantService } from './assistant.service';

@ApiTags('Ask Atlas')
@ApiBearerAuth()
@RequireModule('assistant')
@RequirePermission('ai.ask')
@Controller('assistant')
export class AssistantController {
  constructor(private readonly assistant: AssistantService) {}

  @Get() start(@CurrentUser() user: AuthUser) { return this.assistant.start(user); }

  @Post('ask') @HttpCode(HttpStatus.OK) @Throttle({ default: { limit: 30, ttl: 60_000 } }) @ApiOperation({ summary: 'Ask a question. Changes nothing' })
  ask(@CurrentUser() user: AuthUser, @Body() dto: AskDto) { return this.assistant.ask(user, dto); }

  @Get('questions') @ApiOperation({ summary: 'My own earlier questions, newest first' })
  mine(@CurrentUser() user: AuthUser, @Query('chatId', new ParseUUIDPipe({ optional: true })) chatId?: string) { return this.assistant.mine(user, chatId); }

  @Delete('questions') forget(@CurrentUser() user: AuthUser) { return this.assistant.forget(user); }

  @Post('questions/:id/helpful') @HttpCode(HttpStatus.OK)
  helpful(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: HelpfulDto) { return this.assistant.helpful(user, id, dto.helpful); }
}
