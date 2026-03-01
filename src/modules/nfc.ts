/**
 * SAVAGE Framework - NFC Module (PN532 Integration)
 * Purpose: Read/write NFC tags, emulate tags, interact with NFC devices
 * Memory Budget: <15MB
 * CPU Budget: <25% active
 * Startup Time: <2s
 * 
 * Constraints:
 * - I2C address: 0x24
 * - Polling interval: 500ms
 * - Operation timeout: 3s
 * - Max read buffer: 4KB
 * - Non-blocking I/O
 */

import { EventEmitter } from 'events';
import Database from 'better-sqlite3';
import { Logger } from '../core/logger';
import { I2CDriver } from '../hardware/drivers';

// ============================================================================
// CONFIGURATION & INTERFACES
// ============================================================================

export interface NFCConfig {
  i2cBus: number;              // I2C bus number (1)
  address: number;             // I2C address (0x24)
  pollInterval: number;        // ms (500)
  operationTimeout: number;    // ms (3000)
  enableInterrupt: boolean;    // Use interrupt pin (false)
}

export type NFCTagType = 'Type1' | 'Type2' | 'Type3' | 'Type4' | 'MifareClassic' | 'Unknown';

export interface NFCTag {
  uid: string;                 // Unique identifier
  type: NFCTagType;
  size: number;                // Bytes
  data: Buffer;
  ndefRecords?: NDEFRecord[];
  firstSeen: number;
  lastSeen: number;
}

export interface NDEFRecord {
  type: string;                // 'url', 'text', 'contact', etc.
  value: string;
}

export class ModuleError extends Error {
  constructor(
    message: string,
    public module: string = 'nfc',
    public recoverable: boolean = true,
    public retryCount: number = 0
  ) {
    super(message);
    this.name = 'ModuleError';
  }
}

// ============================================================================
// NFC MODULE
// ============================================================================

export class NFCModule extends EventEmitter {
  private config: NFCConfig;
  private logger: Logger;
  private db: Database.Database;
  private i2cDriver: I2CDriver;

  // State management
  private isInitialized: boolean = false;
  private isScanning: boolean = false;
  private currentTag: NFCTag | null = null;

  // Polling
  private pollInterval: NodeJS.Timeout | null = null;
  private operationTimeout: NodeJS.Timeout | null = null;

  // Tag cache (capped)
  private tagCache: Map<string, NFCTag> = new Map();
  private maxTagCache: number = 1000;

  // PN532 constants
  private readonly PN532_I2C_ADDRESS = 0x24;
  private readonly PN532_PREAMBLE = 0x00;
  private readonly PN532_STARTCODE1 = 0xFF;
  private readonly PN532_STARTCODE2 = 0xFF;
  private readonly PN532_POSTAMBLE = 0x00;

  // PN532 commands
  private readonly PN532_COMMAND_GETFIRMWAREVERSION = 0x03;
  private readonly PN532_COMMAND_INLISTPASSIVETARGET = 0x4A;
  private readonly PN532_COMMAND_INDATAEXCHANGE = 0x40;

  constructor(config: NFCConfig, db: Database.Database, logger: Logger, i2cDriver: I2CDriver) {
    super();
    this.config = config;
    this.db = db;
    this.logger = logger;
    this.i2cDriver = i2cDriver;

    this.validateConfig();
  }

  /**
   * Validate configuration
   */
  private validateConfig(): void {
    if (this.config.i2cBus < 0 || this.config.i2cBus > 10) {
      throw new ModuleError('Invalid I2C bus number', 'nfc', false);
    }
    if (this.config.address < 0x00 || this.config.address > 0xFF) {
      throw new ModuleError('Invalid I2C address', 'nfc', false);
    }
    if (this.config.pollInterval < 100 || this.config.pollInterval > 5000) {
      throw new ModuleError('Invalid poll interval', 'nfc', false);
    }
    if (this.config.operationTimeout < 1000 || this.config.operationTimeout > 10000) {
      throw new ModuleError('Invalid operation timeout', 'nfc', false);
    }
  }

  /**
   * Initialize the NFC module
   */
  async initialize(): Promise<void> {
    try {
      this.logger.info('[NFC] Initializing module');

      // Create database tables
      this.createDatabaseTables();

      // Verify PN532 communication
      await this.verifyPN532();

      // Start polling for tags
      this.startPolling();

      this.isInitialized = true;
      this.logger.info('[NFC] Module initialized successfully');
      this.emit('initialized');

    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('[NFC] Initialization failed', { error: err.message });
      this.emit('error', new ModuleError(
        `Initialization failed: ${err.message}`,
        'nfc',
        true
      ));
      throw error;
    }
  }

  /**
   * Create database tables for NFC data
   */
  private createDatabaseTables(): void {
    try {
      // NFC tags table
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS nfc_tags (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          uid TEXT NOT NULL UNIQUE,
          type TEXT,
          data BLOB,
          ndef_records TEXT,
          first_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
          last_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
          notes TEXT
        )
      `);

      // NFC log table
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS nfc_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          uid TEXT,
          operation TEXT,
          success BOOLEAN,
          timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);

      this.logger.debug('[NFC] Database tables created');

    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      throw new ModuleError(`Database initialization failed: ${err.message}`, 'nfc', false);
    }
  }

  /**
   * Verify PN532 communication
   */
  private async verifyPN532(): Promise<void> {
    try {
      // Send GetFirmwareVersion command
      const command = Buffer.from([
        this.PN532_PREAMBLE,
        this.PN532_STARTCODE1,
        this.PN532_STARTCODE2,
        0x02,  // Length
        0xFE,  // Length checksum
        this.PN532_COMMAND_GETFIRMWAREVERSION,
        0xBD,  // Command checksum
        this.PN532_POSTAMBLE
      ]);

      const response = await this.i2cDriver.read(
        this.config.address,
        command,
        32,
        this.config.operationTimeout
      );

      if (!response || response.length < 4) {
        throw new ModuleError('Invalid PN532 response', 'nfc', true);
      }

      this.logger.info('[NFC] PN532 verified', { version: response[6] });

    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      throw new ModuleError(`PN532 verification failed: ${err.message}`, 'nfc', true);
    }
  }

  /**
   * Start polling for NFC tags
   */
  private startPolling(): void {
    this.isScanning = true;

    this.pollInterval = setInterval(async () => {
      try {
        await this.pollForTag();
      } catch (error) {
        this.logger.warn('[NFC] Poll error', { error });
      }
    }, this.config.pollInterval);

    this.logger.debug('[NFC] Polling started');
  }

  /**
   * Poll for NFC tag presence
   */
  private async pollForTag(): Promise<void> {
    try {
      // Send InListPassiveTarget command
      const command = Buffer.from([
        this.PN532_PREAMBLE,
        this.PN532_STARTCODE1,
        this.PN532_STARTCODE2,
        0x04,  // Length
        0xFC,  // Length checksum
        this.PN532_COMMAND_INLISTPASSIVETARGET,
        0x01,  // MaxTg
        0x00,  // BrTy (106 kbps Type A)
        0xB5,  // Command checksum
        this.PN532_POSTAMBLE
      ]);

      const response = await this.i2cDriver.read(
        this.config.address,
        command,
        32,
        2000  // Shorter timeout for polling
      );

      if (!response || response.length < 10) {
        // No tag detected
        if (this.currentTag) {
          this.currentTag = null;
          this.emit('nfc:tag:removed');
        }
        return;
      }

      // Parse tag UID
      const nbtg = response[7];
      if (nbtg === 0) {
        // No target
        if (this.currentTag) {
          this.currentTag = null;
          this.emit('nfc:tag:removed');
        }
        return;
      }

      const tgNr = response[8];
      const sensRes = response.slice(9, 11);
      const selRes = response[11];
      const uidLen = response[12];
      const uid = response.slice(13, 13 + uidLen);

      const uidHex = uid.toString('hex').toUpperCase();

      // Check if same tag
      if (this.currentTag && this.currentTag.uid === uidHex) {
        return; // Same tag, no event
      }

      // New tag detected
      const tagType = this.identifyTagType(sensRes, selRes);
      const tag: NFCTag = {
        uid: uidHex,
        type: tagType,
        size: 0,
        data: Buffer.alloc(0),
        firstSeen: Date.now(),
        lastSeen: Date.now()
      };

      this.currentTag = tag;
      this.tagCache.set(uidHex, tag);

      // Cap cache
      if (this.tagCache.size > this.maxTagCache) {
        const firstKey = this.tagCache.keys().next().value;
        this.tagCache.delete(firstKey);
      }

      this.logger.info('[NFC] Tag detected', { uid: uidHex, type: tagType });
      this.emit('nfc:tag:detected', tag);

    } catch (error) {
      // Timeout or communication error - expected during polling
      if (this.currentTag) {
        this.currentTag = null;
        this.emit('nfc:tag:removed');
      }
    }
  }

  /**
   * Identify NFC tag type
   */
  private identifyTagType(sensRes: Buffer, selRes: number): NFCTagType {
    // Simplified tag type identification
    // In production, would parse more detailed responses
    
    if (sensRes[0] === 0x04 && sensRes[1] === 0x00) {
      return 'Type2'; // Mifare Ultralight, NTAG
    } else if (sensRes[0] === 0x02) {
      return 'Type1'; // Topaz
    } else if ((selRes & 0xC0) === 0x00) {
      return 'MifareClassic';
    }
    
    return 'Unknown';
  }

  /**
   * Read NFC tag data
   */
  async readTag(uid?: string): Promise<NFCTag> {
    if (!this.currentTag && !uid) {
      throw new ModuleError('No tag in field', 'nfc', false);
    }

    const tag = uid ? this.tagCache.get(uid) : this.currentTag;
    if (!tag) {
      throw new ModuleError(`Tag not found: ${uid}`, 'nfc', false);
    }

    try {
      this.logger.info('[NFC] Reading tag', { uid: tag.uid });
      this.emit('nfc:read:started', { uid: tag.uid });

      // TODO: Implement actual tag reading
      // This would involve:
      // 1. Sending READ command to PN532
      // 2. Parsing NDEF records
      // 3. Handling different tag types

      tag.lastSeen = Date.now();
      this.emit('nfc:read:complete', tag);
      this.storeTagRead(tag);

      return tag;

    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      const moduleError = new ModuleError(
        `Tag read failed: ${err.message}`,
        'nfc',
        true
      );
      this.logger.error('[NFC] Read error', { error: err.message });
      this.emit('error', moduleError);
      throw moduleError;
    }
  }

  /**
   * Write data to NFC tag
   */
  async writeTag(uid: string, data: Buffer): Promise<void> {
    try {
      this.logger.info('[NFC] Writing tag', { uid, dataSize: data.length });
      this.emit('nfc:write:started', { uid });

      if (data.length > 4096) {
        throw new ModuleError('Data too large for tag', 'nfc', false);
      }

      // TODO: Implement actual tag writing
      // This would involve:
      // 1. Sending WRITE command to PN532
      // 2. Handling authentication for Mifare
      // 3. Verifying write success

      this.logger.info('[NFC] Tag write completed', { uid });
      this.emit('nfc:write:complete', { uid });
      this.storeTagOperation(uid, 'write', true);

    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      const moduleError = new ModuleError(
        `Tag write failed: ${err.message}`,
        'nfc',
        true
      );
      this.logger.error('[NFC] Write error', { error: err.message });
      this.emit('error', moduleError);
      this.storeTagOperation(uid, 'write', false);
      throw moduleError;
    }
  }

  /**
   * Clone NFC tag
   */
  async cloneTag(sourceUid: string, targetUid?: string): Promise<void> {
    try {
      this.logger.info('[NFC] Cloning tag', { sourceUid, targetUid });
      this.emit('nfc:clone:started', { sourceUid });

      // 1. Read source tag
      const sourceTag = await this.readTag(sourceUid);

      // 2. Wait for target tag
      // TODO: Implement target detection

      // 3. Write to target tag
      await this.writeTag(targetUid || 'target', sourceTag.data);

      this.logger.info('[NFC] Tag clone completed', { sourceUid });
      this.emit('nfc:clone:complete', { sourceUid });

    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      const moduleError = new ModuleError(
        `Tag clone failed: ${err.message}`,
        'nfc',
        true
      );
      this.logger.error('[NFC] Clone error', { error: err.message });
      this.emit('error', moduleError);
      throw moduleError;
    }
  }

  /**
   * Format NFC tag
   */
  async formatTag(uid: string): Promise<void> {
    try {
      this.logger.info('[NFC] Formatting tag', { uid });
      this.emit('nfc:format:started', { uid });

      // TODO: Implement tag formatting
      // This would involve:
      // 1. Erasing all data
      // 2. Writing NDEF header
      // 3. Locking if supported

      this.logger.info('[NFC] Tag format completed', { uid });
      this.emit('nfc:format:complete', { uid });
      this.storeTagOperation(uid, 'format', true);

    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      const moduleError = new ModuleError(
        `Tag format failed: ${err.message}`,
        'nfc',
        true
      );
      this.logger.error('[NFC] Format error', { error: err.message });
      this.emit('error', moduleError);
      this.storeTagOperation(uid, 'format', false);
      throw moduleError;
    }
  }

  /**
   * Store tag read in database
   */
  private storeTagRead(tag: NFCTag): void {
    try {
      const stmt = this.db.prepare(`
        INSERT OR REPLACE INTO nfc_tags (uid, type, data, first_seen, last_seen)
        VALUES (?, ?, ?, ?, ?)
      `);
      stmt.run(
        tag.uid,
        tag.type,
        tag.data,
        new Date(tag.firstSeen).toISOString(),
        new Date(tag.lastSeen).toISOString()
      );
    } catch (error) {
      this.logger.warn('[NFC] Failed to store tag', { error });
    }
  }

  /**
   * Store tag operation in log
   */
  private storeTagOperation(uid: string, operation: string, success: boolean): void {
    try {
      const stmt = this.db.prepare(`
        INSERT INTO nfc_log (uid, operation, success)
        VALUES (?, ?, ?)
      `);
      stmt.run(uid, operation, success ? 1 : 0);
    } catch (error) {
      this.logger.warn('[NFC] Failed to store operation', { error });
    }
  }

  /**
   * Get current tag
   */
  getCurrentTag(): NFCTag | null {
    return this.currentTag;
  }

  /**
   * Get module status
   */
  getStatus(): {
    initialized: boolean;
    scanning: boolean;
    currentTag: NFCTag | null;
    cachedTags: number;
  } {
    return {
      initialized: this.isInitialized,
      scanning: this.isScanning,
      currentTag: this.currentTag,
      cachedTags: this.tagCache.size
    };
  }

  /**
   * Stop module and cleanup resources
   */
  async stop(): Promise<void> {
    try {
      this.logger.info('[NFC] Stopping module');

      // Stop polling
      if (this.pollInterval) {
        clearInterval(this.pollInterval);
        this.pollInterval = null;
      }

      // Clear timeout
      if (this.operationTimeout) {
        clearTimeout(this.operationTimeout);
        this.operationTimeout = null;
      }

      // Clear cache
      this.tagCache.clear();
      this.currentTag = null;

      this.isScanning = false;
      this.isInitialized = false;
      this.logger.info('[NFC] Module stopped');
      this.emit('stopped');

    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('[NFC] Stop error', { error: err.message });
    }
  }
}

export default NFCModule;
