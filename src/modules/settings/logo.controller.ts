/**
 * The logo of a business, kept in Atlas:
 *   PUT /settings/logo        settings.manage   save it (a small PNG); PATCH /settings/appearance with logoUrl null takes it away
 *   GET /logos/:tenantId/:at  public              the picture, for the sign-in page, clients' pages and emails. `at` changes with each new logo.
 */
import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Put, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsString, Matches, MaxLength } from 'class-validator';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { LogoService } from './logo.service';

export class SaveLogoDto {
  @ApiProperty({ description: 'PNG data URL (data:image/png;base64,...), at most ~300 KB' })
  @IsString() @MaxLength(420_000, { message: 'This logo is too large. Choose a smaller picture.' })
  @Matches(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/, { message: 'The logo must be a PNG picture.' })
  image: string;
}

@ApiTags('Settings')
@Controller()
export class LogoController {
  constructor(private readonly logos: LogoService) {}

  @Put('settings/logo')
  @ApiBearerAuth()
  @RequirePermission('settings.manage')
  @ApiOperation({ summary: "Save the business's logo" })
  save(@CurrentUser() user: AuthUser, @Body() dto: SaveLogoDto) {
    return this.logos.save(user, dto.image);
  }

  @Public()
  @Get('logos/:tenantId/:at')
  @Header('Cache-Control', 'public, max-age=31536000, immutable')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({ summary: "Public: a business's logo" })
  async show(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return new StreamableFile(await this.logos.image(tenantId), { type: 'image/png' });
  }
}
