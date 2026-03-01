#!/bin/bash
set -e

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
log_info() { echo -e "${BLUE}[INFO]${NC} $1"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $1"; }
log_error() { echo -e "${RED}[ERROR]${NC} $1"; }

check_root() { if [[ $EUID -ne 0 ]]; then log_error "Must run as root"; exit 1; fi }

main() {
    log_info "========================================"
    log_info "SAVAGE Framework - Production Installation"
    log_info "========================================"
    check_root

    # Update system
    log_info "Updating system packages..."
    apt-get update && apt-get upgrade -y

    # Install dependencies
    log_info "Installing system dependencies..."
    apt-get install -y \
        build-essential \
        git \
        curl \
        wget \
        i2c-tools \
        sqlite3 \
        nodejs \
        npm \
        ufw

    # Install Node.js 20
    curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
    apt-get install -y nodejs

    # Enable hardware interfaces
    log_info "Enabling hardware interfaces..."
    raspi-config nonint do_i2c 0
    raspi-config nonint do_spi 0
    raspi-config nonint do_serial_hw 0

    # Create application directory
    log_info "Creating application directory..."
    mkdir -p /opt/savage-framework/{data,logs}
    chown -R pi:pi /opt/savage-framework

    # Copy application files (run from project root)
    log_info "Copying application files..."
    cp -r src /opt/savage-framework/
    cp package.json tsconfig.json .env.example /opt/savage-framework/

    # Install dependencies
    log_info "Installing Node.js dependencies..."
    cd /opt/savage-framework
    npm install --production

    # Build TypeScript
    log_info "Building application..."
    npm run build

    # Install systemd service
    log_info "Installing systemd service..."
    cp systemd/savage.service /etc/systemd/system/
    systemctl daemon-reload
    systemctl enable savage.service

    # Configure firewall
    log_info "Configuring firewall..."
    ufw --force enable
    ufw default deny incoming
    ufw default allow outgoing
    ufw allow 22/tcp
    ufw allow 3000/tcp

    log_success "Installation complete!"
    log_info "Next steps:"
    log_info "1. Edit /opt/savage-framework/.env with your settings"
    log_info "2. Reboot: sudo reboot"
    log_info "3. After reboot: sudo systemctl start savage"
    log_info "4. Check status: sudo systemctl status savage"
}

main "$@"
