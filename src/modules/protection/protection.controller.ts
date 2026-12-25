/** Theft protection (signed in, under /api/v1): what the rules about prices and delivery codes still need. */
import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { ProtectionService } from './protection.service';

@ApiTags('Theft protection')
@ApiBearerAuth()
@Controller()
export class ProtectionController {
  constructor(private readonly protection: ProtectionService) {}

  @Get('protection/readiness')
  @RequirePermission('settings.manage')
  @ApiOperation({ summary: 'Products without a price, customers without a phone, and who may approve discounts in each branch' })
  readiness(@CurrentUser() user: AuthUser) {
    return this.protection.readiness(user.tenantId);
  }
}
