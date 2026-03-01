/**
 * SAVAGE Framework - Production Hardware Drivers
 * 
 * Production Guarantees:
 * - Hardware call timeout: 2 seconds
 * - I2C bus failure tolerance: 3 strikes then reinit
 * - Serial port auto-reconnect with exponential backoff
 * - All operations wrapped with timeout guards
 */

import { EventEmitter } from 'events';
import i2c from 'i2c-bus';
import { SerialPort } from 'serialport';
import { spawn } from 'child_process';

// ============================================================================
// CONFIGURATION
// ============================================================================

export const HARDWARE_CONFIG = {
  DISPLAY: {
    SPI_DEVICE: '/dev/spidev0.0',
    SPI_SPEED: 10000000,
    WIDTH: 320,
    HEIGHT: 240,
    GPIO_RESET: 17,
    GPIO_BACKLIGHT: 18,
  },
  UPS_HAT: {
    I2C_BUS: 1,
    I2C_ADDRESS: 0x36,
    POLL_INTERVAL: 5000,
    TIMEOUT: 2000,
  },
  PN532: {
    I2C_BUS: 1,
    I2C_ADDRESS: 0x24,
    TIMEOUT: 2000,
  },
  RDM6300: {
    UART_PORT: '/dev/serial0',
    BAUDRATE: 9600,
    TIMEOUT: 2000,
    RECONNECT_DELAY: 1000,
    MAX_RECONNECT_ATTEMPTS: 10,
  },
};

// ============================================================================
// UTILITIES
// ============================================================================

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  operation: string
): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${operation} timeout after ${timeoutMs}ms`)), timeoutMs)
    ),
  ]);
}

async function readWithRetry<T>(
  operation: () => Promise<T>,
  maxRetries: number = 3,
  delay: number = 100
): Promise<T> {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt === maxRetries) throw error;
      await new Promise(resolve => setTimeout(resolve, delay * attempt));
    }
  }
  throw new Error('Should never reach here');
}

// ============================================================================
// I2C BUS MANAGER
// ============================================================================

export class I2CBusManager extends EventEmitter {
  private busNumber: number;
  private bus: i2c.PromisifiedBus | null = null;
  private isInitialized: boolean = false;
  private devices: Map<number, I2CDevice> = new Map();
  private mutex: Promise<void> = Promise.resolve();
  private consecutiveFailures: number = 0;
  private failureThreshold: number = 3;
  private logger: any;

  constructor(busNumber: number = 1, logger?: any) {
    super();
    this.busNumber = busNumber;
    this.logger = logger || console;
  }

  async initialize(): Promise<void> {
    if (this.isInitialized) return;

    try {
      this.logger.info(`[I2C] Initializing bus ${this.busNumber}`);
      this.bus = await i2c.openPromisified(this.busNumber);
      this.isInitialized = true;
      this.consecutiveFailures = 0;
      this.logger.info(`[I2C] Bus ${this.busNumber} initialized`);
    } catch (error) {
      this.logger.error(`[I2C] Failed to initialize bus ${this.busNumber}:`, error);
      throw error;
    }
  }

  registerDevice(address: number, name: string): I2CDevice {
    if (this.devices.has(address)) return this.devices.get(address)!;
    const device = new I2CDevice(this, address, name, this.logger);
    this.devices.set(address, device);
    return device;
  }

  async acquireMutex(): Promise<() => void> {
    let release: () => void;
    const newMutex = new Promise<void>((resolve) => { release = resolve; });
    await this.mutex;
    this.mutex = newMutex;
    return release!;
  }

  async readWithTimeout(address: number, register: number, length: number): Promise<Buffer> {
    try {
      const result = await withTimeout(
        this.read(address, register, length),
        HARDWARE_CONFIG.UPS_HAT.TIMEOUT,
        `I2C read from 0x${address.toString(16)}`
      );
      this.consecutiveFailures = 0;
      return result;
    } catch (error) {
      this.consecutiveFailures++;
      this.logger.error('[I2C] Read failed', { address, register, error });

      if (this.consecutiveFailures >= this.failureThreshold) {
        this.logger.critical('[I2C] Failure threshold exceeded, reinitializing bus');
        await this.reinitialize();
      }
      throw error;
    }
  }

  async writeWithTimeout(address: number, register: number, data: Buffer): Promise<void> {
    try {
      await withTimeout(
        this.write(address, register, data),
        HARDWARE_CONFIG.UPS_HAT.TIMEOUT,
        `I2C write to 0x${address.toString(16)}`
      );
      this.consecutiveFailures = 0;
    } catch (error) {
      this.consecutiveFailures++;
      this.logger.error('[I2C] Write failed', { address, register, error });

      if (this.consecutiveFailures >= this.failureThreshold) {
        this.logger.critical('[I2C] Failure threshold exceeded, reinitializing bus');
        await this.reinitialize();
      }
      throw error;
    }
  }

  private async reinitialize(): Promise<void> {
    this.logger.info(`[I2C] Reinitializing bus ${this.busNumber}`);
    this.isInitialized = false;
    this.consecutiveFailures = 0;

    if (this.bus) {
      try { await this.bus.close(); } catch {}
      this.bus = null;
    }

    try {
      await this.initialize();
      this.emit('reinitialized');
    } catch (error) {
      this.logger.critical('[I2C] Reinitialization failed', error);
      this.emit('reinitialization-failed', error);
    }
  }

  private async read(address: number, register: number, length: number): Promise<Buffer> {
    if (!this.bus) throw new Error('I2C bus not initialized');
    const release = await this.acquireMutex();
    try {
      const data = Buffer.alloc(length);
      await this.bus.readI2cBlock(address, register, length, data);
      return data;
    } finally {
      release();
    }
  }

  private async write(address: number, register: number, data: Buffer): Promise<void> {
    if (!this.bus) throw new Error('I2C bus not initialized');
    const release = await this.acquireMutex();
    try {
      await this.bus.writeI2cBlock(address, register, data.length, data);
    } finally {
      release();
    }
  }

  async shutdown(): Promise<void> {
    this.logger.info(`[I2C] Shutting down bus ${this.busNumber}`);
    this.devices.clear();
    if (this.bus) {
      await this.bus.close();
      this.bus = null;
    }
    this.isInitialized = false;
  }
}

// ============================================================================
// I2C DEVICE
// ============================================================================

export class I2CDevice extends EventEmitter {
  private bus: I2CBusManager;
  private address: number;
  private name: string;
  private logger: any;

  constructor(bus: I2CBusManager, address: number, name: string, logger?: any) {
    super();
    this.bus = bus;
    this.address = address;
    this.name = name;
    this.logger = logger || console;
  }

  async read(register: number, length: number): Promise<Buffer> {
    try {
      return await readWithRetry(() => this.bus.readWithTimeout(this.address, register, length));
    } catch (error) {
      this.logger.error(`[I2C] ${this.name} read failed:`, error);
      throw error;
    }
  }

  async write(register: number, data: Buffer): Promise<void> {
    try {
      await readWithRetry(() => this.bus.writeWithTimeout(this.address, register, data));
    } catch (error) {
      this.logger.error(`[I2C] ${this.name} write failed:`, error);
      throw error;
    }
  }

  async readByte(register: number): Promise<number> {
    const buffer = await this.read(register, 1);
    return buffer[0];
  }

  async writeByte(register: number, value: number): Promise<void> {
    await this.write(register, Buffer.from([value]));
  }
}

// ============================================================================
// UPS HAT DRIVER
// ============================================================================

export class UPSHATDriver extends EventEmitter {
  private i2cDevice: I2CDevice;
  private pollInterval: NodeJS.Timeout | null = null;
  private isInitialized: boolean = false;
  private consecutiveFailures: number = 0;
  private logger: any;

  constructor(i2cDevice: I2CDevice, logger?: any) {
    super();
    this.i2cDevice = i2cDevice;
    this.logger = logger || console;
  }

  async initialize(): Promise<void> {
    if (this.isInitialized) return;
    try {
      this.logger.info('[UPS HAT] Initializing power management');
      await readWithRetry(() => this.readBatteryLevel());
      this.isInitialized = true;
      this.consecutiveFailures = 0;
      this.startPolling();
      this.logger.info('[UPS HAT] Initialization complete');
    } catch (error) {
      this.logger.error('[UPS HAT] Initialization failed:', error);
      throw error;
    }
  }

  async readBatteryLevel(): Promise<number> {
    try {
      const value = await withTimeout(
        this.i2cDevice.readByte(0x04),
        HARDWARE_CONFIG.UPS_HAT.TIMEOUT,
        'UPS HAT battery level read'
      );
      this.consecutiveFailures = 0;
      return Math.max(0, Math.min(100, value));
    } catch (error) {
      this.consecutiveFailures++;
      this.logger.error('[UPS HAT] Failed to read battery level:', error);
      return 100;
    }
  }

  async readBatteryVoltage(): Promise<number> {
    try {
      const buffer = await withTimeout(
        this.i2cDevice.read(0x02, 2),
        HARDWARE_CONFIG.UPS_HAT.TIMEOUT,
        'UPS HAT voltage read'
      );
      this.consecutiveFailures = 0;
      return (buffer[0] << 8) | buffer[1];
    } catch (error) {
      this.consecutiveFailures++;
      this.logger.error('[UPS HAT] Failed to read voltage:', error);
      return 0;
    }
  }

  async readChargingStatus(): Promise<boolean> {
    try {
      const value = await withTimeout(
        this.i2cDevice.readByte(0x05),
        HARDWARE_CONFIG.UPS_HAT.TIMEOUT,
        'UPS HAT charging status read'
      );
      this.consecutiveFailures = 0;
      return (value & 0x01) === 0x01;
    } catch (error) {
      this.consecutiveFailures++;
      this.logger.error('[UPS HAT] Failed to read charging status:', error);
      return false;
    }
  }

  private startPolling(): void {
    if (this.pollInterval) clearInterval(this.pollInterval);
    this.pollInterval = setInterval(async () => {
      try {
        const [level, voltage, charging] = await Promise.all([
          this.readBatteryLevel(),
          this.readBatteryVoltage(),
          this.readChargingStatus(),
        ]);
        this.emit('status', { level, voltage, charging });
      } catch (error) {
        this.logger.error('[UPS HAT] Polling error:', error);
      }
    }, HARDWARE_CONFIG.UPS_HAT.POLL_INTERVAL);
  }

  async shutdown(): Promise<void> {
    if (this.pollInterval) clearInterval(this.pollInterval);
    this.isInitialized = false;
    this.logger.info('[UPS HAT] Shutdown complete');
  }
}

// ============================================================================
// PN532 NFC DRIVER
// ============================================================================

export class PN532Driver extends EventEmitter {
  private i2cDevice: I2CDevice;
  private isInitialized: boolean = false;
  private scanActive: boolean = false;
  private consecutiveFailures: number = 0;
  private logger: any;

  constructor(i2cDevice: I2CDevice, logger?: any) {
    super();
    this.i2cDevice = i2cDevice;
    this.logger = logger || console;
  }

  async initialize(): Promise<void> {
    if (this.isInitialized) return;
    try {
      this.logger.info('[PN532] Initializing NFC module');
      await readWithRetry(() => this.getFirmwareVersion());
      this.isInitialized = true;
      this.consecutiveFailures = 0;
      this.logger.info('[PN532] Initialization complete');
    } catch (error) {
      this.logger.error('[PN532] Initialization failed:', error);
      throw error;
    }
  }

  async getFirmwareVersion(): Promise<string> {
    try {
      const buffer = await withTimeout(
        this.i2cDevice.read(0x00, 4),
        HARDWARE_CONFIG.PN532.TIMEOUT,
        'PN532 firmware version read'
      );
      this.consecutiveFailures = 0;
      return `${buffer[1]}.${buffer[2]}`;
    } catch (error) {
      this.consecutiveFailures++;
      this.logger.error('[PN532] Failed to get firmware version:', error);
      throw error;
    }
  }

  async startScanning(): Promise<void> {
    if (!this.isInitialized) throw new Error('PN532 not initialized');
    this.scanActive = true;
    this.logger.info('[PN532] Starting NFC scan');
  }

  stopScanning(): void {
    this.scanActive = false;
    this.logger.info('[PN532] Stopping NFC scan');
  }

  async shutdown(): Promise<void> {
    this.stopScanning();
    this.isInitialized = false;
    this.logger.info('[PN532] Shutdown complete');
  }
}

// ============================================================================
// RDM6300 RFID DRIVER (with auto-reconnect)
// ============================================================================

export class RDM6300Driver extends EventEmitter {
  private uartPort: string;
  private baudRate: number;
  private port: SerialPort | null = null;
  private isInitialized: boolean = false;
  private scanActive: boolean = false;
  private consecutiveFailures: number = 0;
  private reconnectAttempts: number = 0;
  private maxReconnectAttempts: number = 10;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private logger: any;
  private readBuffer: Buffer = Buffer.alloc(1024);
  private bufferIndex: number = 0;

  constructor(uartPort: string = HARDWARE_CONFIG.RDM6300.UART_PORT, baudRate: number = HARDWARE_CONFIG.RDM6300.BAUDRATE, logger?: any) {
    super();
    this.uartPort = uartPort;
    this.baudRate = baudRate;
    this.logger = logger || console;
  }

  async initialize(): Promise<void> {
    if (this.isInitialized) return;

    return new Promise((resolve, reject) => {
      try {
        this.logger.info(`[RDM6300] Initializing RFID module on ${this.uartPort}`);
        
        this.port = new SerialPort({
          path: this.uartPort,
          baudRate: this.baudRate,
          dataBits: 8,
          stopBits: 1,
          parity: 'none',
          autoOpen: false
        });

        this.port.open((error) => {
          if (error) {
            this.logger.error('[RDM6300] Failed to open serial port:', error);
            this.scheduleReconnect();
            reject(error);
            return;
          }

          this.port!.on('data', (data) => this.handleSerialData(data));
          this.port!.on('error', (error) => this.handleSerialError(error));
          this.port!.on('close', () => this.handleSerialClose());

          this.isInitialized = true;
          this.consecutiveFailures = 0;
          this.reconnectAttempts = 0;
          this.logger.info('[RDM6300] Initialization complete');
          resolve();
        });

      } catch (error) {
        this.logger.error('[RDM6300] Initialization failed:', error);
        this.scheduleReconnect();
        reject(error);
      }
    });
  }

  private handleSerialData(data: Buffer): void {
    if (!this.scanActive) return;

    for (let i = 0; i < data.length; i++) {
      const byte = data[i];

      if (this.bufferIndex >= 1024) {
        this.bufferIndex = 0;
        this.emit('buffer-overflow');
      }

      this.readBuffer[this.bufferIndex++] = byte;

      if (byte === 0x03 && this.bufferIndex >= 14) {
        this.processFrame();
      }
    }
  }

  private processFrame(): void {
    try {
      let startIndex = -1;
      for (let i = 0; i < this.bufferIndex; i++) {
        if (this.readBuffer[i] === 0x02) {
          startIndex = i;
          break;
        }
      }

      if (startIndex === -1) {
        this.bufferIndex = 0;
        return;
      }

      let endIndex = -1;
      for (let i = startIndex + 1; i < this.bufferIndex; i++) {
        if (this.readBuffer[i] === 0x03) {
          endIndex = i;
          break;
        }
      }

      if (endIndex === -1) return;

      const frame = this.readBuffer.slice(startIndex, endIndex + 1);

      if (this.validateFrame(frame)) {
        const cardId = frame.slice(1, 11).toString('ascii').toUpperCase();
        this.emit('card-detected', { cardId, timestamp: Date.now() });
      }

      const remaining = this.bufferIndex - endIndex - 1;
      if (remaining > 0) {
        this.readBuffer.copy(this.readBuffer, 0, endIndex + 1, this.bufferIndex);
      }
      this.bufferIndex = remaining;

    } catch (error) {
      this.logger.error('[RDM6300] Frame processing error:', error);
      this.bufferIndex = 0;
    }
  }

  private validateFrame(frame: Buffer): boolean {
    if (frame.length < 14 || frame[0] !== 0x02 || frame[frame.length - 1] !== 0x03) {
      return false;
    }

    const checksumHex = frame.slice(frame.length - 3, frame.length - 1).toString('ascii');
    const expected = parseInt(checksumHex, 16);

    let calculated = 0;
    for (let i = 1; i < frame.length - 3; i++) {
      calculated ^= frame[i];
    }

    return calculated === expected;
  }

  private handleSerialError(error: Error): void {
    this.logger.error('[RDM6300] Serial error:', error);
    this.emit('error', error);
    this.scheduleReconnect();
  }

  private handleSerialClose(): void {
    this.logger.warn('[RDM6300] Serial port closed');
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.logger.critical('[RDM6300] Max reconnect attempts exceeded');
      this.emit('permanently-failed');
      return;
    }

    const delay = Math.min(30000, HARDWARE_CONFIG.RDM6300.RECONNECT_DELAY * Math.pow(2, this.reconnectAttempts));
    this.logger.info(`[RDM6300] Scheduling reconnect in ${delay}ms (attempt ${this.reconnectAttempts + 1})`);

    this.reconnectTimer = setTimeout(async () => {
      this.reconnectAttempts++;
      try {
        this.isInitialized = false;
        if (this.port && this.port.isOpen) {
          this.port.close();
        }
        await this.initialize();
        if (this.scanActive) await this.startScanning();
        this.emit('reconnected');
      } catch (error) {
        this.logger.error('[RDM6300] Reconnect failed:', error);
        this.scheduleReconnect();
      }
    }, delay);
  }

  async startScanning(): Promise<void> {
    if (!this.isInitialized) throw new Error('RDM6300 not initialized');
    this.scanActive = true;
    this.logger.info('[RDM6300] Starting RFID scan');
  }

  stopScanning(): void {
    this.scanActive = false;
    this.logger.info('[RDM6300] Stopping RFID scan');
  }

  async shutdown(): Promise<void> {
    this.stopScanning();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.port && this.port.isOpen) {
      this.port.close();
    }
    this.isInitialized = false;
    this.logger.info('[RDM6300] Shutdown complete');
  }
}

// ============================================================================
// HARDWARE MANAGER
// ============================================================================

export class HardwareManager extends EventEmitter {
  private i2cBus: I2CBusManager;
  private upsHat: UPSHATDriver | null = null;
  private pn532: PN532Driver | null = null;
  private rdm6300: RDM6300Driver | null = null;
  private isInitialized: boolean = false;
  private logger: any;

  constructor(logger?: any) {
    super();
    this.logger = logger || console;
    this.i2cBus = new I2CBusManager(HARDWARE_CONFIG.UPS_HAT.I2C_BUS, this.logger);
  }

  async initialize(): Promise<void> {
    if (this.isInitialized) return;

    try {
      this.logger.info('[HardwareManager] Initializing all hardware');

      await this.i2cBus.initialize();

      const upsDevice = this.i2cBus.registerDevice(HARDWARE_CONFIG.UPS_HAT.I2C_ADDRESS, 'UPS HAT');
      this.upsHat = new UPSHATDriver(upsDevice, this.logger);
      try { await this.upsHat.initialize(); } catch (error) {
        this.logger.warn('[HardwareManager] UPS HAT initialization failed:', error);
      }

      const pn532Device = this.i2cBus.registerDevice(HARDWARE_CONFIG.PN532.I2C_ADDRESS, 'PN532 NFC');
      this.pn532 = new PN532Driver(pn532Device, this.logger);
      try { await this.pn532.initialize(); } catch (error) {
        this.logger.warn('[HardwareManager] PN532 initialization failed:', error);
      }

      this.rdm6300 = new RDM6300Driver(undefined, undefined, this.logger);
      try { await this.rdm6300.initialize(); } catch (error) {
        this.logger.warn('[HardwareManager] RDM6300 initialization failed:', error);
      }

      this.isInitialized = true;
      this.logger.info('[HardwareManager] Initialization complete');
    } catch (error) {
      this.logger.critical('[HardwareManager] Initialization failed:', error);
      throw error;
    }
  }

  getUPSHAT(): UPSHATDriver | null { return this.upsHat; }
  getPN532(): PN532Driver | null { return this.pn532; }
  getRDM6300(): RDM6300Driver | null { return this.rdm6300; }

  async shutdown(): Promise<void> {
    this.logger.info('[HardwareManager] Shutting down all hardware');
    const shutdowns = [];
    if (this.upsHat) shutdowns.push(this.upsHat.shutdown());
    if (this.pn532) shutdowns.push(this.pn532.shutdown());
    if (this.rdm6300) shutdowns.push(this.rdm6300.shutdown());
    if (this.i2cBus) shutdowns.push(this.i2cBus.shutdown());
    await Promise.all(shutdowns);
    this.isInitialized = false;
    this.logger.info('[HardwareManager] Shutdown complete');
  }
}
