/* eslint-disable no-console */
import type { INestApplicationContext } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { ROLE_PERMISSIONS } from '@goturtle/shared';
import type { Db } from '../client';
import { marketStudies, users } from '../schema';
import { DB } from '../../core/database.module';
import { cairoToday } from '../helpers';
import type { Principal } from '../../common/principal';
import { MarketService } from '../../modules/market/market.service';
import { syntheticOrders } from '../../modules/market/synthetic';

export const DEMO_STUDY_NAME = 'Demo store — order export (synthetic)';

/**
 * v1.2 market: one market study built from a synthetic, seeded order book
 * (no real customers) through the real MarketService, so the Market page is
 * filled. Idempotent by study name.
 */
export async function seedMarketDemo(app: INestApplicationContext) {
  const db = app.get<Db>(DB);
  const [existing] = await db.select({ id: marketStudies.id }).from(marketStudies).where(eq(marketStudies.name, DEMO_STUDY_NAME)).limit(1);
  if (existing) {
    console.log('  market: demo study already present');
    return;
  }
  const market = app.get(MarketService);
  const [ops] = await db.select().from(users).where(eq(users.role, 'OPS_MANAGER')).limit(1);
  const principal: Principal | null = ops
    ? { kind: 'user', userId: ops.id, name: ops.name, role: ops.role, actorType: 'STAFF', brandId: null, courierId: null, hubId: null, permissions: ROLE_PERMISSIONS[ops.role] }
    : null;
  const orders = syntheticOrders(7, cairoToday());
  const summary = await market.analyseOrders(orders, {
    fileName: 'demo-store-orders.xlsx', sheet: 'Orders', overdueSheet: 'Overdue now', skipped: 0,
    columns: ['orderNo', 'createdAt', 'governorate', 'area', 'status', 'paymentMethod', 'fee', 'total', 'deliveredAt', 'late', 'position', 'courier'],
  });
  const id = await market.save(summary, DEMO_STUDY_NAME, principal, { ip: '127.0.0.1', userAgent: 'market-demo' });
  const tasks = await market.tasks(id);
  // A board in motion: the first rescue actions are under way, one is done.
  const [first, second] = tasks.filter((t) => t.phase === 'RESCUE');
  if (principal && first) await market.updateTask(id, first.id, { status: 'DONE' }, principal, { ip: '127.0.0.1', userAgent: 'market-demo' });
  if (principal && second) await market.updateTask(id, second.id, { status: 'DOING' }, principal, { ip: '127.0.0.1', userAgent: 'market-demo' });
  console.log(`  market: demo study with ${summary.totals.n} synthetic orders and ${tasks.length} launch tasks`);
}
