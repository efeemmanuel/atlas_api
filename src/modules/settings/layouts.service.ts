/** Saved layouts of screens with panels that can be moved: each person's own, and the one everyone in a business starts from. */
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ScreenLayout } from './entities/screen-layout.entity';

export interface PanelPlace { id: string; x: number; y: number; w: number; h: number }

@Injectable()
export class LayoutsService {
  constructor(@InjectRepository(ScreenLayout) private readonly layouts: Repository<ScreenLayout>) {}

  /** The start is kept under the business's own id as owner. */
  async get(tenantId: string, userId: string, screen: string) {
    const rows = await this.layouts.find({ where: [{ tenantId, ownerId: userId, screen }, { tenantId, ownerId: tenantId, screen }] });
    const of = (ownerId: string) => rows.find((r) => r.ownerId === ownerId)?.panels ?? null;
    return { mine: of(userId), start: of(tenantId) };
  }

  async put(tenantId: string, ownerId: string, screen: string, panels: PanelPlace[]) {
    const places = panels.map(({ id, x, y, w, h }) => ({ id, x, y, w, h }));
    await this.layouts.upsert({ tenantId, ownerId, screen, panels: places }, ['tenantId', 'ownerId', 'screen']);
    return { saved: true };
  }

  async remove(tenantId: string, ownerId: string, screen: string) {
    await this.layouts.delete({ tenantId, ownerId, screen });
    return { removed: true };
  }
}
