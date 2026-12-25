/**
 * Chain of custody routes (signed in, under /api/v1). Needs the "Inventory" module on.
 *
 *   GET  /chain/batch/:id | /chain/order/:id     chain.view
 *   GET  /chain/verify                           chain.view       tamper check
 */
import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { RequireModule } from '../settings/require-module.decorator';
import { ChainViewService } from './chain-view.service';
import { ChainService } from './chain.service';

@ApiTags('Chain of custody')
@ApiBearerAuth()
@ApiForbiddenResponse({ description: 'PERMISSION_DENIED, MODULE_DISABLED' })
@RequireModule('inventory')
@Controller()
export class CustodyController {
  constructor(
    private readonly chainView: ChainViewService,
    private readonly chain: ChainService,
    private readonly access: AccessService,
  ) {}

  @Get('chain/verify')
  @RequirePermission('chain.view')
  @ApiOperation({ summary: 'Tamper check: rebuilds every fingerprint from the records as they are now' })
  verify(@CurrentUser() user: AuthUser) {
    return this.chain.verify(user.tenantId);
  }

  @Get('chain/batch/:id')
  @RequirePermission('chain.view')
  @ApiOperation({ summary: 'A batch from production or purchase to delivery, with gaps' })
  async batch(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.chainView.batch(user.tenantId, id, await this.access.requireScope(user, 'chain.view'));
  }

  @Get('chain/order/:id')
  @RequirePermission('chain.view')
  @ApiOperation({ summary: 'An order from loading to delivery, with gaps' })
  async order(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.chainView.order(user.tenantId, id, await this.access.requireScope(user, 'chain.view'));
  }
}
