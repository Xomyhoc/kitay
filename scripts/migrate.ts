import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { db } from '../src/db/index.js';

// Применяет SQL-миграции из ./drizzle. Вызывается при старте сервера
// и вручную командой npm run db:migrate.
migrate(db, { migrationsFolder: './drizzle' });
console.log('Миграции применены / migrations applied');
