/**
 * SAVAGE Framework - Process Manager Module
 * Tracks and manages child processes with clean termination
 */

import { spawn, exec, ChildProcess } from 'child_process';
import { Logger, getLogger } from './logger';
import * as util from 'util';

const execAsync = util.promisify(exec);

export interface ManagedProcess {
  id: string;
  process: ChildProcess;
  command: string;
  args: string[];
  startTime: number;
  status: 'running' | 'stopping' | 'stopped' | 'failed';
  exitCode?: number;
  exitSignal?: string;
}

export interface ProcessOptions {
  timeout?: number;
  killSignal?: string;
  maxRetries?: number;
}

export class ProcessManager {
  private processes: Map<string, ManagedProcess> = new Map();
  private logger: Logger;
  private defaultTimeout: number = 30000;
  private defaultKillSignal: string = 'SIGTERM';

  constructor(logger?: Logger) {
    this.logger = logger || getLogger();
  }

  /**
   * Spawn a new child process
   */
  spawn(
    id: string,
    command: string,
    args: string[] = [],
    options: ProcessOptions = {}
  ): ChildProcess {
    // Kill existing process with same ID if running
    if (this.processes.has(id)) {
      this.logger.warn(`[ProcessManager] Process ${id} already exists, killing old one`);
      this.kill(id).catch(err => 
        this.logger.error(`[ProcessManager] Failed to kill old process ${id}`, err)
      );
    }

    this.logger.info(`[ProcessManager] Spawning process ${id}`, { command, args });

    const proc = spawn(command, args);
    
    const managed: ManagedProcess = {
      id,
      process: proc,
      command,
      args,
      startTime: Date.now(),
      status: 'running',
    };

    // Setup event handlers
    proc.on('exit', (code, signal) => {
      managed.status = 'stopped';
      managed.exitCode = code ?? undefined;
      managed.exitSignal = signal ?? undefined;
      
      this.logger.info(`[ProcessManager] Process ${id} exited`, { code, signal });
      this.processes.delete(id);
    });

    proc.on('error', (error) => {
      managed.status = 'failed';
      this.logger.error(`[ProcessManager] Process ${id} error`, error);
      this.processes.delete(id);
    });

    this.processes.set(id, managed);
    return proc;
  }

  /**
   * Execute a command and get output (short-running commands)
   */
  async execute(
    command: string,
    options: ProcessOptions = {}
  ): Promise<{ stdout: string; stderr: string }> {
    const timeout = options.timeout || this.defaultTimeout;
    
    this.logger.debug(`[ProcessManager] Executing command`, { command });

    try {
      const { stdout, stderr } = await execAsync(command, { timeout });
      return { stdout, stderr };
    } catch (error: any) {
      this.logger.error(`[ProcessManager] Command failed`, { command, error: error.message });
      throw error;
    }
  }

  /**
   * Kill a specific process
   */
  async kill(id: string, signal: string = this.defaultKillSignal): Promise<boolean> {
    const managed = this.processes.get(id);
    if (!managed) {
      this.logger.warn(`[ProcessManager] Process ${id} not found`);
      return false;
    }

    if (managed.status !== 'running') {
      return true;
    }

    this.logger.info(`[ProcessManager] Killing process ${id}`, { signal });
    managed.status = 'stopping';

    return new Promise<boolean>((resolve) => {
      const proc = managed.process;
      
      // Set timeout for force kill
      const timeout = setTimeout(() => {
        if (proc && !proc.killed) {
          this.logger.warn(`[ProcessManager] Force killing process ${id} with SIGKILL`);
          proc.kill('SIGKILL');
        }
      }, 5000);

      // Handle exit
      const exitHandler = () => {
        clearTimeout(timeout);
        managed.status = 'stopped';
        this.processes.delete(id);
        resolve(true);
      };

      proc.once('exit', exitHandler);
      proc.once('error', exitHandler);

      // Send kill signal
      proc.kill(signal);

      // If process doesn't exit within 100ms, wait for events
      setTimeout(() => {
        if (this.processes.has(id)) {
          // Still waiting for exit
        }
      }, 100);
    });
  }

  /**
   * Kill all tracked processes
   */
  async killAll(signal: string = this.defaultKillSignal): Promise<void> {
    const count = this.processes.size;
    if (count === 0) {
      this.logger.debug('[ProcessManager] No processes to kill');
      return;
    }

    this.logger.info(`[ProcessManager] Killing all ${count} processes`);

    const killPromises = Array.from(this.processes.keys()).map(id => 
      this.kill(id, signal).catch(err => {
        this.logger.error(`[ProcessManager] Failed to kill process ${id}`, err);
        return false;
      })
    );

    await Promise.all(killPromises);
    this.logger.info('[ProcessManager] All processes terminated');
  }

  /**
   * Get process by ID
   */
  get(id: string): ManagedProcess | undefined {
    return this.processes.get(id);
  }

  /**
   * Get all processes
   */
  getAll(): ManagedProcess[] {
    return Array.from(this.processes.values());
  }

  /**
   * Check if process is running
   */
  isRunning(id: string): boolean {
    const proc = this.processes.get(id);
    return proc?.status === 'running';
  }

  /**
   * Get process count
   */
  get count(): number {
    return this.processes.size;
  }

  /**
   * Send signal to process
   */
  signal(id: string, signal: string): boolean {
    const managed = this.processes.get(id);
    if (!managed || managed.status !== 'running') {
      return false;
    }

    return managed.process.kill(signal);
  }

  /**
   * Wait for process to exit
   */
  async waitForExit(id: string, timeoutMs: number = 30000): Promise<boolean> {
    const managed = this.processes.get(id);
    if (!managed) {
      return true; // Already gone
    }

    return new Promise<boolean>((resolve) => {
      const timeout = setTimeout(() => {
        this.logger.warn(`[ProcessManager] Wait for ${id} timed out`);
        resolve(false);
      }, timeoutMs);

      const checkInterval = setInterval(() => {
        if (!this.processes.has(id)) {
          clearTimeout(timeout);
          clearInterval(checkInterval);
          resolve(true);
        }
      }, 100);

      managed.process.once('exit', () => {
        clearTimeout(timeout);
        clearInterval(checkInterval);
        resolve(true);
      });
    });
  }

  /**
   * Get process statistics
   */
  getStats(): {
    total: number;
    running: number;
    stopped: number;
    failed: number;
    processes: Array<{ id: string; command: string; uptime: number; status: string }>;
  } {
    const now = Date.now();
    const processes = Array.from(this.processes.values()).map(p => ({
      id: p.id,
      command: p.command,
      uptime: Math.round((now - p.startTime) / 1000),
      status: p.status,
    }));

    return {
      total: this.processes.size,
      running: processes.filter(p => p.status === 'running').length,
      stopped: processes.filter(p => p.status === 'stopped').length,
      failed: processes.filter(p => p.status === 'failed').length,
      processes,
    };
  }
}

// Singleton instance
let processManagerInstance: ProcessManager | null = null;

export function getProcessManager(logger?: Logger): ProcessManager {
  if (!processManagerInstance) {
    processManagerInstance = new ProcessManager(logger);
  }
  return processManagerInstance;
}
