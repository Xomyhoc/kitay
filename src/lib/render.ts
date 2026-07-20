import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Eta } from 'eta';

const here = dirname(fileURLToPath(import.meta.url));
// в dev шаблоны лежат рядом с исходниками, в сборке — рядом с dist/src
const viewsDir = resolve(here, '../views');

export const eta = new Eta({
  views: viewsDir,
  cache: process.env.NODE_ENV === 'production',
  // <%= %> экранируется, сырой HTML контента выводится через <%~ %>
  autoEscape: true,
  autoTrim: false,
});

export function render(template: string, data: Record<string, unknown>): string {
  return eta.render(template, data);
}
