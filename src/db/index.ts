import { mkdirSync } from 'node:fs';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { config, dbFile } from '../config.js';
import * as schema from './schema.js';

mkdirSync(config.dataDir, { recursive: true });

export const sqlite = new Database(dbFile);
// WAL: читатели не блокируют пишущую админку. foreign_keys включаем явно —
// в SQLite они по умолчанию выключены, а на них держатся каскадные удаления.
sqlite.pragma('journal_mode = WAL');
sqlite.pragma('foreign_keys = ON');
sqlite.pragma('busy_timeout = 5000');

export const db = drizzle(sqlite, { schema });
export { schema };
