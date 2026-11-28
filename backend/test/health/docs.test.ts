import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SERVICES } from '../../src/health/registry.js';

const DOC = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../docs/ops/health.md');

/** id із першої колонки таблиці розділу «Реєстр сервісів» (`| \`id\` | …`). */
function documentedServiceIds(markdown: string): string[] {
  const start = markdown.indexOf('\n## Реєстр сервісів');
  if (start < 0) throw new Error('У docs/ops/health.md немає розділу «Реєстр сервісів»');
  const rest = markdown.slice(start + 1);
  const next = rest.indexOf('\n## ', 1);
  const section = next < 0 ? rest : rest.slice(0, next);
  return [...section.matchAll(/^\|\s*`([a-z][a-z0-9_]*)`\s*\|/gm)].map((m) => m[1]!);
}

describe('docs/ops/health.md збігається з реєстром сервісів', () => {
  const documented = documentedServiceIds(readFileSync(DOC, 'utf8'));

  it('кожен сервіс реєстру описано в таблиці', () => {
    const missing = SERVICES.map((s) => s.id).filter((id) => !documented.includes(id));
    expect(missing).toEqual([]);
  });

  it('у таблиці немає сервісів, яких нема в реєстрі', () => {
    const known = new Set(SERVICES.map((s) => s.id));
    expect(documented.filter((id) => !known.has(id))).toEqual([]);
  });

  it('порядок і кількість збігаються, без дублікатів', () => {
    expect(documented).toEqual(SERVICES.map((s) => s.id));
  });

  it('виявляє пропущений сервіс (самоперевірка тесту)', () => {
    const broken = readFileSync(DOC, 'utf8').replace(/^\| `discord_api` .*$/m, '');
    expect(documentedServiceIds(broken)).not.toContain('discord_api');
  });
});
