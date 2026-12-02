import { TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { GmRating } from './gm-rating';

describe('GmRating', () => {
  const render = async (inputs: Record<string, unknown>) => {
    TestBed.configureTestingModule({ providers: [provideTranslateService()] });
    const fixture = TestBed.createComponent(GmRating);
    for (const [k, v] of Object.entries(inputs)) fixture.componentRef.setInput(k, v);
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  };

  it('one decimal; the mark is only next to a rating', async () => {
    const el = await render({ value: 4.85, regulars: true });
    expect(el.querySelector('.gm-rating')!.textContent).toMatch(/4,[89]$/);
    expect(el.querySelector('.regulars')!.textContent).toContain('ratings.regulars.short');
  });

  it('the explanation is an (i) hint; inside an option — only for screen readers', async () => {
    const el = await render({ value: 4.2, regulars: true });
    const info = el.querySelector<HTMLButtonElement>('.regulars button.info')!;
    expect(info.getAttribute('aria-label')).toBe('ratings.regulars.info');
    expect(el.querySelector('.regulars .nri-visually-hidden')).toBeNull();
    TestBed.resetTestingModule();
    const plain = await render({ value: 4.2, regulars: true, hint: false });
    expect(plain.querySelector('button.info')).toBeNull();
    expect(plain.querySelector('.regulars .nri-visually-hidden')!.textContent).toContain(
      'ratings.regulars.hint',
    );
  });

  it('no mark without the flag or without a rating', async () => {
    expect((await render({ value: 4 })).querySelector('.regulars')).toBeNull();
    TestBed.resetTestingModule();
    const empty = await render({ value: null, regulars: true, showEmpty: true });
    expect(empty.querySelector('.regulars')).toBeNull();
  });
});
