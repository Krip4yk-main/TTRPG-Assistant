import type { YearRecapDto } from '@nri/shared';

export interface YearImageTexts {
  title: string;
  site: string;
  /** Рядки «число — підпис». */
  facts: { value: string; label: string }[];
  months: string[];
}

const W = 1080;
const H = 1350;
const PAD = 96;

/**
 * Картинка «Мій ігровий рік» кольорами чинного дизайну. Лише числа, нік і рік: ні назв ігор, ні
 * інших людей. Малюється в браузері й нікуди не надсилається.
 */
export function drawYearImage(
  canvas: HTMLCanvasElement,
  recap: YearRecapDto,
  nickname: string,
  texts: YearImageTexts,
  style: CSSStyleDeclaration,
  headingFont: string,
): void {
  canvas.width = W;
  canvas.height = H;
  const c = canvas.getContext('2d');
  if (!c) return;
  const color = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  const bg = color('--nri-surface-raised', '#ffffff');
  const ink = color('--nri-text', '#1a1a1a');
  const muted = color('--nri-text-muted', ink);
  const main = color('--nri-primary', ink);
  const body = style.fontFamily || 'sans-serif';

  c.fillStyle = bg;
  c.fillRect(0, 0, W, H);
  c.strokeStyle = main;
  c.lineWidth = 6;
  c.strokeRect(36, 36, W - 72, H - 72);

  const text = (t: string, x: number, y: number, font: string, fill: string, max = W - 2 * PAD) => {
    c.font = font;
    c.fillStyle = fill;
    c.fillText(t, x, y, max);
  };
  text(texts.title, PAD, 150, `600 44px ${headingFont}`, muted);
  text(String(recap.year), PAD, 320, `700 190px ${headingFont}`, main);
  text(nickname, PAD, 390, `600 52px ${headingFont}`, ink);

  const col = (W - 2 * PAD) / 2;
  texts.facts.slice(0, 6).forEach((f, i) => {
    const x = PAD + (i % 2) * col;
    const y = 540 + Math.floor(i / 2) * 160;
    text(f.value, x, y, `700 84px ${headingFont}`, ink, col - 24);
    text(f.label, x, y + 48, `400 32px ${body}`, muted, col - 24);
  });

  const top = Math.max(1, ...recap.months);
  const bar = (W - 2 * PAD) / 12;
  recap.months.forEach((n, i) => {
    const h = Math.round((n / top) * 170);
    c.fillStyle = n ? main : muted;
    c.globalAlpha = n ? 1 : 0.35;
    c.fillRect(PAD + i * bar + 8, 1170 - Math.max(h, 4), bar - 16, Math.max(h, 4));
    c.globalAlpha = 1;
    c.textAlign = 'center';
    text(texts.months[i] ?? '', PAD + i * bar + bar / 2, 1215, `400 26px ${body}`, muted, bar);
    c.textAlign = 'left';
  });
  text(texts.site, PAD, H - 76, `600 34px ${headingFont}`, muted);
}

/** Грані шрифтів, якими малюємо: сторінка могла їх ще не завантажити. Не довше 2 с. */
export async function loadFonts(fonts: readonly string[]): Promise<void> {
  const faces = document.fonts as FontFaceSet | undefined;
  if (!faces?.load) return;
  const ready = Promise.all(fonts.map((f) => faces.load(f, 'Мій 0123456789'))).catch(
    () => undefined,
  );
  await Promise.race([ready, new Promise((r) => setTimeout(r, 2000))]);
}

/** Зберегти полотно файлом; `false` — браузер не зміг. */
export function saveCanvas(canvas: HTMLCanvasElement, name: string): Promise<boolean> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => {
      if (!blob) return resolve(false);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      resolve(true);
    }, 'image/png');
  });
}
