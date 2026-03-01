/**
 * SAVAGE Framework - Central Configuration
 */

export const config = {
  server: {
    port: parseInt(process.env.PORT || '3000'),
    env: process.env.NODE_ENV || 'production',
    maxMemoryMB: parseInt(process.env.MAX_MEMORY_MB || '300'),
    dataDir: process.env.SAVAGE_DATA_DIR || '/opt/savage-framework/data',
    logDir: process.env.SAVAGE_LOG_DIR || '/opt/savage-framework/data/logs',
  },

  hardware: {
    wifiInterface: process.env.WIFI_INTERFACE || 'wlan0',
    i2cBus: parseInt(process.env.I2C_BUS || '1'),
    uartDevice: process.env.UART_DEVICE || '/dev/serial0',
    timeoutMs: parseInt(process.env.HARDWARE_TIMEOUT_MS || '2000'),
    i2cFailureThreshold: parseInt(process.env.I2C_FAILURE_THRESHOLD || '3'),
  },

  hunting: {
    interface: process.env.WIFI_INTERFACE || 'wlan0',
    channelHopDelay: 250,
    handshakeTimeout: 30000,
    maxNetworks: 100,
    enableMonitorMode: true,
  },

  raid: {
    defaultDuration: 300000,
    evilTemplates: '/opt/savage-framework/templates/',
    captivePortalPort: 80,
    requireConfirmation: true,
  },

  nfc: {
    i2cBus: 1,
    address: 0x24,
    pollInterval: 500,
    operationTimeout: 3000,
    enableInterrupt: false,
  },

  rfid: {
    uartDevice: process.env.UART_DEVICE || '/dev/serial0',
    baudRate: 9600,
    dataBits: 8,
    stopBits: 1,
    parity: 'none' as const,
    duplicateTimeout: 2000,
    enableBeep: true,
  },

  logging: {
    level: process.env.LOG_LEVEL || 'info',
    maxSize: 10 * 1024 * 1024,
    maxFiles: 5,
  },

  metrics: {
    pollInterval: 5000,
    historySize: 100,
  },

  activity: {
    logSize: 500,
  },

  websocket: {
    heartbeatInterval: 30000,
  },

  systemd: {
    watchdogInterval: 5000,
  },
};

export default config;
