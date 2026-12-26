import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import type { TimePollDto } from '@nri/shared';
import { TimePollPage } from './time-poll-page';
import { readTimePollKeys, writeTimePollKeys } from './time-poll-store';

const TOKEN = 'abcdefghijklmnop';
const poll = (answers: TimePollDto['answers'] = []): TimePollDto => ({
  token: TOKEN,
  title: 'Срібна гавань',
  timezone: 'Europe/Kyiv',
  startDate: '2026-12-05',
  days: 2,
  fromHour: 18,
  toHour: 20,
  answers,
  expiresAt: '2027-01-06T00:00:00.000Z',
});

describe('TimePollPage', () => {
  afterEach(() => localStorage.clear());

  async function open(p: TimePollDto, created?: string) {
    await TestBed.configureTestingModule({
      imports: [TimePollPage],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(TimePollPage);
    fixture.componentRef.setInput('token', TOKEN);
    if (created) fixture.componentRef.setInput('created', created);
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne(`/api/time-polls/${TOKEN}`).flush(p);
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const cells = () => [...el.querySelectorAll<HTMLButtonElement>('button.cell')];
    return { fixture, el, http, cells };
  }

  it('сітка: години × дні, числа — скільки можуть; найкращий час з іменами', async () => {
    const { el, cells } = await open(
      poll([
        { id: 1, name: 'Марта', cells: [0, 2] },
        { id: 2, name: 'Ігор', cells: [2] },
      ]),
    );
    expect(el.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(cells()).toHaveLength(4);
    // Рядок 18:00: день 1 (клітинка 0) і день 2 (клітинка 2).
    expect(cells().map((c) => c.textContent!.trim())).toEqual(['1', '2', '', '']);
    expect(el.querySelector('ol.best li')!.textContent).toContain('Марта, Ігор');
  });

  it('«Збережіть групу» (План 69): гостю — вхід із поверненням до гри на найкращий час', async () => {
    const { el } = await open(poll([{ id: 1, name: 'Марта', cells: [2] }]));
    const cta = el.querySelector<HTMLAnchorElement>('.save-group a.to-game')!;
    expect(el.querySelector('.save-group')!.textContent).toContain('timePoll.saveGroup.title');
    expect(cta.textContent).toContain('timePoll.saveGroup.login');
    const href = new URL(cta.href);
    expect(href.pathname).toBe('/login');
    expect(href.searchParams.get('returnTo')).toBe('/games/new?start=2026-12-06T18%3A00');
  });

  it('без відповідей — без заклику створити гру', async () => {
    const { el } = await open(poll());
    expect(el.querySelector('.save-group')).toBeNull();
  });

  it('дотик на телефоні позначає годину, навіть коли Safari каже, що click — «mouse»', async () => {
    const { cells, fixture } = await open(poll());
    const pointer = (type: string, pointerType: string) => {
      const e = new MouseEvent(type, { bubbles: true, button: 0, detail: 1 });
      Object.defineProperty(e, 'pointerType', { value: pointerType });
      return e;
    };
    // Дотик (iPhone): pointerdown — touch, а click — «mouse» з detail 1.
    cells()[0]!.dispatchEvent(pointer('pointerdown', 'touch'));
    cells()[0]!.dispatchEvent(pointer('click', 'mouse'));
    fixture.detectChanges();
    expect(cells()[0]!.getAttribute('aria-pressed')).toBe('true');
    // Миша: позначає pointerdown, click не перемикає вдруге.
    cells()[1]!.dispatchEvent(pointer('pointerdown', 'mouse'));
    cells()[1]!.dispatchEvent(pointer('click', 'mouse'));
    fixture.detectChanges();
    expect(cells()[1]!.getAttribute('aria-pressed')).toBe('true');
  });

  it('своя відповідь: позначити, назватися, зберегти; ключ лишається в браузері', async () => {
    const { el, http, cells, fixture } = await open(poll());
    cells()[1]!.click();
    fixture.detectChanges();
    expect(cells()[1]!.getAttribute('aria-pressed')).toBe('true');
    const name = el.querySelector<HTMLInputElement>('input[autocomplete=nickname]')!;
    name.value = 'Юля';
    name.dispatchEvent(new Event('input'));
    el.querySelector<HTMLButtonElement>('.save')!.click();
    const req = http.expectOne((r) => r.method === 'POST');
    expect(req.request.body).toEqual({ name: 'Юля', cells: [2] });
    req.flush({ id: 7, key: 'k'.repeat(32) });
    await new Promise((r) => setTimeout(r));
    http.expectOne(`/api/time-polls/${TOKEN}`).flush(poll([{ id: 7, name: 'Юля', cells: [2] }]));
    await fixture.whenStable();
    expect(readTimePollKeys(TOKEN)).toEqual({ answerId: 7, answerKey: 'k'.repeat(32) });
    // Хто відповів на чуже опитування — заклик зробити своє.
    fixture.detectChanges();
    expect(el.querySelector('a.to-own')!.getAttribute('href')).toBe('/time');
  });

  it('заклик «своє опитування» — не до відповіді й не творцю', async () => {
    const { el } = await open(poll());
    expect(el.querySelector('a.to-own')).toBeNull();
    TestBed.resetTestingModule();
    writeTimePollKeys(TOKEN, { adminKey: 'a'.repeat(32), answerId: 1, answerKey: 'b'.repeat(32) });
    const again = await open(poll([{ id: 1, name: 'Я', cells: [0] }]));
    expect(again.el.querySelector('a.to-own')).toBeNull();
  });

  it('без імені не зберігає; видаляти можна лише своє, творець — усе', async () => {
    writeTimePollKeys(TOKEN, { answerId: 1, answerKey: 'a'.repeat(32) });
    const { el, http, fixture } = await open(
      poll([
        { id: 1, name: 'Марта', cells: [0] },
        { id: 2, name: 'Ігор', cells: [1] },
      ]),
    );
    expect(el.querySelectorAll('.remove-answer')).toHaveLength(1);
    expect(el.querySelector('.remove-poll')).toBeNull();
    const name = el.querySelector<HTMLInputElement>('input[autocomplete=nickname]')!;
    expect(name.value).toBe('Марта');
    name.value = ' ';
    name.dispatchEvent(new Event('input'));
    el.querySelector<HTMLButtonElement>('.save')!.click();
    fixture.detectChanges();
    http.expectNone((r) => r.method !== 'GET');
    expect(el.querySelector('[role=alert]')!.textContent).toContain('timePoll.nameRequired');
  });

  it('«Готово, ви автор» — лише в браузері автора; ?created=1 прибирається з адреси', async () => {
    writeTimePollKeys(TOKEN, { adminKey: 'k'.repeat(32) });
    const author = await open(poll(), '1');
    expect(author.el.textContent).toContain('timePoll.createdNote');
    TestBed.resetTestingModule();
    localStorage.clear();
    // Те саме посилання з адресного рядка — у друга, без ключа автора.
    const friend = await open(poll(), '1');
    expect(friend.el.textContent).not.toContain('timePoll.createdNote');
  });

  it('прибирає ?created=1 з адреси, не перезавантажуючи сторінку', async () => {
    const navigate = vi.spyOn(Router.prototype, 'navigate').mockResolvedValue(true);
    await open(poll(), '1');
    expect(navigate).toHaveBeenCalledWith([], {
      queryParams: { created: null },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
    navigate.mockRestore();
  });

  it('довге опитування гортається по тижнях; клітинки другого тижня мають свої номери', async () => {
    const { el, fixture, cells } = await open({ ...poll(), days: 10 });
    expect(el.querySelectorAll('thead th[scope=col]')).toHaveLength(1 + 7);
    expect(el.querySelector<HTMLButtonElement>('.page-prev')!.disabled).toBe(true);
    el.querySelector<HTMLButtonElement>('.page-next')!.click();
    fixture.detectChanges();
    expect(el.querySelectorAll('thead th[scope=col]')).toHaveLength(1 + 3);
    expect(el.querySelector<HTMLButtonElement>('.page-next')!.disabled).toBe(true);
    // День 8 (індекс 7), 18:00 — клітинка 7 × 2 годин = 14.
    expect(cells()[0]!.dataset['index']).toBe('14');
  });

  it('коротке опитування — без стрілок', async () => {
    const { el } = await open(poll());
    expect(el.querySelector('.week-nav')).toBeNull();
  });

  it('хибне посилання — пояснення й кнопка створити нове', async () => {
    await TestBed.configureTestingModule({
      imports: [TimePollPage],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(TimePollPage);
    fixture.componentRef.setInput('token', TOKEN);
    fixture.detectChanges();
    TestBed.inject(HttpTestingController)
      .expectOne(`/api/time-polls/${TOKEN}`)
      .flush({ error: { code: 'NOT_FOUND' } }, { status: 404, statusText: 'x' });
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[role=alert]')!.textContent).toContain('timePoll.gone');
    expect(el.querySelector('a[href="/time"]')).not.toBeNull();
  });
});
