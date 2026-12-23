/**
 * Search route (signed in, under /api/v1).
 *
 *   GET /search?q=   records whose number, name, code, phone or reference holds the text.
 *                    No permission of its own: each kind needs its usual one, in your branches.
 */
import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { SearchService } from './search.service';

export class SearchQueryDto {
  @ApiProperty({ example: 'ORD-00012', minLength: 2 })
  @IsString() @MinLength(2) @MaxLength(100) @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  q: string;
}

@ApiTags('Search')
@ApiBearerAuth()
@Controller('search')
export class SearchController {
  constructor(private readonly service: SearchService) {}

  @Get()
  @ApiOperation({ summary: 'Records you may open, best match first (5 of each kind, 30 in all)' })
  search(@CurrentUser() user: AuthUser, @Query() q: SearchQueryDto) {
    return this.service.search(user, q.q);
  }
}
