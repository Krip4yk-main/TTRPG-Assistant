/** `%`, `_` і `\` у LIKE — буквально. */
export const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
