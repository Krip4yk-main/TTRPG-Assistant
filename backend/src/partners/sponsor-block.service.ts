import { and, asc, eq, gte, inArray, sql, sum } from 'drizzle-orm';
import { localDate, type SponsorBlockDto } from '@nri/shared';
import type { AppDeps } from '../app.js';
import type { Tx } from '../applications/applications.rules.js';
import type { Db } from '../db/client.js';
import { partnerSponsorStats, partners, partnerships } from '../db/schema/index.js';
import { assertEditor, liveWhere, partnerById, PARTNERS_TZ } from './partners.service.js';

type DbLike = Db | Tx;

const today = (now: Date) => localDate(now, PARTNERS_TZ);
const daysAgo = (now: Date, n: number) =>
  localDate(new Date(now.getTime() - n * 86_400_000), PARTNERS_TZ);
/** Номер дня від епохи: щодня інший спонсор (по колу, за id). */
const dayNumber = (date: string) => Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000);

async function liveSponsors(db: DbLike, now: Date) {
  const ids = await db
    .selectDistinct({ id: partnerships.partnerId })
    .from(partnerships)
    .where(liveWhere('sponsor', today(now)));
  if (ids.length === 0) return [];
  return db
    .select()
    .from(partners)
    .where(
      inArray(
        partners.id,
        ids.map((r) => r.id),
      ),
    )
    .orderBy(asc(partners.id));
}

async function bump(db: DbLike, partnerId: number, now: Date, field: 'views' | 'clicks') {
  const col = field === 'views' ? partnerSponsorStats.views : partnerSponsorStats.clicks;
  await db
    .insert(partnerSponsorStats)
    .values({ partnerId, day: today(now), views: 0, clicks: 0, [field]: 1 })
    .onDuplicateKeyUpdate({ set: { [field]: sql`${col} + 1` } });
}

/** `GET /api/sponsor-block` (публічно): спонсор дня; `count` — рахувати показ. */
export async function sponsorBlock(
  deps: Pick<AppDeps, 'db'>,
  count: boolean,
  now: Date = new Date(),
): Promise<SponsorBlockDto> {
  const list = await liveSponsors(deps.db, now);
  if (list.length === 0) return { item: null };
  const p = list[dayNumber(today(now)) % list.length]!;
  if (count) await bump(deps.db, p.id, now, 'views');
  return {
    item: {
      id: p.id,
      name: p.name,
      description: p.description,
      logoUrl: p.logoUrl,
      hasWebsite: p.websiteUrl !== null,
    },
  };
}

/** `GET /api/sponsor-block/:id/go`: сайт живого спонсора (+ перехід); інакше `null` (404). */
export async function followSponsor(
  deps: Pick<AppDeps, 'db'>,
  partnerId: number,
  count: boolean,
  now: Date = new Date(),
): Promise<string | null> {
  const p = (await liveSponsors(deps.db, now)).find((s) => s.id === partnerId);
  if (!p?.websiteUrl) return null;
  if (count) await bump(deps.db, p.id, now, 'clicks');
  return p.websiteUrl;
}

/** Для адмінки: покази й переходи за 30 днів; `null` — у партнера немає співпраці «Спонсор». */
export async function adminSponsorStats(
  db: DbLike,
  partnerIds: number[],
  now: Date = new Date(),
): Promise<Map<number, { views: number; clicks: number } | null>> {
  if (partnerIds.length === 0) return new Map();
  const ships = await db
    .selectDistinct({ id: partnerships.partnerId })
    .from(partnerships)
    .where(and(inArray(partnerships.partnerId, partnerIds), eq(partnerships.type, 'sponsor')));
  const rows = await db
    .select({
      id: partnerSponsorStats.partnerId,
      views: sum(partnerSponsorStats.views),
      clicks: sum(partnerSponsorStats.clicks),
    })
    .from(partnerSponsorStats)
    .where(
      and(
        inArray(partnerSponsorStats.partnerId, partnerIds),
        gte(partnerSponsorStats.day, daysAgo(now, 29)),
      ),
    )
    .groupBy(partnerSponsorStats.partnerId);
  const has = new Set(ships.map((s) => s.id));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return new Map(
    partnerIds.map((id) => {
      if (!has.has(id)) return [id, null];
      const r = byId.get(id);
      return [id, { views: Number(r?.views ?? 0), clicks: Number(r?.clicks ?? 0) }];
    }),
  );
}

/** `GET /api/admin/partners/:id/sponsor-stats.csv` (адмін+): усі дні — «день;покази;переходи». */
export async function sponsorStatsCsv(
  deps: Pick<AppDeps, 'db'>,
  actorId: number,
  partnerId: number,
): Promise<{ name: string; csv: string }> {
  await assertEditor(deps.db, actorId);
  const p = await partnerById(deps.db, partnerId);
  const rows = await deps.db
    .select()
    .from(partnerSponsorStats)
    .where(eq(partnerSponsorStats.partnerId, partnerId))
    .orderBy(asc(partnerSponsorStats.day));
  // `;` і BOM — щоб Excel з українською локаллю відкрив без майстра імпорту.
  const lines = ['день;покази;переходи', ...rows.map((r) => `${r.day};${r.views};${r.clicks}`)];
  return { name: p.name, csv: `﻿${lines.join('\r\n')}\r\n` };
}
