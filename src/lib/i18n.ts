/* Локализация интерфейса. Пользовательский контент не переводится —
   он остаётся на языке, на котором его ввели. */

export const LOCALES = ['ru', 'en'] as const;
export type Locale = (typeof LOCALES)[number];

const DICT = {
  ru: {
    reference: 'Справка',
    draft: 'черновик',
    planned: 'в планах',
    adminLink: 'Редактор',
    mapAria: 'Карта посещённых и планируемых мест',
    lightboxAria: 'Просмотр медиа',
    close: 'Закрыть',
    prev: 'Предыдущее',
    next: 'Следующее',
    mediaMissing: 'Файл недоступен',
    chapter: 'Глава',
    emptyTitle: 'Журнал пока пуст',
    emptyBody:
      'Контента ещё нет. Войдите в редактор, чтобы добавить первую поездку — или запустите импорт из старой статичной страницы.',
    emptyCta: 'Войти в редактор',
  },
  en: {
    reference: 'Background',
    draft: 'draft',
    planned: 'planned',
    adminLink: 'Editor',
    mapAria: 'Map of visited and planned places',
    lightboxAria: 'Media viewer',
    close: 'Close',
    prev: 'Previous',
    next: 'Next',
    mediaMissing: 'File unavailable',
    chapter: 'Chapter',
    emptyTitle: 'The journal is empty',
    emptyBody:
      'No content yet. Sign in to the editor to add your first trip — or run the import from the old static page.',
    emptyCta: 'Sign in to the editor',
  },
} as const;

export type TranslationKey = keyof (typeof DICT)['ru'];

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value);
}

/** Возвращает функцию перевода; неизвестный ключ отдаётся как есть. */
export function translator(locale: Locale) {
  const table = DICT[locale];
  return (key: TranslationKey): string => table[key] ?? key;
}
