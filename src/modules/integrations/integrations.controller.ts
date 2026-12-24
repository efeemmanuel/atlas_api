/**
 * Integration routes (signed in, under /api/v1). :provider is e.g. zeptomail, termii, cloudinary, anthropic.
 *
 *   GET    /integrations                    integrations.view   every service and its connection (keys as "…a4f2")
 *   GET    /integrations/:provider          integrations.view   one, with health history and changes
 *   PUT    /integrations/:provider          *                   connect or change
 *   POST   /integrations/:provider/test     *                   a real test send / upload / question
 *   POST   /integrations/:provider/check    *                   is the key still good? nothing is sent
 *   POST   /integrations/:provider/use      *                   use it from now on
 *   POST   /integrations/:provider/off      *                   stop using it, keep its details
 *   DELETE /integrations/:provider          *                   remove it and its key
 *   GET    /ai/status                       any user            is AI connected?
 *   POST   /files                           files.upload        multipart "file", up to 10 MB
 *   GET    /files/:id                       files.upload
 *
 *   * integrations.ai for AI services, integrations.manage for the others
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, UploadedFile, UseInterceptors } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { SettingsService } from '../settings/settings.service';
import { SaveIntegrationDto, TestIntegrationDto } from './dto/integration.dto';
import { IntegrationKind } from './integration.entity';
import { IntegrationErrors } from './integrations.errors';
import { IntegrationsService, ResolvedIntegration } from './integrations.service';
import { AiService, FilesService, MessagingService, UPLOAD_MAX_BYTES, UploadInput } from './senders.service';

/** A 1x1 PNG for the storage test. */
const TEST_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

@ApiTags('Integrations')
@ApiBearerAuth()
@Controller()
export class IntegrationsController {
  constructor(
    private readonly integrations: IntegrationsService,
    private readonly messaging: MessagingService,
    private readonly files: FilesService,
    private readonly ai: AiService,
    private readonly settings: SettingsService,
    private readonly access: AccessService,
    private readonly config: ConfigService,
  ) {}

  /** Connecting AI has its own permission; the other services share one. */
  private async mayChange(user: AuthUser, provider: string) {
    const { kind } = this.integrations.definition(provider);
    await this.access.requireScope(user, kind === IntegrationKind.AI ? 'integrations.ai' : 'integrations.manage');
    return kind;
  }

  @Get('integrations')
  @RequirePermission('integrations.view')
  list(@CurrentUser() user: AuthUser) {
    return this.integrations.list(user.tenantId);
  }

  @Get('integrations/:provider')
  @RequirePermission('integrations.view')
  get(@CurrentUser() user: AuthUser, @Param('provider') provider: string) {
    return this.integrations.get(user.tenantId, provider);
  }

  @Put('integrations/:provider')
  @ApiOperation({ summary: 'Connect, or change the details. Keys are encrypted and never shown again' })
  async save(@CurrentUser() user: AuthUser, @Param('provider') provider: string, @Body() dto: SaveIntegrationDto) {
    await this.mayChange(user, provider);
    return this.integrations.save(user, provider, dto);
  }

  @Delete('integrations/:provider')
  @ApiOperation({ summary: "Remove the connection and its key; Atlas's own account is used again (if there is one)" })
  async remove(@CurrentUser() user: AuthUser, @Param('provider') provider: string) {
    await this.mayChange(user, provider);
    return this.integrations.remove(user, provider);
  }

  @Post('integrations/:provider/use')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Use it from now on, in place of any other of its kind. It must have passed a test' })
  async use(@CurrentUser() user: AuthUser, @Param('provider') provider: string) {
    await this.mayChange(user, provider);
    return this.integrations.use(user, provider);
  }

  @Post('integrations/:provider/off')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Stop using it but keep its details' })
  async off(@CurrentUser() user: AuthUser, @Param('provider') provider: string) {
    await this.mayChange(user, provider);
    return this.integrations.off(user, provider);
  }

  @Post('integrations/:provider/check')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Is the key still good? Nothing is sent' })
  async check(@CurrentUser() user: AuthUser, @Param('provider') provider: string) {
    await this.mayChange(user, provider);
    return this.integrations.check(user.tenantId, provider);
  }

  @Post('integrations/:provider/test')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Email: sends to you. SMS: sends to "to". Storage: uploads a tiny image. AI: asks for "OK"' })
  async test(@CurrentUser() user: AuthUser, @Param('provider') provider: string, @Body() dto: TestIntegrationDto) {
    const kind = await this.mayChange(user, provider);
    if ((kind === IntegrationKind.SMS || kind === IntegrationKind.WHATSAPP) && !dto.to) throw IntegrationErrors.testTargetRequired();
    const using = await this.integrations.resolveOne(user.tenantId, provider);
    try {
      const { detail, ...result } = await this.runTest(user, kind, dto, using);
      await this.integrations.noteTest(user.tenantId, provider, true, detail);
      return { ok: true, detail, ...result };
    } catch (e) {
      await this.integrations.noteTest(user.tenantId, provider, false, (e as Error).message);
      throw e;
    }
  }

  private async runTest(user: AuthUser, kind: IntegrationKind, dto: TestIntegrationDto, using: ResolvedIntegration): Promise<{ detail: string; to?: string }> {
    switch (kind) {
      case IntegrationKind.EMAIL: {
        const to = dto.to || user.email;
        await this.messaging.email(user.tenantId, to, 'Atlas test email', '<p>Your email provider is working.</p>', { throwOnFail: true, using });
        return { detail: 'Test email sent.', to };
      }
      case IntegrationKind.SMS: {
        const org = await this.settings.getOrganisation(user.tenantId);
        const to = this.settings.normalisePhone(dto.to!, org.country)!;
        await this.messaging.sms(user.tenantId, to, 'Atlas test SMS: your SMS provider is working.', { throwOnFail: true, using });
        return { detail: 'Test SMS sent.', to };
      }
      case IntegrationKind.WHATSAPP: {
        const org = await this.settings.getOrganisation(user.tenantId);
        const to = this.settings.normalisePhone(dto.to!, org.country)!;
        await this.messaging.whatsapp(user.tenantId, to, ['Ada', 'SHP-00001', org.tradingName, 'This is a test', this.config.get<string>('WEB_APP_URL') ?? 'http://localhost:3001'], { throwOnFail: true, using });
        return { detail: 'Test WhatsApp message sent.', to };
      }
      case IntegrationKind.STORAGE: {
        await this.files.upload(user, { buffer: TEST_PNG, originalname: 'atlas-test.png', mimetype: 'image/png', size: TEST_PNG.length }, using);
        return { detail: 'Test picture uploaded.' };
      }
      case IntegrationKind.AI: {
        const r = await this.ai.ask(user.tenantId, 'Reply with the single word OK.', { maxTokens: 20, using });
        return { detail: `${r.model} answered.` };
      }
    }
  }

  /** Anyone signed in: the app shows whether AI is connected in the top bar. */
  @Get('ai/status')
  aiStatus(@CurrentUser() user: AuthUser) {
    return this.integrations.aiStatus(user.tenantId);
  }

  @Post('files')
  @RequirePermission('files.upload')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: UPLOAD_MAX_BYTES } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiOperation({ summary: 'Upload a photo, PDF, CSV or Excel file (10 MB max)' })
  upload(@CurrentUser() user: AuthUser, @UploadedFile() file: UploadInput) {
    return this.files.upload(user, file);
  }

  @Get('files/:id')
  @RequirePermission('files.upload')
  getFile(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.files.get(user.tenantId, id);
  }
}
