/** A business's logo, kept in Atlas as a small PNG. */
import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuthUser } from '../../common/decorators/current-user.decorator';
import { imageType } from '../../common/image-type';
import { BusinessLogo } from './entities/business-logo.entity';
import { SettingsErrors } from './settings.errors';
import { SettingsService } from './settings.service';

@Injectable()
export class LogoService {
  constructor(
    @InjectRepository(BusinessLogo) private readonly logos: Repository<BusinessLogo>,
    private readonly settings: SettingsService,
  ) {}

  /** `dataUrl` is data:image/png;base64,... (checked by the DTO); the bytes must really be a PNG. */
  async save(user: AuthUser, dataUrl: string) {
    const image = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
    if (imageType(image) !== 'image/png') throw SettingsErrors.logoNotPicture();
    await this.logos.save({ tenantId: user.tenantId, image });
    // An address on Atlas itself; emails put the web address in front (templates/mail.ts).
    const logoUrl = `/api/logos/${user.tenantId}/${Date.now()}`;
    await this.settings.updateOrganisation(user, { logoUrl });
    return { logoUrl };
  }

  async image(tenantId: string): Promise<Buffer> {
    const logo = await this.logos.findOneBy({ tenantId });
    if (!logo) throw new NotFoundException({ code: 'LOGO_NOT_FOUND', message: 'This business has no logo.' });
    return logo.image;
  }
}
