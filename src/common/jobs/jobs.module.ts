import { Global, Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BackgroundJob, BackgroundTimer } from './job.entity';
import { JobsService } from './jobs.service';

/** Global so any module can inject JobsService without importing this module. */
@Global()
@Module({ imports: [TypeOrmModule.forFeature([BackgroundJob, BackgroundTimer])], providers: [JobsService], exports: [JobsService] })
export class JobsModule implements OnModuleInit {
  constructor(private readonly jobs: JobsService) {}

  onModuleInit() {
    this.jobs.every('jobs.tidy', 24 * 3_600_000, () => this.jobs.tidy());
  }
}
