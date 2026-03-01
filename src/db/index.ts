/**
 * SAVAGE Framework - Database Connection
 */

import Database from 'better-sqlite3';
import path from 'path';
import { config } from '../config';
import { runMigrations } from './migrations';

let _db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (!_db) {
    const dbPath = path.join(config.server.dataDir, 'savage.db');
    _db = new Database(dbPath);
    _db.pragma('journal_mode = WAL');
    _db.pragma('synchronous = NORMAL');
    _db.pragma('cache_size = -2000'); // 2MB cache
    
    // Run migrations
    runMigrations(_db);
  }
  return _db;
}

export function closeDb(): void {
  if (_db) {
    _db.close();
    _db = null;
  }
}
