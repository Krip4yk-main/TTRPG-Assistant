import { describe, expect, it } from 'vitest';
import {
  availabilityInputSchema,
  availabilityUpdateSchema,
  calendarSettingsPatchSchema,
  gameBusyQuerySchema,
  subtractSlots,
  type AvailabilityDto,
} from '../contracts/availability.js';
import { changeTimezoneSchema } from '../contracts/me.js';
import {
  availabilityFit,
  classifySegments,
  daySegments,
  FIT_HORIZON_DAYS,
  weekCalendar,
} from './fit.js';

const occ = (startIso: string, minutes: number) => {
  const start = new Date(startIso);
  return { start, end: new Date(start.getTime() + minutes * 60_000) };
};
// 19:00–23:00 Kyiv, вівторок 2026-12-01 (= 18:00–22:00 Warsaw).
const tue = occ('2026-12-01T17:00:00Z', 240);

const fitOf = (...a: Parameters<typeof availabilityFit>) => availabilityFit(...a).fit;

describe('availabilityFit', () => {
  it('exposes the 4-week horizon', () => {
    expect(FIT_HORIZON_DAYS).toBe(28);
  });

  it('converts into the player zone (Review Focus 2)', () => {
    const a = (startMin: number): AvailabilityDto => ({
      timezone: 'Europe/Warsaw',
      slots: [{ weekday: 1, startMin, endMin: 1320 }],
      busyDates: [],
    });
    expect(fitOf([tue], a(1080))).toBe('full');
    expect(fitOf([tue], a(1110))).toBe('none');
  });

  const kyivTue: AvailabilityDto = {
    timezone: 'Europe/Kyiv',
    slots: [{ weekday: 1, startMin: 1140, endMin: 1380 }],
    busyDates: [],
  };
  const fourWeeks = [
    occ('2026-12-01T17:00:00Z', 240),
    occ('2026-12-08T17:00:00Z', 240),
    occ('2026-12-15T17:00:00Z', 240),
    occ('2026-12-22T17:00:00Z', 240),
  ];

  it('partial when at least half fit, none when fewer', () => {
    expect(fitOf(fourWeeks, kyivTue)).toBe('full');
    expect(fitOf(fourWeeks, { ...kyivTue, busyDates: ['2026-12-01', '2026-12-08'] })).toBe(
      'partial',
    );
    expect(
      fitOf(fourWeeks, {
        ...kyivTue,
        busyDates: ['2026-12-01', '2026-12-08', '2026-12-15'],
      }),
    ).toBe('none');
  });

  it('busy date excludes the session', () => {
    expect(fitOf([tue], { ...kyivTue, busyDates: ['2026-12-01'] })).toBe('none');
  });

  it('session over midnight fits two adjoining intervals', () => {
    // Пт 2026-12-04 22:00 – Сб 02:00 Kyiv.
    const s = occ('2026-12-04T20:00:00Z', 240);
    const a: AvailabilityDto = {
      timezone: 'Europe/Kyiv',
      slots: [
        { weekday: 4, startMin: 1200, endMin: 1440 },
        { weekday: 5, startMin: 0, endMin: 180 },
      ],
      busyDates: [],
    };
    expect(fitOf([s], a)).toBe('full');
    expect(fitOf([s], { ...a, slots: [a.slots[0]!] })).toBe('none');
    expect(fitOf([s], { ...a, busyDates: ['2026-12-05'] })).toBe('none');
  });

  it('wraps Sunday -> Monday', () => {
    // Нд 2026-12-06 22:00 – Пн 02:00 Kyiv.
    const s = occ('2026-12-06T20:00:00Z', 240);
    const sun = { weekday: 6 as const, startMin: 1320, endMin: 1440 };
    const a: AvailabilityDto = {
      timezone: 'Europe/Kyiv',
      slots: [sun, { weekday: 0, startMin: 0, endMin: 120 }],
      busyDates: [],
    };
    expect(fitOf([s], a)).toBe('full');
    expect(fitOf([s], { ...a, slots: [sun] })).toBe('none');
  });

  it('crosses midnight only in the player zone', () => {
    // 20:00–23:30 Kyiv (+2) = Пн 22:00 – Вт 01:30 Asia/Dubai (+4).
    const s = occ('2026-11-30T18:00:00Z', 210);
    const a: AvailabilityDto = {
      timezone: 'Asia/Dubai',
      slots: [
        { weekday: 0, startMin: 1260, endMin: 1440 },
        { weekday: 1, startMin: 0, endMin: 120 },
      ],
      busyDates: [],
    };
    expect(fitOf([s], a)).toBe('full');
    expect(
      fitOf([s], {
        ...a,
        slots: [a.slots[0]!, { weekday: 1, startMin: 0, endMin: 60 }],
      }),
    ).toBe('none');
  });

  it('session ending exactly at midnight needs only the same day', () => {
    const s = occ('2026-12-01T18:00:00Z', 240); // 20:00–24:00 Kyiv
    expect(
      fitOf([s], {
        timezone: 'Europe/Kyiv',
        slots: [{ weekday: 1, startMin: 1200, endMin: 1440 }],
        busyDates: ['2026-12-02'],
      }),
    ).toBe('full');
  });

  it('unmerged adjacent slots still count as one interval', () => {
    expect(
      fitOf([tue], {
        timezone: 'Europe/Kyiv',
        slots: [
          { weekday: 1, startMin: 1140, endMin: 1260 },
          { weekday: 1, startMin: 1260, endMin: 1380 },
        ],
        busyDates: [],
      }),
    ).toBe('full');
  });

  it('empty occurrence list -> none', () => {
    expect(fitOf([], kyivTue)).toBe('none');
  });
});

describe('availabilityInputSchema', () => {
  const base = { timezone: 'Europe/Kyiv', busyDates: [] as string[] };
  it('rejects non-30-minute steps', () => {
    expect(
      availabilityInputSchema.safeParse({
        ...base,
        slots: [{ weekday: 0, startMin: 15, endMin: 120 }],
      }).success,
    ).toBe(false);
  });
  it('rejects overlapping intervals', () => {
    expect(
      availabilityInputSchema.safeParse({
        ...base,
        slots: [
          { weekday: 0, startMin: 600, endMin: 780 },
          { weekday: 0, startMin: 720, endMin: 840 },
        ],
      }).success,
    ).toBe(false);
  });
  it('rejects start >= end and out-of-range values', () => {
    for (const slot of [
      { weekday: 0, startMin: 600, endMin: 600 },
      { weekday: 0, startMin: 0, endMin: 1470 },
      { weekday: 7, startMin: 0, endMin: 60 },
    ]) {
      expect(availabilityInputSchema.safeParse({ ...base, slots: [slot] }).success).toBe(false);
    }
  });
  it('sorts and merges adjacent intervals, dedupes busy dates', () => {
    const r = availabilityInputSchema.parse({
      timezone: 'Europe/Kyiv',
      busyDates: ['2026-12-05', '2026-12-01', '2026-12-05'],
      slots: [
        { weekday: 2, startMin: 0, endMin: 60 },
        { weekday: 0, startMin: 720, endMin: 840 },
        { weekday: 0, startMin: 600, endMin: 720 },
      ],
    });
    expect(r.slots).toEqual([
      { weekday: 0, startMin: 600, endMin: 840 },
      { weekday: 2, startMin: 0, endMin: 60 },
    ]);
    expect(r.busyDates).toEqual(['2026-12-01', '2026-12-05']);
  });
  it('rejects invalid timezone and busy dates', () => {
    expect(
      availabilityInputSchema.safeParse({ ...base, timezone: 'Nope/Zone', slots: [] }).success,
    ).toBe(false);
    expect(
      availabilityInputSchema.safeParse({ ...base, busyDates: ['2026-02-30'], slots: [] }).success,
    ).toBe(false);
  });
});

describe('availabilityUpdateSchema (PUT /api/me/availability)', () => {
  it('ignores a timezone in the body (read-only) and normalizes', () => {
    const r = availabilityUpdateSchema.parse({
      timezone: 'Asia/Tokyo',
      busyDates: ['2026-12-05', '2026-12-05'],
      slots: [
        { weekday: 0, startMin: 720, endMin: 840 },
        { weekday: 0, startMin: 600, endMin: 720 },
      ],
    });
    expect(r).toEqual({
      slots: [{ weekday: 0, startMin: 600, endMin: 840 }],
      busyDates: ['2026-12-05'],
    });
  });
  it('still rejects overlaps', () => {
    expect(
      availabilityUpdateSchema.safeParse({
        busyDates: [],
        slots: [
          { weekday: 0, startMin: 600, endMin: 780 },
          { weekday: 0, startMin: 720, endMin: 840 },
        ],
      }).success,
    ).toBe(false);
  });
});

describe('changeTimezoneSchema', () => {
  it('accepts IANA zones only, no extra keys', () => {
    expect(changeTimezoneSchema.safeParse({ timezone: 'America/New_York' }).success).toBe(true);
    expect(changeTimezoneSchema.safeParse({ timezone: 'Nope/Zone' }).success).toBe(false);
    expect(changeTimezoneSchema.safeParse({}).success).toBe(false);
    expect(changeTimezoneSchema.safeParse({ timezone: 'UTC', x: 1 }).success).toBe(false);
  });
});

describe('availabilityFit — busyIntervals (game busy time)', () => {
  const kyivTue: AvailabilityDto = {
    timezone: 'Europe/Kyiv',
    slots: [{ weekday: 1, startMin: 1140, endMin: 1380 }],
    busyDates: [],
  };
  const busy = (startIso: string, minutes: number) => occ(startIso, minutes);

  it('a session overlapping a busy interval does not fit', () => {
    expect(fitOf([tue], kyivTue, [])).toBe('full');
    expect(fitOf([tue], kyivTue, [busy('2026-12-01T19:00:00Z', 60)])).toBe('none');
    // Інтервал повністю охоплює сесію.
    expect(fitOf([tue], kyivTue, [busy('2026-12-01T16:00:00Z', 600)])).toBe('none');
  });

  it('touching intervals (end === start) do not overlap', () => {
    expect(fitOf([tue], kyivTue, [busy('2026-12-01T21:00:00Z', 60)])).toBe('full');
    expect(fitOf([tue], kyivTue, [busy('2026-12-01T16:00:00Z', 60)])).toBe('full');
  });

  it('counts towards partial like busy dates', () => {
    const two = [tue, occ('2026-12-08T17:00:00Z', 240)];
    expect(fitOf(two, kyivTue, [busy('2026-12-08T18:00:00Z', 30)])).toBe('partial');
  });
});

describe('busy and unmarked time', () => {
  const cal = (c: Partial<AvailabilityDto>): AvailabilityDto => ({
    timezone: 'Europe/Kyiv',
    slots: [],
    busyDates: [],
    ...c,
  });
  const at = (weekday: 0 | 1 | 6, startMin: number, endMin: number) => ({
    weekday,
    startMin,
    endMin,
  });
  // `tue` — вт 19:00–23:00 за Києвом.
  const kind = (c: Partial<AvailabilityDto>, o = tue) =>
    classifySegments(daySegments(o, c.timezone ?? 'Europe/Kyiv'), weekCalendar(cal(c)));

  it('free only when the whole session is inside; any busy minute is busy; the rest is unmarked', () => {
    expect(kind({ slots: [at(1, 1140, 1380)] })).toBe('free');
    expect(kind({ slots: [at(1, 1140, 1350)] })).toBe('unmarked');
    expect(kind({})).toBe('unmarked');
    expect(kind({ busySlots: [at(1, 1350, 1440)] })).toBe('busy');
    expect(kind({ slots: [at(1, 1140, 1350)], busySlots: [at(1, 1350, 1380)] })).toBe('busy');
    // Лише торкається.
    expect(kind({ slots: [at(1, 1140, 1380)], busySlots: [at(1, 1380, 1440)] })).toBe('free');
    expect(kind({ busySlots: [at(1, 1080, 1140), at(0, 1140, 1380)] })).toBe('unmarked');
    expect(kind({ slots: [at(1, 1140, 1380)], busyDates: ['2026-12-01'] })).toBe('busy');
  });

  it('busy time is in the player zone and works across midnight and Sunday → Monday', () => {
    // 19:00 Київ = 12:00 Нью-Йорк.
    const ny = { timezone: 'America/New_York' };
    expect(kind({ ...ny, busySlots: [at(1, 1140, 1380)] })).toBe('unmarked');
    expect(kind({ ...ny, busySlots: [at(1, 900, 930)] })).toBe('busy');
    // Нд 22:00 → пн 02:00 за Києвом.
    const night = occ('2026-12-06T20:00:00Z', 240);
    expect(kind({ busySlots: [at(0, 0, 60)] }, night)).toBe('busy');
    expect(kind({ busySlots: [at(0, 120, 180)] }, night)).toBe('unmarked');
    expect(kind({ slots: [at(6, 1320, 1440), at(0, 0, 120)] }, night)).toBe('free');
  });

  it('unmarked sessions fit only with the flag; busy ones never do', () => {
    const next = occ('2026-12-08T17:00:00Z', 240);
    const c = cal({ busySlots: [at(0, 0, 60)] });
    expect(availabilityFit([tue], c)).toEqual({ fit: 'none', unmarked: false });
    expect(availabilityFit([tue], c, [], { includeUnmarked: true })).toEqual({
      fit: 'full',
      unmarked: true,
    });
    const blocked = [{ start: next.start, end: next.end }];
    expect(availabilityFit([tue, next], c, blocked, { includeUnmarked: true })).toEqual({
      fit: 'partial',
      unmarked: true,
    });
    const busy = cal({ busySlots: [at(1, 1140, 1200)] });
    expect(availabilityFit([tue], busy, [], { includeUnmarked: true })).toEqual({
      fit: 'none',
      unmarked: false,
    });
    const free = cal({ slots: [at(1, 1140, 1380)] });
    expect(availabilityFit([tue], free, [], { includeUnmarked: true })).toEqual({
      fit: 'full',
      unmarked: false,
    });
  });

  it('schemas: busySlots optional, merged, never overlapping the free ones', () => {
    const base = { busyDates: [], slots: [at(1, 600, 720)] };
    expect(availabilityUpdateSchema.parse(base)).not.toHaveProperty('busySlots');
    expect(
      availabilityUpdateSchema.parse({
        ...base,
        busySlots: [at(1, 780, 840), at(1, 720, 780)],
      }).busySlots,
    ).toEqual([at(1, 720, 840)]);
    for (const bad of [
      [at(1, 690, 780)],
      [at(1, 600, 720)],
      [at(0, 600, 660), at(0, 630, 690)],
      [at(0, 600, 615)],
    ]) {
      expect(availabilityUpdateSchema.safeParse({ ...base, busySlots: bad }).success).toBe(false);
      expect(
        availabilityInputSchema.safeParse({ ...base, timezone: 'UTC', busySlots: bad }).success,
      ).toBe(false);
    }
  });

  it('subtractSlots cuts, splits and drops', () => {
    expect(subtractSlots([at(1, 600, 900)], [at(1, 660, 720), at(0, 600, 900)])).toEqual([
      at(1, 600, 660),
      at(1, 720, 900),
    ]);
    expect(subtractSlots([at(1, 600, 900)], [at(1, 570, 660), at(1, 840, 900)])).toEqual([
      at(1, 660, 840),
    ]);
    expect(subtractSlots([at(1, 600, 900)], [at(1, 0, 1440)])).toEqual([]);
    expect(subtractSlots([at(1, 600, 900)], [at(1, 900, 960)])).toEqual([at(1, 600, 900)]);
  });
});

describe('calendar contracts', () => {
  it('settings patch: boolean only, strict', () => {
    expect(calendarSettingsPatchSchema.safeParse({ calendarAutoBusy: false }).success).toBe(true);
    expect(calendarSettingsPatchSchema.safeParse({ calendarAutoBusy: 'no' }).success).toBe(false);
    expect(calendarSettingsPatchSchema.safeParse({}).success).toBe(false);
    expect(calendarSettingsPatchSchema.safeParse({ calendarAutoBusy: true, x: 1 }).success).toBe(
      false,
    );
  });

  it('game-busy query: ISO instants, from < to, span ≤ 93 days', () => {
    const ok = gameBusyQuerySchema.safeParse({
      from: '2026-12-01T00:00:00Z',
      to: '2026-12-31T00:00:00Z',
    });
    expect(ok.success && ok.data.from instanceof Date).toBe(true);
    expect(gameBusyQuerySchema.safeParse({ from: '2026-12-01' }).success).toBe(false);
    expect(
      gameBusyQuerySchema.safeParse({ from: '2026-12-02T00:00:00Z', to: '2026-12-01T00:00:00Z' })
        .success,
    ).toBe(false);
    expect(
      gameBusyQuerySchema.safeParse({ from: '2026-01-01T00:00:00Z', to: '2026-06-01T00:00:00Z' })
        .success,
    ).toBe(false);
  });
});

describe('special days (one date replaces the typical week)', () => {
  const base: AvailabilityDto = {
    timezone: 'Europe/Kyiv',
    slots: [{ weekday: 1, startMin: 1140, endMin: 1380 }],
    busyDates: [],
  };
  const tue1 = occ('2026-12-01T17:00:00Z', 240);
  const tue2 = occ('2026-12-08T17:00:00Z', 240);

  it('a special day overrides only its own date, both ways', () => {
    const busyOn8th: AvailabilityDto = {
      ...base,
      days: [{ date: '2026-12-08', slots: [], busySlots: [{ startMin: 1200, endMin: 1260 }] }],
    };
    expect(fitOf([tue1], busyOn8th)).toBe('full');
    expect(fitOf([tue2], busyOn8th)).toBe('none');
    const unknownOn8th: AvailabilityDto = {
      ...base,
      days: [{ date: '2026-12-08', slots: [], busySlots: [] }],
    };
    expect(availabilityFit([tue2], unknownOn8th, [], { includeUnmarked: true })).toEqual({
      fit: 'full',
      unmarked: true,
    });
    // Середа зазвичай невідомо, але 2026-12-02 позначена вільною.
    const wed = occ('2026-12-02T17:00:00Z', 240);
    expect(fitOf([wed], base)).toBe('none');
    expect(
      fitOf([wed], {
        ...base,
        days: [{ date: '2026-12-02', slots: [{ startMin: 1080, endMin: 1440 }], busySlots: [] }],
      }),
    ).toBe('full');
  });

  it('a session past midnight checks each date by its own rules', () => {
    const late = occ('2026-12-01T20:00:00Z', 240); // вт 22:00 – ср 02:00 Київ
    const cal = weekCalendar({
      ...base,
      slots: [{ weekday: 1, startMin: 1260, endMin: 1440 }],
      days: [{ date: '2026-12-02', slots: [{ startMin: 0, endMin: 180 }], busySlots: [] }],
    });
    expect(classifySegments(daySegments(late, 'Europe/Kyiv'), cal)).toBe('free');
  });

  it('PUT schema: days are optional, sorted, merged; overlaps and duplicates refused', () => {
    expect(availabilityUpdateSchema.parse({ slots: [], busyDates: [] })).not.toHaveProperty('days');
    expect(
      availabilityUpdateSchema.parse({
        slots: [],
        busyDates: [],
        days: [
          { date: '2026-12-09', slots: [], busySlots: [] },
          {
            date: '2026-12-08',
            slots: [
              { startMin: 1200, endMin: 1260 },
              { startMin: 1140, endMin: 1200 },
            ],
            busySlots: [],
          },
        ],
      }).days,
    ).toEqual([
      { date: '2026-12-08', slots: [{ startMin: 1140, endMin: 1260 }], busySlots: [] },
      { date: '2026-12-09', slots: [], busySlots: [] },
    ]);
    const day = (slots: object[], busySlots: object[], date = '2026-12-08') => ({
      slots: [],
      busyDates: [],
      days: [{ date, slots, busySlots }],
    });
    expect(
      availabilityUpdateSchema.safeParse(
        day([{ startMin: 1140, endMin: 1260 }], [{ startMin: 1200, endMin: 1290 }]),
      ).success,
    ).toBe(false);
    expect(
      availabilityUpdateSchema.safeParse({
        slots: [],
        busyDates: [],
        days: [
          { date: '2026-12-08', slots: [], busySlots: [] },
          { date: '2026-12-08', slots: [], busySlots: [] },
        ],
      }).success,
    ).toBe(false);
    expect(availabilityUpdateSchema.safeParse(day([{ startMin: 10, endMin: 60 }], [])).success).toBe(
      false,
    );
  });
});
