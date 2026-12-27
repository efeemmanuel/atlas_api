/**
 * Root module: config, database, rate limiting, global guards, and feature modules.
 */
import { join } from 'path';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuditModule } from './common/audit/audit.module';
import { SlowQueries, slowAfter } from './common/slow-queries';
import { checkEnvironment } from './common/environment';
import { FairThrottlerGuard } from './common/guards/fair-throttler.guard';
import { retryingTransactions } from './common/database/retry';
import { JobsModule } from './common/jobs/jobs.module';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { HealthController } from './health.controller';
import { AccessModule } from './modules/access/access.module';
import { PermissionGuard } from './modules/access/permission.guard';
import { SignUpModule } from './modules/sign-up/sign-up.module';
import { PlatformModule } from './modules/platform/platform.module';
import { AuthModule } from './modules/auth/auth.module';
import { PartnersModule } from './modules/partners/partners.module';
import { DriversModule } from './modules/drivers/drivers.module';
import { VehiclesModule } from './modules/vehicles/vehicles.module';
import { ShipmentsModule } from './modules/shipments/shipments.module';
import { ClientLinksModule } from './modules/client-links/client-links.module';
import { AssistantModule } from './modules/assistant/assistant.module';
import { DayModule } from './modules/day/day.module';
import { PodModule } from './modules/pod/pod.module';
import { BillingModule } from './modules/billing/billing.module';
import { RoutesModule } from './modules/routes/routes.module';
import { RiderPayModule } from './modules/rider-pay/rider-pay.module';
import { CashModule } from './modules/cash/cash.module';
import { InvoicesModule } from './modules/invoices/invoices.module';
import { SupportModule } from './modules/support/support.module';
import { AlertsModule } from './modules/alerts/alerts.module';
import { CustodyModule } from './modules/custody/custody.module';
import { ExportsModule } from './modules/exports/exports.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { SearchModule } from './modules/search/search.module';
import { ConsentModule } from './modules/consent/consent.module';
import { TemplatesModule } from './modules/templates/templates.module';
import { NoticesModule } from './modules/notices/notices.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { BranchesModule } from './modules/branches/branches.module';
import { EmployeesModule } from './modules/employees/employees.module';
import { SettingsModule } from './modules/settings/settings.module';
import { SessionModule } from './modules/session/session.module';
import { DeliveryUpdatesModule } from './modules/delivery-updates/delivery-updates.module';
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
      // Deadlocks are tried again instead of failing (common/database/retry.ts).
      dataSourceFactory: async (options) => retryingTransactions(await new DataSource(options!).initialize()),
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        host: config.get('DB_HOST'),
        port: Number(config.get('DB_PORT')),
        username: config.get('DB_USERNAME'),
        password: config.get('DB_PASSWORD'),
        database: config.get('DB_NAME'),
        // Encrypted on the way to the database, and only to the one whose certificate is right.
        ssl: config.get('DB_SSL') === 'true' && { rejectUnauthorized: true, ...(config.get('DB_SSL_CA') && { ca: String(config.get('DB_SSL_CA')).replace(/\\n/g, '\n') }) },
        autoLoadEntities: true,
        logger: new SlowQueries(),
        maxQueryExecutionTime: slowAfter(config.get('SLOW_QUERY_MS')),
        // One slow question must not hold up everybody else: it is stopped, and so is a transaction nobody finishes.
        // Our questions are short: preparing them for long ones (jit) costs more time than it saves.
        extra: { options: '-c jit=off', max: Number(config.get('DB_POOL') ?? 20), connectionTimeoutMillis: 10_000, statement_timeout: 60_000, idle_in_transaction_session_timeout: 60_000 },
        // The saved steps in infrastructure/database/migrations bring the tables up to date before Atlas starts; when one fails, it doesn't start and nothing is changed.
        // DB_SYNCHRONIZE=true skips them and lets the code change the tables by itself, which can lose data: only for trying things out on your own computer.
        migrations: [join(__dirname, 'infrastructure/database/migrations/*.js')],
        ...(config.get('DB_SYNCHRONIZE') === 'true' && config.get('NODE_ENV') !== 'production' ? { synchronize: true } : { migrationsRun: true, migrationsTransactionMode: 'all' as const }),
      }),
    }),

    // Default limit for every route: 300 requests a minute per person (per address without a sign-in). See FairThrottlerGuard.
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),

    AuditModule,
    JobsModule,
    IntegrationsModule,
    AuthModule,
    SettingsModule,
    SessionModule,
    BranchesModule,
    EmployeesModule,
    AccessModule,
    PartnersModule,
    DriversModule,
    VehiclesModule,
    CashModule,
    RiderPayModule,
    InvoicesModule,
    RoutesModule,
    ShipmentsModule,
    PodModule,
    TrackingModule,
    DeliveryUpdatesModule,
    RoadModule,
    MessagesModule,
    ClientLinksModule,
    DayModule,
    AssistantModule,
    AlertsModule,
    CustodyModule,
    DashboardModule,
    SearchModule,
    NoticesModule,
    TemplatesModule,
    ConsentModule,
    SupportModule,
    BillingModule,
    PlatformModule,
    SignUpModule,
    ExportsModule,
  ],
  controllers: [HealthController],
  providers: [
    // Order matters: rate limit, then a valid JWT...
    { provide: APP_GUARD, useClass: FairThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    // ...and finally, for @RequirePermission routes, the person must have that permission.
    { provide: APP_GUARD, useExisting: PermissionGuard },
  ],
})
export class AppModule {}
