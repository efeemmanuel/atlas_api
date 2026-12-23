/** SequencesModule: running numbers per business (CUS-00001, later ORD-00001...). */
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SequencesService, TenantSequence } from './sequences';

@Module({
  imports: [TypeOrmModule.forFeature([TenantSequence])],
  providers: [SequencesService],
  exports: [SequencesService],
})
export class SequencesModule {}
