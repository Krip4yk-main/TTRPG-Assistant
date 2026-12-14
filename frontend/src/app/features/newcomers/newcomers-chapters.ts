/**
 * Розділи сторінки «Новачку» (План 73) у порядку читання: адреса під `/newcomers`, ключ текстів
 * (`newcomers.guide.chapters.<key>`) та іконка вкладки. «Перша гра» — колишня `/first-game`.
 */
export const NEWCOMER_CHAPTERS = [
  { key: 'overview', path: '', icon: 'explore' },
  { key: 'whatIs', path: 'what-is', icon: 'auto_stories' },
  { key: 'afterBg3', path: 'after-bg3', icon: 'sports_esports' },
  { key: 'firstGame', path: 'first-game', icon: 'eco' },
  { key: 'onSite', path: 'on-site', icon: 'travel_explore' },
  { key: 'faq', path: 'faq', icon: 'help' },
] as const;

export type NewcomerChapter = (typeof NEWCOMER_CHAPTERS)[number];
export type NewcomerChapterKey = NewcomerChapter['key'];

export const NEWCOMERS_ROOT = '/newcomers';

/** Повна адреса розділу. */
export function chapterLink(c: NewcomerChapter): string {
  return c.path ? `${NEWCOMERS_ROOT}/${c.path}` : NEWCOMERS_ROOT;
}

/** Посилання з розділу: ключ підпису (відносно розділу) й адреса сайту. */
export interface ChapterLink {
  key: string;
  route: string;
  query?: Readonly<Record<string, string>>;
}

/** Частина розділу: текст, список чи кроки по порядку; `more` — згорнута «Детальніше». */
export interface ChapterSection {
  key: string;
  icon: string;
  kind: 'text' | 'list' | 'steps';
  more?: boolean;
  links?: readonly ChapterLink[];
}

const NEWCOMER_GAMES: ChapterLink['query'] = { newcomers: '1' };

/** Зміст розділів, що будуються однаково (тексти — `newcomers.guide.<key>.sections.*`). */
export const CHAPTER_SECTIONS: Readonly<
  Record<'whatIs' | 'afterBg3' | 'onSite', readonly ChapterSection[]>
> = {
  whatIs: [
    { key: 'story', icon: 'forum', kind: 'text' },
    { key: 'who', icon: 'groups', kind: 'list' },
    {
      key: 'rules',
      icon: 'casino',
      kind: 'text',
      links: [{ key: 'link', route: '/systems' }],
    },
    { key: 'formats', icon: 'schedule', kind: 'list' },
    { key: 'differ', icon: 'psychology', kind: 'text' },
    { key: 'glossary', icon: 'menu_book', kind: 'list', more: true },
  ],
  afterBg3: [
    { key: 'know', icon: 'check_circle', kind: 'list' },
    { key: 'differ', icon: 'swap_horiz', kind: 'list' },
    { key: 'example', icon: 'forum', kind: 'list' },
    { key: 'habits', icon: 'block', kind: 'list' },
    { key: 'character', icon: 'person', kind: 'text' },
    { key: 'edition', icon: 'menu_book', kind: 'text', more: true },
    { key: 'evening', icon: 'checklist', kind: 'steps' },
    {
      key: 'friends',
      icon: 'group_add',
      kind: 'text',
      links: [{ key: 'link', route: '/time' }],
    },
    {
      key: 'start',
      icon: 'flag',
      kind: 'text',
      links: [
        { key: 'find', route: '/games', query: NEWCOMER_GAMES },
        { key: 'dnd2014', route: '/games/system/dnd5e-2014' },
        { key: 'dnd2024', route: '/games/system/dnd5e-2024' },
        { key: 'systems', route: '/systems' },
      ],
    },
  ],
  onSite: [
    {
      key: 'search',
      icon: 'search',
      kind: 'text',
      links: [{ key: 'link', route: '/games', query: NEWCOMER_GAMES }],
    },
    { key: 'calendar', icon: 'calendar_month', kind: 'text' },
    { key: 'apply', icon: 'how_to_reg', kind: 'text' },
    { key: 'reminders', icon: 'notifications', kind: 'text' },
    { key: 'own', icon: 'group_add', kind: 'text', links: [{ key: 'link', route: '/time' }] },
    { key: 'safety', icon: 'shield', kind: 'list' },
  ],
};

/** Питання розділу «Питання» по порядку (тексти — `newcomers.guide.faq.items.<key>.q/a`). */
export const FAQ_KEYS = [
  'rules',
  'buy',
  'acting',
  'alone',
  'price',
  'long',
  'language',
  'uncomfortable',
  'skip',
] as const;
