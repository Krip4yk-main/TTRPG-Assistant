import type { MyTextAlertDto } from '@nri/shared';

export interface TextAlertLink {
  path: (string | number)[];
  /** Поле, на якому сторінка ставить фокус (`focusFieldFromFragment`). */
  fragment?: string;
}

/** Де змінити текст тривоги; відгук уже не змінити — веде на гру. `null` — гри немає. */
export function textAlertLink(a: MyTextAlertDto): TextAlertLink | null {
  if (a.source === 'nickname') return { path: ['/account'], fragment: 'nickname' };
  if (a.field === 'looking') return { path: ['/looking'] };
  if (a.source === 'profile') return { path: ['/profile/edit'], fragment: 'bio' };
  if (!a.game) return null;
  return a.source === 'game'
    ? { path: ['/games', a.game.id, 'edit'], fragment: a.field }
    : { path: ['/games', a.game.id] };
}

/** Підпис посилання (ключ i18n). */
export function textAlertLinkKey(a: MyTextAlertDto): string {
  if (a.source === 'nickname') return 'textAlerts.link.nickname';
  return a.source === 'rating' ? 'textAlerts.link.game' : 'textAlerts.link.field';
}

/** Повний текст попередження в налаштуваннях (ключ i18n; параметр — `field`). */
export function textAlertMessageKey(a: MyTextAlertDto): string {
  if (a.source === 'nickname') return `textAlerts.message.nickname.${a.cause}`;
  return a.source === 'rating' ? 'textAlerts.message.rating' : 'textAlerts.message.text';
}

/** Коротке повідомлення смуги (ключ i18n; параметр — `field`). */
export function textAlertBandKey(a: MyTextAlertDto): string {
  if (a.source === 'nickname') return `textAlerts.band.nickname.${a.cause}`;
  return a.source === 'rating' ? 'textAlerts.band.rating' : 'textAlerts.band.text';
}
