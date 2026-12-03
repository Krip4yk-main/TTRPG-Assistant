import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute, type ParamMap, Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { TranslatePipe } from '@ngx-translate/core';
import type {
  AdminUserListItemDto,
  AdminUserRoleFilter,
  AdminUserSort,
  AdminUserStateFilter,
  AdminUserTelegramFilter,
  AdminUsersPageDto,
} from '@nri/shared';
import { merge, tap } from 'rxjs';
import { AdminApi, type AdminUserFilters } from '../../../core/moderation/admin.api';
import { AdminDatePipe } from '../admin-date.pipe';
import { Paged } from '../paged';
import { AdminPager } from '../pager/pager';
import { SelectSearch } from '../../../shared/forms/select-search/select-search';

// Значення — дзеркало `@nri/shared` (рантайм-імпорт затягнув би zod у чанк).
const ROLES: readonly AdminUserRoleFilter[] = ['user', 'staff', 'moderator', 'admin', 'owner'];
const STATES: readonly AdminUserStateFilter[] = ['active', 'banned', 'deleted'];
const TELEGRAM: readonly AdminUserTelegramFilter[] = ['yes', 'no'];
const SORTS: readonly AdminUserSort[] = ['newest', 'oldest', 'nickname', 'nickname_desc'];
const DEFAULT_SORT: AdminUserSort = 'newest';
const QUERY_MAX = 32;

const oneOf = <T extends string>(values: readonly T[], raw: string | null): T | '' =>
  values.find((v) => v === raw) ?? '';

/** Фільтри з адреси; невідоме — як не задане. */
function filtersOf(params: ParamMap): AdminUserFilters {
  return {
    q: (params.get('q') ?? '').trim().slice(0, QUERY_MAX),
    role: oneOf(ROLES, params.get('role')),
    state: oneOf(STATES, params.get('state')),
    telegram: oneOf(TELEGRAM, params.get('telegram')),
    sort: oneOf(SORTS, params.get('sort')) || DEFAULT_SORT,
  };
}

/**
 * Користувачі: пошук за частиною ніку чи точним `publicId`, фільтри ролі, стану й Telegram,
 * сортування. Усе — в адресі (переживає картку людини, «Назад» і перезавантаження); рядок веде на
 * картку (`/admin/users/:publicId`).
 */
@Component({
  selector: 'nri-admin-users',
  imports: [
    SelectSearch,
    ReactiveFormsModule,
    RouterLink,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatSelectModule,
    TranslatePipe,
    AdminDatePipe,
    AdminPager,
  ],
  templateUrl: './users.html',
  styleUrls: ['../admin-list.less', './users.less'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminUsers {
  private readonly api = inject(AdminApi);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  protected readonly roles = ROLES;
  protected readonly states = STATES;
  protected readonly telegram = TELEGRAM;
  protected readonly sorts = SORTS;
  protected readonly queryMax = QUERY_MAX;

  protected readonly form = new FormGroup({
    q: new FormControl('', { nonNullable: true }),
    role: new FormControl<AdminUserFilters['role']>('', { nonNullable: true }),
    state: new FormControl<AdminUserFilters['state']>('', { nonNullable: true }),
    telegram: new FormControl<AdminUserFilters['telegram']>('', { nonNullable: true }),
    sort: new FormControl<AdminUserSort>(DEFAULT_SORT, { nonNullable: true }),
  });
  /** Застосоване (те, що в адресі). */
  private readonly filters = signal<AdminUserFilters>(filtersOf(this.route.snapshot.queryParamMap));
  /** Скільки людей відповідає; `null` — ще невідомо (чи старий бекенд). */
  protected readonly total = signal<number | null>(null);
  /** Порядок «Скинути» не зачіпає. */
  protected readonly filtered = computed(() => {
    const { q, role, state, telegram } = this.filters();
    return [q, role, state, telegram].some((v) => v !== '');
  });
  protected readonly list = new Paged<AdminUserListItemDto>(
    (cursor) =>
      this.api.users(this.filters(), cursor).pipe(
        tap((page: AdminUsersPageDto) => {
          if (cursor === null) this.total.set(page.total ?? null);
        }),
      ),
    (u) => u.publicId,
  );

  constructor() {
    const destroyRef = inject(DestroyRef);
    // Перший показ і кожна зміна адреси (вибір, «Назад», посилання) — звідси.
    this.route.queryParamMap.pipe(takeUntilDestroyed(destroyRef)).subscribe((params) => {
      const next = filtersOf(params);
      this.filters.set(next);
      this.form.setValue(next, { emitEvent: false });
      this.total.set(null);
      untracked(() => void this.list.reload());
    });
    const { role, state, telegram, sort } = this.form.controls;
    merge(role.valueChanges, state.valueChanges, telegram.valueChanges, sort.valueChanges)
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe(() => this.apply());
  }

  /** Вибране — в адресу (разом із набраним у пошуку); те саме ще раз — просто оновити. */
  protected apply(): void {
    const v = this.form.getRawValue();
    const next: AdminUserFilters = { ...v, q: v.q.trim() };
    const now = this.filters();
    const same = (Object.keys(next) as (keyof AdminUserFilters)[]).every((k) => next[k] === now[k]);
    if (same) {
      void this.list.reload();
      return;
    }
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {
        q: next.q || null,
        role: next.role || null,
        state: next.state || null,
        telegram: next.telegram || null,
        sort: next.sort === DEFAULT_SORT ? null : next.sort,
      },
      replaceUrl: true,
    });
  }

  protected reset(): void {
    const { sort } = this.form.getRawValue();
    this.form.setValue({ q: '', role: '', state: '', telegram: '', sort }, { emitEvent: false });
    this.apply();
  }
}
