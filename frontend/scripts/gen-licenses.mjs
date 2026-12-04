// Збирає тексти ліцензій бібліотек і шрифтів сайту в public/licenses.txt (умова MIT, OFL тощо).
// Запускається перед збіркою; файл у .gitignore. Обхід — залежності frontend і shared.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const seen = new Map();

/** Тека пакета: від місця того, хто його потребує, вгору по node_modules. */
function find(name, from) {
  for (let dir = from; ; dir = dirname(dir)) {
    const path = join(dir, 'node_modules', name);
    if (existsSync(join(path, 'package.json'))) return path;
    if (dirname(dir) === dir) return null;
  }
}

function walk(dir) {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
    const path = find(name, dir);
    if (!path || seen.has(path)) continue;
    const dep = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'));
    const own = name.startsWith('@nri/');
    const file = own ? null : readdirSync(path).find((f) => /^(licen[cs]e|copying)/i.test(f));
    seen.set(path, own ? null : { name, version: dep.version, license: dep.license, file, path });
    walk(path);
  }
}

walk(root);
const items = [...seen.values()].filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
// Шрифти, покладені в public/fonts/<тека> (немає пакета npm, напр. Fixel): ліцензія — файл у теці.
const fonts = join(root, 'public', 'fonts');
if (existsSync(fonts)) {
  for (const dir of readdirSync(fonts).sort()) {
    const file = readdirSync(join(fonts, dir)).find((f) => /^(ofl|licen[cs]e)/i.test(f));
    if (file)
      items.push({
        name: `fonts/${dir}`,
        version: '',
        license: /^ofl/i.test(file) ? 'OFL-1.1' : 'font',
        file,
        path: join(fonts, dir),
      });
  }
}
const text = items
  .map(({ name, version, license, file, path }) => {
    const body = file ? readFileSync(join(path, file), 'utf8').trim() : `License: ${license}`;
    return `${name}${version ? ` ${version}` : ''} (${license})\n\n${body}`;
  })
  .join(`\n\n${'-'.repeat(72)}\n\n`);
writeFileSync(join(root, 'public', 'licenses.txt'), `${text}\n`);
console.log(`licenses.txt: ${items.length} packages`);
