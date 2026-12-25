/** ProductionModule: production receipts (Module 12) and recipes. Stock goes through Inventory's StockService. */
import { Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SettingsModule } from '../settings/settings.module';
import { JobsService } from '../../common/jobs/jobs.service';
import { SequencesModule } from '../../common/sequences/sequences.module';
import { AccessModule } from '../access/access.module';
import { InventoryModule } from '../inventory/inventory.module';
import { LocationsModule } from '../locations/locations.module';
import { NoticesModule } from '../notices/notices.module';
import { ProductsModule } from '../products/products.module';
import { ProductionReceipt } from './production-receipt.entity';
import { ProductionController } from './production.controller';
import { ProductionService } from './production.service';
import { Recipe } from './recipe.entity';
import { RecipesController } from './recipes.controller';
import { RecipesService } from './recipes.service';

@Module({
  imports: [TypeOrmModule.forFeature([ProductionReceipt, Recipe]), AccessModule, InventoryModule, LocationsModule, NoticesModule, ProductsModule, SequencesModule, SettingsModule],
  controllers: [ProductionController, RecipesController],
  providers: [ProductionService, RecipesService],
  // Processes record what was made, once its count is approved.
  exports: [ProductionService, RecipesService],
})
export class ProductionModule implements OnModuleInit {
  constructor(
    private readonly jobs: JobsService,
    private readonly recipes: RecipesService,
  ) {}

  onModuleInit() {
    this.jobs.handle('production.used_differently', (p) => this.recipes.tellDifference(p.tenantId, p.id));
  }
}
