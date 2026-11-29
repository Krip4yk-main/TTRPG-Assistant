import { describe, expect, it } from 'vitest';
import { hasContacts } from '../../src/telegram-channel/contacts.js';

const cp = (...codes: number[]) => String.fromCodePoint(...codes);

describe('hasContacts', () => {
  it.each([
    'Гра https://evil.example/x',
    'ftp://host',
    'пишіть mailto:a',
    'tg://resolve',
    'Заходь на evil.com',
    'EVIL.COM',
    'www.evil.io',
    't.me/evil',
    'казино.укр зайди',
    'сайт.онлайн',
    'xn--80ak6aa92e.com',
    'тест.xn--j1amh',
    '192.168.0.1',
    '@evil_bot',
    'пиши @майстер',
    'me@evil.example',
    'Гра #казино',
    '#2нри',
    '/start',
    'тисни /casino зараз',
    '(/go)',
    '+380 67 123 45 67',
    '0671234567',
    '067-123-45-67',
    '(067) 123 45 67',
    '+1 555 0100 22',
    '4111 1111 1111 1111',
    // невидимі й повноширинні знаки
    `evil${cp(0x200b)}.com`,
    `evil.${cp(0x00ad)}com`,
    `${cp(0xff20)}evil`,
    `evil${cp(0xff0e)}com`,
    `evil${cp(0x3002)}com`,
    `${cp(0xff03)}тег`,
    `067${cp(0x2060)}1234567`,
  ])('посилання чи контакт: %j', (s) => {
    expect(hasContacts(s)).toBe(true);
  });

  it.each([
    'Гра №2',
    'Гра #2',
    'D&D 5.5',
    'D&D 3.5e',
    '18:00',
    'В.О.Р.О.Н.',
    'S.T.A.L.K.E.R.',
    'v2.0',
    'AD&D/OSR',
    '1/2',
    '24/7',
    'Підземелля, дракони й т.д.',
    'Кінець.Початок',
    'Старт 01.12.2026 о 18:00',
    '2026-12-01 18:00',
    'Сезон 2024-2026',
    'Гра @ Київ',
    'Вхід — 100–200 грн',
    'Івано-Франківськ',
    'Хто вбив лорда?..',
    'Глава 10.5: Тінь',
    `Емодзі ${cp(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467)}`,
  ])('звичайна назва: %j', (s) => {
    expect(hasContacts(s)).toBe(false);
  });
});
