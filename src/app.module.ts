/**
 * Root module: config, database, rate limiting, global guards, and feature modules.
 */
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from './common/audit/audit.module';
import { checkEnvironment } from './common/environment';
import { FairThrottlerGuard } from './common/guards/fair-throttler.guard';
import { JobsModule } from './common/jobs/jobs.module';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { HealthController } from './health.controller';
import { AccessModule } from './modules/access/access.module';
import { PermissionGuard } from './modules/access/permission.guard';
import { PlatformModule } from './modules/platform/platform.module';
import { AuthModule } from './modules/auth/auth.module';
import { ProductsModule } from './modules/products/products.module';
import { PartnersModule } from './modules/partners/partners.module';
import { LocationsModule } from './modules/locations/locations.module';
import { DriversModule } from './modules/drivers/drivers.module';
import { VehiclesModule } from './modules/vehicles/vehicles.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { ProductionModule } from './modules/production/production.module';
import { TransfersModule } from './modules/transfers/transfers.module';
import { OrdersModule } from './modules/orders/orders.module';
import { ShipmentsModule } from './modules/shipments/shipments.module';
import { PodModule } from './modules/pod/pod.module';
import { TripsModule } from './modules/trips/trips.module';
import { CostsModule } from './modules/costs/costs.module';
import { BillingModule } from './modules/billing/billing.module';
import { RoutesModule } from './modules/routes/routes.module';
import { CashModule } from './modules/cash/cash.module';
import { HiresModule } from './modules/hires/hires.module';
import { InvoicesModule } from './modules/invoices/invoices.module';
import { SupportModule } from './modules/support/support.module';
import { AlertsModule } from './modules/alerts/alerts.module';
import { ProtectionModule } from './modules/protection/protection.module';
import { CustodyModule } from './modules/custody/custody.module';
import { ExportsModule } from './modules/exports/exports.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { AssistantModule } from './modules/assistant/assistant.module';
import { FigureAlertsModule } from './modules/watch/figure-alerts.module';
import { SchedulesModule } from './modules/schedules/schedules.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { AiOrdersModule } from './modules/ai-orders/ai-orders.module';
import { AiPaperworkModule } from './modules/ai-paperwork/ai-paperwork.module';
import { SearchModule } from './modules/search/search.module';
import { ProcessesModule } from './modules/processes/processes.module';
import { ConsentModule } from './modules/consent/consent.module';
import { TemplatesModule } from './modules/templates/templates.module';
import { NoticesModule } from './modules/notices/notices.module';
import { MatchingModule } from './modules/matching/matching.module';
import { CountsModule } from './modules/counts/counts.module';
import { StaffModule } from './modules/staff/staff.module';
import { TasksModule } from './modules/tasks/tasks.module';
import { SyncModule } from './modules/sync/sync.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { BranchesModule } from './modules/branches/branches.module';
import { EmployeesModule } from './modules/employees/employees.module';
import { ModuleGuard } from './modules/settings/module.guard';
import { SettingsModule } from './modules/settings/settings.module';
import { DeliveryUpdatesModule } from './modules/delivery-updates/delivery-updates.module';
import { FactsModule } from './modules/facts/facts.module';
import { MessagesModule } from './modules/messages/messages.module';
import { RoadModule } from './modules/road/road.module';
import { TrackingModule } from './modules/tracking/tracking.module';

@Module({
  imports: [
    // Loads .env, and refuses to start with bad settings. Any file can read them with ConfigService.get('NAME').
    ConfigModule.forRoot({ isGlobal: true, validate: checkEnvironment }),

    // Local PostgreSQL connection.
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        host: config.get('DB_HOST'),
        port: Number(config.get('DB_PORT')),
        username: config.get('DB_USERNAME'),
        password: config.get('DB_PASSWORD'),
        database: config.get('DB_NAME'),
        autoLoadEntities: true,
        // One slow question must not hold up everybody else: it is stopped, and so is a transaction nobody finishes.
        extra: { max: Number(config.get('DB_POOL') ?? 20), connectionTimeoutMillis: 10_000, statement_timeout: 60_000, idle_in_transaction_session_timeout: 60_000 },
        // Auto-create tables in local development only. Never in production.
        synchronize: config.get('DB_SYNCHRONIZE') === 'true' && config.get('NODE_ENV') !== 'production',
      }),
    }),

    // Default limit for every route: 300 requests a minute per person (per address without a sign-in). See FairThrottlerGuard.
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),

    AuditModule,
    JobsModule,
    IntegrationsModule,
    AuthModule,
    SettingsModule,
    BranchesModule,
    EmployeesModule,
    AccessModule,
    ProductsModule,
    PartnersModule,
    LocationsModule,
    DriversModule,
    VehiclesModule,
    InventoryModule,
    ProductionModule,
    CashModule,
    HiresModule,
    InvoicesModule,
    RoutesModule,
    TransfersModule,
    OrdersModule,
    ShipmentsModule,
    PodModule,
    TripsModule,
    TrackingModule,
    DeliveryUpdatesModule,
    RoadModule,
    MessagesModule,
    CostsModule,
    AlertsModule,
    CustodyModule,
    ProtectionModule,
    AnalyticsModule,
    AssistantModule,
    FigureAlertsModule,
    SchedulesModule,
    DashboardModule,
    AiOrdersModule,
    AiPaperworkModule,
    SearchModule,
    TasksModule,
    NoticesModule,
    TemplatesModule,
    ConsentModule,
    StaffModule,
    CountsModule,
    MatchingModule,
    ProcessesModule,
    SyncModule,
    SupportModule,
    BillingModule,
    PlatformModule,
    ExportsModule,
    FactsModule,
  ],
  controllers: [HealthController],
  providers: [
    // Order matters: rate limit, then a valid JWT, then (for @RequireModule routes) the module must be on...
    { provide: APP_GUARD, useClass: FairThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useExisting: ModuleGuard },
    // ...and finally, for @RequirePermission routes, the person must have that permission.
    { provide: APP_GUARD, useExisting: PermissionGuard },
  ],
})
export class AppModule {}
