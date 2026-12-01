import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import type { PlayAgainDto } from '@nri/shared';
import { PlayAgain } from './play-again';

describe('PlayAgain', () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<PlayAgain>;
  let el: HTMLElement;
  const url = '/api/games/7/play-again';
  const settle = async () => {
    await fixture.whenStable();
    await new Promise((r) => setTimeout(r));
    await fixture.whenStable();
  };

  async function open(dto: PlayAgainDto | null) {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(PlayAgain);
    fixture.componentRef.setInput('gameId', 7);
    el = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();
    const req = http.expectOne(url);
    if (dto) req.flush(dto);
    else req.flush(null, { status: 404, statusText: 'x' });
    await settle();
  }

  it('a player: wish and take it back', async () => {
    await open({ canWish: true, wished: false });
    const button = () => el.querySelector<HTMLButtonElement>('.wish')!;
    expect(button().getAttribute('aria-pressed')).toBe('false');
    button().click();
    await settle();
    const put = http.expectOne(url);
    expect(put.request.method).toBe('PUT');
    put.flush({ canWish: true, wished: true });
    await settle();
    expect(button().getAttribute('aria-pressed')).toBe('true');
    expect(el.textContent).toContain('playAgain.saved');
    button().click();
    await settle();
    const del = http.expectOne(url);
    expect(del.request.method).toBe('DELETE');
    del.flush(null, { status: 500, statusText: 'x' });
    await settle();
    expect(button().getAttribute('aria-pressed')).toBe('true');
    expect(el.textContent).toContain('playAgain.error');
  });

  it('the GM sees who wants and asks for a copy', async () => {
    await open({
      canWish: false,
      wished: false,
      wishers: [{ publicId: 'p1', nickname: 'Ада', avatarUrl: null }],
    });
    let cloned = 0;
    fixture.componentInstance.clone.subscribe(() => cloned++);
    expect(el.querySelector('.people')!.textContent).toContain('Ада');
    el.querySelector<HTMLButtonElement>('.again-clone')!.click();
    expect(cloned).toBe(1);
  });

  it.each([[{ canWish: false, wished: false }], [null]])('no panel: %j', async (dto) => {
    await open(dto);
    expect(el.querySelector('section')).toBeNull();
  });
});
