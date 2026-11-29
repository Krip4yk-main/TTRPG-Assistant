/** Шаблон як текст: `import html from './x.html' with { loader: 'text' }` (лише в тестах). */
declare module '*.html' {
  const text: string;
  export default text;
}
