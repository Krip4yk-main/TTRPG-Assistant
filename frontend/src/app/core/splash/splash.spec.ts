import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavigationEnd, NavigationError, Router, type Event } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { Subject, of } from 'rxjs';
import {
  SPLASH_FADE_MS,
  SPLASH_FADING_CLASS,
  SPLASH_ID,
  SPLASH_LOADING_CLASS,
  SPLASH_MAX_MS,
  Splash,
} from './splash';

describe('Splash (екран завантаження)', () => {
  let events: Subject<Event>;
  let stable: () => void;
  let fontsReady: () => void;
  let reduced: boolean;
  const root = document.documentElement;
  const splash = () => document.getElementById(SPLASH_ID);
  const host = () => document.querySelector('nri-root');
  const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
      setTimeout(() => cb(0), 0),
    );
    reduced = false;
    vi.stubGlobal('matchMedia', () => ({ matches: reduced }));
    events = new Subject<Event>();
    const whenStable = new Promise<void>((r) => (stable = r));
    const fonts = new Promise<void>((r) => (fontsReady = r));
    Object.defineProperty(document, 'fonts', { value: { ready: fonts }, configurable: true });
    root.classList.add(SPLASH_LOADING_CLASS);
    document.body.insertAdjacentHTML(
      'beforeend',
      `<div id="${SPLASH_ID}"></div><nri-root aria-busy="true"></nri-root>`,
    );
    TestBed.configureTestingModule({
      providers: [
        { provide: Router, useValue: { events } },
        { provide: ApplicationRef, useValue: { whenStable: () => whenStable } },
        { provide: TranslateService, useValue: { get: () => of('Завантаження…') } },
      ],
    });
  });

  afterEach(() => {
    splash()?.remove();
    host()?.remove();
    root.classList.remove(SPLASH_LOADING_CLASS, SPLASH_FADING_CLASS);
    delete (document as { fonts?: unknown }).fonts;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** Усе готово за `ms` від старту. */
  async function readyAfter(ms: number) {
    await vi.advanceTimersByTimeAsync(ms);
    events.next(new NavigationEnd(1, '/', '/'));
    await flush();
    stable();
    await flush();
    await vi.advanceTimersByTimeAsync(1);
    fontsReady();
    await flush();
  }

  it('the site stays hidden until navigation, stability and fonts are all done, then fades out', async () => {
    void TestBed.inject(Splash).hideWhenReady();
    await vi.advanceTimersByTimeAsync(300);
    events.next(new NavigationEnd(1, '/', '/'));
    await flush();
    expect(root.classList).toContain(SPLASH_LOADING_CLASS);
    stable();
    await flush();
    await vi.advanceTimersByTimeAsync(1);
    expect(root.classList).toContain(SPLASH_LOADING_CLASS);
    fontsReady();
    await flush();
    expect(root.classList).not.toContain(SPLASH_LOADING_CLASS);
    expect(root.classList).toContain(SPLASH_FADING_CLASS);
    expect(host()!.hasAttribute('aria-busy')).toBe(false);
    expect(splash()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(SPLASH_FADE_MS + 50);
    expect(splash()).toBeNull();
    expect(root.classList).not.toContain(SPLASH_FADING_CLASS);
  });

  it('ready quickly — removed at once without fading', async () => {
    void TestBed.inject(Splash).hideWhenReady();
    await readyAfter(0);
    expect(splash()).toBeNull();
    expect(root.classList).not.toContain(SPLASH_FADING_CLASS);
  });

  it('reduced motion — removed at once without fading', async () => {
    reduced = true;
    void TestBed.inject(Splash).hideWhenReady();
    await readyAfter(500);
    expect(splash()).toBeNull();
    expect(root.classList).not.toContain(SPLASH_FADING_CLASS);
  });

  it('a failed first navigation still shows the site', async () => {
    void TestBed.inject(Splash).hideWhenReady();
    await vi.advanceTimersByTimeAsync(10);
    events.next(new NavigationError(1, '/x', new Error('boom')));
    await flush();
    stable();
    await flush();
    await vi.advanceTimersByTimeAsync(1);
    fontsReady();
    await flush();
    expect(root.classList).not.toContain(SPLASH_LOADING_CLASS);
  });

  it('never waits longer than SPLASH_MAX_MS', async () => {
    void TestBed.inject(Splash).hideWhenReady();
    await vi.advanceTimersByTimeAsync(SPLASH_MAX_MS - 1);
    expect(root.classList).toContain(SPLASH_LOADING_CLASS);
    await vi.advanceTimersByTimeAsync(1);
    expect(root.classList).not.toContain(SPLASH_LOADING_CLASS);
  });

  it('a second call does nothing', async () => {
    const s = TestBed.inject(Splash);
    void s.hideWhenReady();
    await expect(s.hideWhenReady()).resolves.toBeUndefined();
    expect(root.classList).toContain(SPLASH_LOADING_CLASS);
  });
});
