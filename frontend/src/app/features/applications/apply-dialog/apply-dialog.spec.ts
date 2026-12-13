import { LiveAnnouncer } from '@angular/cdk/a11y';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideRouter } from '@angular/router';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import type { ApplicationDto, MeDto } from '@nri/shared';
import { AuthStore } from '../../../core/auth/auth.store';
import { CatalogStore } from '../../../core/catalog/catalog.store';
import { Subject } from 'rxjs';
import { SocketService } from '../../../core/realtime/socket.service';
import { ThemeService } from '../../../theming/theme.service';
import { browserTimeZone, formatDateTime, formatTime } from '../../../core/i18n/dates';
import { ApplyDialog, type ApplyDialogData } from './apply-dialog';
import { TEST_NOW } from '../../../../testing/test-now';

const data: ApplyDialogData = {
  gameId: 7,
  title: 'Туман над Дніпром',
  warningSlugs: ['violence'],
  customWarnings: ['Павуки'],
  questions: ['Який у вас досвід?'],
};

const created: ApplicationDto = {
  id: 55,
  gameId: 7,
  status: 'pending',
  message: null,
  answers: ['Багато'],
  questions: null,
  constraints: [],
  cancelReason: null,
  createdAt: '2026-11-25T10:00:00.000Z',
  decidedAt: null,
  membership: null,
};

describe('ApplyDialog', () => {
  let fixture: ComponentFixture<ApplyDialog>;
  let http: HttpTestingController;
  let close: ReturnType<typeof vi.fn>;
  let ref: { close: ReturnType<typeof vi.fn>; disableClose?: boolean };
  let el: HTMLElement;
  let announce: ReturnType<typeof vi.fn>;
  /** Ефекти дизайну: справжній ThemeService покритий своїм спеком (вимкнення, тайм-аут). */
  let themes: {
    preloadEffect: ReturnType<typeof vi.fn>;
    playEffect: ReturnType<
      typeof vi.fn<(name: string, source: HTMLElement, onStart?: () => void) => Promise<void>>
    >;
  };

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  it('warns about a blocked player only when the game says so', async () => {
    await create({ ...data, blockedPlayer: true });
    expect(el.querySelector('#apply-blocked-player')!.textContent).toContain(
      'games.details.blockedPlayer',
    );
    TestBed.resetTestingModule();
    await create();
    expect(el.querySelector('#apply-blocked-player')).toBeNull();
  });

  async function create(d: ApplyDialogData = data) {
    close = vi.fn();
    ref = { close };
    themes = { preloadEffect: vi.fn(), playEffect: vi.fn(async () => {}) };
    announce = vi.fn(async () => {});
    await TestBed.configureTestingModule({
      imports: [ApplyDialog],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideTranslateService(),
        provideRouter([{ path: '**', children: [] }]),
        { provide: MAT_DIALOG_DATA, useValue: d },
        { provide: MatDialogRef, useValue: ref },
        { provide: ThemeService, useValue: themes },
        { provide: LiveAnnouncer, useValue: { announce } },
        {
          provide: SocketService,
          useValue: {
            connect: vi.fn(),
            disconnect: vi.fn(),
            on: () => new Subject(),
            sessionLost$: new Subject(),
          },
        },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(ApplyDialog);
    el = fixture.nativeElement as HTMLElement;
    document.body.appendChild(el);
    await settle();
  }

  afterEach(() => {
    http.verify();
    el.remove();
  });

  const type = async (selector: string, value: string) => {
    const input = el.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await settle();
  };
  const accept = async () => {
    el.querySelector<HTMLInputElement>('.accept input[type="checkbox"]')!.click();
    await settle();
  };
  const submit = async () => {
    el.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await settle();
  };

  it('shows warnings as chips and the questions', async () => {
    await create();
    expect(el.querySelectorAll('nri-warning-chip')).toHaveLength(2);
    expect(el.textContent).toContain('Який у вас досвід?');
  });

  it('renders each question as a plain label tied to its field, not a floating mat-label', async () => {
    await create({ ...data, questions: ['Перше питання?', 'Друге питання?'] });
    const labels = el.querySelectorAll<HTMLLabelElement>('label.question');
    expect(labels).toHaveLength(2);
    expect(labels[1].textContent).toContain('Друге питання?');
    const area = el.querySelectorAll<HTMLTextAreaElement>('textarea.answer')[1];
    expect(labels[1].htmlFor).toBe(area.id);
    expect(el.querySelector('mat-form-field mat-label')?.textContent ?? '').not.toContain(
      'Перше питання?',
    );
  });

  it('marks each required question with a hidden «*» while the field is aria-required', async () => {
    await create({ ...data, questions: ['Перше питання?', 'Друге питання?'] });
    const labels = el.querySelectorAll<HTMLLabelElement>('label.question');
    for (const label of Array.from(labels)) {
      const mark = label.querySelector('.required-mark');
      expect(mark?.textContent).toBe('*');
      expect(mark?.getAttribute('aria-hidden')).toBe('true');
    }
    for (const area of Array.from(el.querySelectorAll('textarea.answer'))) {
      expect(area.getAttribute('aria-required')).toBe('true');
    }
  });

  describe('сервер старої версії (без `questions`)', () => {
    const url = '/api/games/7/applications';
    const unknownQuestions = {
      error: { code: 'VALIDATION', details: [{ code: 'unrecognized_keys', keys: ['questions'] }] },
    };
    const bad = { status: 400, statusText: 'Bad Request' };
    const send = async (d: ApplyDialogData) => {
      await create({ ...d, warningSlugs: [], customWarnings: [], questions: [] });
      await submit();
    };

    it('одна повторна спроба без `questions`; решта тіла — та сама', async () => {
      await send(data);
      const req = http.expectOne(url);
      expect(req.request.body.questions).toEqual([]);
      req.flush(unknownQuestions, bad);
      await settle();
      const retry = http.expectOne(url);
      const body = { ...(req.request.body as Record<string, unknown>) };
      delete body['questions'];
      expect(retry.request.body).toEqual(body);
      retry.flush(created, { status: 201, statusText: 'Created' });
      await settle();
      await vi.waitFor(() =>
        expect(close).toHaveBeenCalledWith({ status: 'applied', application: created }),
      );
    });

    it('повторна спроба лише одна: друга відмова — помилка', async () => {
      await send(data);
      http.expectOne(url).flush(unknownQuestions, bad);
      await settle();
      http.expectOne(url).flush(unknownQuestions, bad);
      await settle();
      http.expectNone(url);
      expect(el.textContent).toContain('errors.VALIDATION');
      expect(close).not.toHaveBeenCalled();
    });

    it('інша помилка перевірки чи код — без повторної спроби', async () => {
      await send(data);
      http
        .expectOne(url)
        .flush(
          { error: { code: 'VALIDATION', details: [{ code: 'too_big', path: ['message'] }] } },
          bad,
        );
      await settle();
      http.expectNone(url);
      expect(el.textContent).toContain('errors.VALIDATION');
    });
  });

  it('QUESTIONS_CHANGED: нові питання, відповіді на незмінені лишаються, решта полів — теж', async () => {
    await create({ ...data, questions: ['Перше?', 'Друге?', 'Третє?'] });
    await accept();
    const areas = () => [...el.querySelectorAll<HTMLTextAreaElement>('textarea.answer')];
    const fill = async (i: number, v: string) => {
      const a = areas()[i]!;
      a.value = v;
      a.dispatchEvent(new Event('input'));
      await settle();
    };
    await fill(0, 'А1');
    await fill(1, 'А2');
    await fill(2, 'А3');
    await type('textarea.message', 'Привіт!');
    el.querySelector<HTMLButtonElement>('button.add-constraint')!.click();
    await settle();
    await type('input.constraint', 'Без павуків');
    await submit();
    const req = http.expectOne('/api/games/7/applications');
    expect(req.request.body.questions).toEqual(['Перше?', 'Друге?', 'Третє?']);
    req.flush(
      {
        error: {
          code: 'QUESTIONS_CHANGED',
          details: { questions: ['Перше?', 'Нове?', 'Третє?'] },
        },
      },
      { status: 409, statusText: 'Conflict' },
    );
    await settle();
    expect(close).not.toHaveBeenCalled();
    expect(el.querySelector('.questions-changed')).not.toBeNull();
    expect(
      [...el.querySelectorAll('label.question')].map((l) => l.textContent!.replace('*', '').trim()),
    ).toEqual(['Перше?', 'Нове?', 'Третє?']);
    expect(areas().map((a) => a.value)).toEqual(['А1', '', 'А3']);
    expect(el.querySelector<HTMLTextAreaElement>('textarea.message')!.value).toBe('Привіт!');
    expect(el.querySelector<HTMLInputElement>('input.constraint')!.value).toBe('Без павуків');
    expect(el.querySelector<HTMLInputElement>('.accept input')!.checked).toBe(true);
    // Повторна відправка: нові питання, кнопка знову активна.
    await fill(0, 'А1 виправлена');
    await fill(1, 'Нова відповідь');
    await submit();
    const again = http.expectOne('/api/games/7/applications');
    expect(again.request.body.questions).toEqual(['Перше?', 'Нове?', 'Третє?']);
    expect(again.request.body.answers).toEqual(['А1 виправлена', 'Нова відповідь', 'А3']);
    again.flush(created, { status: 201, statusText: 'Created' });
    await settle();
  });

  it('no game safety info: no safety section', async () => {
    await create();
    expect(el.querySelector('section.safety')).toBeNull();
  });

  it('shows the game safety info briefly when the GM filled it', async () => {
    await create({
      ...data,
      safety: {
        tools: ['x_card'],
        lines: { slugs: [], custom: ['Павуки'] },
        veils: { slugs: ['gore'], custom: [] },
      },
    });
    const section = el.querySelector<HTMLElement>('section.safety')!;
    expect(section.textContent).toContain('games.safety.title');
    expect(section.textContent).toContain('games.safety.tool.x_card.label');
    expect(section.textContent).toContain('Павуки');
    expect(section.querySelector('[data-kind="veils"] nri-warning-chip')).not.toBeNull();
  });

  it('your limits are marked as visible to the GM only', async () => {
    await create();
    expect(el.querySelector('.private-note')!.textContent).toContain(
      'games.applications.apply.constraintsPrivate',
    );
  });

  it('cannot submit without accepting the warnings: no request, error next to the checkbox', async () => {
    await create();
    await type('textarea.answer', 'Багато');
    await submit();
    http.expectNone('/api/games/7/applications');
    const err = el.querySelector('.accept-error')!;
    expect(err.textContent).toContain('games.applications.apply.acceptRequired');
    expect(document.activeElement).toBe(el.querySelector('.accept input[type="checkbox"]'));
    expect(close).not.toHaveBeenCalled();
  });

  it('answers are required', async () => {
    await create();
    await accept();
    await submit();
    http.expectNone('/api/games/7/applications');
    expect(el.textContent).toContain('games.applications.apply.answerRequired');
  });

  it('submits once (double click guarded) and closes with the application', async () => {
    await create();
    await accept();
    await type('textarea.answer', 'Багато');
    await type('textarea.message', 'Привіт!');
    el.querySelector<HTMLButtonElement>('button.add-constraint')!.click();
    await settle();
    await type('input.constraint', 'Без павуків');
    await submit();
    await submit();
    const req = http.expectOne('/api/games/7/applications');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      warningsAccepted: true,
      answers: ['Багато'],
      questions: ['Який у вас досвід?'],
      message: 'Привіт!',
      constraints: ['Без павуків'],
    });
    req.flush(created, { status: 201, statusText: 'Created' });
    await settle();
    // Без ефекту дизайну (playEffect завершується одразу) — закривається одразу ж.
    await vi.waitFor(() =>
      expect(close).toHaveBeenCalledWith({ status: 'applied', application: created }),
    );
    // Ефект не грав — закриття не блокувалось, озвучує сама сторінка.
    expect(announce).not.toHaveBeenCalled();
    expect(ref.disableClose).toBeFalsy();
  });

  it('preloads the design «sent» effect when opened', async () => {
    await create();
    expect(themes.preloadEffect).toHaveBeenCalledWith('applicationSent');
    expect(themes.playEffect).not.toHaveBeenCalled();
  });

  it('on success plays the design effect once, then closes (no Escape while it plays)', async () => {
    await create();
    let finish!: () => void;
    themes.playEffect.mockImplementation((_name, _source, onStart) => {
      onStart?.();
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    });
    await accept();
    await type('textarea.answer', 'Багато');
    await submit();
    http
      .expectOne('/api/games/7/applications')
      .flush(created, { status: 201, statusText: 'Created' });
    await settle();
    expect(themes.playEffect).toHaveBeenCalledTimes(1);
    expect(themes.playEffect.mock.calls[0]![0]).toBe('applicationSent');
    expect(themes.playEffect.mock.calls[0]![1]).toBeInstanceOf(HTMLElement);
    expect(ref.disableClose).toBe(true);
    // Оверлей ефекту декоративний: про успіх повідомляє ввічливий live-регіон на старті.
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith('games.applications.apply.sent', 'polite');
    expect(close).not.toHaveBeenCalled();
    finish();
    await settle();
    expect(close).toHaveBeenCalledTimes(1);
    // Сторінка не озвучує своє повідомлення вдруге.
    expect(close).toHaveBeenCalledWith({
      status: 'applied',
      application: created,
      announced: true,
    });
  });

  it('while the effect plays, «Скасувати» is a no-op and the dialog is inert: it still closes with the success', async () => {
    await create();
    let finish!: () => void;
    themes.playEffect.mockImplementation((_name, _source, onStart) => {
      onStart?.();
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    });
    await accept();
    await type('textarea.answer', 'Багато');
    await submit();
    http
      .expectOne('/api/games/7/applications')
      .flush(created, { status: 201, statusText: 'Created' });
    await settle();
    const source = themes.playEffect.mock.calls[0]![1];
    expect(source.inert).toBe(true);
    const cancel = Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('common.cancel'),
    )!;
    cancel.click();
    await settle();
    expect(close).not.toHaveBeenCalled();
    finish();
    await settle();
    expect(close).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledWith({
      status: 'applied',
      application: created,
      announced: true,
    });
  });

  it('an API error plays no effect and keeps the form filled', async () => {
    await create();
    await accept();
    await type('textarea.answer', 'Багато');
    await submit();
    http
      .expectOne('/api/games/7/applications')
      .flush({ error: { code: 'GM_BLACKLISTED' } }, { status: 403, statusText: 'Forbidden' });
    await settle();
    expect(themes.playEffect).not.toHaveBeenCalled();
    expect(ref.disableClose).toBeFalsy();
    expect(el.querySelector<HTMLTextAreaElement>('textarea.answer')!.value).toBe('Багато');
    expect(close).not.toHaveBeenCalled();
  });

  it('a game without warnings needs no consent', async () => {
    await create({ ...data, warningSlugs: [], customWarnings: [], questions: [] });
    expect(el.querySelector('.accept')).toBeNull();
    await submit();
    const req = http.expectOne('/api/games/7/applications');
    expect(req.request.body).toEqual({
      warningsAccepted: false,
      answers: [],
      questions: [],
      message: null,
      constraints: [],
    });
    req.flush(created);
    await settle();
  });

  it('409 APPLICATION_EXISTS closes with the "already applied" state', async () => {
    await create();
    await accept();
    await type('textarea.answer', 'Багато');
    await submit();
    http
      .expectOne('/api/games/7/applications')
      .flush({ error: { code: 'APPLICATION_EXISTS' } }, { status: 409, statusText: 'Conflict' });
    await settle();
    expect(close).toHaveBeenCalledWith({ status: 'exists' });
  });

  it('other API errors are shown in the dialog and the form stays open', async () => {
    await create();
    await accept();
    await type('textarea.answer', 'Багато');
    await submit();
    http
      .expectOne('/api/games/7/applications')
      .flush({ error: { code: 'GM_BLACKLISTED' } }, { status: 403, statusText: 'Forbidden' });
    await settle();
    expect(el.querySelector('[role="alert"]')!.textContent).toContain('errors.GM_BLACKLISTED');
    expect(close).not.toHaveBeenCalled();
    expect(el.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
  });

  describe('409 APPLICATION_COOLDOWN', () => {
    // Лише `Date` — таймери Angular лишаються справжніми.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(TEST_NOW));
    });
    afterEach(() => vi.useRealTimers());

    async function cooldown(retryAt: string): Promise<string> {
      await create();
      const translate = TestBed.inject(TranslateService);
      translate.setTranslation('uk', {
        errors: { APPLICATION_COOLDOWN: 'Спробуйте після {{time}}.' },
      });
      translate.use('uk');
      await accept();
      await type('textarea.answer', 'Багато');
      await submit();
      http
        .expectOne('/api/games/7/applications')
        .flush(
          { error: { code: 'APPLICATION_COOLDOWN', details: { retryAt } } },
          { status: 409, statusText: 'Conflict' },
        );
      await settle();
      expect(close).not.toHaveBeenCalled();
      return el.querySelector('[role="alert"]')!.textContent!;
    }

    it('same day: only HH:mm in the viewer zone', async () => {
      const retryAt = new Date(TEST_NOW + 10 * 60_000).toISOString();
      const text = await cooldown(retryAt);
      const time = formatTime(retryAt, browserTimeZone());
      expect(time).toMatch(/^\d\d:\d\d$/);
      expect(text).toContain(`Спробуйте після ${time}.`);
    });

    it('another day (after a rejection): date and time', async () => {
      const retryAt = new Date(TEST_NOW + 23.5 * 3_600_000).toISOString();
      const text = await cooldown(retryAt);
      const when = formatDateTime(retryAt, browserTimeZone());
      expect(when).not.toBe(formatTime(retryAt, browserTimeZone()));
      expect(text).toContain(`Спробуйте після ${when}.`);
    });
  });

  it('409 APPLICATION_COOLDOWN without a valid retryAt falls back to «a bit later»', async () => {
    await create();
    await accept();
    await type('textarea.answer', 'Багато');
    await submit();
    http
      .expectOne('/api/games/7/applications')
      .flush(
        { error: { code: 'APPLICATION_COOLDOWN', details: {} } },
        { status: 409, statusText: 'Conflict' },
      );
    await settle();
    expect(el.querySelector('[role="alert"]')!.textContent).toContain(
      'games.applications.apply.cooldownSoon',
    );
  });

  it('409 SANCTION_ACTIVE explains the restriction with its end date and links to the details', async () => {
    await create();
    await accept();
    await type('textarea.answer', 'Багато');
    await submit();
    http.expectOne('/api/games/7/applications').flush(
      {
        error: {
          code: 'SANCTION_ACTIVE',
          details: { type: 'no_paid_apply', endsAt: '2026-12-02T10:00:00.000Z' },
        },
      },
      { status: 409, statusText: 'Conflict' },
    );
    await settle();
    const notice = el.querySelector('.sanction-active')!;
    expect(notice.getAttribute('role')).toBe('alert');
    expect(notice.textContent).toContain('moderation.sanctionActive.no_paid_apply');
    expect(notice.textContent).toContain('moderation.sanctionActive.until');
    expect(notice.textContent).not.toContain('errors.SANCTION_ACTIVE');
    const link = notice.querySelector<HTMLAnchorElement>('a')!;
    expect(link.getAttribute('href')).toBe('/my-sanctions');
    expect(close).not.toHaveBeenCalled();
    // Перехід до подробиць закриває діалог (інакше сторінка відкрилася б під ним).
    link.click();
    await settle();
    expect(close).toHaveBeenCalledWith();
  });

  it('409 SANCTION_ACTIVE without an end date says the restriction is permanent', async () => {
    await create();
    await accept();
    await type('textarea.answer', 'Багато');
    await submit();
    http.expectOne('/api/games/7/applications').flush(
      {
        error: { code: 'SANCTION_ACTIVE', details: { type: 'application_limit', endsAt: null } },
      },
      { status: 409, statusText: 'Conflict' },
    );
    await settle();
    const text = el.querySelector('.sanction-active')!.textContent!;
    expect(text).toContain('moderation.sanctionActive.application_limit');
    expect(text).toContain('moderation.sanctionActive.forever');
  });

  it('constraints: at most 10', async () => {
    await create();
    const add = el.querySelector<HTMLButtonElement>('button.add-constraint')!;
    for (let i = 0; i < 10; i++) {
      add.click();
      await settle();
    }
    expect(el.querySelectorAll('input.constraint')).toHaveLength(10);
    expect(add.disabled).toBe(true);
  });

  describe('список готових обмежень', () => {
    const rows = () =>
      [...el.querySelectorAll<HTMLInputElement>('input.constraint')].map((i) => i.value);
    const openList = async () => {
      el.querySelector<HTMLElement>('.constraint-picker .mat-mdc-select-trigger')!.click();
      await settle();
    };
    const closeList = async () => {
      document.querySelector<HTMLElement>('.cdk-overlay-backdrop')!.click();
      await settle();
    };
    const options = () => [...document.querySelectorAll<HTMLElement>('mat-option')];
    const pick = async (text: string) => {
      options()
        .find((o) => o.textContent!.trim() === text)!
        .click();
      await settle();
    };
    const org = (k: string) => `games.applications.apply.preset.${k}`;
    const withCatalog = async () => {
      await create();
      const loaded = TestBed.inject(CatalogStore).load();
      http.expectOne('/api/catalog').flush({
        systems: [],
        genres: [],
        contentWarnings: [{ id: 1, slug: 'phobias' }],
      });
      await loaded;
      TestBed.inject(TranslateService).setTranslation('uk', {
        warnings: { phobias: { label: 'Фобії' } },
        games: { applications: { apply: { presetAvoid: 'Уникати: {{topic}}' } } },
      });
      TestBed.inject(TranslateService).use('uk');
      await settle();
    };

    it('тема стає рядком «Уникати: …», який можна дописати й надіслати', async () => {
      await withCatalog();
      await openList();
      expect(document.querySelectorAll('mat-optgroup')).toHaveLength(2);
      await pick('Фобії');
      await pick(org('noCamera'));
      // Поки список відкрито, діалог не змінює висоти.
      expect(rows()).toEqual([]);
      await closeList();
      expect(rows()).toEqual(['Уникати: Фобії', org('noCamera')]);
      await type('input.constraint', 'Уникати: Фобії, павуки');
      await accept();
      await type('textarea.answer', 'Багато');
      await submit();
      const req = http.expectOne('/api/games/7/applications');
      expect((req.request.body as { constraints: string[] }).constraints).toEqual([
        'Уникати: Фобії, павуки',
        org('noCamera'),
      ]);
      req.flush(created);
      await settle();
    });

    it('зняття позначки прибирає лише свій рядок, ✕ знімає позначку', async () => {
      await create();
      await openList();
      await pick(org('noCamera'));
      await pick(org('late'));
      await closeList();
      expect(rows()).toEqual([org('noCamera'), org('late')]);
      await openList();
      await pick(org('noCamera'));
      await closeList();
      expect(rows()).toEqual([org('late')]);
      el.querySelector<HTMLButtonElement>('button.remove-constraint')!.click();
      await settle();
      expect(rows()).toEqual([]);
      await openList();
      expect(options().some((o) => o.getAttribute('aria-selected') === 'true')).toBe(false);
    });

    it('спершу заповнює порожній рядок і не дублює написане вручну', async () => {
      await create();
      const add = el.querySelector<HTMLButtonElement>('button.add-constraint')!;
      add.click();
      await settle();
      await type('input.constraint', org('late'));
      add.click();
      await settle();
      await openList();
      await pick(org('late'));
      await pick(org('breaks'));
      await closeList();
      expect(rows()).toEqual([org('late'), org('breaks')]);
    });

    it('за 10 рядків необрані пункти неактивні', async () => {
      await create();
      const add = el.querySelector<HTMLButtonElement>('button.add-constraint')!;
      for (let i = 0; i < 9; i++) add.click();
      await settle();
      for (const [i, input] of el
        .querySelectorAll<HTMLInputElement>('input.constraint')
        .entries()) {
        input.value = `Своє ${i}`;
        input.dispatchEvent(new Event('input'));
      }
      await openList();
      await pick(org('breaks'));
      const disabled = options().filter((o) => o.getAttribute('aria-disabled') === 'true');
      expect(disabled).toHaveLength(options().length - 1);
      await closeList();
      expect(rows()).toHaveLength(10);
    });
  });

  it('my limits: button is hidden without saved limits', async () => {
    await create();
    expect(el.querySelector('button.insert-my-limits')).toBeNull();
  });

  it('my limits: appends without duplicates, never submits automatically', async () => {
    await create();
    TestBed.inject(AuthStore).setMe({
      id: 1,
      status: 'active',
      timezone: 'Europe/Kyiv',
      myLimits: ['Без павуків', 'Без крові'],
      defaultView: 'player',
    } as unknown as MeDto);
    await settle();
    el.querySelector<HTMLButtonElement>('button.add-constraint')!.click();
    await settle();
    await type('input.constraint', 'Без павуків');
    el.querySelector<HTMLButtonElement>('button.insert-my-limits')!.click();
    await settle();
    el.querySelector<HTMLButtonElement>('button.insert-my-limits')!.click();
    await settle();
    const values = [...el.querySelectorAll<HTMLInputElement>('input.constraint')].map(
      (i) => i.value,
    );
    expect(values).toEqual(['Без павуків', 'Без крові']);
    // Перший клік додав одну межу, другий — нічого; обидва озвучені.
    expect(announce).toHaveBeenNthCalledWith(1, 'myLimits.inserted', 'polite');
    expect(announce).toHaveBeenCalledTimes(2);
    http.expectNone('/api/games/7/applications');
    expect(close).not.toHaveBeenCalled();
  });

  it('my limits: fills empty rows first instead of leaving blank required ones', async () => {
    await create();
    TestBed.inject(AuthStore).setMe({
      id: 1,
      status: 'active',
      timezone: 'Europe/Kyiv',
      myLimits: ['Без павуків', 'Без крові'],
      defaultView: 'player',
    } as unknown as MeDto);
    await settle();
    el.querySelector<HTMLButtonElement>('button.add-constraint')!.click();
    await settle();
    el.querySelector<HTMLButtonElement>('button.insert-my-limits')!.click();
    await settle();
    const values = [...el.querySelectorAll<HTMLInputElement>('input.constraint')].map(
      (i) => i.value,
    );
    expect(values).toEqual(['Без павуків', 'Без крові']);
    expect(announce).toHaveBeenCalledWith('myLimits.inserted', 'polite');
  });

  it.each([
    [false, false],
    [true, true],
    [undefined, true],
  ])('my limits: згода %s → кнопка %s (без поля — старий бекенд)', async (limitsConsent, shown) => {
    await create();
    TestBed.inject(AuthStore).setMe({
      id: 1,
      status: 'active',
      timezone: 'Europe/Kyiv',
      myLimits: ['Без павуків'],
      limitsConsent,
      defaultView: 'player',
    } as unknown as MeDto);
    await settle();
    expect(el.querySelector('button.insert-my-limits') !== null).toBe(shown);
  });
});
