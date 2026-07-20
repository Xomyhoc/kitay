/* Импорт контента из статичной версии страницы.
 *
 *   npm run import -- --html ./index.html --photos ./photos
 *   npm run import -- --html ./index.html --dry-run     (только разбор, без записи)
 *   npm run import -- --html ./index.html --photos ./photos --force
 *
 * Без --force импорт отказывается работать по непустой базе, чтобы случайный
 * повторный запуск не затёр то, что уже отредактировали руками.
 */

import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { db, schema, sqlite } from '../src/db/index.js';
import { importFromHtml, type ImportReport } from '../src/lib/import-html.js';
import { originalPath } from '../src/lib/storage.js';

type Args = { html: string; photos: string | null; dryRun: boolean; force: boolean };

function parseArgs(argv: string[]): Args {
  const args: Args = { html: 'index.html', photos: null, dryRun: false, force: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--html') args.html = argv[++i] ?? args.html;
    else if (arg === '--photos') args.photos = argv[++i] ?? null;
    else if (arg === '--dry-run') args.dryRun = true;
    else if (arg === '--force') args.force = true;
  }
  return args;
}

function contentExists(): boolean {
  return db.select({ id: schema.trips.id }).from(schema.trips).get() !== undefined;
}

async function wipeContent(): Promise<number> {
  // Файлы удаляем до записей: иначе ключи потеряются и копии останутся
  // на диске мусором, который никто уже не свяжет с контентом.
  const rows = db
    .select({ storageKey: schema.media.storageKey, ext: schema.media.ext })
    .from(schema.media)
    .all();
  let removed = 0;
  for (const row of rows) {
    await rm(originalPath(row.storageKey, row.ext), { force: true });
    removed++;
  }

  // Порядок важен: сначала зависимые таблицы, потом поездки.
  db.delete(schema.media).run();
  db.delete(schema.places).run();
  db.delete(schema.dayGroups).run();
  db.delete(schema.planCards).run();
  db.delete(schema.mapPoints).run();
  db.delete(schema.mapSegments).run();
  db.delete(schema.routes).run();
  db.delete(schema.tips).run();
  db.delete(schema.trips).run();
  return removed;
}

function printReport(report: ImportReport, dryRun: boolean): void {
  const lines = [
    '',
    dryRun ? '=== Пробный разбор (в базу ничего не записано) ===' : '=== Импорт завершён ===',
    `  поездки:        ${report.trips}`,
    `  дни:            ${report.dayGroups}`,
    `  места:          ${report.places}`,
    `  карточки init:  ${report.planCards}`,
    `  советы:         ${report.tips}`,
    `  маршруты:       ${report.routes}`,
    `  точки карты:    ${report.mapPoints}`,
    `  линии карты:    ${report.mapSegments}`,
    `  медиа:          ${report.mediaImported} (фото ${report.photos}, видео ${report.videos})`,
  ];
  if (report.mediaDuplicates) lines.push(`  повторов файла: ${report.mediaDuplicates}`);
  if (report.emptyCaptions) lines.push(`  пустых подписей:${report.emptyCaptions} — заполните их в редакторе`);

  if (report.missingFiles.length) {
    lines.push('', `  НЕ НАЙДЕНЫ ФАЙЛЫ (${report.missingFiles.length}):`);
    for (const file of report.missingFiles) lines.push(`    - ${file}`);
  }
  if (report.unreferencedFiles.length) {
    lines.push(
      '',
      `  ФАЙЛЫ БЕЗ ССЫЛОК В ГАЛЕРЕЯХ (${report.unreferencedFiles.length}) — не отображались и в статичной версии,`,
      '  добавьте их в нужное место через редактор, если они нужны:',
    );
    for (const file of report.unreferencedFiles) lines.push(`    - ${file}`);
  }
  if (report.warnings.length) {
    lines.push('', '  Предупреждения:');
    for (const warning of report.warnings) lines.push(`    - ${warning}`);
  }
  lines.push('');
  console.log(lines.join('\n'));
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  migrate(db, { migrationsFolder: resolve(import.meta.dirname, '../drizzle') });

  if (!args.dryRun && contentExists()) {
    if (!args.force) {
      console.error(
        'В базе уже есть контент. Повторный импорт затрёт его.\n' +
          'Запустите с --force, если это именно то, что нужно.',
      );
      process.exit(1);
    }
    const removed = await wipeContent();
    console.log(`Прежний контент удалён: записей медиа ${removed}`);
  }

  const report = await importFromHtml({
    htmlPath: resolve(args.html),
    photosDir: args.photos ? resolve(args.photos) : null,
    dryRun: args.dryRun,
  });

  printReport(report, args.dryRun);
  sqlite.close();
  // ненайденные файлы — повод для ненулевого кода возврата в CI
  process.exit(report.missingFiles.length ? 2 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
