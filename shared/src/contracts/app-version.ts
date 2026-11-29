/** Найдовша версія, яку зберігаємо (`tester_reports.app_version`). */
export const APP_VERSION_MAX = 32;

/** Єдиний дозволений вигляд версії сервісу (той самий — `VERSION_PATTERN` у scripts/version.mjs). */
export const APP_VERSION_PATTERN = /^\d+\.\d+\.(\d+|x)(-(beta|dev|local))?$/;

/** Чи це версія сервісу (`0.31.4-beta`), а не довільний текст. */
export function isAppVersion(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= APP_VERSION_MAX && APP_VERSION_PATTERN.test(value)
  );
}
