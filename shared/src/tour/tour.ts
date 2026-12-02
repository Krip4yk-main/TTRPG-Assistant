/**
 * Навчання нового користувача (План 35): список кроків і чиста модель переходів. Без zod — сайт
 * бере звідси ключі й типи (схема дії — `tour-schema.ts`). Тексти, сторінки й якорі — на сайті.
 */
export const TOUR_ROLES = ['player', 'gm'] as const;
export type TourRole = (typeof TOUR_ROLES)[number];
/** Вибір на картці-вітанні: «Шукаю гру» / «Веду гру» / «І те, і те». */
export const TOUR_ROLE_CHOICES = ['player', 'gm', 'both'] as const;
export type TourRoleChoice = (typeof TOUR_ROLE_CHOICES)[number];

/**
 * Кроки в порядку показу. Змінилась суть кроку — `version` + 1 (для тих, хто його бачив, стане
 * «новим»). Для однієї ролі — не більше 7 карток разом із вітанням; для «І те, і те» — не більше
 * 10 кроків після вітання. `welcome` (вибір ролі) побаченим кроком не рахується й «новим» не буває.
 */
export const TOUR_STEPS = [
  { key: 'welcome', role: 'common', version: 1 },
  { key: 'search', role: 'player', version: 1 },
  { key: 'gameCard', role: 'player', version: 1 },
  { key: 'myGames', role: 'player', version: 1 },
  { key: 'calendar', role: 'player', version: 3 },
  { key: 'viewSwitch', role: 'gm', version: 1 },
  { key: 'createGame', role: 'gm', version: 1 },
  { key: 'applications', role: 'gm', version: 1 },
  { key: 'sessions', role: 'gm', version: 1 },
  { key: 'notifications', role: 'common', version: 1 },
  { key: 'profile', role: 'common', version: 1 },
] as const satisfies readonly { key: string; role: 'common' | TourRole; version: number }[];
export type TourStepKey = (typeof TOUR_STEPS)[number]['key'];
export interface TourStepDef {
  key: TourStepKey;
  role: 'common' | TourRole;
  version: number;
}
export const TOUR_WELCOME = 'welcome' satisfies TourStepKey;

export const TOUR_STATUSES = ['new', 'active', 'postponed', 'done', 'declined'] as const;
export type TourStatus = (typeof TOUR_STATUSES)[number];
/** На скільки переносить «Перенести» (і обірваний показ). */
export const TOUR_POSTPONE_MS = 24 * 60 * 60 * 1000;
/**
 * Через скільки після відмови чи обірваного без сліду показу — одноразове нагадування (перейшли на
 * іншу сторінку сайту — одразу).
 */
export const TOUR_REMIND_MS = 24 * 60 * 60 * 1000;
/** Закрито вкладку: стільки показ ще продовжується (перезавантаження, вхід), далі — нагадування. */
export const TOUR_TAB_REMIND_MS = 10 * 60 * 1000;

/** Стан на акаунті (`users.tour`); `null` замість стану — навчання саме не відкривається. */
export interface TourState {
  role: TourRoleChoice | null;
  /** Показані кроки з версіями (без `welcome`). */
  seen: Partial<Record<TourStepKey, number>>;
  status: TourStatus;
  /**
   * Коли показати знову (ISO). Ставиться й під час показу: вкладка зникла, не встигнувши
   * «Перенести», — те саме, що перенесено; інша вкладка до того часу навчання не відкриє.
   */
  postponedUntil: string | null;
  /** Кроки показу, зокрема відхиленого (щоб продовжити); `null` — ще вітання або показу немає. */
  run: TourStepKey[] | null;
  /** Найдальший показаний крок показу: звідси продовжуємо. */
  step: TourStepKey | null;
  /** Рядок-пропозицію навчання іншої ролі вже вирішено. */
  offeredOtherRole: boolean;
  /** Коли відмовились чи пішли, не відповівши (ISO); свідоме «Перенести» його прибирає. */
  leftAt?: string;
  /** Пішли разом із вкладкою: показ ще може продовжитись. */
  leftTab?: true;
  /** Коли вперше пройдено до кінця (ISO). */
  finishedAt?: string;
  /** Про непройдене навчання вже нагадано (раз назавжди). */
  reminded?: true;
}

export type TourAction =
  /** Вибір ролі на вітанні. */
  | { type: 'start'; role: TourRoleChoice }
  /** Картку кроку показано (зокрема `welcome`); невідомий ключ нічого не змінює. */
  | { type: 'see'; key: string }
  | { type: 'postpone' }
  /** Пішли, не відповівши: інша сторінка сайту або (`tab`) закрита чи перезавантажена вкладка. */
  | { type: 'leave'; tab?: true }
  | { type: 'decline' }
  | { type: 'finish' }
  | { type: 'reset' }
  /** Продовжити відхилене чи перенесене з місця, де зупинились. */
  | { type: 'resume' }
  | { type: 'startNew' }
  | { type: 'startRole'; role: TourRole }
  | { type: 'dismissRoleOffer' };

/** `GET /api/me/tour` і відповідь `POST /api/me/tour` `{ action }`. Час — лише серверний. */
export interface TourDto {
  state: TourState | null;
  /** Кроки поточного показу по порядку; порожньо — показувати нічого. */
  steps: TourStepKey[];
  /** З якого з `steps` почати (продовжити). */
  step: TourStepKey | null;
  /** Відкрити саме при заході на головну. */
  due: boolean;
  /** «Продовжити навчання» в налаштуваннях; старий бекенд ключа не знає. */
  canResume?: boolean;
  /** «Показати нове» в налаштуваннях. */
  hasNew: boolean;
  /** «Навчання для гравця/майстра» в налаштуваннях. */
  roleTraining: TourRole[];
  /** Навчання якої ролі запропонувати рядком (раз). */
  roleOffer: TourRole | null;
  serverNow: string;
}

type Steps = readonly TourStepDef[];

/** Стан щойно зареєстрованого. */
export function newTour(): TourState {
  return {
    role: null,
    seen: {},
    status: 'new',
    postponedUntil: null,
    run: null,
    step: null,
    offeredOtherRole: false,
  };
}

const isFinished = (s: TourState) => s.status === 'done' || s.status === 'declined';

/** Кроки вибраних ролей разом зі спільними, без вітання. */
function stepsOf(role: TourRoleChoice, steps: Steps): TourStepDef[] {
  return steps.filter(
    (s) => s.key !== TOUR_WELCOME && (s.role === 'common' || role === 'both' || s.role === role),
  );
}

/** Лише власні кроки ролі. */
const ownSteps = (role: TourRole, steps: Steps) => steps.filter((s) => s.role === role);

/**
 * Збережене значення → стан. Не стан (зіпсоване, інша форма) — `null`; прибрані з сайту кроки
 * відкидаються, крок показу, якого вже немає, — перший непобачений.
 */
export function parseTour(raw: unknown, steps: Steps = TOUR_STEPS): TourState | null {
  if (!isRecord(raw)) return null;
  const { role, seen, status, postponedUntil, run, step, offeredOtherRole } = raw;
  const iso = (v: unknown) => typeof v === 'string' && !Number.isNaN(Date.parse(v));
  if (!oneOf(TOUR_STATUSES, status) || !isRecord(seen)) return null;
  if (role !== null && !oneOf(TOUR_ROLE_CHOICES, role)) return null;
  const cleanSeen: TourState['seen'] = {};
  for (const { key } of steps) {
    const v = Object.hasOwn(seen, key) ? seen[key] : undefined;
    if (key !== TOUR_WELCOME && Number.isInteger(v) && (v as number) > 0) {
      cleanSeen[key] = v as number;
    }
  }
  const state: TourState = {
    role,
    seen: cleanSeen,
    status,
    postponedUntil: iso(postponedUntil) ? (postponedUntil as string) : null,
    run: null,
    step: null,
    offeredOtherRole: offeredOtherRole === true,
    ...(iso(raw['leftAt']) ? { leftAt: raw['leftAt'] as string } : {}),
    ...(iso(raw['leftAt']) && raw['leftTab'] === true ? { leftTab: true } : {}),
    ...(iso(raw['finishedAt']) ? { finishedAt: raw['finishedAt'] as string } : {}),
    ...(raw['reminded'] === true ? { reminded: true } : {}),
  };
  if (status === 'done' || status === 'new' || role === null || !Array.isArray(run)) return state;
  const keys = steps.map((s) => s.key).filter((k) => run.includes(k));
  if (!keys.some((k) => k !== TOUR_WELCOME)) {
    // Від показу нічого не лишилось: закінчено, а не вітання наново.
    if (status === 'declined') return state;
    return { ...state, status: 'done', postponedUntil: null };
  }
  state.run = keys;
  state.step = keys.find((k) => k === step) ?? firstUnseen(keys, cleanSeen);
  return state;
}

/** Кроки поточного показу; до вибору ролі — вітання. */
export function nextTourSteps(state: TourState | null): TourStepKey[] {
  if (!state || isFinished(state)) return [];
  return state.run ?? [TOUR_WELCOME];
}

/** Непобачені чи змінені кроки ролей людини. */
function unseenSteps(state: TourState, steps: Steps): TourStepKey[] {
  if (!state.role) return [];
  return stepsOf(state.role, steps)
    .filter((s) => (state.seen[s.key] ?? 0) < s.version)
    .map((s) => s.key);
}

/** Чи є що «Показати нове»: лише тому, хто бачив хоч один крок. */
export function hasNewTour(state: TourState | null, steps: Steps = TOUR_STEPS): boolean {
  if (!state || Object.keys(state.seen).length === 0) return false;
  return unseenSteps(state, steps).length > 0;
}

/** Чи відкривати саме: новому — одразу, перенесеному чи обірваному — коли минув строк. */
export function isTourDue(state: TourState | null, now: Date): boolean {
  if (!state || isFinished(state)) return false;
  return state.postponedUntil === null || Date.parse(state.postponedUntil) <= now.getTime();
}

/**
 * Показ, який можна продовжити з налаштувань: відхилений, перенесений чи обірваний; давня відмова
 * місця не зберегла — з першого непобаченого. Немає — `null`.
 */
function resumable(state: TourState | null, steps: Steps): Pick<TourState, 'run' | 'step'> | null {
  if (!state || state.status === 'new' || state.status === 'done') return null;
  const { run, step, role, seen, status } = state;
  if (run || status !== 'declined') return { run, step };
  const keys = role ? unseenSteps(state, steps) : [];
  if (!role || keys.length === 0 || Object.keys(seen).length === 0) return null;
  const all = stepsOf(role, steps).map((s) => s.key);
  return { run: [TOUR_WELCOME, ...all], step: firstUnseen(all, seen) };
}

/** Чи є що продовжити з місця, де зупинились. */
export const canResumeTour = (state: TourState | null, steps: Steps = TOUR_STEPS): boolean =>
  resumable(state, steps) !== null;

/** Навчання колись пройдено до кінця (старий стан часу не має — тоді всі кроки ролі побачено). */
export function isTourPassed(state: TourState | null, steps: Steps = TOUR_STEPS): boolean {
  if (!state) return false;
  if (state.finishedAt) return true;
  const { role, seen } = state;
  return state.status === 'done' && !!role && stepsOf(role, steps).every((s) => seen[s.key]);
}

/** Пішли на іншу сторінку, не відповівши, — нагадати одразу (раз назавжди). */
export function isTourLeft(state: TourState | null, steps: Steps = TOUR_STEPS): boolean {
  return (
    !!state?.leftAt &&
    !state.leftTab &&
    state.status === 'postponed' &&
    !state.reminded &&
    !isTourPassed(state, steps)
  );
}

/**
 * Чи час нагадати про непройдене навчання: відмовились або пішли, не відповівши (зокрема показ
 * обірвався), і минула доба. Свідомо перенесене й те, якого ще не показували, — ні.
 */
export function isTourReminderDue(
  state: TourState | null,
  now: Date,
  steps: Steps = TOUR_STEPS,
): boolean {
  if (!state || state.reminded || isTourPassed(state, steps)) return false;
  // Давня відмова (до цієї позначки) часу не має.
  const left = state.leftAt
    ? Date.parse(state.leftAt) + (state.leftTab ? TOUR_TAB_REMIND_MS : TOUR_REMIND_MS) <=
      now.getTime()
    : state.status === 'declined';
  if (state.status === 'declined') return left;
  if (state.status === 'postponed') return !!state.leftAt && left;
  return state.status === 'active' && isTourDue(state, now);
}

/** Ролі, навчання яких ще не пройдено, крім єдиної власної (її дочитують «Показати нове»). */
export function tourRoleTraining(state: TourState | null, steps: Steps = TOUR_STEPS): TourRole[] {
  if (!state?.role) return [];
  return TOUR_ROLES.filter(
    (r) => state.role !== r && ownSteps(r, steps).some((s) => !state.seen[s.key]),
  );
}

/** Іншу роль пропонуємо рядком раз, після пройденого (чи відхиленого) навчання своєї. */
export function tourRoleOffer(state: TourState | null, steps: Steps = TOUR_STEPS): TourRole | null {
  if (!state || state.offeredOtherRole || state.role === 'both' || !isFinished(state)) return null;
  return tourRoleTraining(state, steps)[0] ?? null;
}

/**
 * Застосовує дію. Повтор і чужий порядок (дві вкладки, запізнілий запит) безпечні: закінчене
 * навчання наново відкривають лише `reset`, `resume`, `startNew`, `startRole`; крок назад не йде («Назад» —
 * справа сайту). Без змін повертає той самий об'єкт.
 */
export function applyTour(
  state: TourState | null,
  action: TourAction,
  now: Date,
  steps: Steps = TOUR_STEPS,
): TourState | null {
  if (action.type === 'reset') {
    return {
      ...newTour(),
      offeredOtherRole: state?.offeredOtherRole ?? false,
      ...(state?.finishedAt ? { finishedAt: state.finishedAt } : {}),
      ...(state?.reminded ? { reminded: true } : {}),
    };
  }
  if (!state) return state;
  const until = new Date(now.getTime() + TOUR_POSTPONE_MS).toISOString();
  const show = (run: TourStepKey[], patch: Partial<TourState> = {}): TourState => ({
    ...stayed(state),
    status: 'active',
    postponedUntil: until,
    run,
    step: run[0] ?? null,
    ...patch,
  });
  switch (action.type) {
    case 'start': {
      if (isFinished(state)) return state;
      // Роль міняє лише показ, що почався з вітання (повернулись «Назад» і вибрали іншу).
      if (state.run && (state.run[0] !== TOUR_WELCOME || state.role === action.role)) return state;
      const keys = stepsOf(action.role, steps).map((s) => s.key);
      return show([TOUR_WELCOME, ...keys], {
        role: action.role,
        step: firstUnseen(keys, state.seen),
      });
    }
    case 'see':
      return see(state, action.key, now, until, steps);
    case 'postpone':
      return isFinished(state)
        ? state
        : { ...stayed(state), status: 'postponed', postponedUntil: until };
    case 'leave':
      // Вже перенесене (свідомо — теж) запізнілий відхід не міняє.
      // Відхід із вкладкою, після якого показ продовжився, — не відповідь: діє новий.
      if (
        isFinished(state) ||
        (state.status === 'postponed' && !state.leftTab && !isTourDue(state, now))
      ) {
        return state;
      }
      return {
        ...stayed(state),
        status: 'postponed',
        postponedUntil: until,
        leftAt: now.toISOString(),
        ...(action.tab ? { leftTab: true as const } : {}),
      };
    case 'decline':
    case 'finish': {
      if (isFinished(state)) return state;
      const { run, seen } = state;
      const passed = action.type === 'finish' && !!run?.every((k) => k === TOUR_WELCOME || seen[k]);
      return {
        ...stayed(state),
        ...(action.type === 'decline' ? { leftAt: now.toISOString() } : {}),
        ...(passed && !state.finishedAt ? { finishedAt: now.toISOString() } : {}),
        status: action.type === 'finish' ? 'done' : 'declined',
        postponedUntil: null,
        // Відхилене можна продовжити з того самого місця.
        ...(action.type === 'finish' ? { run: null, step: null } : {}),
      };
    }
    case 'resume': {
      const place = resumable(state, steps);
      if (!place || (state.status === 'active' && !isTourDue(state, now))) return state;
      return { ...stayed(state), ...place, status: 'active', postponedUntil: until };
    }
    case 'startNew':
      return hasNewTour(state, steps) ? show(unseenSteps(state, steps)) : state;
    case 'startRole': {
      const { role } = action;
      const keys = ownSteps(role, steps).map((s) => s.key);
      const { run } = state;
      if (
        run &&
        !isFinished(state) &&
        run.length === keys.length &&
        keys.every((k) => run.includes(k))
      ) {
        // Те саме навчання вже йде (чи перенесене) — продовжуємо.
        return state.status === 'active' ? state : show(keys, { step: state.step });
      }
      if (!tourRoleTraining(state, steps).includes(role)) return state;
      return show(keys, {
        role: 'both',
        offeredOtherRole: true,
        step: firstUnseen(keys, state.seen),
      });
    }
    case 'dismissRoleOffer':
      return state.offeredOtherRole ? state : { ...state, offeredOtherRole: true };
  }
}

/** Людина повернулась чи відповіла: вона вже не «пішла». */
function stayed(state: TourState): TourState {
  const next = { ...state };
  delete next.leftAt;
  delete next.leftTab;
  return next;
}

function see(state: TourState, rawKey: string, now: Date, until: string, steps: Steps): TourState {
  const def = steps.find((s) => s.key === rawKey);
  if (!def) return state;
  const { key, version } = def;
  const finished = isFinished(state);
  // Крок не з поточного показу — із застарілої вкладки; у закінченому — запізнілий, рахуємо.
  if (!finished && !nextTourSteps(state).includes(key)) return state;
  const seen =
    key === TOUR_WELCOME || (state.seen[key] ?? 0) >= version
      ? state.seen
      : { ...state.seen, [key]: version };
  if (finished) return seen === state.seen ? state : { ...state, seen };
  const at = (k: TourStepKey | null) => (k ? (state.run?.indexOf(k) ?? -1) : -1);
  const step = at(key) > at(state.step) ? key : state.step;
  // Перенесене (зокрема в іншій вкладці) лишається перенесеним, доки строк не минув; пішли разом
  // із вкладкою, а картку показано знову — показ триває.
  if (state.status === 'postponed' && !state.leftTab && !isTourDue(state, now)) {
    return seen === state.seen && step === state.step ? state : { ...state, seen, step };
  }
  return { ...stayed(state), seen, step, status: 'active', postponedUntil: until };
}

export function tourDto(state: TourState | null, now: Date, steps: Steps = TOUR_STEPS): TourDto {
  const show = nextTourSteps(state);
  return {
    state,
    steps: show,
    step: (show.length ? state?.step : null) ?? show[0] ?? null,
    due: isTourDue(state, now),
    canResume: canResumeTour(state, steps),
    hasNew: hasNewTour(state, steps),
    roleTraining: tourRoleTraining(state, steps),
    roleOffer: tourRoleOffer(state, steps),
    serverNow: now.toISOString(),
  };
}

function firstUnseen(keys: TourStepKey[], seen: TourState['seen']): TourStepKey | null {
  const own = keys.filter((k) => k !== TOUR_WELCOME);
  return own.find((k) => !seen[k]) ?? own[0] ?? null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function oneOf<T extends string>(values: readonly T[], v: unknown): v is T {
  return (values as readonly unknown[]).includes(v);
}
