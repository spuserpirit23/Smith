#!/usr/bin/env bash
# One-time preparation of a fresh Ubuntu VM (Oracle Cloud Always Free, or any provider) for the
# Mitra stack. Run as root on the VM; afterwards ship the code and run deploy/scripts/bootstrap.sh.
#
#   sudo bash vm_setup.sh
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

apt-get update
apt-get install -y docker.io docker-compose-v2 git openssl rsync iptables-persistent
systemctl enable --now docker

# Oracle's Ubuntu images ship iptables rules that REJECT everything except SSH, in addition to the
# cloud security list. Allow HTTP (Let's Encrypt) and HTTPS (devices + phone app) before the REJECT.
for port in 80 443; do
  iptables -C INPUT -p tcp --dport "$port" -m state --state NEW -j ACCEPT 2>/dev/null \
    || iptables -I INPUT 5 -p tcp --dport "$port" -m state --state NEW -j ACCEPT
done
netfilter-persistent save

# Swap: insurance against memory spikes during image builds.
if [ ! -f /swapfile ]; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

mkdir -p /opt/mitra
echo "vm_setup: done. Docker $(docker --version | cut -d' ' -f3) ready, ports 80/443 open."
