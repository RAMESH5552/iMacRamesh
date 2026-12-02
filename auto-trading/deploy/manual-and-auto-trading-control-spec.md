# Owner Manual + Auto Trading Control Specification

## Required user-visible behavior

The Owner Dashboard must always expose two independent controls:

- **Auto Trading: ON/OFF** — controls only strategy-generated orders.
- **Manual Trading: available at all times** — owner can place and manage a position regardless of Auto Trading state.

Auto Trading OFF must never disable the manual order panel or manual close controls.

## Operating modes

| Auto switch | Manual controls | Automatic signal actions | Existing exchange protection |
|---|---|---|---|
| OFF | Enabled | No new entry, signal-driven reversal or signal-driven close | Existing exchange stop remains active |
| ON | Enabled | Strategy may enter/manage according to approved rules | Exchange stop remains active |

An independent risk monitor may still close a position at its hard risk limit. Auto OFF is not a promise to ignore an already configured protective stop or risk limit.

## Manual order requirements

1. Owner can choose BUY/LONG or SELL/SHORT, order type supported by Delta, quantity, and optional stop-loss/take-profit.
2. Backend validates the exact Delta India product, minimum size, quantity step, available collateral, leverage and settlement currency before sending an order.
3. Manual entry is tagged `MANUAL` with a unique client order ID and persisted before/after exchange acknowledgement for audit/recovery.
4. Manual close is always available. It must query the actual exchange position and submit a reduce-only order for the actual open size; never trust only the browser's displayed size.
5. If Auto and Manual actions could touch the same net position, the backend serializes them through one account/product execution lock. No second independent position manager is allowed.
6. The backend must reconcile exchange positions and open orders after every manual action. An ambiguous timeout is recovered by client order ID; never blindly resend.
7. Manual close must cancel/verify relevant protective orders safely, submit reduce-only close, and poll until the exchange confirms flat. If not confirmed, show CRITICAL and halt new automatic entries.
8. A manual action that conflicts with an existing Auto position must first present the actual position and require explicit owner confirmation; no silent averaging, reversal or increase.
9. Auto OFF does not cancel an existing protective stop. Manual close must reconcile/cancel the now-unneeded stop only after flat is confirmed.
10. All manual and automatic actions share one trade history with source labels, order IDs, fill details, timestamps, fees and realized P&L when available.

## Position ownership and conflict rules

Delta net positions are account/product-level, not separate independent Auto and Manual positions. The application must therefore maintain one authoritative position record per account and product, with an `origin` field (`AUTO` or `MANUAL`) and exchange-confirmed size/average entry. If both sources contribute to a net position, record each fill/lot in the ledger but manage exits against the actual net position.

- Manual close always has priority over future automatic entries.
- When a manual close is requested, pause new automatic entries, acquire the execution lock, reconcile and close the actual exchange exposure, verify flat, then release the lock.
- After a manual position is opened while Auto is ON, the default safe policy is **manage manually only**: Auto must not add, reverse or close it unless the owner explicitly enables a separately reviewed “Auto manage manual position” policy.
- If exchange position, local ledger, or protective orders disagree, halt automatic entries and require owner reconciliation.

## API/UI work still required

The current branch does not yet deliver complete manual order execution. Implement authenticated owner-only backend routes and matching dashboard controls for:

- `POST /api/manual/order` — validated manual entry.
- `POST /api/manual/close` — reduce-only close of actual exchange exposure.
- `GET /api/account` — read-only balance, product, position and open-order snapshot.
- `GET /api/trades` — unified Auto/Manual trade ledger.
- `POST /api/auto/toggle` — explicit Auto switch update with audit event.

Never put Delta API credentials or a long-lived owner bearer token in browser code or localStorage. The owner UI must use a secure backend session. Manual endpoints must remain unavailable for live execution until India-hosted static-IP access, API permissions, product metadata, stop behavior and full Testnet integration tests are verified.

## Safety and release gates

- Keep `TRADING_ARMED=false`, `LIVE_TRADING_UNLOCKED=false` and `CAPITAL_CURRENCY_CONFIRMED=false` until separately approved.
- Add mocked integration tests for manual entry/close, partial fills, duplicate/timeout recovery, reduce-only behavior, stop cancellation, flat verification, Auto OFF, and Auto/Manual race conditions.
- Verify the Delta India API payloads and response shapes on the intended India static IPv4.
- Test the Owner UI and backend session security.
- Run a Testnet end-to-end rehearsal before any explicitly approved live smoke test.

## Implemented in this branch

The strategy evaluator now ignores signal-driven entries, reversals and exits while Auto Trading is OFF, including when an Auto-created position is already open. The independent exchange protective stop and worker hard-risk monitor remain in place. A regression test covers this behavior.

## Not yet implemented

Manual order/close backend routes, secure owner session, unified Auto/Manual position ledger, manual dashboard controls, and full end-to-end validation remain outstanding. Do not represent the app as ready for live Auto or Manual order execution until these gates pass.
