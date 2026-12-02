import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import type { AdminUserDto, MeDto } from '@nri/shared';
import { AuthStore } from '../../../core/auth/auth.store';
import { AdminUserCard } from './user-card';

const card = (over: Partial<AdminUserDto> = {}): AdminUserDto => ({
  publicId: 'user000001',
  nickname: 'Frodo',
  avatarUrl: null,
  role: 'user',
  status: 'active',
  isBanned: false,
  hasTelegram: true,
  createdAt: '2026-11-01T10:00:00.000Z',
  sanctions: [],
  complaints: [],
  leaveNotes: [],
  ...over,
});

describe('AdminUserCard: leave notes', () => {
  async function render(user: AdminUserDto) {
    await TestBed.configureTestingModule({
      imports: [AdminUserCard],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
      ],
    }).compileComponents();
    TestBed.inject(AuthStore).setMe({ role: 'moderator' } as MeDto);
    const fixture = TestBed.createComponent(AdminUserCard);
    fixture.componentRef.setInput('publicId', user.publicId);
    fixture.detectChanges();
    TestBed.inject(HttpTestingController).expectOne('/api/admin/users/user000001').flush(user);
    const el = fixture.nativeElement as HTMLElement;
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('#user-complaints')).not.toBeNull();
    });
    return el;
  }

  it('shows the note as plain text with the game link and the date', async () => {
    const note = 'Рядок один\n<b>рядок</b> два';
    const el = await render(
      card({
        leaveNotes: [
          {
            id: 9,
            game: { id: 42, title: 'Мідний шлях' },
            leftAt: '2026-11-20T10:00:00.000Z',
            note,
          },
        ],
      }),
    );
    const li = el.querySelector<HTMLElement>('[data-leave-note="9"]')!;
    const link = li.querySelector('a')!;
    expect(link.getAttribute('href')).toBe('/games/42');
    expect(link.textContent).toContain('Мідний шлях');
    expect(li.textContent).toContain('2026');
    expect(li.querySelector('.text')!.textContent).toBe(note);
    expect(li.querySelector('.text b')).toBeNull();
  });

  it('says whether Telegram is linked', async () => {
    let el = await render(card());
    expect(el.querySelector('.telegram-link')!.textContent).toContain('admin.users.telegramLinked');
    TestBed.resetTestingModule();
    el = await render(card({ hasTelegram: false }));
    expect(el.querySelector('.telegram-link')!.textContent).toContain(
      'admin.users.telegramNotLinked',
    );
  });

  it('without notes says so', async () => {
    const el = await render(card());
    expect(el.textContent).toContain('admin.users.noLeaveNotes');
    expect(el.querySelector('[data-leave-note]')).toBeNull();
  });
});
