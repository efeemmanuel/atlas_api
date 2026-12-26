/**
 * Chain of custody routes (signed in, under /api/v1). 
 *
 *   GET  /chain/verify                           shipments.view       tamper check
 */
import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { ChainService } from './chain.service';

@ApiTags('Chain of custody')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED, MODULE_DISABLED' })
@Controller()
export class CustodyController {
  constructor(
    private readonly chain: ChainService,
  ) {}

  @Get('chain/verify')
  @RequirePermission('shipments.view')
  @ApiOperation({ summary: 'Tamper check: rebuilds every fingerprint from the records as they are now' })
  verify(@CurrentUser() user: AuthUser) {
    return this.chain.verify(user.tenantId);
  }
}
