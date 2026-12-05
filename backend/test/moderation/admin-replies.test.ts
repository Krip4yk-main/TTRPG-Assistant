import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/app.js';
import {
  complaints,
  moderationLog,
  notifications,
  testerReports,
  users,
} from '../../src/db/schema/index.js';
import { closeDeps, createUser, resetDb, testDeps } from '../helpers.js';
import { harness } from '../games/fixtures.js';

/** План 63: відповіді адміністрації й «Мої звернення». */
const deps = await testDeps();
const { db, redis } = deps;
const app = createApp(deps);
const { login, call } = harness(deps, app);

beforeEach(async () => {
  await redis.flushdb();
  await resetDb(db);
});
afterAll(async () => {
  await redis.flushdb();
  await closeDeps(deps);
});

type Role = 'user' | 'moderator' | 'admin' | 'owner';
async function user(nickname: string, role: Role = 'user') {
  const u = await createUser(db, { nickname, role });
  return { ...u, cookie: await login(u.id) };
}
async function complaint(reporterId: number, targetUserId: number): Promise<number> {
  const [r] = await db
    .insert(complaints)
    .values({ reporterId, targetUserId, reason: 'harassment', message: 'Образи в чаті' })
    .$returningId();
  return r!.id;
}
async function testerReport(reporterId: number): Promise<number> {
  const [r] = await db
    .insert(testerReports)
    .values({
      reporterId,
      kind: 'idea',
      text: 'Темна тема для календаря',
      pageUrl: 'https://nri.example/calendar',
      theme: 'quest-board',
      viewportWidth: 1280,
      viewportHeight: 720,
      userAgent: 'Test',
    })
    .$returningId();
  return r!.id;
}
const notes = async (userId: number) =>
  (await db.select().from(notifications).where(eq(notifications.userId, userId))).map((n) => ({
    type: n.type,
    params: n.payload && (n.payload as { params?: unknown }).params,
  }));

describe('complaints: reply to the reporter', () => {
  it('dismiss with a reply stores it, logs it and tells the reporter (with the link to the complaint)', async () => {
    const mod = await user('Mod', 'moderator');
    const rep = await user('Rep');
    const target = await user('Target');
    const id = await complaint(rep.id, target.id);
    const res = await call('post', `/api/admin/complaints/${id}/dismiss`, mod.cookie, {
      reply: '  Перевірили листування — порушень не знайшли.  ',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'dismissed',
      reply: 'Перевірили листування — порушень не знайшли.',
      repliedAt: expect.any(String),
    });
    const [n] = await db.select().from(notifications).where(eq(notifications.userId, rep.id));
    expect(n!.type).toBe('complaint.resolved');
    expect(JSON.stringify(n!.payload)).toContain(`"complaintId":${id}`);
    expect(JSON.stringify(n!.payload)).toContain('"replied":true');
    const log = await db.select().from(moderationLog);
    expect(log[0]!.meta).toMatchObject({ reply: 'Перевірили листування — порушень не знайшли.' });
  });

  it('a later reply: only for a resolved complaint; changes the text; notifies complaint.replied', async () => {
    const mod = await user('Mod', 'moderator');
    const rep = await user('Rep');
    const target = await user('Target');
    const id = await complaint(rep.id, target.id);
    const reply = (body: object) =>
      call('post', `/api/admin/complaints/${id}/reply`, mod.cookie, body);
    expect((await reply({ reply: 'Рано' })).status).toBe(409);
    await call('post', `/api/admin/complaints/${id}/dismiss`, mod.cookie, {});
    expect((await reply({ reply: '   ' })).status).toBe(400);
    const res = await reply({ reply: 'Дописуємо: попередили обидві сторони.' });
    expect(res.status).toBe(200);
    expect(res.body.reply).toBe('Дописуємо: попередили обидві сторони.');
    expect((await notes(rep.id)).map((n) => n.type).sort()).toEqual([
      'complaint.replied',
      'complaint.resolved',
    ]);
    // Звичайна людина відповідати не може.
    expect(
      (await call('post', `/api/admin/complaints/${id}/reply`, rep.cookie, { reply: 'x' })).status,
    ).toBe(403);
  });
});

describe('tester reports: reply to the author', () => {
  it('processed with a reply → tester.replied; a later reply changes it; without a reply — no notification', async () => {
    const admin = await user('Admin', 'admin');
    const author = await user('Author');
    const a = await testerReport(author.id);
    const b = await testerReport(author.id);
    const res = await call('post', `/api/admin/tester-reports/${a}/processed`, admin.cookie, {
      reply: 'Додали в план, дякуємо!',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'processed', reply: 'Додали в план, дякуємо!' });
    await call('post', `/api/admin/tester-reports/${b}/processed`, admin.cookie, {});
    expect(await notes(author.id)).toHaveLength(1);
    const later = await call('post', `/api/admin/tester-reports/${b}/reply`, admin.cookie, {
      reply: 'Виправлено у 0.63.',
    });
    expect(later.body.reply).toBe('Виправлено у 0.63.');
    expect((await notes(author.id)).map((n) => n.type)).toEqual([
      'tester.replied',
      'tester.replied',
    ]);
  });
});

describe('GET /api/me/requests and hasRequests', () => {
  it('own complaints and reports only, no sanction details or staff names; deleted target — no nickname', async () => {
    const mod = await user('Mod', 'moderator');
    const rep = await user('Rep');
    const other = await user('Other');
    const target = await user('Target');
    expect((await call('get', '/api/me', rep.cookie)).body.hasRequests).toBe(false);
    const mine = await complaint(rep.id, target.id);
    await complaint(other.id, target.id);
    await testerReport(rep.id);
    await call('post', `/api/admin/complaints/${mine}/action`, mod.cookie, {
      sanction: { type: 'warning', duration: '7d', reason: 'Образи' },
      reply: 'Вжили заходів.',
    });
    expect((await call('get', '/api/me', rep.cookie)).body.hasRequests).toBe(true);
    const res = await call('get', '/api/me/requests', rep.cookie);
    expect(res.status).toBe(200);
    expect(res.body.complaints).toHaveLength(1);
    const c = res.body.complaints[0];
    expect(c).toMatchObject({
      id: mine,
      status: 'actioned',
      reply: 'Вжили заходів.',
      targetUser: { publicId: target.publicId, nickname: 'Target' },
    });
    const text = JSON.stringify(res.body);
    expect(text).not.toContain('sanction');
    expect(text).not.toContain('Mod');
    expect(res.body.testerReports).toHaveLength(1);
    await db.update(users).set({ status: 'deleted' }).where(eq(users.id, target.id));
    const after = await call('get', '/api/me/requests', rep.cookie);
    expect(after.body.complaints[0].targetUser.nickname).toBeNull();
    expect((await call('get', '/api/me/requests', undefined)).status).toBe(401);
  });
});
