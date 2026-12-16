const KEY = 'nri.contactPhone';
/** Той самий формат, що й на сервері (`contactPhone`): цифри, пробіли, дужки, дефіси, «+». */
export const CONTACT_PHONE_RE = /^\+?[0-9][0-9 ()-]{5,18}[0-9]$/;

export const isContactPhone = (v: string): boolean => CONTACT_PHONE_RE.test(v.trim());

/** Телефон, який людина вже вводила на цьому пристрої (щоб не вводити щоразу). */
export function rememberedPhone(): string {
  try {
    return localStorage.getItem(KEY) ?? '';
  } catch {
    return '';
  }
}

export function rememberPhone(v: string): void {
  try {
    localStorage.setItem(KEY, v.trim());
  } catch {
    /* приватний режим — не страшно */
  }
}
