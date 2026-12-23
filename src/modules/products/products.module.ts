/** ProductsModule: products, categories, units and bulk import (Module 6). */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BulkModule } from '../../common/bulk/bulk.module';
import { BulkProductsController } from './bulk/bulk-products.controller';
import { BulkProductsService } from './bulk/bulk-products.service';
import { Product, ProductCategory, Unit } from './entities/product.entity';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';

@Module({
  imports: [TypeOrmModule.forFeature([Product, ProductCategory, Unit]), BulkModule],
  // Bulk first, so /products/bulk/... isn't read as /products/:id.
  controllers: [BulkProductsController, ProductsController],
  providers: [ProductsService, BulkProductsService],
  // Orders, Inventory and Purchasing will use assertActiveProduct() and findUnit().
  exports: [ProductsService],
})
export class ProductsModule {}
