import { z } from 'zod';

/** Чинні версії правових текстів (дата редакції). Нова версія — знову попросити прийняти. */
export const LEGAL_DOCS = {
  terms: '2026-12-01',
  privacy: '2026-12-02',
  limits: '2026-11-29',
  /** Нерозголошення для персоналу (приймають із роллю модератора й вище). */
  staff: '2026-12-01',
} as const;
export type LegalDoc = keyof typeof LEGAL_DOCS;

/** Документи, які приймають при реєстрації чи на плашці (згода на «Мої межі» — окремо). */
export const ACCEPTED_LEGAL_DOCS = ['terms', 'privacy'] as const satisfies LegalDoc[];
export type AcceptedLegalDoc = (typeof ACCEPTED_LEGAL_DOCS)[number];

const version = z.string().min(1).max(16);

/** Прийняте при реєстрації: версії текстів, які бачила людина. */
export const acceptedLegalSchema = z.object({ terms: version, privacy: version });
export type AcceptedLegal = z.infer<typeof acceptedLegalSchema>;

/** `POST /api/me/legal` → `MeDto`. Версія має бути чинною. */
export const acceptLegalSchema = z
  .object({ doc: z.enum([...ACCEPTED_LEGAL_DOCS, 'staff']), version })
  .strict();
export type AcceptLegalInput = z.infer<typeof acceptLegalSchema>;

/** Версія згоди в `PUT /api/me/limits`. */
export const limitsConsentSchema = version;
