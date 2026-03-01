/**
 * SAVAGE Framework - Core Module Barrel Export
 * Central export point for all core modules
 */

// Re-export all types and classes
export * from './logger';
export * from './state';
export * from './memory-monitor';
export * from './process-manager';

// Re-export singleton getters
export { getLogger } from './logger';
export { getStateManager } from './state';
export { getMemoryMonitor } from './memory-monitor';
export { getProcessManager } from './process-manager';

// Convenience function to initialize all core services
import { Logger, getLogger, LoggerConfig } from './logger';
import { StateManager, getStateManager } from './state';
import { MemoryMonitor, getMemoryMonitor, MemoryMonitorConfig } from './memory-monitor';
import { ProcessManager, getProcessManager } from './process-manager';

export interface CoreServices {
  logger: Logger;
  state: StateManager;
  memory: MemoryMonitor;
  process: ProcessManager;
}

export function initializeCore(config?: {
  logger?: LoggerConfig;
  memory?: MemoryMonitorConfig;
}): CoreServices {
  const logger = getLogger(config?.logger);
  const state = getStateManager(logger);
  const memory = getMemoryMonitor(config?.memory, logger);
  const process = getProcessManager(logger);

  return { logger, state, memory, process };
}