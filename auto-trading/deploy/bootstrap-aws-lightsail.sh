#!/usr/bin/env bash
set -Eeuo pipefail

# Safe first-boot installer for the single India-based IMR worker.
# It deliberately installs code only: no Delta credentials, no DB URL,
# no systemd start, and no live-trading enablement.

APP_DIR="/opt/imr-auto-trading/repo"
BRANCH="imr-india-single-account-production"
REPO_URL="https://github.com/RAMESH5552/iMacRamesh.git"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Run as root: sudo bash bootstrap-aws-lightsail.sh"
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get -y upgrade
apt-get install -y ca-certificates curl git

if ! id imrbot >/dev/null 2>&1; then
  useradd --system --create-home --home-dir /opt/imr-auto-trading --shell /usr/sbin/nologin imrbot
fi

install -d -o imrbot -g imrbot /opt/imr-auto-trading

if [[ ! -d "$APP_DIR/.git" ]]; then
  sudo -u imrbot git clone --single-branch --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
else
  sudo -u imrbot git -C "$APP_DIR" fetch origin "$BRANCH"
  sudo -u imrbot git -C "$APP_DIR" checkout "$BRANCH"
  sudo -u imrbot git -C "$APP_DIR" reset --hard "origin/$BRANCH"
fi

# Install a pinned Node.js 20 runtime from NodeSource.
curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
apt-get install -y nodejs

cd "$APP_DIR/auto-trading"
if [[ -f package-lock.json ]]; then
  sudo -u imrbot npm ci
else
  sudo -u imrbot npm install
fi

sudo -u imrbot npm test

# Create an environment-file placeholder with no secrets.
if [[ ! -f /etc/imr-auto-trading.env ]]; then
  install -o root -g root -m 0600 /dev/null /etc/imr-auto-trading.env
  cat >/etc/imr-auto-trading.env <<'ENV'
# Fill only through a secure SSH session. Never commit or share this file.
# DATABASE_URL=
DELTA_ENV=TESTNET
# DELTA_API_KEY=
# DELTA_API_SECRET=
# DELTA_PRODUCT_ID=
TRADING_ARMED=false
LIVE_TRADING_UNLOCKED=false
CAPITAL_CURRENCY_CONFIRMED=false
ENV
  chmod 0600 /etc/imr-auto-trading.env
fi

cat >/etc/systemd/system/imr-auto-trading-worker.service <<'UNIT'
[Unit]
Description=iMac Ramesh Auto Trading Worker (India)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=imrbot
Group=imrbot
WorkingDirectory=/opt/imr-auto-trading/repo/auto-trading
EnvironmentFile=/etc/imr-auto-trading.env
ExecStart=/usr/bin/node /opt/imr-auto-trading/repo/auto-trading/worker.js
Restart=always
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/opt/imr-auto-trading
UMask=0077

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl disable imr-auto-trading-worker.service >/dev/null 2>&1 || true
systemctl stop imr-auto-trading-worker.service >/dev/null 2>&1 || true

echo
echo "INSTALLATION COMPLETE. Worker is NOT running."
echo "Next: verify the Lightsail static IPv4 is India-geolocated; configure DB access and"
echo "review the Delta API/product checks before adding any credentials or starting the service."
