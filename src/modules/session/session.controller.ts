/**
 * GET /auth/session: everything a page needs once it opens, in one answer instead of four: who is signed in and their business,
 * their permissions with branches, the business's look and switches, and the branches they work in.
 */
import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { AuthService } from '../auth/auth.service';
import { SettingsService } from '../settings/settings.service';

@ApiTags('Auth')
@ApiBearerAuth()
@Controller('auth')
export class SessionController {
  constructor(private readonly auth: AuthService, private readonly access: AccessService, private readonly settings: SettingsService) {}

  @Get('session')
  @ApiOperation({ summary: 'Me, my permissions, the business look and my branches, in one answer' })
  async session(@CurrentUser() user: AuthUser) {
    const [me, permissions, branding, branches] = await Promise.all([this.auth.me(user), this.access.myPermissions(user), this.settings.branding(user.tenantId), this.access.myBranches(user)]);
    return { ...me, permissions, branding, branches };
  }
}
