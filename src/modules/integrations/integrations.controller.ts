/**
 * Integration routes (signed in, under /api/v1).
 *
 *   GET    /integrations/providers         integrations.manage   what can be connected
 *   GET    /integrations                   integrations.manage   what's connected (keys shown as "…a4f2")
 *   PUT    /integrations/:kind             integrations.manage   connect or update
 *   DELETE /integrations/:kind             integrations.manage   back to the platform default
 *   POST   /integrations/:kind/test        integrations.manage   a real test send / upload / question
 *   POST   /files                          files.upload          multipart "file", up to 10 MB
 *   GET    /files/:id                      files.upload
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseEnumPipe, ParseUUIDPipe, Post, Put, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { SettingsService } from '../settings/settings.service';
import { SaveIntegrationDto, TestIntegrationDto } from './dto/integration.dto';
import { IntegrationKind } from './integration.entity';
import { IntegrationErrors } from './integrations.errors';
import { IntegrationsService } from './integrations.service';
import { AiService, FilesService, MessagingService, UPLOAD_MAX_BYTES, UploadInput } from './senders.service';

const kindPipe = new ParseEnumPipe(IntegrationKind);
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
  ) {}

  @Get('integrations/providers')
  @RequirePermission('integrations.manage')
  providers() {
    return this.integrations.providers();
  }

  @Get('integrations')
  @RequirePermission('integrations.manage')
  list(@CurrentUser() user: AuthUser) {
    return this.integrations.list(user.tenantId);
  }

  @Put('integrations/:kind')
  @RequirePermission('integrations.manage')
  @ApiOperation({ summary: 'Connect or update a provider. Keys are encrypted and never shown again' })
  save(@CurrentUser() user: AuthUser, @Param('kind', kindPipe) kind: IntegrationKind, @Body() dto: SaveIntegrationDto) {
    return this.integrations.save(user, kind, dto);
  }

  @Delete('integrations/:kind')
  @RequirePermission('integrations.manage')
  @ApiOperation({ summary: 'Disconnect; the platform default is used again (if there is one)' })
  remove(@CurrentUser() user: AuthUser, @Param('kind', kindPipe) kind: IntegrationKind) {
    return this.integrations.remove(user, kind);
  }

  @Post('integrations/:kind/test')
  @RequirePermission('integrations.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Email: sends to you. SMS: sends to "to". Storage: uploads a tiny image. AI: asks for "OK"' })
  async test(@CurrentUser() user: AuthUser, @Param('kind', kindPipe) kind: IntegrationKind, @Body() dto: TestIntegrationDto) {
    try {
      const result = await this.runTest(user, kind, dto);
      await this.integrations.markTested(user.tenantId, kind, true);
      return { ok: true, ...result };
    } catch (e) {
      await this.integrations.markTested(user.tenantId, kind, false);
      throw e;
    }
  }

  private async runTest(user: AuthUser, kind: IntegrationKind, dto: TestIntegrationDto) {
    switch (kind) {
      case IntegrationKind.EMAIL: {
        const to = dto.to || user.email;
        const r = await this.messaging.email(user.tenantId, to, 'Atlas test email', '<p>Your email provider is working.</p>', { throwOnFail: true });
        if (!r.provider) throw IntegrationErrors.notConfigured('email');
        return { ...r, to };
      }
      case IntegrationKind.SMS: {
        if (!dto.to) throw IntegrationErrors.testTargetRequired();
        const org = await this.settings.getOrganisation(user.tenantId);
        const to = this.settings.normalisePhone(dto.to, org.country)!;
        const r = await this.messaging.sms(user.tenantId, to, 'Atlas test SMS: your SMS provider is working.', { throwOnFail: true });
        if (!r.provider) throw IntegrationErrors.notConfigured('SMS');
        return { ...r, to };
      }
      case IntegrationKind.STORAGE: {
        const f = await this.files.upload(user, { buffer: TEST_PNG, originalname: 'atlas-test.png', mimetype: 'image/png', size: TEST_PNG.length });
        return { url: f.url, fileId: f.id };
      }
      case IntegrationKind.AI: {
        const r = await this.ai.ask(user.tenantId, 'Reply with the single word OK.', { maxTokens: 20 });
        return { reply: r.text.trim(), provider: r.provider, model: r.model };
      }
    }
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
