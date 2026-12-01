import { TestBed } from '@angular/core/testing';
import { AvatarFace } from './avatar-face';

describe('AvatarFace', () => {
  async function setup(url: string | null, letter: string | null) {
    const f = TestBed.createComponent(AvatarFace);
    f.componentRef.setInput('url', url);
    f.componentRef.setInput('letter', letter);
    await f.whenStable();
    const el = f.nativeElement as HTMLElement;
    return { f, el, img: () => el.querySelector('img') };
  }

  it('shows the avatar; without one — the letter; without a letter — the icon', async () => {
    const a = await setup('https://img.example/a.png', 'М');
    expect(a.img()!.getAttribute('src')).toBe('https://img.example/a.png');
    expect(a.img()!.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(a.el.textContent!.trim()).toBe('');
    expect((await setup(null, 'М')).el.textContent!.trim()).toBe('М');
    expect((await setup(null, null)).el.querySelector('mat-icon')).not.toBeNull();
  });

  it('a broken avatar gives way to the letter until the link changes', async () => {
    const { f, el, img } = await setup('https://img.example/a.png', 'М');
    img()!.dispatchEvent(new Event('error'));
    await f.whenStable();
    expect(img()).toBeNull();
    expect(el.textContent!.trim()).toBe('М');
    f.componentRef.setInput('url', 'https://img.example/b.png');
    await f.whenStable();
    expect(img()!.getAttribute('src')).toBe('https://img.example/b.png');
  });
});
