/**
 * SAVAGE Framework - State Manager Module
 * Single source of truth for application state with event emission
 */

import { EventEmitter } from 'events';
import { Logger, getLogger } from './logger';

// ============================================================================
// TYPES
// ============================================================================

export interface SystemMetrics {
  timestamp: number;
  cpuUsage: number;
  memoryUsage: number;
  temperature: number;
  batteryLevel: number;
  diskUsage: number;
}

export interface HardwareStatus {
  displayConnected: boolean;
  powerConnected: boolean;
  nfcConnected: boolean;
  rfidConnected: boolean;
  temperature: number;
  i2cFailures: number;
  serialPortFailures: number;
}

export interface ActivityLogEntry {
  timestamp: number;
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
  message: string;
  type: string;
  data?: any;
}

export interface RFIDCard {
  cardId: string;
  timestamp: number;
  module: 'pn532' | 'rdm6300';
}

export interface AppState {
  systemMetrics: SystemMetrics | null;
  hardwareStatus: HardwareStatus | null;
  rfidCards: RFIDCard[];
  activityLog: ActivityLogEntry[];
  operationalMode: 'idle' | 'hunting' | 'raid' | 'charging' | 'error';
  isConnected: boolean;
  uptime: number;
  memoryUsage: number;
  cpuUsage: number;
  startTime: number;
}

// ============================================================================
// STATE MANAGER
// ============================================================================

export class StateManager extends EventEmitter {
  private state: AppState;
  private logger: Logger;
  private maxRfidCards: number = 100;
  private maxActivityLog: number = 500;

  constructor(logger?: Logger) {
    super();
    this.logger = logger || getLogger();
    
    const now = Date.now();
    this.state = {
      systemMetrics: null,
      hardwareStatus: null,
      rfidCards: [],
      activityLog: [],
      operationalMode: 'idle',
      isConnected: true,
      uptime: 0,
      memoryUsage: 0,
      cpuUsage: 0,
      startTime: now,
    };
  }

  // ==========================================================================
  // GETTERS
  // ==========================================================================

  getState(): AppState {
    return {
      ...this.state,
      uptime: Math.floor((Date.now() - this.state.startTime) / 1000),
    };
  }

  getSystemMetrics(): SystemMetrics | null {
    return this.state.systemMetrics;
  }

  getHardwareStatus(): HardwareStatus | null {
    return this.state.hardwareStatus;
  }

  getRfidCards(): RFIDCard[] {
    return [...this.state.rfidCards];
  }

  getActivityLog(limit?: number): ActivityLogEntry[] {
    const logs = [...this.state.activityLog];
    return limit ? logs.slice(-limit) : logs;
  }

  getOperationalMode(): string {
    return this.state.operationalMode;
  }

  // ==========================================================================
  // UPDATERS
  // ==========================================================================

  updateMetrics(metrics: Partial<SystemMetrics>): void {
    this.state.systemMetrics = {
      timestamp: Date.now(),
      cpuUsage: metrics.cpuUsage ?? this.state.systemMetrics?.cpuUsage ?? 0,
      memoryUsage: metrics.memoryUsage ?? this.state.systemMetrics?.memoryUsage ?? 0,
      temperature: metrics.temperature ?? this.state.systemMetrics?.temperature ?? 0,
      batteryLevel: metrics.batteryLevel ?? this.state.systemMetrics?.batteryLevel ?? 100,
      diskUsage: metrics.diskUsage ?? this.state.systemMetrics?.diskUsage ?? 0,
    };
    
    this.state.memoryUsage = this.state.systemMetrics.memoryUsage;
    this.state.cpuUsage = this.state.systemMetrics.cpuUsage;
    
    this.emit('metrics-updated', this.state.systemMetrics);
  }

  updateHardwareStatus(status: Partial<HardwareStatus>): void {
    this.state.hardwareStatus = {
      displayConnected: status.displayConnected ?? this.state.hardwareStatus?.displayConnected ?? false,
      powerConnected: status.powerConnected ?? this.state.hardwareStatus?.powerConnected ?? false,
      nfcConnected: status.nfcConnected ?? this.state.hardwareStatus?.nfcConnected ?? false,
      rfidConnected: status.rfidConnected ?? this.state.hardwareStatus?.rfidConnected ?? false,
      temperature: status.temperature ?? this.state.hardwareStatus?.temperature ?? 0,
      i2cFailures: status.i2cFailures ?? this.state.hardwareStatus?.i2cFailures ?? 0,
      serialPortFailures: status.serialPortFailures ?? this.state.hardwareStatus?.serialPortFailures ?? 0,
    };
    
    this.emit('hardware-updated', this.state.hardwareStatus);
  }

  // ==========================================================================
  // RFID METHODS
  // ==========================================================================

  addRFIDCard(card: RFIDCard): void {
    this.state.rfidCards.push(card);
    
    // Cap at max size
    if (this.state.rfidCards.length > this.maxRfidCards) {
      this.state.rfidCards = this.state.rfidCards.slice(-this.maxRfidCards);
    }
    
    this.emit('rfid-card-detected', card);
  }

  clearRFIDCards(): void {
    this.state.rfidCards = [];
    this.emit('rfid-cards-cleared');
  }

  // ==========================================================================
  // ACTIVITY LOG METHODS
  // ==========================================================================

  addActivityLog(entry: Omit<ActivityLogEntry, 'timestamp'>): void {
    const fullEntry: ActivityLogEntry = {
      ...entry,
      timestamp: Date.now(),
    };
    
    this.state.activityLog.push(fullEntry);
    
    // Cap at max size
    if (this.state.activityLog.length > this.maxActivityLog) {
      this.state.activityLog = this.state.activityLog.slice(-this.maxActivityLog);
    }
    
    this.emit('activity-logged', fullEntry);
    
    // Also log to file based on severity
    switch(entry.severity) {
      case 'critical':
        this.logger.critical(`[${entry.type}] ${entry.message}`, entry.data);
        break;
      case 'high':
      case 'medium':
        this.logger.error(`[${entry.type}] ${entry.message}`, entry.data);
        break;
      case 'low':
        this.logger.warn(`[${entry.type}] ${entry.message}`, entry.data);
        break;
      default:
        this.logger.info(`[${entry.type}] ${entry.message}`, entry.data);
    }
  }

  clearActivityLog(): void {
    this.state.activityLog = [];
    this.emit('activity-log-cleared');
  }

  // ==========================================================================
  // MODE METHODS
  // ==========================================================================

  setOperationalMode(mode: AppState['operationalMode']): void {
    if (this.state.operationalMode !== mode) {
      const oldMode = this.state.operationalMode;
      this.state.operationalMode = mode;
      
      this.addActivityLog({
        severity: 'info',
        message: `Operational mode changed from ${oldMode} to ${mode}`,
        type: 'mode_change',
        data: { oldMode, newMode: mode },
      });
      
      this.logger.info(`Mode changed: ${oldMode} → ${mode}`);
      this.emit('mode-changed', { oldMode, newMode: mode });
    }
  }

  // ==========================================================================
  // CONNECTION STATUS
  // ==========================================================================

  setConnected(connected: boolean): void {
    if (this.state.isConnected !== connected) {
      this.state.isConnected = connected;
      
      this.addActivityLog({
        severity: connected ? 'info' : 'high',
        message: connected ? 'WebSocket connected' : 'WebSocket disconnected',
        type: 'connection_change',
      });
      
      this.emit('connection-changed', connected);
    }
  }

  // ==========================================================================
  // FAILURE TRACKING
  // ==========================================================================

  recordI2CFailure(): void {
    if (this.state.hardwareStatus) {
      this.state.hardwareStatus.i2cFailures++;
      this.emit('i2c-failure', this.state.hardwareStatus.i2cFailures);
    }
  }

  resetI2CFailures(): void {
    if (this.state.hardwareStatus) {
      this.state.hardwareStatus.i2cFailures = 0;
      this.emit('i2c-reset');
    }
  }

  recordSerialFailure(): void {
    if (this.state.hardwareStatus) {
      this.state.hardwareStatus.serialPortFailures++;
      this.emit('serial-failure', this.state.hardwareStatus.serialPortFailures);
    }
  }

  resetSerialFailures(): void {
    if (this.state.hardwareStatus) {
      this.state.hardwareStatus.serialPortFailures = 0;
      this.emit('serial-reset');
    }
  }

  // ==========================================================================
  // RESET
  // ==========================================================================

  reset(): void {
    this.state.rfidCards = [];
    this.state.activityLog = [];
    this.state.operationalMode = 'idle';
    this.emit('state-reset');
    this.logger.info('[State] State reset completed');
  }
}

// Singleton instance
let stateInstance: StateManager | null = null;

export function getStateManager(logger?: Logger): StateManager {
  if (!stateInstance) {
    stateInstance = new StateManager(logger);
  }
  return stateInstance;
}
