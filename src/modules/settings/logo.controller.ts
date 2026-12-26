/**
 * The logo of a business, kept in Atlas:
 *   PUT /settings/logo        appearance.manage   save it (a small PNG); PATCH /settings/appearance with logoUrl null takes it away
 *   GET /logos/:tenantId/:at  public              the picture, for the sign-in page, clients' pages and emails. `at` changes with each new logo.
 */
import { Body, Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe, Put, StreamableFile } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsString, Matches, MaxLength } from 'class-validator';
import { Repository } from 'typeorm';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { imageType } from '../../common/image-type';
import { BusinessLogo } from './entities/business-logo.entity';
import { SettingsErrors } from './settings.errors';
import { SettingsService } from './settings.service';

export class SaveLogoDto {
  @ApiProperty({ description: 'PNG data URL (data:image/png;base64,...), at most ~300 KB' })
  @IsString() @MaxLength(420_000, { message: 'This logo is too large. Choose a smaller picture.' })
  @Matches(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/, { message: 'The logo must be a PNG picture.' })
  image: string;
}

@ApiTags('Settings')
@Controller()
export class LogoController {
  constructor(
    @InjectRepository(BusinessLogo) private readonly logos: Repository<BusinessLogo>,
    private readonly settings: SettingsService,
  ) {}

  @Put('settings/logo')
  @ApiBearerAuth()
  @RequirePermission('appearance.manage')
  @ApiOperation({ summary: "Save the business's logo" })
  async save(@CurrentUser() user: AuthUser, @Body() dto: SaveLogoDto) {
    const image = Buffer.from(dto.image.slice(dto.image.indexOf(',') + 1), 'base64');
    if (imageType(image) !== 'image/png') throw SettingsErrors.logoNotPicture();
    await this.logos.save({ tenantId: user.tenantId, image });
    // An address on Atlas itself; emails put the web address in front (templates/mail.ts).
    const logoUrl = `/api/logos/${user.tenantId}/${Date.now()}`;
    await this.settings.updateOrganisation(user, { logoUrl });
    return { logoUrl };
  }

  @Public()
  @Get('logos/:tenantId/:at')
  @Header('Cache-Control', 'public, max-age=31536000, immutable')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({ summary: "Public: a business's logo" })
  async show(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    const logo = await this.logos.findOneBy({ tenantId });
    if (!logo) throw new NotFoundException({ code: 'LOGO_NOT_FOUND', message: 'This business has no logo.' });
    return new StreamableFile(logo.image, { type: 'image/png' });
  }
}
