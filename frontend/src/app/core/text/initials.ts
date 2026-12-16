/** Перша літера рядка (не лапка, не цифра, не знак): «"Кубик"» → «К»; немає — `null`. */
export function firstLetter(text: string | null | undefined): string | null {
  const m = (text ?? '').match(/\p{L}/u);
  return m ? m[0].toLocaleUpperCase('uk') : null;
}

/** Ініціали назви: перші літери до `max` слів (слова без літер пропускаються). */
export function initials(name: string, max = 2): string {
  const letters = name
    .trim()
    .split(/\s+/)
    .map(firstLetter)
    .filter((l): l is string => l !== null)
    .slice(0, max);
  return letters.join('') || '?';
}
