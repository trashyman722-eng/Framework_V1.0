/**
 * SAVAGE Framework - Cleanup Manager
 * Centralized resource cleanup for graceful shutdown
 */

import { ChildProcess } from 'child_process';
import { Logger, getLogger } from '../core/logger';
import { Socket } from 'net';
import { Server } from 'http';

export type ResourceType = 
  | 'interval' 
  | 'timeout' 
  | 'process' 
  | 'socket' 
  | 'server' 
  | 'file' 
  | 'database'
  | 'custom';

export interface Resource {
  id: string;
  type: ResourceType;
  resource: any;
  cleanup: () => Promise<void> | void;
  name?: string;
}

export interface CleanupOptions {
  timeout?: number;
  force?: boolean;
}

export class CleanupManager {
  private resources: Map<string, Resource> = new Map();
  private logger: Logger;
  private isShuttingDown: boolean = false;

  constructor(logger?: Logger) {
    this.logger = logger || getLogger();
  }

  /**
   * Register a resource for cleanup
   */
  register(id: string, type: ResourceType, resource: any, cleanupFn?: () => Promise<void> | void): void {
    // Generate default cleanup function based on type
    const defaultCleanup = this.getDefaultCleanup(type, resource);
    
    this.resources.set(id, {
      id,
      type,
      resource,
      cleanup: cleanupFn || defaultCleanup,
    });

    this.logger.debug(`[Cleanup] Registered ${type}: ${id}`);
  }

  /**
   * Unregister a resource (if already cleaned up)
   */
  unregister(id: string): boolean {
    const existed = this.resources.delete(id);
    if (existed) {
      this.logger.debug(`[Cleanup] Unregistered: ${id}`);
    }
    return existed;
  }

  /**
   * Get default cleanup function for resource type
   */
  private getDefaultCleanup(type: ResourceType, resource: any): () => Promise<void> | void {
    switch (type) {
      case 'interval':
        return () => clearInterval(resource);

      case 'timeout':
        return () => clearTimeout(resource);

      case 'process':
        return async () => {
          if (!resource.killed) {
            resource.kill('SIGTERM');
            
            // Wait for process to exit
            await new Promise<void>((resolve) => {
              const timeout = setTimeout(() => {
                if (!resource.killed) {
                  resource.kill('SIGKILL');
                }
                resolve();
              }, 5000);

              resource.once('exit', () => {
                clearTimeout(timeout);
                resolve();
              });
            });
          }
        };

      case 'socket':
        return () => {
          if (resource && !resource.destroyed) {
            resource.end();
            resource.destroy();
          }
        };

      case 'server':
        return () => {
          return new Promise<void>((resolve) => {
            if (resource && resource.listening) {
              resource.close(() => resolve());
            } else {
              resolve();
            }
          });
        };

      case 'file':
        return () => {
          if (resource && typeof resource.close === 'function') {
            return new Promise<void>((resolve) => {
              resource.close(() => resolve());
            });
          }
          return Promise.resolve();
        };

      case 'database':
        return () => {
          if (resource && typeof resource.close === 'function') {
            resource.close();
          } else if (resource && typeof resource.end === 'function') {
            resource.end();
          }
          return Promise.resolve();
        };

      default:
        return () => {
          this.logger.warn(`[Cleanup] No default cleanup for ${type}: ${resource}`);
        };
    }
  }

  /**
   * Clean up a specific resource
   */
  async cleanup(id: string, options: CleanupOptions = {}): Promise<boolean> {
    const resource = this.resources.get(id);
    if (!resource) {
      this.logger.warn(`[Cleanup] Resource not found: ${id}`);
      return false;
    }

    const timeout = options.timeout || 5000;
    const resourceName = resource.name || id;

    this.logger.debug(`[Cleanup] Cleaning up ${resource.type}: ${resourceName}`);

    try {
      // Run cleanup with timeout
      await Promise.race([
        Promise.resolve(resource.cleanup()),
        new Promise((_, reject) => 
          setTimeout(() => reject(new Error(`Cleanup timeout for ${resourceName}`)), timeout)
        ),
      ]);

      this.resources.delete(id);
      this.logger.debug(`[Cleanup] Cleaned up ${resource.type}: ${resourceName}`);
      return true;

    } catch (error) {
      this.logger.error(`[Cleanup] Failed to clean up ${resource.type}: ${resourceName}`, error);

      if (options.force) {
        // Force delete even if cleanup failed
        this.resources.delete(id);
        return true;
      }
      return false;
    }
  }

  /**
   * Clean up all resources
   */
  async cleanupAll(options: CleanupOptions = {}): Promise<{
    success: string[];
    failed: string[];
  }> {
    if (this.isShuttingDown) {
      this.logger.warn('[Cleanup] Already shutting down');
      return { success: [], failed: [] };
    }

    this.isShuttingDown = true;
    const count = this.resources.size;
    
    this.logger.info(`[Cleanup] Cleaning up all ${count} resources`);

    const results = await Promise.allSettled(
      Array.from(this.resources.keys()).map(id => this.cleanup(id, options))
    );

    const success: string[] = [];
    const failed: string[] = [];

    Array.from(this.resources.keys()).forEach((id, index) => {
      if (results[index].status === 'fulfilled' && results[index].value) {
        success.push(id);
      } else {
        failed.push(id);
      }
    });

    this.logger.info(`[Cleanup] Cleanup complete: ${success.length} succeeded, ${failed.length} failed`);
    
    return { success, failed };
  }

  /**
   * Register common Node.js resources
   */
  registerInterval(id: string, interval: NodeJS.Timeout): void {
    this.register(id, 'interval', interval);
  }

  registerTimeout(id: string, timeout: NodeJS.Timeout): void {
    this.register(id, 'timeout', timeout);
  }

  registerProcess(id: string, process: ChildProcess, name?: string): void {
    this.register(id, 'process', process);
  }

  registerServer(id: string, server: Server): void {
    this.register(id, 'server', server);
  }

  registerSocket(id: string, socket: Socket): void {
    this.register(id, 'socket', socket);
  }

  /**
   * Get resource count by type
   */
  getStats(): {
    total: number;
    byType: Record<ResourceType, number>;
    resources: Array<{ id: string; type: ResourceType; name?: string }>;
  } {
    const byType: Record<string, number> = {};
    
    Array.from(this.resources.values()).forEach(r => {
      byType[r.type] = (byType[r.type] || 0) + 1;
    });

    return {
      total: this.resources.size,
      byType: byType as Record<ResourceType, number>,
      resources: Array.from(this.resources.values()).map(r => ({
        id: r.id,
        type: r.type,
        name: r.name,
      })),
    };
  }

  /**
   * Check if manager has any resources
   */
  hasResources(): boolean {
    return this.resources.size > 0;
  }

  /**
   * Get number of resources
   */
  get size(): number {
    return this.resources.size;
  }
}

// Singleton instance
let cleanupInstance: CleanupManager | null = null;

export function getCleanupManager(logger?: Logger): CleanupManager {
  if (!cleanupInstance) {
    cleanupInstance = new CleanupManager(logger);
  }
  return cleanupInstance;
}
