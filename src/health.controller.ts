/** GET /api/v1/health: quick check that the API and database are up. */
import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { DataSource } from 'typeorm';
import { Public } from './common/decorators/public.decorator';

@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(private readonly dataSource: DataSource) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'API and database status' })
  async check() {
    await this.dataSource.query('SELECT 1');
    return { status: 'ok', database: 'up', time: new Date().toISOString() };
  }
}
