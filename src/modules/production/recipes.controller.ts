/**
 * Recipes (signed in, under /api/v1). Every route needs the "Production" module on. Recipes are of the whole business, not of a branch.
 *
 *   GET  /recipes?search=&status=&productId=   recipes.view     in use and waiting, unless a status is asked for
 *   GET  /recipes/needs/:productId             whoever records production: what a quantity needs, and what is there
 *   GET  /recipes/:id                          recipes.view
 *   POST /recipes                              recipes.manage   a new version, which waits for somebody else
 *   POST /recipes/:id/decide                   recipes.approve  { approve, note }
 *   POST /recipes/:id/take-back                recipes.manage   whoever sent it
 *   POST /recipes/:id/retire                   recipes.approve  { reason }
 */
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { AccessService } from '../access/access.service';
import { RequirePermission } from '../access/require-permission.decorator';
import { LocationsService } from '../locations/locations.service';
import { RequireModule } from '../settings/require-module.decorator';
import { DecideRecipeDto, ListRecipesQuery, NeedsQuery, RetireRecipeDto, SendRecipeDto } from './dto/recipe.dto';
import { RecipesService } from './recipes.service';

@ApiTags('Recipes')
@ApiBearerAuth()
@RequireModule('production')
@Controller('recipes')
export class RecipesController {
  constructor(
    private readonly recipes: RecipesService,
    private readonly access: AccessService,
    private readonly locations: LocationsService,
  ) {}

  @Get()
  @RequirePermission('recipes.view')
  @ApiOperation({ summary: 'Recipes, those waiting for approval first' })
  list(@CurrentUser() user: AuthUser, @Query() q: ListRecipesQuery) {
    return this.recipes.list(user, q);
  }

  @Get('needs/:productId')
  @ApiOperation({ summary: 'What making a quantity of this product needs, and whether it is there' })
  async needs(@CurrentUser() user: AuthUser, @Param('productId', ParseUUIDPipe) productId: string, @Query() q: NeedsQuery) {
    const mine = await this.access.getAccess(user.tenantId, user.userId);
    const scope = mine.get('production.record') ?? mine.get('handovers.make') ?? (await this.access.requireScope(user, 'production.record'));
    if (q.locationId) await this.locations.assertActiveLocation(user.tenantId, q.locationId, scope);
    return this.recipes.needs(user, productId, q.quantity ?? 0, q.locationId);
  }

  @Get(':id')
  @RequirePermission('recipes.view')
  @ApiOperation({ summary: 'One version, what it changes, and what you can do about it' })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.recipes.get(user, id);
  }

  @Post()
  @RequirePermission('recipes.manage')
  @ApiOperation({ summary: 'Send a recipe, or a change to one, for approval' })
  send(@CurrentUser() user: AuthUser, @Body() dto: SendRecipeDto) {
    return this.recipes.send(user, dto);
  }

  @Post(':id/decide')
  @RequirePermission('recipes.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve or refuse. Never your own, unless you own the business' })
  decide(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DecideRecipeDto) {
    return this.recipes.decide(user, id, dto.approve, dto.note);
  }

  @Post(':id/take-back')
  @RequirePermission('recipes.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Take back a recipe you sent, before it is decided' })
  takeBack(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.recipes.takeBack(user, id);
  }

  @Post(':id/retire')
  @RequirePermission('recipes.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Stop using a recipe. Materials are no longer counted for this product; the owners are told' })
  retire(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RetireRecipeDto) {
    return this.recipes.retire(user, id, dto.reason);
  }
}
