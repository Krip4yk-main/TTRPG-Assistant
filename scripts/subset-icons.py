"""Підмножина шрифту Material Symbols Outlined (400) лише з іконками сайту.

Запуск — через `npm run icons` (спершу збирає список). Потрібен Python з fonttools і brotli:
    python -m pip install --user fonttools brotli
Аргументи: <шрифт-джерело.woff2> <список.txt> <вихід.woff2>;
або `--names <шрифт-джерело.woff2> <усі-назви.txt>` — записати назви всіх лігатур шрифту (список у
пакеті неповний, тож збирач бере назви звідси).

Іконка в шрифті — лігатура (rlig) з літер назви. Лишаємо гліфи літер, цифр, «_» і потрібних іконок;
без «замикання» лігатур, щоб не потягнути всі 3900 іконок, які складаються з тих самих літер.
«Заповнені» варіанти (.fill) не вмикає жодна фіча шрифту — їх не беремо.
"""

import sys

from fontTools import subset
from fontTools.ttLib import TTFont

NAMES_MODE = sys.argv[1] == "--names"
src = sys.argv[2] if NAMES_MODE else sys.argv[1]
font = TTFont(src)


def ligature_map(f):
    """Назва (рядок літер) → гліф іконки, з таблиці лігатур шрифту."""
    rev = {v: k for k, v in f.getBestCmap().items()}
    out = {}
    for lookup in f["GSUB"].table.LookupList.Lookup:
        for st in lookup.SubTable:
            st = getattr(st, "ExtSubTable", st)
            for first, items in getattr(st, "ligatures", {}).items():
                for lig in items:
                    comps = [first, *lig.Component]
                    if all(g in rev for g in comps):
                        out["".join(chr(rev[g]) for g in comps)] = lig.LigGlyph
    return out


full = ligature_map(font)
if NAMES_MODE:
    names = sorted(n for n in full if n.replace("_", "").isalnum())
    with open(sys.argv[3], "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(names) + "\n")
    print(f"ok: {len(full)} назв")
    sys.exit(0)

list_file, out = sys.argv[2:4]
icons = [line.strip() for line in open(list_file, encoding="utf-8") if line.strip()]
# Слово з коду, що збіглося з назвою з пакета, але лігатури в цьому шрифті не має, — не іконка тут.
skipped = [name for name in icons if name not in full]
icons = [name for name in icons if name in full]
if skipped:
    print(f"без лігатури в шрифті (пропущено): {', '.join(skipped)}")
glyphs = {full[name] for name in icons}

cmap = font.getBestCmap()
# Літери, цифри, «_» і пробіл — з них складаються назви (лігатури читають саме ці гліфи).
chars = "abcdefghijklmnopqrstuvwxyz0123456789_ "
letters = {cmap[ord(c)] for c in chars if ord(c) in cmap}

options = subset.Options()
options.flavor = "woff2"
options.layout_features = ["rlig", "rclt", "liga"]
options.layout_closure = False
options.notdef_outline = True
options.name_IDs = ["*"]
options.name_legacy = True
options.name_languages = ["*"]
options.glyph_names = True  # для перевірки нижче (кілька КБ)
options.hinting = False

sub = subset.Subsetter(options)
sub.populate(glyphs=sorted(letters | glyphs | {".notdef"}), unicodes=[ord(c) for c in chars])
sub.subset(font)
font.flavor = "woff2"
font.save(out)

# Перевірка: кожна назва зі списку і в підмножині складається в ту саму іконку.
sub_map = ligature_map(TTFont(out))
broken = [name for name in icons if sub_map.get(name) != full[name]]
if broken:
    sys.exit(f"Лігатури не збираються: {', '.join(broken)}")
print(f"ok: {len(icons)} іконок, {len(sub_map)} лігатур у підмножині")
