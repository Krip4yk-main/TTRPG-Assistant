import { Injectable, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import type { PublicConfigDto } from '@nri/shared';
import { firstValueFrom, timeout } from 'rxjs';

/** Поки конфіг не завантажено (або запит не вдався) — усе вимкнено. */
const EMPTY: PublicConfigDto = {
  telegramBotUsername: null,
  providers: { telegram: false, google: false, discord: false },
};

const textOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

const isBool = (v: unknown): v is boolean => typeof v === 'boolean';

/**
 * Перевірка форми відповіді вручну: рантайм-імпорт схеми з `@nri/shared` затягнув би zod і весь
 * спільний код у початковий бандл (удвічі більший), а тут потрібні лише типи.
 */
function parsePublicConfig(raw: unknown): PublicConfigDto {
  const r = raw as Partial<PublicConfigDto> | null;
  const p = r?.providers;
  const name = r?.telegramBotUsername;
  if (
    !p ||
    !isBool(p.telegram) ||
    !isBool(p.google) ||
    !isBool(p.discord) ||
    !(name === null || (typeof name === 'string' && name !== ''))
  ) {
    throw new Error('bad public config');
  }
  // Канал нових ігор (План 34): старий бекенд ключів не знає — тоді вимкнено. Посилання — лише https.
  const url = r?.gamesChannelUrl;
  const email = r?.contactEmail;
  return {
    telegramBotUsername: name,
    providers: { telegram: p.telegram, google: p.google, discord: p.discord },
    // Вхід по OpenID (План 41): старий бекенд ключа не знає — віджет.
    telegramOidc: r?.telegramOidc === true,
    gamesChannelEnabled: r?.gamesChannelEnabled === true,
    unlistedGames: r?.unlistedGames === true,
    gamesChannelUrl: typeof url === 'string' && /^https:\/\//.test(url) ? url : null,
    contactEmail: typeof email === 'string' && /^[^\s@?&]+@[^\s@?&]+$/.test(email) ? email : null,
    // Партнери (План 82): старий бекенд ключа не знає — посилання немає.
    partners: r?.partners === true,
    shopKit: r?.shopKit === true,
    clubs: r?.clubs === true,
    events: r?.events === true,
    venues: r?.venues === true,
    poster: r?.poster === true,
    widgets: r?.widgets === true,
    sponsorBlock: r?.sponsorBlock === true,
    conventions: r?.conventions === true,
    gameExchange: r?.gameExchange === true,
    owner: {
      name: textOrNull(r?.owner?.name),
      address: textOrNull(r?.owner?.address),
      phone: textOrNull(r?.owner?.phone),
    },
  };
}

/**
 * Публічні налаштування з бекенду (`GET /api/public-config`): ім'я Telegram-бота й увімкнені
 * способи входу. Завантажуються на старті без блокування першого рендера; сторінка входу
 * чекає на них через `publicConfigGuard`. Невдалий запит нічого не ламає — способи входу
 * лишаються вимкненими, наступний `ensureLoaded()` пробує знову.
 */
@Injectable({ providedIn: 'root' })
export class PublicConfigStore {
  private readonly http = inject(HttpClient);
  private readonly state = signal<PublicConfigDto>(EMPTY);
  private readonly loadedFlag = signal(false);
  private readonly failedFlag = signal(false);
  private loading: Promise<void> | null = null;

  readonly loaded = this.loadedFlag.asReadonly();
  /** Остання спроба завантаження не вдалась (бекенд недоступний чи відповів не так). */
  readonly failed = this.failedFlag.asReadonly();
  /** Ім'я бота для Login Widget; порожній рядок — Telegram вимкнено. */
  readonly telegramBotUsername = computed(() => this.state().telegramBotUsername ?? '');
  readonly telegramLogin = computed(() => this.state().providers.telegram);
  /** Вхід через Telegram перенаправленням, без віджета. */
  readonly telegramOidc = computed(() => this.state().telegramOidc === true);
  readonly googleLogin = computed(() => this.state().providers.google);
  readonly discordLogin = computed(() => this.state().providers.discord);
  /** Telegram-канал нових ігор налаштовано: майстер бачить галочку «Показати в каналі». */
  readonly gamesChannelEnabled = computed(() => this.state().gamesChannelEnabled === true);
  /** Сервер знає «Приховати із загального пошуку» (старий — ні: поля не показуємо й не шлемо). */
  readonly unlistedGames = computed(() => this.state().unlistedGames === true);
  /** Посилання на канал для підвалу й «Про проєкт»; `null` — немає. */
  readonly gamesChannelUrl = computed(() => this.state().gamesChannelUrl ?? null);

  /** Публічний email для звернень (умови, політика); `null` — не задано. */
  readonly contactEmail = computed(() => this.state().contactEmail ?? null);
  /** Є партнери на сайті: посилання «Партнери» в підвалі (План 82). */
  readonly partners = computed(() => this.state().partners === true);
  /** Є крамниці-партнери: сторінка гри показує «Що потрібно для гри» (План 83). */
  readonly shopKit = computed(() => this.state().shopKit === true);
  /** Є клуби з живою співпрацею (План 84): «Мої клуби» в меню, розділ «Клуб» у формі гри. */
  readonly clubs = computed(() => this.state().clubs === true);
  /** Є ігротеки (План 85): «Ігротеки» в підвалі. */
  readonly events = computed(() => this.state().events === true);
  /** Є заклади (План 86): розділ «Заклад» у формі офлайн-гри. */
  readonly venues = computed(() => this.state().venues === true);
  /** Є «Афіша» (План 88): «Афіша» в підвалі, кнопка на «Моїх клубах». */
  readonly poster = computed(() => this.state().poster === true);
  /** Є «Віджет» (План 89): кнопка «Віджет» на «Моїх клубах». */
  readonly widgets = computed(() => this.state().widgets === true);
  /** Є «Спонсор» (План 90): блок на пошуку ігор і абзац у політиці. */
  readonly sponsorBlock = computed(() => this.state().sponsorBlock === true);
  /** Є «Конвент» (План 91): кнопка «Конвенти» на «Моїх клубах». */
  readonly conventions = computed(() => this.state().conventions === true);
  /** Є «Обмін іграми» (План 93): галочка у формі гри, блок чужих ігор у пошуку. */
  readonly gameExchange = computed(() => this.state().gameExchange === true);
  /** Реквізити власника з налаштувань сервера. */
  readonly owner = computed(() => this.state().owner ?? null);

  /** Дочікується успішного завантаження (повторює спробу, якщо попередня не вдалась). */
  ensureLoaded(): Promise<void> {
    if (this.loadedFlag()) return Promise.resolve();
    this.loading ??= this.fetch().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private async fetch(): Promise<void> {
    try {
      const raw = await firstValueFrom(
        this.http.get<unknown>('/api/public-config').pipe(timeout(10000)),
      );
      this.state.set(parsePublicConfig(raw));
      this.loadedFlag.set(true);
      this.failedFlag.set(false);
    } catch {
      // Бекенд недоступний чи відповів не так: способи входу лишаються вимкненими.
      this.failedFlag.set(true);
    }
  }
}
