/**
 * Consent (under /api/v1). A driver on a delivery link agrees through /delivery-links/:token/agree instead.
 *   GET  /consent/:kind            no permission    the words in use, and whether you still have to agree
 *   POST /consent/:kind            no permission    you agree to the version you were shown
 *   GET  /platform/consent         consent.view     every kind and version
 *   POST /platform/consent/:kind   consent.manage   put a new version in use
 *   GET  /platform/consent/agreed, /agreed/export   consent.view, consent.export
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseEnumPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { download } from '../../common/bulk/bulk-routes';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Platform, PlatformCan } from '../../common/decorators/platform.decorator';
import { AgreeDto, ExportAgreedQuery, ListAgreedQuery, PublishDto } from './consent.dto';
import { CONSENT_KINDS, ConsentKind } from './consent.entity';
import { ConsentService } from './consent.service';

const Kind = () => Param('kind', new ParseEnumPipe(CONSENT_KINDS as unknown as Record<string, string>));

@ApiTags('Consent') @ApiBearerAuth()
@Controller('consent/:kind')
export class ConsentController {
  constructor(private readonly consent: ConsentService) {}

  @Get() @ApiOperation({ summary: 'The words in use, and whether you still have to agree' })
  mine(@CurrentUser() user: AuthUser, @Kind() kind: ConsentKind) { return this.consent.mine(user, kind); }
  @Post() @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'You agree to the version you were shown' })
  agree(@CurrentUser() user: AuthUser, @Kind() kind: ConsentKind, @Body() dto: AgreeDto) { return this.consent.agree(user, kind, dto.version); }
}

@ApiTags('Platform: consent') @ApiBearerAuth()
@Platform() @Controller('platform/consent')
export class PlatformConsentController {
  constructor(private readonly consent: ConsentService) {}

  @PlatformCan('consent.view') @Get() @ApiOperation({ summary: 'What people are asked to agree to, every version' })
  texts() { return this.consent.texts(); }
  @PlatformCan('consent.view') @Get('agreed') @ApiOperation({ summary: 'Who agreed to what, and when' })
  agreed(@Query() q: ListAgreedQuery) { return this.consent.agreed(q); }
  @PlatformCan('consent.export') @Get('agreed/export') @ApiOperation({ summary: 'The same list as an Excel or CSV file. Recorded.' })
  async export(@CurrentUser() user: AuthUser, @Query() q: ExportAgreedQuery) { return download(await this.consent.export(user, q)); }
  @PlatformCan('consent.manage') @Post(':kind') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Put a new version in use; everybody is asked again' })
  publish(@CurrentUser() user: AuthUser, @Kind() kind: ConsentKind, @Body() dto: PublishDto) { return this.consent.publish(user, kind, dto); }
}
