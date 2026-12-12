import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideTranslateService } from '@ngx-translate/core';
import type { WeeklyDigestDto } from '@nri/shared';
import { AdminDigest } from './digest';

const digest: WeeklyDigestDto = {
  from: '2026-12-11T10:00:00.000Z',
  to: '2026-12-18T10:00:00.000Z',
  count: 1,
  text: 'Відкриті ігри на тиждень\n\n• Гра — D&D 5e\nhttps://x.example/games/1?utm_source=digest',
  games: [
    { id: 1, title: 'Гра' },
    { id: 7, title: 'Друга гра' },
  ],
};

describe('AdminDigest', () => {
  let fixture: ComponentFixture<AdminDigest>;
  let http: HttpTestingController;
  let el: HTMLElement;

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), provideTranslateService()],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AdminDigest);
    el = fixture.nativeElement;
    await settle();
  });
  afterEach(() => {
    http.verify();
    vi.unstubAllGlobals();
  });

  it('asks the server only on the button, shows the count and the text', async () => {
    expect(el.querySelector('textarea')).toBeNull();
    el.querySelector<HTMLButtonElement>('button.make')!.click();
    http.expectOne('/api/admin/digest').flush(digest);
    await settle();
    expect(el.querySelector('textarea')!.value).toBe(digest.text);
    expect(el.querySelector('h2')!.textContent).toContain('admin.digest.count');
    expect(el.querySelector('button.make')!.textContent).toContain('admin.digest.remake');
  });

  it('copies the text and says so', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    el.querySelector<HTMLButtonElement>('button.make')!.click();
    http.expectOne('/api/admin/digest').flush(digest);
    await settle();
    el.querySelector<HTMLButtonElement>('button.copy')!.click();
    await settle();
    expect(writeText).toHaveBeenCalledWith(digest.text);
    expect(el.querySelector('.nri-notice')!.textContent).toContain('admin.digest.copied');
  });

  it('game of the week: pick a game — its picture, a download link and a caption', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    el.querySelector<HTMLButtonElement>('button.make')!.click();
    http.expectOne('/api/admin/digest').flush(digest);
    await settle();
    expect(el.querySelector('.week-game')).not.toBeNull();
    expect(el.querySelector('.week-game img')).toBeNull();
    (fixture.componentInstance as unknown as { weekGame: { set(v: number): void } }).weekGame.set(
      7,
    );
    await settle();
    expect(el.querySelector('.week-game img')!.getAttribute('src')).toBe(
      '/api/og/games/7/week.png',
    );
    expect(el.querySelector('.week-game a.download')!.getAttribute('download')).toBe(
      'gra-tyzhnia-7.png',
    );
    el.querySelector<HTMLButtonElement>('button.copy-caption')!.click();
    await settle();
    expect(writeText).toHaveBeenCalledWith(
      `Гра тижня: Друга гра\n${location.origin}/games/7?utm_source=week`,
    );
    // Нова добірка без цієї гри — вибір скинуто.
    el.querySelector<HTMLButtonElement>('button.make')!.click();
    http.expectOne('/api/admin/digest').flush({ ...digest, games: [{ id: 1, title: 'Гра' }] });
    await settle();
    expect(el.querySelector('.week-game img')).toBeNull();
  });

  it('autopost: on with the last week, or off', async () => {
    el.querySelector<HTMLButtonElement>('button.make')!.click();
    http.expectOne('/api/admin/digest').flush({
      ...digest,
      autopost: { enabled: true, last: { week: '2026-12-14', state: 'posted', postedAt: null } },
    });
    await settle();
    const text = el.querySelector('.autopost')!.textContent!;
    expect(text).toContain('admin.digest.autopost.on');
    expect(text).toContain('admin.digest.autopost.last.posted');
    el.querySelector<HTMLButtonElement>('button.make')!.click();
    http
      .expectOne('/api/admin/digest')
      .flush({ ...digest, autopost: { enabled: false, last: null } });
    await settle();
    expect(el.querySelector('.autopost')!.textContent).toContain('admin.digest.autopost.off');
  });

  it('no games — no game of the week block', async () => {
    el.querySelector<HTMLButtonElement>('button.make')!.click();
    http.expectOne('/api/admin/digest').flush({ ...digest, count: 0, games: [] });
    await settle();
    expect(el.querySelector('.week-game')).toBeNull();
  });

  it('a failed request says why and keeps the button', async () => {
    el.querySelector<HTMLButtonElement>('button.make')!.click();
    http
      .expectOne('/api/admin/digest')
      .flush({ error: { code: 'X' } }, { status: 500, statusText: 'x' });
    await settle();
    expect(el.querySelector('[role="alert"]')!.textContent).toContain('admin.digest.failed');
    expect(el.querySelector<HTMLButtonElement>('button.make')!.disabled).toBe(false);
  });
  it('makes the image on its own button: preview and a download link; old blob URL is released', async () => {
    const create = vi.fn().mockReturnValueOnce('blob:one').mockReturnValueOnce('blob:two');
    const revoke = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }));
    expect(el.querySelector('img.preview')).toBeNull();
    el.querySelector<HTMLButtonElement>('button.make-image')!.click();
    http.expectOne('/api/admin/digest/image.png').flush(new Blob(['png'], { type: 'image/png' }));
    await settle();
    expect(el.querySelector<HTMLImageElement>('img.preview')!.src).toBe('blob:one');
    const link = el.querySelector<HTMLAnchorElement>('a.download')!;
    expect(link.getAttribute('href')).toBe('blob:one');
    expect(link.getAttribute('download')).toMatch(/^vidkryti-igry-\d{4}-\d{2}-\d{2}\.png$/);
    el.querySelector<HTMLButtonElement>('button.make-image')!.click();
    http.expectOne('/api/admin/digest/image.png').flush(new Blob(['png2'], { type: 'image/png' }));
    await settle();
    expect(revoke).toHaveBeenCalledWith('blob:one');
    expect(el.querySelector<HTMLImageElement>('img.preview')!.src).toBe('blob:two');
    fixture.destroy();
    expect(revoke).toHaveBeenCalledWith('blob:two');
  });

  it('says so when the image fails', async () => {
    el.querySelector<HTMLButtonElement>('button.make-image')!.click();
    http
      .expectOne('/api/admin/digest/image.png')
      .flush(new Blob([]), { status: 500, statusText: 'err' });
    await settle();
    expect(el.querySelector('.nri-alert')!.textContent).toContain('admin.digest.imageFailed');
    expect(el.querySelector('img.preview')).toBeNull();
  });
  it('closing the tab while the image loads creates no blob URL', async () => {
    const create = vi.fn().mockReturnValue('blob:x');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() }));
    el.querySelector<HTMLButtonElement>('button.make-image')!.click();
    const req = http.expectOne('/api/admin/digest/image.png');
    fixture.destroy();
    req.flush(new Blob(['png'], { type: 'image/png' }));
    await Promise.resolve();
    expect(create).not.toHaveBeenCalled();
  });
});
