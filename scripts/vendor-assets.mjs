/* Раскладывает шрифты и Leaflet из node_modules в src/public/vendor и
   генерирует fonts.css. Внешние CDN в читательской части не используются:
   в части стран они недоступны, а без Prata/IBM Plex/Caveat страница теряет
   типографику, которая и есть половина её оформления.
   Запускается автоматически перед dev и build. */

import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'src/public/vendor');

// Кириллица обязательна: контент русскоязычный.
const SUBSETS = ['latin', 'cyrillic'];

const FONTS = [
  { pkg: 'prata', family: 'Prata', file: 'prata', weights: [400] },
  { pkg: 'ibm-plex-sans', family: 'IBM Plex Sans', file: 'ibm-plex-sans', weights: [400, 500, 600] },
  { pkg: 'ibm-plex-mono', family: 'IBM Plex Mono', file: 'ibm-plex-mono', weights: [400, 500] },
  { pkg: 'caveat', family: 'Caveat', file: 'caveat', weights: [500, 600] },
];

// Диапазоны символов подмножеств — из метаданных Google Fonts. Позволяют
// браузеру скачивать только нужный файл вместо обоих.
const UNICODE_RANGE = {
  latin:
    'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+2074,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD',
  cyrillic: 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116',
};

await mkdir(join(outDir, 'fonts'), { recursive: true });
await mkdir(join(outDir, 'leaflet'), { recursive: true });

const faces = [];
for (const font of FONTS) {
  for (const weight of font.weights) {
    for (const subset of SUBSETS) {
      const name = `${font.file}-${subset}-${weight}-normal.woff2`;
      const src = join(root, 'node_modules/@fontsource', font.pkg, 'files', name);
      await cp(src, join(outDir, 'fonts', name));
      faces.push(
        [
          '@font-face {',
          `  font-family: '${font.family}';`,
          '  font-style: normal;',
          '  font-display: swap;',
          `  font-weight: ${weight};`,
          `  src: url('/static/vendor/fonts/${name}') format('woff2');`,
          `  unicode-range: ${UNICODE_RANGE[subset]};`,
          '}',
        ].join('\n'),
      );
    }
  }
}

await writeFile(
  join(root, 'src/public/fonts.css'),
  `/* Файл сгенерирован scripts/vendor-assets.mjs — правки вносите там. */\n\n${faces.join('\n\n')}\n`,
);

// Leaflet: js, css и картинки маркеров (на них ссылается leaflet.css).
await cp(join(root, 'node_modules/leaflet/dist/leaflet.js'), join(outDir, 'leaflet/leaflet.js'));
await cp(join(root, 'node_modules/leaflet/dist/leaflet.css'), join(outDir, 'leaflet/leaflet.css'));
await cp(join(root, 'node_modules/leaflet/dist/images'), join(outDir, 'leaflet/images'), { recursive: true });

// leaflet.js поставляется с ссылкой на sourcemap, которую мы не копируем:
// без неё браузер каждый раз пишет 404 в консоль.
const leafletJsPath = join(outDir, 'leaflet/leaflet.js');
const leafletJs = await readFile(leafletJsPath, 'utf8');
await writeFile(leafletJsPath, leafletJs.replace(/\n\/\/# sourceMappingURL=.*$/m, '\n'));

console.log(`Шрифты и Leaflet разложены в src/public/vendor (${faces.length} начертаний)`);
