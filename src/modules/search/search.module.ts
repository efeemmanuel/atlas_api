/** SearchModule: finds records of every kind for the search bar. */
import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';

@Module({ imports: [AccessModule], controllers: [SearchController], providers: [SearchService] })
export class SearchModule {}
