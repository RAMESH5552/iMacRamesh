# AWS Lightsail India Worker Deployment

## Target architecture

- AWS Lightsail instance: Ubuntu, Asia Pacific (Mumbai), `ap-south-1`.
- Attach one Lightsail Static Public IPv4 and verify its geolocation is India before adding it to Delta Exchange API Management.
- Run only the Auto Trading Worker on this India instance. Do not run a second worker on Render.
- Keep the existing dashboard, Auto Trading API, and PostgreSQL service on Render for this first single-account rollout.
- Configure the AWS worker with the Render PostgreSQL **External Database URL**. If the database has an IP allowlist, allow only the Lightsail static IPv4. Keep TLS enabled. Confirm the connection from the instance before stopping the old worker.
- The API and worker must use the same database and the same `OWNER_ACCESS_TOKEN` where applicable.

## Instance selection

Start with Linux/Unix **2 GB RAM / 2 vCPU / 60 GB SSD** with public IPv4 in Mumbai. AWS currently lists this bundle at **US$12/month** (hourly billing, capped at the monthly plan price); Mumbai data-transfer allowance is **1.5 TB/month** because Mumbai receives half of the standard 3 TB allowance. Taxes, exchange rate and any additional usage may apply. A Lightsail Static IP is included while attached to an instance; an unattached static IP can incur a charge. Confirm the displayed Mumbai-region price in the AWS console before purchase. For this first trial, authorize only one month of usage and review before continuing.

## Create the instance

1. Open https://lightsail.aws.amazon.com/ and sign in.
2. Select Region **Asia Pacific (Mumbai) / ap-south-1**.
3. Create instance: Linux/Unix, Ubuntu LTS, 2 GB plan, name `imr-india-auto-worker`.
4. Create and attach a **Static IPv4** in the same Mumbai region.
5. In Networking, allow inbound SSH (TCP 22) only from the owner's current trusted IP. Do not expose PostgreSQL or the worker process to the public internet.
6. Record the static IPv4. Verify it is geolocated in India before whitelisting it with Delta.

## Host preparation (run over SSH)

```bash
sudo apt update && sudo apt -y upgrade
sudo apt -y install git curl ca-certificates
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt -y install nodejs
node --version
npm --version
sudo adduser --system --group --home /opt/imr-auto-trading imrbot
sudo mkdir -p /opt/imr-auto-trading
sudo chown -R imrbot:imrbot /opt/imr-auto-trading
```

Deploy the reviewed branch (do not use main until explicitly merged):

```bash
sudo -u imrbot git clone --branch imr-india-single-account-production --single-branch https://github.com/RAMESH5552/iMacRamesh.git /opt/imr-auto-trading/repo
cd /opt/imr-auto-trading/repo/auto-trading
sudo -u imrbot npm ci
npm test
```

If the repository does not contain a package-lock file, use `npm install` instead of `npm ci`.

## Environment file and service

Create `/etc/imr-auto-trading.env` as root with mode 600. Never commit it to Git or paste API secrets into chat. Required values:

- `DATABASE_URL`: Render PostgreSQL external URL (TLS enabled; restrict source IP if supported).
- `DELTA_ENV=LIVE` only after the India production API integration has passed the verification gate. Until then leave `DELTA_ENV=TESTNET` and do not provide live credentials.
- `DELTA_API_KEY`, `DELTA_API_SECRET`: add only on the server, after the static IP is confirmed and whitelisted.
- `DELTA_PRODUCT_ID`: must be fetched and verified from Delta India product metadata; do not assume the current hard-coded default is correct.
- `TRADING_ARMED=false`
- `LIVE_TRADING_UNLOCKED=false`
- `CAPITAL_CURRENCY_CONFIRMED=false` until settlement currency and contract sizing are verified against the live product/account.
- `CAPITAL_CURRENCY`: set only after settlement asset is confirmed.
- `CAPITAL_CURRENCY_CONFIRMED=true` is a later owner-approved gate, not part of initial setup.

Protect the file:

```bash
sudo chown root:root /etc/imr-auto-trading.env
sudo chmod 600 /etc/imr-auto-trading.env
```

Create a systemd service at `/etc/systemd/system/imr-auto-trading-worker.service`:

```ini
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
```

Enable only after environment and database checks:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now imr-auto-trading-worker
sudo systemctl status imr-auto-trading-worker
sudo journalctl -u imr-auto-trading-worker -n 100 --no-pager
```

## Cutover order

1. Create the Lightsail host and static IPv4; do not add exchange credentials yet. This is a one-month trial, not an automatic one-month shutdown.
2. Verify the public IPv4 from the host and confirm India geolocation.
3. Add the IP to the Delta India API key whitelist only after it is verified.
4. Validate Render database connectivity from AWS and run application tests.
5. Deploy the worker with trading disarmed. Check health/logs and confirm exactly one worker holds PostgreSQL advisory lock `591986`.
6. Stop the old Render Background Worker only after the AWS worker is stable and connected to the same database. Never leave two workers active.
7. Complete testnet/API-contract checks, live product ID and settlement asset verification, order/stop-loss/restart reconciliation tests, and Owner Dashboard emergency-stop checks.
8. Live trading remains disabled until the owner explicitly approves after reviewing the complete test report.
9. Before the one-month trial ends, decide whether to continue. **Stopping** a normal Lightsail instance does not stop billing; to end charges, delete the instance and any unattached Static IP, snapshots, or other billable resources after safely stopping the worker and preserving required logs/backups. Do not delete the Render API or database.

## Critical safety gaps to close before real orders

The current worker is an initial integration, not a certified live execution engine. In particular, verify Delta India order payloads and stop-order semantics against the current official API, handle partial fills and uncertain order responses idempotently, reconcile open orders and exchange positions after restart, and ensure a failed stop placement triggers a confirmed reduce-only emergency close. Confirm the product's actual settlement currency, contract value and minimum order size before sizing. Never infer these from the UI label. API keys should have only required Trading permission, IP whitelist enabled, and no withdrawal permission.

## Official references

- Lightsail Mumbai region: https://docs.aws.amazon.com/lightsail/latest/userguide/understanding-regions-and-availability-zones-in-amazon-lightsail.html
- Lightsail pricing: https://aws.amazon.com/lightsail/pricing/ (2 GB public IPv4 plan: US$12/month; Mumbai transfer allowance 1.5 TB/month)
- Lightsail billing FAQ: https://docs.aws.amazon.com/lightsail/latest/userguide/amazon-lightsail-frequently-asked-questions-faq-billing-and-account-management.html
- Attach static IPv4: https://docs.aws.amazon.com/lightsail/latest/userguide/lightsail-create-static-ip.html
- Delta India API docs and India-only IP whitelist guidance: https://docs.delta.exchange/
