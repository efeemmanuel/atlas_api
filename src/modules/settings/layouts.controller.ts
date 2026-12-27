/**
 * Layouts of screens with panels that can be moved (signed in, under /api/v1):
 *   GET    /layouts/:screen            { mine, start }, each null until someone saves one
 *   PUT    /layouts/:screen            save my own
 *   DELETE /layouts/:screen            forget mine, back to the starting layout
 *   PUT    /layouts/:screen/start      settings.manage   the layout everyone starts from
 *   DELETE /layouts/:screen/start      settings.manage   back to the one Atlas comes with
 */
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsInt, Matches, Max, Min, ValidateNested } from 'class-validator';
import { AuthUser, CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../access/require-permission.decorator';
import { LayoutsService } from './layouts.service';

const KEY = /^[a-z][a-z-]{0,39}$/;

export class ScreenParam {
  @Matches(KEY, { message: 'Unknown screen.' })
  screen: string;
}

export class PanelPlaceDto {
  @ApiProperty({ example: 'vehicles' }) @Matches(KEY)
  id: string;
  @ApiProperty() @IsInt() @Min(0) @Max(100) x: number;
  @ApiProperty() @IsInt() @Min(0) @Max(100) y: number;
  @ApiProperty() @IsInt() @Min(1) @Max(100) w: number;
  @ApiProperty() @IsInt() @Min(1) @Max(100) h: number;
}

export class SaveLayoutDto {
  @ApiProperty({ type: [PanelPlaceDto] })
  @IsArray() @ArrayMaxSize(20) @ArrayUnique((p: PanelPlaceDto) => p?.id, { message: 'A panel is in the layout twice.' }) @ValidateNested({ each: true }) @Type(() => PanelPlaceDto)
  panels: PanelPlaceDto[];
}

@ApiTags('Layouts')
@ApiBearerAuth()
@Controller('layouts/:screen')
export class LayoutsController {
  constructor(private readonly layouts: LayoutsService) {}

  @Get()
  @ApiOperation({ summary: 'My layout of a screen, and the one everyone starts from' })
  get(@CurrentUser() user: AuthUser, @Param() { screen }: ScreenParam) {
    return this.layouts.get(user.tenantId, user.userId, screen);
  }

  @Put()
  @ApiOperation({ summary: 'Save my layout' })
  save(@CurrentUser() user: AuthUser, @Param() { screen }: ScreenParam, @Body() dto: SaveLayoutDto) {
    return this.layouts.put(user.tenantId, user.userId, screen, dto.panels);
  }

  @Delete()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Go back to the starting layout' })
  reset(@CurrentUser() user: AuthUser, @Param() { screen }: ScreenParam) {
    return this.layouts.remove(user.tenantId, user.userId, screen);
  }

  @Put('start')
  @RequirePermission('settings.manage')
  @ApiOperation({ summary: 'Set the layout everyone starts from' })
  saveStart(@CurrentUser() user: AuthUser, @Param() { screen }: ScreenParam, @Body() dto: SaveLayoutDto) {
    return this.layouts.put(user.tenantId, user.tenantId, screen, dto.panels);
  }

  @Delete('start')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('settings.manage')
  @ApiOperation({ summary: 'Go back to the layout Atlas comes with' })
  resetStart(@CurrentUser() user: AuthUser, @Param() { screen }: ScreenParam) {
    return this.layouts.remove(user.tenantId, user.tenantId, screen);
  }
}
