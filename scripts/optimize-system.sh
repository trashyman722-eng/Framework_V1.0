#!/bin/bash
set -e

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
log_info() { echo -e "${BLUE}[INFO]${NC} $1"; }

check_root() { if [[ $EUID -ne 0 ]]; then log_error "Must run as root"; exit 1; fi }

optimize_boot() {
    log_info "Optimizing boot sequence..."
    services=(bluetooth avahi-daemon cups ModemManager wpa_supplicant)
    for s in "${services[@]}"; do
        systemctl disable "$s".service 2>/dev/null || true
        systemctl stop "$s".service 2>/dev/null || true
    done
    systemctl disable dphys-swapfile 2>/dev/null || true
}

optimize_kernel() {
    log_info "Optimizing kernel parameters..."
    cat >> /etc/sysctl.conf << 'EOF'
vm.swappiness=10
vm.vfs_cache_pressure=50
net.ipv4.tcp_tw_reuse=1
net.ipv4.tcp_fin_timeout=30
net.ipv6.conf.all.disable_ipv6=1
fs.file-max=65535
EOF
    sysctl -p
}

optimize_filesystem() {
    log_info "Optimizing filesystem..."
    if ! grep -q "tmpfs.*\/var\/log" /etc/fstab; then
        echo "tmpfs /var/log tmpfs size=50M,defaults,noatime 0 0" >> /etc/fstab
    fi
    if ! grep -q "tmpfs.*\/tmp" /etc/fstab; then
        echo "tmpfs /tmp tmpfs size=50M,defaults,noatime 0 0" >> /etc/fstab
    fi
}

configure_hardware() {
    log_info "Configuring hardware..."
    cat >> /boot/config.txt << 'EOF'
dtparam=i2c_arm=on
dtparam=spi=on
enable_uart=1
hdmi_blanking=2
gpu_mem=16
dtparam=audio=off
EOF
}

main() {
    log_info "SAVAGE Framework - System Optimization"
    check_root
    optimize_boot
    optimize_kernel
    optimize_filesystem
    configure_hardware
    log_info "System optimization complete. Reboot recommended."
}

main "$@"
