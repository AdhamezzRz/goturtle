import { eq } from 'drizzle-orm';
import * as s from '../src/db/schema';
import { createTestApp, type TestContext } from './helpers';
import { API, buildCsv, buildXlsx, handOrders } from './market-factories';

/** Market studies over HTTP: upload, read, rename, launch board, permissions, delete, audit. */
describe('Market studies API', () => {
  let t: TestContext;
  let studyId: string;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  const workbook = () => buildXlsx([
    { name: 'كل الطلبات', rows: handOrders() },
    { name: 'المتأخرة الآن', rows: [['رقم الطلب', 'محاولات فاشلة', 'آخر سبب'], ['#5', 1, 'العميل ملغي الطلب يوجد اوردر تاني'], ['#6', 0, null]] },
  ]);

  it('ops manager uploads an .xlsx export and gets the study with its launch board', async () => {
    const ops = await t.as('ops');
    const res = await ops.post(`${API}/market/studies`).attach('file', workbook(), 'store-orders.xlsx').field('name', 'Hand study').field('campaignDayMin', '3');
    expect(res.status).toBe(201);
    studyId = res.body.id;
    expect(res.body).toMatchObject({ name: 'Hand study', sourceFileName: 'store-orders.xlsx', orderCount: 10, periodStart: '2026-11-02', periodEnd: '2026-11-05', status: 'READY' });
    expect(res.body.summary.totals).toMatchObject({ n: 10, delivered: 4, late: 2 });
    expect(res.body.summary.options).toEqual({ campaignDayMin: 3, dropsPerHero: 25 });
    expect(res.body.summary.duplicateCancellations).toBe(1);
    expect(res.body.summary.recommendation).not.toBeNull();
    const tasks = res.body.tasks as Array<{ phase: string; templateKey: string; status: string; dueDate: string }>;
    expect(tasks.length).toBeGreaterThan(10);
    expect(tasks.every((x) => x.status === 'TODO' && /^\d{4}-\d{2}-\d{2}$/.test(x.dueDate))).toBe(true);
    expect(tasks.filter((x) => x.phase === 'RESCUE').map((x) => x.templateKey)).toEqual(expect.arrayContaining(['rescueRtw', 'rescueOfd', 'rescuePending', 'rescueDuplicates']));
    // Stored row holds aggregates only.
    const [row] = await t.db.select().from(s.marketStudies).where(eq(s.marketStudies.id, studyId));
    expect(JSON.stringify(row.summary)).not.toContain('Korba street');
    const audit = await t.db.select().from(s.auditLogs).where(eq(s.auditLogs.entityId, studyId));
    expect(audit.map((a) => a.action)).toContain('market.study.create');
  });

  it('a CSV export works too', async () => {
    const csv = buildCsv([
      ['Order', 'Created at', 'Governorate', 'Status', 'Total', 'Address'],
      ['1', '2026-11-01 10:00', 'Cairo', 'Delivered', '500', 'Rehab'],
      ['2', '2026-11-02 11:00', 'Giza', 'Pending', '700', 'Dokki'],
    ]);
    const res = await (await t.as('finance')).post(`${API}/market/studies`).attach('file', csv, 'orders.csv');
    expect(res.status).toBe(201);
    expect(res.body.orderCount).toBe(2);
    expect(res.body.name).toBe('orders · 2026-11-01 – 2026-11-02');
  });

  it('clear errors with stable codes', async () => {
    const ops = await t.as('ops');
    expect((await ops.post(`${API}/market/studies`).field('name', 'x')).body.code).toBe('MARKET_FILE_REQUIRED');
    const pdf = await ops.post(`${API}/market/studies`).attach('file', Buffer.from('%PDF-1.4'), 'orders.pdf');
    expect(pdf.status).toBe(422);
    expect(pdf.body.code).toBe('MARKET_FILE_UNSUPPORTED');
    const noSheet = await ops.post(`${API}/market/studies`).attach('file', buildXlsx([{ name: 'Budget', rows: [['Item', 'Cost'], ['Rent', 5]] }]), 'budget.xlsx');
    expect(noSheet.body.code).toBe('MARKET_NO_ORDERS_SHEET');
    const missing = await ops.post(`${API}/market/studies`).attach('file', buildXlsx([{ name: 'O', rows: [['رقم الطلب', 'التاريخ والوقت', 'المحافظة'], ['#1', '2026-11-01 10:00', 'القاهرة']] }]), 'o.xlsx');
    expect(missing.status).toBe(422);
    expect(missing.body.code).toBe('MARKET_MISSING_COLUMNS');
    expect(missing.body.details.missing).toEqual(['status', 'total']);
    const badOption = await ops.post(`${API}/market/studies`).attach('file', workbook(), 'a.xlsx').field('dropsPerHero', '0');
    expect(badOption.status).toBe(400);
  });

  it('lists studies with board progress and reads one', async () => {
    const ops = await t.as('ops');
    const list = await ops.get(`${API}/market/studies`).query({ q: 'Hand' });
    expect(list.status).toBe(200);
    expect(list.body.data[0]).toMatchObject({ id: studyId, name: 'Hand study', orderCount: 10, tasks: { done: 0 } });
    expect(list.body.data[0].summary).toBeUndefined();
    const one = await (await t.as('dispatcher')).get(`${API}/market/studies/${studyId}`);
    expect(one.status).toBe(200);
    expect(one.body.summary.areas.length).toBeGreaterThan(3);
    expect((await ops.get(`${API}/market/studies/nope`)).status).toBe(404);
  });

  it('moves tasks on the board, sets owner and due date, adds a custom task — all audited', async () => {
    const ops = await t.as('ops');
    const { body } = await ops.get(`${API}/market/studies/${studyId}`);
    const task = body.tasks[0];
    const moved = await ops.patch(`${API}/market/studies/${studyId}/tasks/${task.id}`).send({ status: 'DOING', ownerRole: 'DISPATCHER', dueDate: '2026-12-20' });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ status: 'DOING', ownerRole: 'DISPATCHER', dueDate: '2026-12-20' });
    const done = await ops.patch(`${API}/market/studies/${studyId}/tasks/${task.id}`).send({ status: 'DONE', dueDate: null });
    expect(done.body).toMatchObject({ status: 'DONE', dueDate: null });
    expect((await ops.patch(`${API}/market/studies/${studyId}/tasks/${task.id}`).send({ status: 'LATER' })).status).toBe(400);
    expect((await ops.patch(`${API}/market/studies/${studyId}/tasks/${task.id}`).send({})).status).toBe(400);
    expect((await ops.patch(`${API}/market/studies/${studyId}/tasks/nope`).send({ status: 'DONE' })).status).toBe(404);

    const added = await ops.post(`${API}/market/studies/${studyId}/tasks`).send({ phase: 'WEEKS_1_2', title: 'Visit the store warehouse', ownerRole: 'OPS_MANAGER', dueDate: '2026-12-12' });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({ phase: 'WEEKS_1_2', title: 'Visit the store warehouse', status: 'TODO', templateKey: null });
    expect((await ops.post(`${API}/market/studies/${studyId}/tasks`).send({ phase: 'SOMEDAY', title: 'x y' })).status).toBe(400);

    const list = await ops.get(`${API}/market/studies`).query({ q: 'Hand' });
    expect(list.body.data[0].tasks.done).toBe(1);
    const actions = (await t.db.select().from(s.auditLogs).where(eq(s.auditLogs.entity, 'MarketLaunchTask'))).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['market.task.update', 'market.task.create']));
  });

  it('renames a study', async () => {
    const res = await (await t.as('ops')).patch(`${API}/market/studies/${studyId}`).send({ name: 'Store X — launch study' });
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Store X — launch study');
    expect((await (await t.as('ops')).patch(`${API}/market/studies/${studyId}`).send({ name: '' })).status).toBe(400);
  });

  it('brand, hero and staff without analytics get 403', async () => {
    for (const who of ['brandNile', 'hero1', 'hub', 'support'] as const) {
      const a = await t.as(who);
      expect((await a.get(`${API}/market/studies`)).status).toBe(403);
      expect((await a.get(`${API}/market/studies/${studyId}`)).status).toBe(403);
      expect((await a.post(`${API}/market/studies`).attach('file', workbook(), 'x.xlsx')).status).toBe(403);
      expect((await a.patch(`${API}/market/studies/${studyId}/tasks/x`).send({ status: 'DONE' })).status).toBe(403);
    }
    expect((await t.http().get(`${API}/market/studies`)).status).toBe(401);
  });

  it('only the uploader or a super admin can delete; the board goes with it', async () => {
    expect((await (await t.as('finance')).delete(`${API}/market/studies/${studyId}`)).body.code).toBe('MARKET_DELETE_FORBIDDEN');
    expect((await (await t.as('dispatcher')).delete(`${API}/market/studies/${studyId}`)).status).toBe(403);
    const own = await (await t.as('ops')).delete(`${API}/market/studies/${studyId}`);
    expect(own.status).toBe(200);
    expect(await t.db.select().from(s.marketLaunchTasks).where(eq(s.marketLaunchTasks.studyId, studyId))).toHaveLength(0);
    expect((await (await t.as('ops')).get(`${API}/market/studies/${studyId}`)).status).toBe(404);

    const other = await (await t.as('ops')).post(`${API}/market/studies`).attach('file', workbook(), 'b.xlsx');
    expect((await (await t.as('admin')).delete(`${API}/market/studies/${other.body.id}`)).status).toBe(200);
    const audit = await t.db.select().from(s.auditLogs).where(eq(s.auditLogs.entityId, other.body.id));
    expect(audit.map((a) => a.action)).toContain('market.study.delete');
  });
});
