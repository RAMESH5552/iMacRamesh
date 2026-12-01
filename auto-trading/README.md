# iMac Ramesh Auto Trading (isolated)

This service lives only under `auto-trading/`; it does not change the existing dashboard or other Render services.

## Current safety state

- Trading is DISARMED unless `TRADING_ARMED=true` is explicitly set in Render.
- Signed account reads (positions/open orders) are permitted with credentials while trading is disarmed, so startup can reconcile exposure without enabling order placement. Mutating requests (leverage, place/cancel orders) require the server-side trading arm.
- Delta environment defaults to TESTNET. Use a Demo/Testnet API key only.
- Live execution additionally requires `DELTA_ENV=LIVE`, `LIVE_TRADING_UNLOCKED=true`, and `TRADING_ARMED=true`; do not set these during initial setup.
- Capital sizing is blocked until `CAPITAL_CURRENCY_CONFIRMED=true`. The live public Delta India product endpoint `/v2/products/BTCUSD` currently reports product ID `27`, state `live`, contract value `0.001 BTC`, contract unit `BTC`, and settling asset `USD`. This endpoint response is the runtime source of truth; some general documentation tables show conflicting settlement descriptions. The worker must verify the returned `settling_asset.symbol` against the owner-confirmed `CAPITAL_CURRENCY` and the authenticated wallet balance before sizing. Do not assume the dashboard's USDT label is the settlement currency.
- The 200-point stop is measured from the exchange-reported entry price. A reduce-only exchange stop is placed after entry confirmation; if stop placement or reconciliation fails, the worker halts new entries.
- After a stop-out, the same direction lock is blocked until a different direction lock is received.
- Direction flip closes the existing position and verifies it is flat before attempting the reverse entry.
- One active product position is managed at a time. Existing manual positions must be reconciled before enabling this bot.

## Render services

Create a PostgreSQL database, a Web Service (Root Directory `auto-trading`, Build `npm install`, Start `npm run start:api`), and a Background Worker (same root/build, Start `npm run start:worker`).

Set these environment variables on BOTH API and Worker:
- `DATABASE_URL` (Render PostgreSQL internal URL)
- `OWNER_ACCESS_TOKEN` (random 32+ character token; owner-only API access)
- `DELTA_ENV=TESTNET`
- `DELTA_API_KEY` and `DELTA_API_SECRET` (Demo/Testnet credentials only; worker needs them)
- `DELTA_PRODUCT_ID=27`
- `TRADING_ARMED=false`
- `LIVE_TRADING_UNLOCKED=false`
- `CAPITAL_CURRENCY` (must exactly match the product metadata `settling_asset.symbol`; leave unset until verified)
- `CAPITAL_CURRENCY_CONFIRMED=false`

API-only:
- `DASHBOARD_ORIGIN` exact HTTPS dashboard origin.

## API

- `GET /health` public health status
- `GET /api/config` owner token required
- `PUT /api/config` owner token required
- `POST /api/signals` owner token required; body: `{signalId, compassSide, currentPrice, anchorPrice, upVotes, downVotes}`
- `GET /api/status` owner token required
- `POST /api/emergency-stop` owner token required (stops new entries; does not claim to close an exchange position)

The browser dashboard must send only Compass signals and owner configuration. Never send API key/secret from the browser.

## Important deployment gate

The current worker code is an initial protected integration, not a certified live trading system. Validate API response shapes, position/order reconciliation, product contract size, stop-order behavior, and restart recovery on Testnet before arming it. Do not enable Live trading based on a successful deployment alone.


## Owner-selectable Futures / Options mode

- The Owner Dashboard offers `FUTURES` and `OPTIONS` market modes.
- Futures mode currently uses the existing BTCUSD perpetual-futures worker path.
- Options mode stores CALL/PUT, strike and expiry preferences, but is deliberately execution-locked. The current worker will record `OPTIONS_MODE_LOCKED_NO_ORDER` and will not send an order.
- Do not treat the Options selector as completed Options trading. Before enabling Options execution, implement and validate Delta option-chain/product discovery, exact option product ID resolution, expiry/strike/side matching, premium-based quantity and margin checks, bid/ask/liquidity checks, option-specific exits and stop handling, and expiry/settlement safeguards on Testnet.
- Switching market mode while a position is open must be prevented in the next UI/API hardening step; always close and reconcile the active position before changing product family.


## Owner Manual Trading API (initial backend queue implementation)

- `POST /api/manual/order` — owner-only; body: `{ "side":"LONG|SHORT", "size":1, "stopLossPoints":200 }`. Queues a whole-contract market entry and requires a protective stop.
- `POST /api/manual/close` — owner-only; queues reduce-only close for the actual exchange position size.
- `GET /api/manual/requests` — owner-only; returns recent request states.
- Manual requests are executed by the same PostgreSQL-advisory-locked worker as Auto signals. Auto OFF does not block manual requests; the separate server-side `TRADING_ARMED` / live unlock safety gate still blocks all exchange mutations until deployment validation is complete.
- Manual entry is rejected if an exchange position already exists. This prevents silent netting/averaging with an Auto position. Owner must close/reconcile first.
- Manual orders are not available for live use until the India-hosted worker, secure owner session, API permissions and exchange lifecycle tests are verified. No API key belongs in browser code.


## Secure Delta Exchange India credential setup

Never paste API credentials into ChatGPT, GitHub issues, source files, browser code, or commit history.

The worker reads credentials only from server-side environment variables:
- `DELTA_ENV=TESTNET` for Demo keys, or `DELTA_ENV=LIVE` for India production keys.
- `DELTA_API_KEY`
- `DELTA_API_SECRET`

Initial connection must use a Demo/Testnet key and `TRADING_ARMED=false`. Verify signed wallet, product and position reads before considering a production key. For production, create a separate Delta India API key with only the required Read Data and Trading permissions, whitelist only the verified static India IPv4 of the worker, and store the key/secret in the protected server environment file `/etc/imr-auto-trading.env` (root-owned, mode 0600) or the chosen server secret manager. Do not enable live trading as part of credential installation.

Delta Trading permission permits order placement and order/position management, so keep the production key off the server until the worker host/IP, database, owner authentication, contract sizing, protective stop and recovery tests have passed. Revoke the key immediately if it is exposed. The API key does not permit withdrawals unless separate account features/permissions are granted; never grant withdrawal permissions to this bot.

For AWS deployment, the EC2/Lightsail host must first have a static public IPv4 located in India. Add that exact IP to the Delta key whitelist; do not whitelist a temporary home/mobile IP for a cloud-hosted worker. Credentials are installed by the account owner directly over a secure SSH session, never sent in chat.
