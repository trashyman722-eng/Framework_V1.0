/**
 * SAVAGE Framework - Logger Module
 * Production-ready logger with file rotation and capped history
 */

import * as fs from 'fs';
import * as path from 'path';

export interface LoggerConfig {
  logDir: string;
  maxSize?: number;
  maxFiles?: number;
  level?: 'debug' | 'info' | 'warn' | 'error' | 'critical';
}

export class Logger {
  private logFile: string;
  private maxSize: number;
  private maxFiles: number;
  private level: string;
  private logDir: string;

  constructor(config: LoggerConfig) {
    this.logDir = config.logDir;
    this.maxSize = config.maxSize || 10 * 1024 * 1024; // 10MB default
    this.maxFiles = config.maxFiles || 5;
    this.level = config.level || 'info';
    this.ensureLogDir();
    this.logFile = path.join(this.logDir, 'savage.log');
  }

  private ensureLogDir(): void {
    if (!fs.existsSync(this.logDir)) {
      fs.mkdirSync(this.logDir, { recursive: true });
    }
  }

  private rotate(): void {
    try {
      if (!fs.existsSync(this.logFile)) return;
      
      const stats = fs.statSync(this.logFile);
      if (stats.size < this.maxSize) return;

      // Rotate existing log files
      for (let i = this.maxFiles - 1; i > 0; i--) {
        const oldFile = `${this.logFile}.${i}`;
        const newFile = `${this.logFile}.${i + 1}`;
        if (fs.existsSync(oldFile)) {
          fs.renameSync(oldFile, newFile);
        }
      }

      // Rename current log to .1
      if (fs.existsSync(this.logFile)) {
        fs.renameSync(this.logFile, `${this.logFile}.1`);
      }

      // Compress old logs (optional, can add gzip here)
    } catch (error) {
      console.error('[Logger] Rotation error:', error);
    }
  }

  private shouldLog(level: string): boolean {
    const levels = ['debug', 'info', 'warn', 'error', 'critical'];
    const configLevelIndex = levels.indexOf(this.level);
    const messageLevelIndex = levels.indexOf(level);
    return messageLevelIndex >= configLevelIndex;
  }

  private formatMessage(level: string, message: string, data?: any): string {
    const timestamp = new Date().toISOString();
    const dataStr = data ? ' ' + JSON.stringify(data) : '';
    return `[${timestamp}] [${level.toUpperCase()}] ${message}${dataStr}`;
  }

  private write(level: string, message: string, data?: any): void {
    if (!this.shouldLog(level)) return;

    this.rotate();
    const logEntry = this.formatMessage(level, message, data) + '\n';

    // Console output with colors (optional)
    const consoleMessage = this.formatMessage(level, message, data);
    switch(level) {
      case 'error':
      case 'critical':
        console.error(consoleMessage);
        break;
      case 'warn':
        console.warn(consoleMessage);
        break;
      default:
        console.log(consoleMessage);
    }

    // File output
    try {
      fs.appendFileSync(this.logFile, logEntry);
    } catch (error) {
      console.error('[Logger] Write error:', error);
    }
  }

  debug(message: string, data?: any): void {
    this.write('debug', message, data);
  }

  info(message: string, data?: any): void {
    this.write('info', message, data);
  }

  warn(message: string, data?: any): void {
    this.write('warn', message, data);
  }

  error(message: string, data?: any): void {
    this.write('error', message, data);
  }

  critical(message: string, data?: any): void {
    this.write('critical', message, data);
  }

  // Get recent logs (for API endpoints)
  getRecentLogs(lines: number = 100): string[] {
    try {
      if (!fs.existsSync(this.logFile)) return [];
      
      const content = fs.readFileSync(this.logFile, 'utf-8');
      const allLines = content.split('\n').filter(line => line.trim());
      return allLines.slice(-lines);
    } catch (error) {
      this.error('[Logger] Failed to read logs', error);
      return [];
    }
  }

  // Clear logs (maintenance)
  clearLogs(): void {
    try {
      fs.writeFileSync(this.logFile, '');
      this.info('[Logger] Logs cleared');
    } catch (error) {
      this.error('[Logger] Failed to clear logs', error);
    }
  }
}

// Singleton instance
let loggerInstance: Logger | null = null;

export function getLogger(config?: LoggerConfig): Logger {
  if (!loggerInstance) {
    loggerInstance = new Logger(config || {
      logDir: process.env.SAVAGE_LOG_DIR || '/opt/savage-framework/logs',
      level: (process.env.LOG_LEVEL as any) || 'info',
    });
  }
  return loggerInstance;
}
