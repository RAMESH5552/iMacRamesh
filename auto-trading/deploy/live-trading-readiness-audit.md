# Live Trading Readiness Audit — 2026-12-01

## Decision

**NOT READY FOR LIVE TRADING. Keep `TRADING_ARMED=false` and `LIVE_TRADING_UNLOCKED=false`.**

Latest code changes include Delta order lookup by client order ID, entry timeout recovery without blind duplicate submissions, cancellation of unfilled entry remainder, protective stop visibility verification, emergency reduce-only close attempt with flat-position polling, same-connection advisory lock release, product ID/symbol validation, startup protective-stop reconciliation, and a guard against simulated closure of a real position while disarmed.

A GitHub Actions CI workflow now runs `npm test`. Latest run: https://github.com/RAMESH5552/iMacRamesh/actions/runs/46619754339 — **success**. This confirms the existing syntax/strategy tests and newly added Delta signing/disarmed-gate unit tests passed. It does not exercise a real Delta account, live order, AWS network/IP allowlist, database, or real stop-loss trigger.

This is a source-code review of the current branch, not a successful end-to-end exchange test. No AWS Mumbai worker has been provisioned, no India static IPv4 has been verified/whitelisted, no Delta API credentials have been installed, and no live order has been sent.

## Verified against current Delta India documentation

- India production REST base: `https://api.india.delta.exchange`.
- Demo/Testnet base: `https://cdn-ind.testnet.deltaex.org`.
- India-account API keys are for production API; demo keys are for testnet.
- Authenticated requests require `api-key`, `signature`, `timestamp`, and `User-Agent`.
- Signature prehash: HTTP method + timestamp + request path + query string + body; HMAC-SHA256 hex.
- Signature timestamp is accepted for only 5 seconds.
- Trading API keys require whitelisted IPs; only India-located IPs can be whitelisted for regular accounts.
- Delta documents `POST /v2/orders`, `GET /v2/positions?product_id=...`, open orders and stop order fields. This does not by itself prove the app's exact payload/response handling is correct.

Official reference: https://docs.delta.exchange/

## Blocking issues found in source review

1. **No tested live deployment (still blocking)** — the AWS Mumbai instance, static IPv4, database connection, service startup and single-worker cutover have not been executed.
2. **No live credential verification** — no API key has been configured or tested from the final India static IPv4. Do not send keys in chat.
3. **Product metadata and sizing are unverified** — product ID, contract value, settlement asset, minimum size, margin requirements and account collateral must be fetched from the India production API and independently checked before any quantity calculation.
4. **Partial-fill / uncertain-order handling is incomplete** — current entry flow expects the position to be visible immediately after the order response. It does not robustly reconcile order state, partial fills, delayed position updates or network timeout after an order may already have reached Delta.
5. **Protective-stop failure path is unsafe** — if an entry fills but stop-loss placement fails or its response is ambiguous, the worker does not yet implement a fully verified emergency reduce-only close-and-confirm-flat recovery path.
6. **Restart reconciliation is incomplete** — startup checks the net position but does not fully reconcile protective stop orders, pending orders, fills and local trade records. A position-size match alone is not sufficient.
7. **Advisory lock release needs hardening** — the worker releases the PostgreSQL advisory lock only on the normal path. An exception before unlock can leave a session holding the lock until that connection is released.
8. **Emergency stop semantics are limited** — the API stops new entries and halts the strategy; it does not itself guarantee an existing exchange position is closed or that its protective stop remains active.
9. **Owner authorization integration needs review** — the server requires a bearer token, but the browser-side Owner Dashboard delivery/storage path must be reviewed to ensure the long-lived owner token is never exposed in client code or localStorage.
10. **Test coverage is strategy-focused** — existing unit tests cover strategy decisions, not exchange signing, request paths, payload validation, order lifecycle, stop placement failure, partial fills, restart recovery, lock release or dashboard authorization.

## Required completion gates

- [x] Add isolated unit tests for request signing and exact URL/query/body prehash.
- Add mocked integration tests for product metadata, order create, pending/partial/full fill, stop create, cancel, reduce-only close, timeout/duplicate client order ID, and API error responses.
- [x] Add client-order-ID recovery for uncertain entry/stop responses, cancel partial unfilled entry remainder, attempt reduce-only emergency close and poll for flat; unresolved outcomes halt the worker. [ ] Exercise all failure branches against a controlled Delta environment.
- Reconcile positions, open/pending orders, protective stops and recent fills at startup and continuously.
- [x] Guarantee advisory lock release in `finally` using a dedicated checked-out DB client.
- Harden Owner Dashboard authentication without exposing the owner token to public browser storage.
- [x] Run the GitHub Actions automated suite successfully: https://github.com/RAMESH5552/iMacRamesh/actions/runs/46619754339.
- Deploy the worker on AWS Mumbai with static IPv4; verify India geolocation and Delta IP whitelist.
- Verify API key has Trading permission only and no withdrawal permission.
- Start with trading disarmed; verify read-only account/product/position/order reads and dashboard status first.
- Conduct an explicitly approved controlled live smoke test only after every prior gate passes, using a user-defined loss cap and minimum permitted size. Never treat a successful HTTP response as proof of a completed fill or protected position.

## Current safe configuration

```env
TRADING_ARMED=false
LIVE_TRADING_UNLOCKED=false
CAPITAL_CURRENCY_CONFIRMED=false
```

Do not change these flags as part of deployment preparation. Live trading requires a separate explicit owner approval after the evidence above is complete.
