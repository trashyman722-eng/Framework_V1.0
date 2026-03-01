/**
 * SAVAGE Framework - Database Migrations
 * Centralized schema management with version tracking
 */

import Database from 'better-sqlite3';

export interface Migration {
  version: number;
  name: string;
  up: (db: Database.Database) => void;
  down?: (db: Database.Database) => void;
}

// Define all migrations in order
const migrations: Migration[] = [
  {
    version: 1,
    name: 'Initial schema',
    up: (db) => {
      // Hunting module tables
      db.exec(`
        CREATE TABLE IF NOT EXISTS handshakes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          bssid TEXT NOT NULL,
          essid TEXT,
          channel INTEGER,
          timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
          filename TEXT,
          verified BOOLEAN DEFAULT 0,
          CONSTRAINT unique_handshake UNIQUE(bssid, essid)
        );

        CREATE TABLE IF NOT EXISTS networks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          bssid TEXT NOT NULL UNIQUE,
          essid TEXT,
          channel INTEGER,
          encryption TEXT,
          signal INTEGER,
          first_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
          last_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
          clients_seen INTEGER DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS clients (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          mac TEXT NOT NULL UNIQUE,
          manufacturer TEXT,
          first_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
          last_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
          probes TEXT
        );
      `);

      // Raid module tables
      db.exec(`
        CREATE TABLE IF NOT EXISTS attacks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          attack_id TEXT NOT NULL UNIQUE,
          type TEXT NOT NULL,
          target TEXT,
          parameters TEXT,
          start_time DATETIME DEFAULT CURRENT_TIMESTAMP,
          end_time DATETIME,
          status TEXT,
          result TEXT
        );

        CREATE TABLE IF NOT EXISTS credentials (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          type TEXT NOT NULL,
          target TEXT,
          username TEXT,
          password TEXT,
          timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
          attack_id TEXT,
          FOREIGN KEY (attack_id) REFERENCES attacks(attack_id)
        );
      `);

      // NFC module tables
      db.exec(`
        CREATE TABLE IF NOT EXISTS nfc_tags (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          uid TEXT NOT NULL UNIQUE,
          type TEXT,
          data BLOB,
          ndef_records TEXT,
          first_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
          last_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
          notes TEXT
        );

        CREATE TABLE IF NOT EXISTS nfc_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          uid TEXT,
          operation TEXT,
          success BOOLEAN,
          timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
        );
      `);

      // RFID module tables
      db.exec(`
        CREATE TABLE IF NOT EXISTS rfid_cards (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          card_id TEXT NOT NULL UNIQUE,
          format TEXT,
          first_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
          last_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
          seen_count INTEGER DEFAULT 1,
          notes TEXT
        );

        CREATE TABLE IF NOT EXISTS rfid_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          card_id TEXT,
          raw_data TEXT,
          valid BOOLEAN,
          timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
        );
      `);
    },
    down: (db) => {
      db.exec(`
        DROP TABLE IF EXISTS handshakes;
        DROP TABLE IF EXISTS networks;
        DROP TABLE IF EXISTS clients;
        DROP TABLE IF EXISTS attacks;
        DROP TABLE IF EXISTS credentials;
        DROP TABLE IF EXISTS nfc_tags;
        DROP TABLE IF EXISTS nfc_log;
        DROP TABLE IF EXISTS rfid_cards;
        DROP TABLE IF EXISTS rfid_log;
      `);
    }
  },
  {
    version: 2,
    name: 'Add indexes for performance',
    up: (db) => {
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_handshakes_bssid ON handshakes(bssid);
        CREATE INDEX IF NOT EXISTS idx_handshakes_timestamp ON handshakes(timestamp);
        CREATE INDEX IF NOT EXISTS idx_networks_bssid ON networks(bssid);
        CREATE INDEX IF NOT EXISTS idx_networks_last_seen ON networks(last_seen);
        CREATE INDEX IF NOT EXISTS idx_clients_mac ON clients(mac);
        CREATE INDEX IF NOT EXISTS idx_clients_last_seen ON clients(last_seen);
        CREATE INDEX IF NOT EXISTS idx_attacks_attack_id ON attacks(attack_id);
        CREATE INDEX IF NOT EXISTS idx_attacks_start_time ON attacks(start_time);
        CREATE INDEX IF NOT EXISTS idx_credentials_attack_id ON credentials(attack_id);
        CREATE INDEX IF NOT EXISTS idx_credentials_timestamp ON credentials(timestamp);
        CREATE INDEX IF NOT EXISTS idx_nfc_tags_uid ON nfc_tags(uid);
        CREATE INDEX IF NOT EXISTS idx_nfc_tags_last_seen ON nfc_tags(last_seen);
        CREATE INDEX IF NOT EXISTS idx_nfc_log_timestamp ON nfc_log(timestamp);
        CREATE INDEX IF NOT EXISTS idx_rfid_cards_card_id ON rfid_cards(card_id);
        CREATE INDEX IF NOT EXISTS idx_rfid_cards_last_seen ON rfid_cards(last_seen);
        CREATE INDEX IF NOT EXISTS idx_rfid_log_timestamp ON rfid_log(timestamp);
      `);
    },
    down: (db) => {
      db.exec(`
        DROP INDEX IF EXISTS idx_handshakes_bssid;
        DROP INDEX IF EXISTS idx_handshakes_timestamp;
        DROP INDEX IF EXISTS idx_networks_bssid;
        DROP INDEX IF EXISTS idx_networks_last_seen;
        DROP INDEX IF EXISTS idx_clients_mac;
        DROP INDEX IF EXISTS idx_clients_last_seen;
        DROP INDEX IF EXISTS idx_attacks_attack_id;
        DROP INDEX IF EXISTS idx_attacks_start_time;
        DROP INDEX IF EXISTS idx_credentials_attack_id;
        DROP INDEX IF EXISTS idx_credentials_timestamp;
        DROP INDEX IF EXISTS idx_nfc_tags_uid;
        DROP INDEX IF EXISTS idx_nfc_tags_last_seen;
        DROP INDEX IF EXISTS idx_nfc_log_timestamp;
        DROP INDEX IF EXISTS idx_rfid_cards_card_id;
        DROP INDEX IF EXISTS idx_rfid_cards_last_seen;
        DROP INDEX IF EXISTS idx_rfid_log_timestamp;
      `);
    }
  },
  {
    version: 3,
    name: 'Add metadata columns',
    up: (db) => {
      db.exec(`
        ALTER TABLE handshakes ADD COLUMN metadata TEXT;
        ALTER TABLE networks ADD COLUMN metadata TEXT;
        ALTER TABLE clients ADD COLUMN metadata TEXT;
        ALTER TABLE attacks ADD COLUMN metadata TEXT;
        ALTER TABLE credentials ADD COLUMN metadata TEXT;
        ALTER TABLE nfc_tags ADD COLUMN metadata TEXT;
        ALTER TABLE rfid_cards ADD COLUMN metadata TEXT;
      `);
    },
    down: (db) => {
      // SQLite doesn't support DROP COLUMN directly, would need recreate table
      // This is why we rarely provide down migrations in production
    }
  }
];

/**
 * Run migrations up to target version
 */
export function migrateUp(db: Database.Database, targetVersion?: number): void {
  const currentVersion = db.pragma('user_version', { simple: true }) as number;
  const maxVersion = targetVersion || migrations[migrations.length - 1].version;

  if (currentVersion >= maxVersion) {
    console.log(`[Migrations] Database already at version ${currentVersion}`);
    return;
  }

  console.log(`[Migrations] Current version: ${currentVersion}, Target: ${maxVersion}`);

  // Run migrations in order
  for (const migration of migrations) {
    if (migration.version > currentVersion && migration.version <= maxVersion) {
      console.log(`[Migrations] Applying v${migration.version}: ${migration.name}`);
      
      // Start transaction
      db.exec('BEGIN TRANSACTION');
      
      try {
        migration.up(db);
        db.pragma(`user_version = ${migration.version}`);
        db.exec('COMMIT');
        console.log(`[Migrations] v${migration.version} applied successfully`);
      } catch (error) {
        db.exec('ROLLBACK');
        console.error(`[Migrations] Failed to apply v${migration.version}:`, error);
        throw error;
      }
    }
  }
}

/**
 * Rollback to previous version (dangerous in production - use with caution)
 */
export function migrateDown(db: Database.Database, steps: number = 1): void {
  const currentVersion = db.pragma('user_version', { simple: true }) as number;
  const targetVersion = Math.max(0, currentVersion - steps);

  if (currentVersion === 0) {
    console.log('[Migrations] Already at version 0');
    return;
  }

  console.log(`[Migrations] Rolling back from ${currentVersion} to ${targetVersion}`);

  // Run migrations in reverse order
  for (let i = migrations.length - 1; i >= 0; i--) {
    const migration = migrations[i];
    if (migration.version <= currentVersion && migration.version > targetVersion) {
      if (!migration.down) {
        console.warn(`[Migrations] v${migration.version} has no down migration, skipping`);
        continue;
      }

      console.log(`[Migrations] Rolling back v${migration.version}: ${migration.name}`);
      
      db.exec('BEGIN TRANSACTION');
      
      try {
        migration.down(db);
        db.pragma(`user_version = ${migration.version - 1}`);
        db.exec('COMMIT');
        console.log(`[Migrations] v${migration.version} rolled back`);
      } catch (error) {
        db.exec('ROLLBACK');
        console.error(`[Migrations] Failed to roll back v${migration.version}:`, error);
        throw error;
      }
    }
  }
}

/**
 * Get migration status
 */
export function getMigrationStatus(db: Database.Database): {
  currentVersion: number;
  availableMigrations: number;
  pendingMigrations: Migration[];
  appliedMigrations: Migration[];
} {
  const currentVersion = db.pragma('user_version', { simple: true }) as number;
  
  const applied = migrations.filter(m => m.version <= currentVersion);
  const pending = migrations.filter(m => m.version > currentVersion);

  return {
    currentVersion,
    availableMigrations: migrations.length,
    pendingMigrations: pending,
    appliedMigrations: applied,
  };
}

/**
 * Reset database (DANGER: deletes all data)
 */
export function resetDatabase(db: Database.Database): void {
  console.warn('[Migrations] RESETTING DATABASE - ALL DATA WILL BE LOST');
  
  db.exec('BEGIN TRANSACTION');
  
  try {
    // Drop all tables
    db.exec(`
      DROP TABLE IF EXISTS handshakes;
      DROP TABLE IF EXISTS networks;
      DROP TABLE IF EXISTS clients;
      DROP TABLE IF EXISTS attacks;
      DROP TABLE IF EXISTS credentials;
      DROP TABLE IF EXISTS nfc_tags;
      DROP TABLE IF EXISTS nfc_log;
      DROP TABLE IF EXISTS rfid_cards;
      DROP TABLE IF EXISTS rfid_log;
    `);
    
    // Reset version
    db.pragma('user_version = 0');
    
    db.exec('COMMIT');
    console.log('[Migrations] Database reset complete');
  } catch (error) {
    db.exec('ROLLBACK');
    console.error('[Migrations] Reset failed:', error);
    throw error;
  }
}

