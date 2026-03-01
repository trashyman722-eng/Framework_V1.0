/**
 * SAVAGE Framework - RFID Module (RDM6300 Integration)
 * Purpose: Read low-frequency RFID cards (125kHz), typically used for access control
 * Memory Budget: <15MB
 * CPU Budget: <25% active
 * Startup Time: <2s
 * 
 * Constraints:
 * - UART device: /dev/serial0
 * - Baud rate: 9600
 * - Buffer: 1KB circular buffer
 * - Timeout: 100ms between characters
 * - Flush interval: 100ms
 * - Duplicate timeout: 2000ms
 * - Max history: 100 cards (capped)
 */

import { EventEmitter } from 'events';
import { SerialPort } from 'serialport';
import Database from 'better-sqlite3';
import { Logger } from '../core/logger';

// ============================================================================
// CONFIGURATION & INTERFACES
// ============================================================================

export interface RFIDConfig {
  uartDevice: string;          // /dev/serial0
  baudRate: number;            // 9600
  dataBits: number;            // 8
  stopBits: number;            // 1
  parity: string;              // 'none'
  duplicateTimeout: number;    // 2000ms
  enableBeep: boolean;         // true
}

export interface RFIDCard {
  cardId: string;              // 10-character HEX ID
  format: string;              // 'HID', 'EM4100', etc.
  firstSeen: number;
  lastSeen: number;
  seenCount: number;
  notes?: string;
}

export class ModuleError extends Error {
  constructor(
    message: string,
    public module: string = 'rfid',
    public recoverable: boolean = true,
    public retryCount: number = 0
  ) {
    super(message);
    this.name = 'ModuleError';
  }
}

// ============================================================================
// RFID MODULE
// ============================================================================

export class RFIDModule extends EventEmitter {
  private config: RFIDConfig;
  private logger: Logger;
  private db: Database.Database;

  // State management
  private isInitialized: boolean = false;
  private isListening: boolean = false;

  // Serial port
  private serialPort: SerialPort | null = null;
  private reconnectAttempts: number = 0;
  private maxReconnectAttempts: number = 10;
  private reconnectDelay: number = 1000;

  // Data buffer
  private readBuffer: Buffer = Buffer.alloc(1024);
  private bufferIndex: number = 0;
  private readonly BUFFER_SIZE: number = 1024;

  // Card tracking
  private cardHistory: Map<string, RFIDCard> = new Map();
  private maxHistory: number = 100;
  private lastCardTime: number = 0;
  private lastCardId: string = '';

  // Timeouts
  private charTimeout: NodeJS.Timeout | null = null;
  private flushInterval: NodeJS.Timeout | null = null;
  private reconnectTimeout: NodeJS.Timeout | null = null;

  // RDM6300 constants
  private readonly FRAME_START = 0x02;
  private readonly FRAME_END = 0x03;
  private readonly FRAME_MIN_LENGTH = 14;  // 0x02 + 10 HEX + checksum + 0x03

  constructor(config: RFIDConfig, db: Database.Database, logger: Logger) {
    super();
    this.config = config;
    this.db = db;
    this.logger = logger;

    this.validateConfig();
  }

  /**
   * Validate configuration
   */
  private validateConfig(): void {
    if (!this.config.uartDevice) {
      throw new ModuleError('UART device not specified', 'rfid', false);
    }
    if (this.config.baudRate < 300 || this.config.baudRate > 115200) {
      throw new ModuleError('Invalid baud rate', 'rfid', false);
    }
    if (this.config.duplicateTimeout < 100 || this.config.duplicateTimeout > 10000) {
      throw new ModuleError('Invalid duplicate timeout', 'rfid', false);
    }
  }

  /**
   * Initialize the RFID module
   */
  async initialize(): Promise<void> {
    try {
      this.logger.info('[RFID] Initializing module');

      // Create database tables
      this.createDatabaseTables();

      // Open serial port
      await this.openSerialPort();

      // Start listening
      this.startListening();

      this.isInitialized = true;
      this.logger.info('[RFID] Module initialized successfully');
      this.emit('initialized');

    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('[RFID] Initialization failed', { error: err.message });
      this.emit('error', new ModuleError(
        `Initialization failed: ${err.message}`,
        'rfid',
        true
      ));
      throw error;
    }
  }

  /**
   * Create database tables for RFID data
   */
  private createDatabaseTables(): void {
    try {
      // RFID cards table
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS rfid_cards (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          card_id TEXT NOT NULL UNIQUE,
          format TEXT,
          first_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
          last_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
          seen_count INTEGER DEFAULT 1,
          notes TEXT
        )
      `);

      // RFID log table
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS rfid_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          card_id TEXT,
          raw_data TEXT,
          valid BOOLEAN,
          timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);

      this.logger.debug('[RFID] Database tables created');

    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      throw new ModuleError(`Database initialization failed: ${err.message}`, 'rfid', false);
    }
  }

  /**
   * Open serial port
   */
  private async openSerialPort(): Promise<void> {
    return new Promise((resolve, reject) => {
      try {
        this.serialPort = new SerialPort({
          path: this.config.uartDevice,
          baudRate: this.config.baudRate,
          dataBits: this.config.dataBits,
          stopBits: this.config.stopBits,
          parity: this.config.parity as any,
          autoOpen: false
        });

        this.serialPort.open((error) => {
          if (error) {
            reject(new ModuleError(`Failed to open serial port: ${error.message}`, 'rfid', true));
            return;
          }

          this.logger.info('[RFID] Serial port opened', {
            device: this.config.uartDevice,
            baudRate: this.config.baudRate
          });

          // Setup data handler
          this.serialPort!.on('data', (data) => {
            this.handleSerialData(data);
          });

          // Setup error handler
          this.serialPort!.on('error', (error) => {
            this.logger.error('[RFID] Serial port error', { error: error.message });
            this.handleSerialError(error);
          });

          // Setup close handler
          this.serialPort!.on('close', () => {
            this.logger.warn('[RFID] Serial port closed');
            this.handleSerialClose();
          });

          this.reconnectAttempts = 0;
          resolve();
        });

      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        reject(new ModuleError(`Serial port setup failed: ${err.message}`, 'rfid', true));
      }
    });
  }

  /**
   * Close serial port
   */
  private async closeSerialPort(): Promise<void> {
    return new Promise((resolve) => {
      if (!this.serialPort || !this.serialPort.isOpen) {
        resolve();
        return;
      }

      this.serialPort.close(() => {
        this.serialPort = null;
        this.logger.info('[RFID] Serial port closed');
        resolve();
      });
    });
  }

  /**
   * Start listening for cards
   */
  private startListening(): void {
    this.isListening = true;

    // Setup buffer flush interval
    this.flushInterval = setInterval(() => {
      this.flushBuffer();
    }, 100);

    this.logger.debug('[RFID] Listening started');
  }

  /**
   * Stop listening for cards
   */
  private stopListening(): void {
    this.isListening = false;

    if (this.flushInterval) {
      clearInterval(this.flushInterval);
      this.flushInterval = null;
    }

    if (this.charTimeout) {
      clearTimeout(this.charTimeout);
      this.charTimeout = null;
    }

    this.logger.debug('[RFID] Listening stopped');
  }

  /**
   * Handle incoming serial data
   */
  private handleSerialData(data: Buffer): void {
    if (!this.isListening) return;

    try {
      // Add to buffer
      for (let i = 0; i < data.length; i++) {
        const byte = data[i];

        // Check for buffer overflow
        if (this.bufferIndex >= this.BUFFER_SIZE) {
          this.logger.warn('[RFID] Buffer overflow, flushing');
          this.emit('rfid:buffer:overflow');
          this.flushBuffer();
        }

        this.readBuffer[this.bufferIndex++] = byte;

        // Reset char timeout
        if (this.charTimeout) {
          clearTimeout(this.charTimeout);
        }

        this.charTimeout = setTimeout(() => {
          this.flushBuffer();
        }, 100);

        // Check for frame end
        if (byte === this.FRAME_END && this.bufferIndex >= this.FRAME_MIN_LENGTH) {
          this.processFrame();
        }
      }

    } catch (error) {
      this.logger.error('[RFID] Data handling error', { error });
    }
  }

  /**
   * Process complete RFID frame
   */
  private processFrame(): void {
    try {
      // Find frame start
      let startIndex = -1;
      for (let i = 0; i < this.bufferIndex; i++) {
        if (this.readBuffer[i] === this.FRAME_START) {
          startIndex = i;
          break;
        }
      }

      if (startIndex === -1) {
        this.flushBuffer();
        return;
      }

      // Find frame end
      let endIndex = -1;
      for (let i = startIndex + 1; i < this.bufferIndex; i++) {
        if (this.readBuffer[i] === this.FRAME_END) {
          endIndex = i;
          break;
        }
      }

      if (endIndex === -1) {
        return; // Incomplete frame
      }

      // Extract frame
      const frameLength = endIndex - startIndex + 1;
      const frame = this.readBuffer.slice(startIndex, endIndex + 1);

      // Validate frame
      if (!this.validateFrame(frame)) {
        this.logger.warn('[RFID] Invalid frame checksum');
        this.storeRawData(frame, false);
        this.emit('rfid:error', 'Invalid checksum');
      } else {
        // Parse card ID
        const cardId = this.parseCardId(frame);
        this.handleCardRead(cardId, frame);
      }

      // Remove processed frame from buffer
      const remaining = this.bufferIndex - endIndex - 1;
      if (remaining > 0) {
        this.readBuffer.copy(this.readBuffer, 0, endIndex + 1, this.bufferIndex);
      }
      this.bufferIndex = remaining;

    } catch (error) {
      this.logger.error('[RFID] Frame processing error', { error });
      this.flushBuffer();
    }
  }

  /**
   * Validate RDM6300 frame checksum
   */
  private validateFrame(frame: Buffer): boolean {
    if (frame.length < this.FRAME_MIN_LENGTH) {
      return false;
    }

    if (frame[0] !== this.FRAME_START || frame[frame.length - 1] !== this.FRAME_END) {
      return false;
    }

    // Extract checksum
    const checksumHex = frame.slice(frame.length - 3, frame.length - 1).toString('ascii');
    const expectedChecksum = parseInt(checksumHex, 16);

    // Calculate checksum (XOR of all bytes between start and end)
    let calculatedChecksum = 0;
    for (let i = 1; i < frame.length - 3; i++) {
      calculatedChecksum ^= frame[i];
    }

    return calculatedChecksum === expectedChecksum;
  }

  /**
   * Parse card ID from frame
   */
  private parseCardId(frame: Buffer): string {
    // Extract 10-character HEX ID
    const idHex = frame.slice(1, 11).toString('ascii');
    return idHex.toUpperCase();
  }

  /**
   * Handle card read
   */
  private handleCardRead(cardId: string, frame: Buffer): void {
    try {
      // Check for duplicate
      const now = Date.now();
      if (cardId === this.lastCardId && (now - this.lastCardTime) < this.config.duplicateTimeout) {
        this.logger.debug('[RFID] Duplicate card', { cardId });
        this.emit('rfid:card:duplicate', { cardId });
        this.storeRawData(frame, true);
        return;
      }

      this.lastCardId = cardId;
      this.lastCardTime = now;

      // Identify format
      const format = this.identifyCardFormat(cardId);

      // Get or create card entry
      let card = this.cardHistory.get(cardId);
      if (!card) {
        card = {
          cardId,
          format,
          firstSeen: now,
          lastSeen: now,
          seenCount: 1
        };
        this.cardHistory.set(cardId, card);

        // Cap history
        if (this.cardHistory.size > this.maxHistory) {
          const firstKey = this.cardHistory.keys().next().value;
          this.cardHistory.delete(firstKey);
        }
      } else {
        card.lastSeen = now;
        card.seenCount++;
      }

      this.logger.info('[RFID] Card detected', { cardId, format });
      this.emit('rfid:card:detected', card);
      this.storeCardRead(card);
      this.storeRawData(frame, true);

      // Optional beep
      if (this.config.enableBeep) {
        this.beep();
      }

    } catch (error) {
      this.logger.error('[RFID] Card read error', { error });
    }
  }

  /**
   * Identify RFID card format
   */
  private identifyCardFormat(cardId: string): string {
    // Simplified format identification
    // In production, would use more sophisticated detection
    
    if (cardId.length === 10) {
      // Check for common formats
      const firstByte = parseInt(cardId.substring(0, 2), 16);
      
      if (firstByte === 0x44) {
        return 'EM4100';
      } else if (firstByte === 0x68) {
        return 'HID';
      }
    }

    return 'Unknown';
  }

  /**
   * Flush buffer
   */
  private flushBuffer(): void {
    if (this.bufferIndex === 0) return;

    this.logger.debug('[RFID] Flushing buffer', { size: this.bufferIndex });
    this.bufferIndex = 0;
  }

  /**
   * Handle serial port error
   */
  private handleSerialError(error: Error): void {
    this.logger.error('[RFID] Serial port error', { error: error.message });
    this.emit('rfid:error', error.message);

    // Attempt reconnection
    this.scheduleReconnect();
  }

  /**
   * Handle serial port close
   */
  private handleSerialClose(): void {
    this.logger.warn('[RFID] Serial port closed unexpectedly');
    this.scheduleReconnect();
  }

  /**
   * Schedule reconnection with exponential backoff
   */
  private scheduleReconnect(): void {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.logger.critical('[RFID] Max reconnection attempts exceeded');
      this.emit('rfid:permanently-failed');
      return;
    }

    const delay = Math.min(
      30000,
      this.reconnectDelay * Math.pow(2, this.reconnectAttempts)
    );

    this.logger.info('[RFID] Scheduling reconnection', {
      attempt: this.reconnectAttempts + 1,
      delay
    });

    this.reconnectTimeout = setTimeout(async () => {
      await this.reconnect();
    }, delay);
  }

  /**
   * Reconnect to serial port
   */
  private async reconnect(): Promise<void> {
    try {
      this.logger.info('[RFID] Attempting reconnection', {
        attempt: this.reconnectAttempts + 1
      });

      // Close existing port
      await this.closeSerialPort();

      // Wait before reconnecting
      await new Promise(resolve => setTimeout(resolve, 500));

      // Reopen port
      await this.openSerialPort();

      this.reconnectAttempts = 0;
      this.logger.info('[RFID] Reconnection successful');
      this.emit('rfid:reconnected');

    } catch (error) {
      this.reconnectAttempts++;
      this.logger.warn('[RFID] Reconnection failed', {
        attempt: this.reconnectAttempts
      });

      if (this.reconnectAttempts < this.maxReconnectAttempts) {
        this.scheduleReconnect();
      }
    }
  }

  /**
   * Store card read in database
   */
  private storeCardRead(card: RFIDCard): void {
    try {
      const stmt = this.db.prepare(`
        INSERT OR REPLACE INTO rfid_cards (card_id, format, first_seen, last_seen, seen_count)
        VALUES (?, ?, ?, ?, ?)
      `);
      stmt.run(
        card.cardId,
        card.format,
        new Date(card.firstSeen).toISOString(),
        new Date(card.lastSeen).toISOString(),
        card.seenCount
      );
    } catch (error) {
      this.logger.warn('[RFID] Failed to store card', { error });
    }
  }

  /**
   * Store raw data in log
   */
  private storeRawData(frame: Buffer, valid: boolean): void {
    try {
      const stmt = this.db.prepare(`
        INSERT INTO rfid_log (card_id, raw_data, valid)
        VALUES (?, ?, ?)
      `);
      stmt.run(
        null,
        frame.toString('hex'),
        valid ? 1 : 0
      );
    } catch (error) {
      this.logger.warn('[RFID] Failed to store raw data', { error });
    }
  }

  /**
   * Beep (placeholder - would control GPIO)
   */
  private beep(): void {
    // TODO: Implement GPIO beep control
    this.logger.debug('[RFID] Beep');
  }

  /**
   * Get card history
   */
  getCardHistory(): RFIDCard[] {
    return Array.from(this.cardHistory.values());
  }

  /**
   * Get module status
   */
  getStatus(): {
    initialized: boolean;
    listening: boolean;
    cardsDetected: number;
    lastCard: RFIDCard | null;
    reconnectAttempts: number;
  } {
    return {
      initialized: this.isInitialized,
      listening: this.isListening,
      cardsDetected: this.cardHistory.size,
      lastCard: this.cardHistory.get(this.lastCardId) || null,
      reconnectAttempts: this.reconnectAttempts
    };
  }

  /**
   * Stop module and cleanup resources
   */
  async stop(): Promise<void> {
    try {
      this.logger.info('[RFID] Stopping module');

      // Stop listening
      this.stopListening();

      // Cancel reconnect timeout
      if (this.reconnectTimeout) {
        clearTimeout(this.reconnectTimeout);
        this.reconnectTimeout = null;
      }

      // Close serial port
      await this.closeSerialPort();

      // Clear data
      this.cardHistory.clear();
      this.readBuffer = Buffer.alloc(this.BUFFER_SIZE);
      this.bufferIndex = 0;

      this.isInitialized = false;
      this.logger.info('[RFID] Module stopped');
      this.emit('stopped');

    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('[RFID] Stop error', { error: err.message });
    }
  }
}

export default RFIDModule;
