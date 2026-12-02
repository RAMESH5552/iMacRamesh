# Continuous BTC Futures Auto Trading — Owner Requirements

## Product scope
- Delta Exchange India BTCUSD perpetual futures only for the first production release.
- Options are out of scope and must not block Futures delivery.
- One owner-controlled account and one authoritative worker/position manager.

## Owner settings (persist until explicitly changed)
- Capital allocation percentage of the current live account balance.
- Leverage.
- Stop-loss distance in BTCUSD price points.
- Auto Trading enabled/disabled state.
- Settings are persisted server-side and survive process restart. A worker restart must not silently reset them.
- Do not impose an application-level daily trade-count limit or daily loss cap as a default requirement. The owner stops the strategy by switching Auto Trading OFF.
- Exchange margin limits, available balance, product minimum size, liquidation constraints, and API/exchange rejection remain hard execution constraints; never submit an order that exceeds available collateral.

## Continuous direction-following lifecycle
1. When Auto Trading is ON and there is no open position, wait for a valid, confirmed Engine direction (UP or DOWN). SIDEWAYS/UNKNOWN means no entry.
2. On UP, open LONG. On DOWN, open SHORT.
3. While the confirmed Engine direction remains aligned with the open position, HOLD. Do not close just because another same-direction signal arrives; do not add duplicate entries.
4. When a confirmed opposite direction appears, close the existing position with reduce-only execution and verify the account/product is flat.
5. Only after flat is confirmed, and the new opposite direction remains valid under the Engine confirmation rules, open the new direction.
6. Repeat without a fixed trade-count ceiling for as long as Auto Trading remains ON and exchange/account constraints permit.
7. When the owner turns Auto Trading OFF, stop new automatic entries and signal-driven reversals. Do not cancel an already placed exchange-side protective stop. The owner retains manual close control.

## Position sizing
- At each new entry, read the current live account balance/collateral from Delta; do not rely on a stale fixed totalCapital value.
- Calculate the permitted margin allocation as live eligible balance multiplied by the saved capital percentage.
- Apply the saved leverage to derive notional exposure, then derive contract quantity using verified product metadata, contract value, minimum size, quantity step, settlement currency, and available margin.
- Recompute from current balance for every new trade so realized P&L, fees, funding and deposits/withdrawals are reflected.
- Reject entry if balance, currency, product metadata, leverage, quantity or margin cannot be verified. Never infer collateral currency.

## Persistent leverage and stop-loss settings
- Saved leverage remains unchanged until the owner edits it. Confirm/set the configured leverage on the exchange before each entry if Delta's account/product setting may have changed externally.
- Saved stop-loss points remain unchanged until the owner edits them. Calculate the actual stop price from the exchange-confirmed average entry price and actual filled position size.
- Place an exchange-side reduce-only protective stop for the actual filled size, then verify it is visible and correctly associated with the open position.
- If stop placement or verification is uncertain, do not continue normal strategy operation: attempt the defined reduce-only emergency close, verify flat, and halt for owner review if outcome remains uncertain.
- Stop-loss exit is independent of trend reversal and takes priority whenever triggered.

## Manual control and ownership
- Owner can manually close at any time. Pause new automatic actions, serialize through the same account/product execution lock, close the actual exchange position reduce-only, reconcile/cancel obsolete protective orders, and verify flat.
- Owner can manually open LONG/SHORT at any time subject to the same balance, leverage, sizing and protective-stop validation. Record the position as MANUAL.
- While a MANUAL position is open, do not let the strategy silently add, reverse or close it. Require an explicit owner-selected management policy before automatic management is allowed.
- Auto and Manual must share one exchange-confirmed net position record and one execution lock. No independent competing position managers.
- Owner may edit saved settings. Changes to leverage apply to the next entry unless explicitly and safely updated on an open position. Stop-loss edits for an open position must replace/verify exchange protection without leaving the position unprotected.

## Auto OFF semantics
- Auto OFF prevents new signal-driven entries and signal-driven reversals.
- Auto OFF does not cancel exchange-side protective stops for an existing position.
- Manual close remains available.
- Do not claim Auto OFF closes an existing position unless the owner separately requests a close.

## Required operational safeguards (not user strategy caps)
- No duplicate order submissions after ambiguous API timeouts; recover by client order ID.
- Reconcile exchange positions, open orders, protective stops and fills after each action and on worker restart.
- Handle partial fills and cancel/reconcile unfilled remainder before calculating protection.
- Use reduce-only exits and verify flat before opposite entry.
- Serialize every account/product mutation.
- Halt new entries on state disagreement, unknown order outcome, missing protection, invalid market data, stale Engine signal, insufficient balance or API/authentication error.
- Preserve full audit trail for settings changes, Auto ON/OFF, manual actions, entries, fills, stop changes, exits and failures.

## Live release gate
This specification defines desired behavior; it does not certify the current implementation as live-ready. Keep all live-trading arming flags disabled until owner authentication, live-balance sizing, product metadata, order lifecycle recovery, protective stops, restart reconciliation, India static-IP allowlisting, API permissions and controlled end-to-end evidence are complete. No live order may be sent merely because this document is committed.
