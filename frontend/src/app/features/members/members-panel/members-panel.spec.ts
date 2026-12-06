import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { MatDialog } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import { of } from 'rxjs';
import type { GameBanDto, LeftMemberDto, MemberDto } from '@nri/shared';
import { MembersPanel } from './members-panel';
import { ConfirmDialog } from '../../../shared/confirm-dialog/confirm-dialog';

const members: MemberDto[] = [
  {
    publicId: 'aaaaaaaaaa',
    nickname: 'Frodo',
    avatarUrl: null,
    joinedAt: '2026-11-10T10:00:00.000Z',
  },
  {
    publicId: 'bbbbbbbbbb',
    nickname: 'Sam',
    avatarUrl: null,
    joinedAt: '2026-11-11T10:00:00.000Z',
  },
];

const leaver = (over: Partial<LeftMemberDto> = {}): LeftMemberDto => ({
  id: 1,
  publicId: 'cccccccccc',
  nickname: 'Boromir',
  avatarUrl: null,
  leftAt: '2026-11-20T10:00:00.000Z',
  note: 'Не встигаю за розкладом',
  returned: false,
  ...over,
});

const banned = (publicId: string, nickname: string | null): GameBanDto => ({
  publicId,
  nickname,
  avatarUrl: null,
  createdAt: '2026-11-22T10:00:00.000Z',
});

describe('MembersPanel', () => {
  let fixture: ComponentFixture<MembersPanel>;
  let http: HttpTestingController;
  let el: HTMLElement;
  let dialogOpen: ReturnType<typeof vi.fn>;
  let changed: ReturnType<typeof vi.fn<() => void>>;
  const nextDialog = (result: unknown) =>
    dialogOpen.mockReturnValueOnce({ afterClosed: () => of(result) });

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  /** `left: null` — перший запит блоку пояснень не вдався. */
  async function create(
    isGm: boolean,
    manageable = true,
    left: LeftMemberDto[] | null = [],
    bans: GameBanDto[] | null = [],
  ) {
    dialogOpen = vi.fn();
    changed = vi.fn<() => void>();
    await TestBed.configureTestingModule({
      imports: [MembersPanel],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideTranslateService(),
        { provide: MatDialog, useValue: { open: dialogOpen } },
      ],
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(MembersPanel);
    fixture.componentRef.setInput('gameId', 3);
    fixture.componentRef.setInput('isGm', isGm);
    fixture.componentRef.setInput('manageable', manageable);
    fixture.componentInstance.changed.subscribe(() => changed());
    el = fixture.nativeElement as HTMLElement;
    await settle();
    http.expectOne('/api/games/3/members').flush(roster);
    if (isGm && left) leftRequest().flush(left);
    else if (isGm) {
      leftRequest().flush({ error: { code: 'INTERNAL' } }, { status: 500, statusText: 'x' });
    }
    if (isGm && bans) bansRequest().flush(bans);
    else if (isGm) bansRequest().flush('Bad Gateway', { status: 502, statusText: 'x' });
    await settle();
  }

  let roster: MemberDto[] = members;

  afterEach(() => {
    roster = members;
    // Список заблокованих після дій — у своїх тестах.
    http.match('/api/games/3/bans').forEach((r) => r.flush([]));
    http.verify();
  });

  const bansRequest = () => http.expectOne('/api/games/3/bans');
  const leftRequest = () => http.expectOne('/api/games/3/members/left');
  const row = (publicId: string) => el.querySelector<HTMLElement>(`[data-member-id="${publicId}"]`);
  /** Дія з меню учасника (пункти меню — кнопки з `data-action`). */
  const action = async (publicId: string, name: string) => {
    row(publicId)!.querySelector<HTMLButtonElement>('button.member-menu')!.click();
    await settle();
    document
      .querySelector<HTMLButtonElement>(`.mat-mdc-menu-panel button[data-action="${name}"]`)!
      .click();
    await settle();
  };

  describe('co-GM (План 70)', () => {
    it('the GM assigns from the menu without a dialog; the badge moves; unset the same way', async () => {
      await create(true);
      await action('bbbbbbbbbb', 'coGm');
      expect(dialogOpen).not.toHaveBeenCalled();
      const req = http.expectOne('/api/games/3/members/bbbbbbbbbb/co-gm');
      expect(req.request.body).toEqual({ on: true });
      req.flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      expect(row('bbbbbbbbbb')!.querySelector('.co-gm-badge')).not.toBeNull();
      expect(el.querySelectorAll('.co-gm-badge')).toHaveLength(1);
      expect(el.textContent).toContain('members.coGm.doneSet');
      await action('bbbbbbbbbb', 'coGm');
      const off = http.expectOne('/api/games/3/members/bbbbbbbbbb/co-gm');
      expect(off.request.body).toEqual({ on: false });
      off.flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      expect(el.querySelector('.co-gm-badge')).toBeNull();
    });

    it('a player sees the badge but no menu', async () => {
      roster = members.map((m) =>
        m.publicId === 'aaaaaaaaaa' ? { ...m, coGm: true as const } : m,
      );
      await create(false);
      expect(row('aaaaaaaaaa')!.querySelector('.co-gm-badge')).not.toBeNull();
      expect(el.querySelector('button.member-menu')).toBeNull();
    });
  });

  describe('a new player mid-game (План 69)', () => {
    const hint = () => el.querySelector<HTMLElement>('[data-briefing="bbbbbbbbbb"]');

    it('the GM sees the hint; «Готово» posts and removes it; a failure keeps it', async () => {
      roster = members.map((m) =>
        m.publicId === 'bbbbbbbbbb' ? { ...m, briefingDue: true as const } : m,
      );
      await create(true);
      expect(hint()!.textContent).toContain('members.briefing.text');
      expect(el.querySelectorAll('[data-briefing]')).toHaveLength(1);
      hint()!.querySelector<HTMLButtonElement>('button.briefed')!.click();
      await settle();
      const fail = http.expectOne('/api/games/3/members/bbbbbbbbbb/briefed');
      fail.flush({ error: { code: 'INTERNAL' } }, { status: 500, statusText: 'x' });
      await settle();
      expect(hint()).not.toBeNull();
      expect(el.querySelector('[role="alert"]')).not.toBeNull();
      hint()!.querySelector<HTMLButtonElement>('button.briefed')!.click();
      await settle();
      const req = http.expectOne('/api/games/3/members/bbbbbbbbbb/briefed');
      expect(req.request.method).toBe('POST');
      req.flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      expect(hint()).toBeNull();
      expect(row('bbbbbbbbbb')).not.toBeNull();
    });

    it('a player never sees it', async () => {
      roster = members.map((m) => ({ ...m, briefingDue: true as const }));
      await create(false);
      expect(el.querySelector('[data-briefing]')).toBeNull();
    });
  });

  it('lists members with profile links; a player sees no management menu', async () => {
    await create(false);
    expect(row('aaaaaaaaaa')!.querySelector('a')!.getAttribute('href')).toBe('/users/aaaaaaaaaa');
    expect(row('bbbbbbbbbb')!.textContent).toContain('Sam');
    expect(el.querySelector('button.member-menu')).toBeNull();
  });

  describe('banned in the game', () => {
    const banRow = (id: string) => el.querySelector<HTMLElement>(`[data-ban-id="${id}"]`);
    const unban = async (id: string) => {
      banRow(id)!.querySelector<HTMLButtonElement>('button.unban')!.click();
      await settle();
    };

    it('a collapsed block for the GM; a player never asks for it', async () => {
      await create(true, true, [], [banned('dddddddddd', 'Gollum'), banned('eeeeeeeeee', null)]);
      const block = el.querySelector<HTMLDetailsElement>('details.bans')!;
      expect(block.open).toBe(false);
      expect(block.querySelector('summary')!.textContent).toContain('(2)');
      expect(banRow('dddddddddd')!.querySelector('a')!.getAttribute('href')).toBe(
        '/users/dddddddddd',
      );
      expect(banRow('eeeeeeeeee')!.textContent).toContain('user.deleted');
    });

    it('no block without bans and for a player', async () => {
      await create(false);
      http.expectNone('/api/games/3/bans');
      expect(el.querySelector('details.bans')).toBeNull();
    });

    it('lifting asks first, then DELETEs; focus goes to the next row, then to the title', async () => {
      await create(true, true, [], [banned('dddddddddd', 'Gollum'), banned('eeeeeeeeee', null)]);
      nextDialog(false);
      await unban('dddddddddd');
      http.expectNone('/api/games/3/bans/dddddddddd');
      el.querySelector<HTMLDetailsElement>('details.bans')!.open = true;
      nextDialog(true);
      await unban('dddddddddd');
      const req = http.expectOne('/api/games/3/bans/dddddddddd');
      expect(req.request.method).toBe('DELETE');
      req.flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      expect(banRow('dddddddddd')).toBeNull();
      expect(el.textContent).toContain('members.bans.done');
      expect(document.activeElement).toBe(banRow('eeeeeeeeee')!.querySelector('button.unban'));
      nextDialog(true);
      await unban('eeeeeeeeee');
      http
        .expectOne('/api/games/3/bans/eeeeeeeeee')
        .flush(null, { status: 204, statusText: 'No Content' });
      await settle();
      expect(document.activeElement).toBe(el.querySelector('#members-title'));
    });

    it('404 but the ban is still listed, or the list is unknown: an error, the row stays', async () => {
      await create(true, true, [], [banned('dddddddddd', 'Gollum')]);
      const notFound = [
        { error: { code: 'NOT_FOUND' } },
        { status: 404, statusText: 'x' },
      ] as const;
      for (const again of ['listed', 'unknown']) {
        nextDialog(true);
        await unban('dddddddddd');
        http.expectOne('/api/games/3/bans/dddddddddd').flush(...notFound);
        await settle();
        if (again === 'listed') bansRequest().flush([banned('dddddddddd', 'Gollum')]);
        else bansRequest().flush(...notFound);
        await settle();
        await settle();
        expect(el.querySelector('[role="alert"]')!.textContent).toContain(
          'members.blocking.notFound',
        );
        expect(banRow('dddddddddd')).not.toBeNull();
      }
    });

    it('404 and the row is gone (lifted in another tab): a success', async () => {
      await create(true, true, [], [banned('dddddddddd', 'Gollum')]);
      nextDialog(true);
      await unban('dddddddddd');
      http
        .expectOne('/api/games/3/bans/dddddddddd')
        .flush({ error: { code: 'NOT_FOUND' } }, { status: 404, statusText: 'x' });
      await settle();
      bansRequest().flush([]);
      await settle();
      await settle();
      expect(el.querySelector('[role="alert"]')).toBeNull();
      expect(el.textContent).toContain('members.bans.done');
      expect(el.querySelector('details.bans')).toBeNull();
      expect(document.activeElement).toBe(el.querySelector('#members-title'));
    });

    it('a failed request: the error and the list read again', async () => {
      await create(true, true, [], [banned('dddddddddd', 'Gollum')]);
      nextDialog(true);
      await unban('dddddddddd');
      http.expectOne('/api/games/3/bans/dddddddddd').error(new ProgressEvent('error'));
      await settle();
      bansRequest().flush([]);
      await settle();
      await settle();
      expect(el.querySelector('[role="alert"]')!.textContent).toContain('shell.connectionError');
      expect(document.activeElement).toBe(el.querySelector('#members-title'));
    });

    it('a server without the endpoint (404): no block and no error', async () => {
      await create(true);
      fixture.componentRef.setInput('gameId', 4);
      await settle();
      http.expectOne('/api/games/4/members').flush(members);
      http.expectOne('/api/games/4/members/left').flush([]);
      http
        .expectOne('/api/games/4/bans')
        .flush({ error: { code: 'NOT_FOUND' } }, { status: 404, statusText: 'x' });
      await settle();
      expect(el.querySelector('.bans-error')).toBeNull();
      expect(el.querySelector('details.bans')).toBeNull();
    });

    it('the list fails to load: a clear error with a retry, the members stay', async () => {
      await create(true, true, [], null);
      expect(el.querySelector('.bans-error')!.textContent).toContain('members.bans.loadError');
      expect(row('aaaaaaaaaa')).not.toBeNull();
      el.querySelector<HTMLButtonElement>('.bans-error button')!.click();
      await settle();
      bansRequest().flush([banned('dddddddddd', 'Gollum')]);
      await settle();
      await settle();
      expect(el.querySelector('.bans-error')).toBeNull();
      expect(document.activeElement).toBe(el.querySelector('details.bans summary'));
    });

    it('banning a member refreshes the list', async () => {
      await create(true);
      nextDialog(true);
      await action('aaaaaaaaaa', 'ban');
      http.expectOne('/api/games/3/members/aaaaaaaaaa/ban').flush(null);
      await settle();
      leftRequest().flush([]);
      bansRequest().flush([banned('aaaaaaaaaa', 'Frodo')]);
      await settle();
      expect(banRow('aaaaaaaaaa')).not.toBeNull();
    });
  });

  it('the GM sees a collapsed «left» block with notes as plain text', async () => {
    const note = 'Рядок один\n<b>рядок</b> два';
    await create(true, true, [leaver({ note }), leaver({ id: 2, returned: true })]);
    const block = el.querySelector<HTMLDetailsElement>('details.left')!;
    expect(block.open).toBe(false);
    expect(block.querySelector('summary')!.textContent).toContain('members.left.title');
    expect(block.querySelector('summary')!.textContent).toContain('(2)');
    const items = block.querySelectorAll<HTMLElement>('[data-left-id]');
    expect(items[0]!.querySelector('a')!.getAttribute('href')).toBe('/users/cccccccccc');
    expect(items[0]!.querySelector('.note')!.textContent).toBe(note);
    expect(items[0]!.querySelector('.note b')).toBeNull();
    expect(items[0]!.textContent).not.toContain('members.left.returned');
    expect(items[1]!.textContent).toContain('members.left.returned');
  });

  it('no block without leavers; a player neither sees nor requests it', async () => {
    await create(true);
    expect(el.querySelector('details.left')).toBeNull();
    TestBed.resetTestingModule();
    await create(false);
    http.expectNone('/api/games/3/members/left');
    expect(el.querySelector('details.left')).toBeNull();
  });

  it('reload() refreshes the block; a failed request keeps the roster and the shown list', async () => {
    await create(true, true, [leaver()]);
    const done = fixture.componentInstance.reload();
    http.expectOne('/api/games/3/members').flush(members);
    bansRequest().flush([]);
    http
      .expectOne('/api/games/3/members/left')
      .flush([leaver({ id: 5, note: 'Переїжджаю до Львова' }), leaver()]);
    expect(await done).toBe(true);
    await settle();
    expect(el.querySelectorAll('[data-left-id]')).toHaveLength(2);
    const again = fixture.componentInstance.reload();
    http.expectOne('/api/games/3/members').flush(members);
    bansRequest().flush([]);
    http
      .expectOne('/api/games/3/members/left')
      .flush({ error: { code: 'INTERNAL' } }, { status: 500, statusText: 'x' });
    // Банер оновлень лишається, уже показане — теж.
    expect(await again).toBe(false);
    await settle();
    expect(row('aaaaaaaaaa')).not.toBeNull();
    expect(el.querySelectorAll('[data-left-id]')).toHaveLength(2);
  });

  it('first load of the block fails: roster intact, a status message; retry shows the list and focuses it', async () => {
    await create(true, true, null);
    expect(row('aaaaaaaaaa')).not.toBeNull();
    expect(row('bbbbbbbbbb')).not.toBeNull();
    const status = el.querySelector('[role="status"]')!;
    expect(status.textContent).toContain('members.left.loadError');
    const retry = () => status.querySelector<HTMLButtonElement>('button')!;
    retry().focus();
    retry().click();
    leftRequest().flush({ error: { code: 'INTERNAL' } }, { status: 500, statusText: 'x' });
    await settle();
    // Ще раз не вдалося: кнопка (і фокус на ній) лишається.
    expect(document.activeElement).toBe(retry());
    retry().click();
    leftRequest().flush([leaver()]);
    await settle();
    await settle();
    expect(status.textContent!.trim()).toBe('');
    expect(el.querySelectorAll('[data-left-id]')).toHaveLength(1);
    expect(document.activeElement).toBe(el.querySelector('details.left summary'));
  });

  it('retry with nothing to show: focus goes to the heading', async () => {
    await create(true, true, null);
    el.querySelector<HTMLButtonElement>('[role="status"] button')!.click();
    leftRequest().flush([]);
    await settle();
    await settle();
    expect(el.querySelector('details.left')).toBeNull();
    expect(document.activeElement).toBe(el.querySelector('#members-title'));
  });

  it('a player has no «left» status area', async () => {
    await create(false);
    expect(el.querySelector('[role="status"]')).toBeNull();
  });

  it('49 leavers are counted exactly, the server cap of 50 is shown as «50+»', async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => leaver({ id: i + 1 }));
    await create(true, true, many(49));
    expect(el.querySelector('details.left summary')!.textContent).toContain('(49)');
    TestBed.resetTestingModule();
    await create(true, true, many(50));
    expect(el.querySelector('details.left summary')!.textContent).toContain('(50+)');
  });

  it.each(['kick', 'ban'])('%s refreshes the block: «back in the game» is gone', async (name) => {
    await create(true, true, [leaver({ publicId: 'aaaaaaaaaa', returned: true })]);
    expect(el.querySelector('[data-left-id]')!.textContent).toContain('members.left.returned');
    nextDialog(true);
    await action('aaaaaaaaaa', name);
    http
      .expectOne(`/api/games/3/members/aaaaaaaaaa/${name}`)
      .flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    leftRequest().flush([leaver({ publicId: 'aaaaaaaaaa', returned: false })]);
    await settle();
    expect(el.querySelector('[data-left-id]')!.textContent).not.toContain('members.left.returned');
  });

  it('a late answer of an older request does not bring the stale list back', async () => {
    await create(true, true, [leaver({ publicId: 'aaaaaaaaaa', returned: true })]);
    const reload = fixture.componentInstance.reload();
    http.expectOne('/api/games/3/members').flush(members);
    const older = leftRequest();
    bansRequest().flush([]);
    nextDialog(true);
    await action('aaaaaaaaaa', 'kick');
    http
      .expectOne('/api/games/3/members/aaaaaaaaaa/kick')
      .flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    leftRequest().flush([leaver({ publicId: 'aaaaaaaaaa', returned: false })]);
    older.flush([leaver({ publicId: 'aaaaaaaaaa', returned: true })]);
    await reload;
    await settle();
    expect(el.querySelector('[data-left-id]')!.textContent).not.toContain('members.left.returned');
  });

  it('ban: asks first, then calls the ban endpoint and removes the member', async () => {
    await create(true);
    nextDialog(false);
    await action('aaaaaaaaaa', 'ban');
    expect(dialogOpen).toHaveBeenCalledWith(
      ConfirmDialog,
      expect.objectContaining({
        data: expect.objectContaining({ title: 'members.confirm.ban.title', danger: true }),
      }),
    );
    http.expectNone('/api/games/3/members/aaaaaaaaaa/ban');

    nextDialog(true);
    await action('aaaaaaaaaa', 'ban');
    const req = http.expectOne('/api/games/3/members/aaaaaaaaaa/ban');
    expect(req.request.method).toBe('POST');
    req.flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    leftRequest().flush([]);
    await settle();
    expect(row('aaaaaaaaaa')).toBeNull();
    expect(row('bbbbbbbbbb')).not.toBeNull();
    expect(el.textContent).toContain('members.done.ban');
    expect(changed).toHaveBeenCalled();
  });

  it('kick calls the kick endpoint and removes the member', async () => {
    await create(true);
    nextDialog(true);
    await action('bbbbbbbbbb', 'kick');
    http
      .expectOne('/api/games/3/members/bbbbbbbbbb/kick')
      .flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    leftRequest().flush([]);
    await settle();
    expect(row('bbbbbbbbbb')).toBeNull();
  });

  it('blacklist adds to my blacklist and keeps the member in the game', async () => {
    await create(true);
    nextDialog(true);
    await action('aaaaaaaaaa', 'blacklist');
    const req = http.expectOne('/api/me/blacklist/aaaaaaaaaa');
    expect(req.request.method).toBe('POST');
    req.flush({ ...members[0], createdAt: '2026-11-25T10:00:00.000Z' });
    await settle();
    expect(row('aaaaaaaaaa')).not.toBeNull();
    expect(el.textContent).toContain('members.done.blacklist');
    expect(changed).not.toHaveBeenCalled();
  });

  it('a finished game offers only the blacklist', async () => {
    await create(true, false);
    row('aaaaaaaaaa')!.querySelector<HTMLButtonElement>('button.member-menu')!.click();
    await settle();
    const names = [
      ...document.querySelectorAll<HTMLButtonElement>('.mat-mdc-menu-panel button[data-action]'),
    ].map((b) => b.dataset['action']);
    expect(names).toEqual(['blacklist']);
  });

  it('after removing a member focus moves to the next row, then to the heading', async () => {
    await create(true);
    nextDialog(true);
    await action('aaaaaaaaaa', 'kick');
    http
      .expectOne('/api/games/3/members/aaaaaaaaaa/kick')
      .flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    leftRequest().flush([]);
    await settle();
    expect(document.activeElement).toBe(
      row('bbbbbbbbbb')!.querySelector<HTMLButtonElement>('button.member-menu'),
    );

    nextDialog(true);
    await action('bbbbbbbbbb', 'ban');
    http
      .expectOne('/api/games/3/members/bbbbbbbbbb/ban')
      .flush(null, { status: 204, statusText: 'No Content' });
    await settle();
    leftRequest().flush([]);
    await settle();
    expect(document.activeElement).toBe(el.querySelector('#members-title'));
  });

  it('a deleted account is named «deleted user» in the confirmation', async () => {
    await create(true);
    const deleted = { ...members[0]!, nickname: null };
    fixture.componentInstance['members'].set([deleted]);
    await settle();
    nextDialog(false);
    await action('aaaaaaaaaa', 'kick');
    expect(dialogOpen).toHaveBeenCalledWith(
      ConfirmDialog,
      expect.objectContaining({
        data: expect.objectContaining({ params: { name: 'user.deleted' } }),
      }),
    );
  });
});
