/**
 * SAVAGE Framework - Signal Handlers
 * Centralized signal handling for graceful shutdown
 */

import { Logger, getLogger } from '../core/logger';
import { CleanupManager, getCleanupManager } from './cleanup';

export interface SignalOptions {
  timeout?: number;
  exitCode?: number;
  logger?: Logger;
  cleanup?: CleanupManager;
  onShutdown?: () => Promise<void>;
  ignoreSignals?: NodeJS.Signals[];
}

export class SignalHandler {
  private logger: Logger;
  private cleanup: CleanupManager;
  private options: Required<SignalOptions>;
  private isShuttingDown: boolean = false;
  private shutdownPromise: Promise<void> | null = null;

  constructor(options: SignalOptions = {}) {
    this.logger = options.logger || getLogger();
    this.cleanup = options.cleanup || getCleanupManager(this.logger);
    
    this.options = {
      timeout: options.timeout || 30000,
      exitCode: options.exitCode || 0,
      logger: this.logger,
      cleanup: this.cleanup,
      onShutdown: options.onShutdown || (async () => {}),
      ignoreSignals: options.ignoreSignals || [],
    };
  }

  /**
   * Register signal handlers
   */
  register(): void {
    const signals: NodeJS.Signals[] = ['SIGTERM', 'SIGINT', 'SIGQUIT', 'SIGHUP'];
    
    for (const signal of signals) {
      if (this.options.ignoreSignals.includes(signal)) {
        this.logger.debug(`[Signals] Ignoring ${signal}`);
        continue;
      }

      process.on(signal, async () => {
        await this.handleSignal(signal);
      });

      this.logger.debug(`[Signals] Registered handler for ${signal}`);
    }

    // Handle uncaught exceptions
    process.on('uncaughtException', (error) => {
      this.handleError('Uncaught Exception', error);
    });

    // Handle unhandled rejections
    process.on('unhandledRejection', (reason) => {
      this.handleError('Unhandled Rejection', reason);
    });

    this.logger.info('[Signals] All signal handlers registered');
  }

  /**
   * Handle incoming signal
   */
  private async handleSignal(signal: NodeJS.Signals): Promise<void> {
    if (this.isShuttingDown) {
      this.logger.warn(`[Signals] Already shutting down, ignoring ${signal}`);
      return;
    }

    this.isShuttingDown = true;
    this.logger.info(`[Signals] Received ${signal}, starting graceful shutdown`);

    // Prevent multiple shutdown attempts
    if (this.shutdownPromise) {
      await this.shutdownPromise;
      return;
    }

    this.shutdownPromise = this.shutdown(signal);
    await this.shutdownPromise;
  }

  /**
   * Handle errors
   */
  private handleError(type: string, error: any): void {
    this.logger.critical(`[Signals] ${type}`, error);

    // Log error details
    if (error instanceof Error) {
      this.logger.critical(`[Signals] ${type} details`, {
        name: error.name,
        message: error.message,
        stack: error.stack,
      });
    }

    // Initiate shutdown for uncaught errors
    if (!this.isShuttingDown) {
      this.isShuttingDown = true;
      this.shutdown('error').catch(e => {
        this.logger.critical('[Signals] Shutdown failed', e);
        process.exit(1);
      });
    }
  }

  /**
   * Perform graceful shutdown
   */
  private async shutdown(reason: string): Promise<void> {
    const timeout = this.options.timeout;
    const exitCode = reason === 'error' ? 1 : this.options.exitCode;

    this.logger.info(`[Signals] Shutdown initiated: ${reason}`);

    try {
      // Run custom shutdown hook
      await this.options.onShutdown();

      // Clean up all resources
      const result = await this.cleanup.cleanupAll({ timeout });

      if (result.failed.length > 0) {
        this.logger.warn('[Signals] Some resources failed to clean up', {
          failed: result.failed,
        });
      }

      this.logger.info('[Signals] Graceful shutdown complete');

      // Exit with success
      setTimeout(() => process.exit(exitCode), 100);

    } catch (error) {
      this.logger.critical('[Signals] Shutdown error', error);
      
      // Force exit after timeout
      setTimeout(() => {
        this.logger.critical('[Signals] Force exiting after timeout');
        process.exit(1);
      }, 5000);
    }
  }

  /**
   * Manually trigger shutdown
   */
  async shutdownNow(reason: string = 'manual'): Promise<void> {
    if (!this.isShuttingDown) {
      this.isShuttingDown = true;
      await this.shutdown(reason);
    }
  }

  /**
   * Check if shutting down
   */
  isShuttingDownNow(): boolean {
    return this.isShuttingDown;
  }

  /**
   * Reset signal handler (for testing)
   */
  reset(): void {
    this.isShuttingDown = false;
    this.shutdownPromise = null;
  }
}

// Singleton instance
let signalHandlerInstance: SignalHandler | null = null;

export function getSignalHandler(options?: SignalOptions): SignalHandler {
  if (!signalHandlerInstance) {
    signalHandlerInstance = new SignalHandler(options);
  }
  return signalHandlerInstance;
}

// Convenience function to setup all signal handling
export function setupSignals(options?: SignalOptions): SignalHandler {
  const handler = getSignalHandler(options);
  handler.register();
  return handler;
}
