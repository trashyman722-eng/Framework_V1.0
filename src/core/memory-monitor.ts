/**
 * SAVAGE Framework - Memory Monitor Module
 * Tracks memory usage and triggers graceful restart on limit exceed
 */

import { Logger, getLogger } from './logger';

export interface MemoryMonitorConfig {
  maxMemoryMB?: number;
  checkIntervalMs?: number;
  warningThresholdPercent?: number;
  criticalThresholdPercent?: number;
}

export class MemoryMonitor {
  private logger: Logger;
  private maxMemoryMB: number;
  private checkIntervalMs: number;
  private warningThresholdPercent: number;
  private criticalThresholdPercent: number;
  private checkInterval: NodeJS.Timeout | null = null;
  private onMemoryExceeded: (() => void) | null = null;
  private onWarning: ((usage: number) => void) | null = null;
  private isRunning: boolean = false;
  private consecutiveHighUsage: number = 0;

  constructor(config: MemoryMonitorConfig = {}, logger?: Logger) {
    this.logger = logger || getLogger();
    this.maxMemoryMB = config.maxMemoryMB || 300;
    this.checkIntervalMs = config.checkIntervalMs || 10000;
    this.warningThresholdPercent = config.warningThresholdPercent || 80;
    this.criticalThresholdPercent = config.criticalThresholdPercent || 95;
  }

  start(onExceeded: () => void, onWarning?: (usage: number) => void): void {
    if (this.isRunning) {
      this.logger.warn('[MemoryMonitor] Already running');
      return;
    }

    this.onMemoryExceeded = onExceeded;
    this.onWarning = onWarning;
    this.isRunning = true;
    this.consecutiveHighUsage = 0;

    this.checkInterval = setInterval(() => {
      this.checkMemory();
    }, this.checkIntervalMs);

    this.logger.info('[MemoryMonitor] Started', {
      maxMemoryMB: this.maxMemoryMB,
      checkIntervalMs: this.checkIntervalMs,
    });
  }

  stop(): void {
    if (this.checkInterval) {
      clearInterval(this.checkInterval);
      this.checkInterval = null;
    }
    this.isRunning = false;
    this.onMemoryExceeded = null;
    this.onWarning = null;
    this.logger.info('[MemoryMonitor] Stopped');
  }

  private checkMemory(): void {
    try {
      const usage = process.memoryUsage();
      const heapUsedMB = Math.round(usage.heapUsed / 1024 / 1024);
      const heapTotalMB = Math.round(usage.heapTotal / 1024 / 1024);
      const rssMB = Math.round(usage.rss / 1024 / 1024);
      const externalMB = Math.round(usage.external / 1024 / 1024);

      const percentOfLimit = (heapUsedMB / this.maxMemoryMB) * 100;

      // Log memory stats periodically (every 6th check ~1 minute at 10s interval)
      if (this.consecutiveHighUsage % 6 === 0) {
        this.logger.debug('[MemoryMonitor] Stats', {
          heapUsedMB,
          heapTotalMB,
          rssMB,
          externalMB,
          percentOfLimit: Math.round(percentOfLimit * 10) / 10,
          consecutiveHigh: this.consecutiveHighUsage,
        });
      }

      // Check critical threshold
      if (heapUsedMB > this.maxMemoryMB) {
        this.logger.critical('[MemoryMonitor] CRITICAL: Memory limit exceeded', {
          heapUsedMB,
          maxMemoryMB: this.maxMemoryMB,
          percentOfLimit: Math.round(percentOfLimit * 10) / 10,
        });

        if (this.onMemoryExceeded) {
          this.onMemoryExceeded();
        }
        return;
      }

      // Check warning threshold
      if (percentOfLimit > this.criticalThresholdPercent) {
        this.consecutiveHighUsage++;
        
        this.logger.warn('[MemoryMonitor] CRITICAL THRESHOLD: Memory usage very high', {
          heapUsedMB,
          maxMemoryMB: this.maxMemoryMB,
          percentOfLimit: Math.round(percentOfLimit * 10) / 10,
          consecutiveHigh: this.consecutiveHighUsage,
        });

        if (this.consecutiveHighUsage >= 3 && this.onWarning) {
          this.onWarning(heapUsedMB);
        }
      } else if (percentOfLimit > this.warningThresholdPercent) {
        this.consecutiveHighUsage = Math.max(0, this.consecutiveHighUsage - 1);
        
        this.logger.warn('[MemoryMonitor] WARNING: Memory usage elevated', {
          heapUsedMB,
          maxMemoryMB: this.maxMemoryMB,
          percentOfLimit: Math.round(percentOfLimit * 10) / 10,
        });
      } else {
        this.consecutiveHighUsage = Math.max(0, this.consecutiveHighUsage - 2);
      }

    } catch (error) {
      this.logger.error('[MemoryMonitor] Check failed', error);
    }
  }

  getMemoryUsage(): {
    heapUsedMB: number;
    heapTotalMB: number;
    rssMB: number;
    externalMB: number;
    percentOfLimit: number;
  } {
    const usage = process.memoryUsage();
    const heapUsedMB = Math.round(usage.heapUsed / 1024 / 1024);
    
    return {
      heapUsedMB,
      heapTotalMB: Math.round(usage.heapTotal / 1024 / 1024),
      rssMB: Math.round(usage.rss / 1024 / 1024),
      externalMB: Math.round(usage.external / 1024 / 1024),
      percentOfLimit: Math.round((heapUsedMB / this.maxMemoryMB) * 1000) / 10,
    };
  }

  isHealthy(): boolean {
    const usage = this.getMemoryUsage();
    return usage.percentOfLimit < 95;
  }

  getStatus(): {
    running: boolean;
    maxMemoryMB: number;
    currentUsageMB: number;
    percentOfLimit: number;
    consecutiveHighUsage: number;
  } {
    const usage = this.getMemoryUsage();
    return {
      running: this.isRunning,
      maxMemoryMB: this.maxMemoryMB,
      currentUsageMB: usage.heapUsedMB,
      percentOfLimit: usage.percentOfLimit,
      consecutiveHighUsage: this.consecutiveHighUsage,
    };
  }
}

// Singleton instance
let memoryMonitorInstance: MemoryMonitor | null = null;

export function getMemoryMonitor(config?: MemoryMonitorConfig, logger?: Logger): MemoryMonitor {
  if (!memoryMonitorInstance) {
    memoryMonitorInstance = new MemoryMonitor(config, logger);
  }
  return memoryMonitorInstance;
}
