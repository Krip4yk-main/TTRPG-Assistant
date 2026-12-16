import { firstLetter, initials } from './initials';

describe('initials', () => {
  it('takes letters only, skipping quotes and signs', () => {
    expect(initials('Кав’ярня «Кубик»')).toBe('КК');
    expect(initials('Клуб «Срібний ворон»')).toBe('КС');
    expect(initials('"Гільдія" 42')).toBe('Г');
    expect(initials('— 7 —')).toBe('?');
    expect(firstLetter('_alex')).toBe('A');
    expect(firstLetter('123')).toBeNull();
  });
});
