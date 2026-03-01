# SAVAGE Framework - Embedded Edition

Production-hardened cybersecurity framework for Raspberry Pi Zero 2 W (512MB RAM).

## Quick Start

```bash
# Clone and install
git clone https://github.com/yourusername/savage-framework
cd savage-framework
sudo bash scripts/install.sh

# Configure
cp .env.example .env
nano .env

# Reboot
sudo reboot

# After reboot
sudo systemctl start savage
sudo systemctl status savage

Hardware Setup
Connections
PN532 NFC: I2C address 0x24 (SCL=GPIO3, SDA=GPIO2)

UPS HAT: I2C address 0x36 (shares same bus)

RDM6300 RFID: UART /dev/serial0 (TX=GPIO14, RX=GPIO15)

Display: SPI0 (MOSI=GPIO10, MISO=GPIO9, SCK=GPIO11, CS=GPIO8, DC=GPIO25, RST=GPIO17, BL=GPIO18)

Enable Interfaces
bash
sudo raspi-config
# Interface Options → I2C → Enable
# Interface Options → SPI → Enable
# Interface Options → Serial Port → Enable
Configuration
Edit .env file:

bash
PORT=3000
WIFI_INTERFACE=wlan0
UART_DEVICE=/dev/serial0
MAX_MEMORY_MB=300
LOG_LEVEL=info
Usage
Service Management
bash
sudo systemctl status savage
sudo systemctl restart savage
sudo journalctl -u savage -f
API Endpoints
GET /api/state - System state

GET /api/metrics - Current metrics

GET /api/hardware - Hardware status

WebSocket ws://<ip>:3000 - Real-time updates

Web Dashboard
Access at http://<raspberry-pi-ip>:3000

Architecture
Memory Management
Hard limit: 300MB (enforced by systemd)

Heap limit: 256MB (Node.js)

Capped arrays: 100 entries max

Log rotation: 10MB files, 5 backups

Fault Tolerance
I2C: 3 failures → bus reinitialization

UART: Auto-reconnect with exponential backoff

Hardware timeouts: 2 seconds

Graceful shutdown: SIGTERM/SIGINT handlers

Modules
Hunting: WiFi reconnaissance, handshake capture

Raid: Network attacks, credential harvesting

NFC: Tag reading/writing (PN532)

RFID: Card reading (RDM6300)

## Performance
### Metric	Expected
Idle Memory	40-60 MB
Peak Memory	<300 MB
Idle CPU	5-10%
Boot Time	15-20s
Uptime	>30 days
## Troubleshooting
### Service won't start
bash
sudo journalctl -u savage -n 50
### Hardware not detected
bash
sudo i2cdetect -y 1  # Check I2C devices
ls -la /dev/ttyUSB0   # Check UART
ls -la /dev/spidev*   # Check SPI
### High memory usage
bash
ps aux | grep node
# If >300MB, service will auto-restart
License
MIT

text

---

## 🚀 **FINAL VERIFICATION CHECKLIST**

After copying all files, run these commands to verify:

```bash
# 1. Check file structure
tree /opt/savage-framework/

# 2. Install dependencies
cd /opt/savage-framework
npm install

# 3. Build TypeScript
npm run build

# 4. Verify build
ls -la dist/

# 5. Check TypeScript compilation
npm run typecheck

# 6. Test server (stop with Ctrl+C)
node dist/server.js

# 7. Install systemd service
sudo cp systemd/savage.service /etc/systemd/system/
sudo systemctl daemon-reload

# 8. Enable service
sudo systemctl enable savage.service

# 9. Start service
sudo systemctl start savage.service

# 10. Check status
sudo systemctl status savage.service

# 11. View logs
sudo journalctl -u savage.service -f

