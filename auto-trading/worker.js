import pg from "pg";
import crypto from "node:crypto";
import { DeltaClient } from "./delta-client.js";
import { evaluatePosition } from "./strategy.js";

const { Pool } = pg;
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_URL?.includes("localhost") ? false : { rejectUnauthorized: false }, max: 4 });
const delta = new DeltaClient();
const PRODUCT_ID = Number(process.env.DELTA_PRODUCT_ID || 27);
const SYMBOL = "BTCUSD";
const LIVE_UNLOCKED = process.env.LIVE_TRADING_UNLOCKED === "true";
const EXCHANGE_ARMED = process.env.TRADING_ARMED === "true";
const DRY_RUN = !EXCHANGE_ARMED || (process.env.DELTA_ENV === "LIVE" && !LIVE_UNLOCKED);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function dbState() {
  const r = await pool.query("SELECT * FROM imr_at_state WHERE id=1");
  return r.rows[0];
}
async function saveState(patch) {
  const current = await dbState();
  const next = { ...current, ...patch };
  await pool.query("UPDATE imr_at_state SET active_position=$1, blocked_lock_key=$2, last_signal=$3, last_error=$4, halted=$5, updated_at=NOW() WHERE id=1",
    [next.active_position, next.blocked_lock_key, next.last_signal, next.last_error, next.halted]);
}
async function logTrade(data) {
  await pool.query("INSERT INTO imr_at_trades(client_order_id,exchange_order_id,symbol,side,action,size,price,reason,status,details) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(client_order_id) DO NOTHING",
    [data.clientOrderId, data.exchangeOrderId || null, SYMBOL, data.side, data.action, data.size || null, data.price || null, data.reason || null, data.status, JSON.stringify(data.details || {})]);
}
async function getConfig() {
  const r = await pool.query("SELECT config FROM imr_at_config WHERE id=1");
  return r.rows[0]?.config || { enabled: false, leverage: 1, totalCapital: 0, capitalPct: 5, stopLossPoints: 200, minConfluence: 4 };
}
async function getPrice() {
  const t = await delta.ticker(SYMBOL);
  const value = Number(t?.close || t?.last_price || t?.mark_price);
  if (!Number.isFinite(value) || value <= 0) throw new Error("Delta ticker returned no valid BTCUSD price");
  return value;
}
async function getPosition() {
  if (!delta.hasCredentials) return null;
  const p = await delta.position(PRODUCT_ID);
  return p && Number(p.size) !== 0 ? p : null;
}
function directionOf(position) {
  return Number(position.size) > 0 ? "LONG" : "SHORT";
}
async function openPosition(side, price, config, lockKey) {
  if (DRY_RUN) {
    const clientOrderId = `imr-paper-${crypto.randomUUID().replaceAll("-","").slice(0,20)}`;
    await logTrade({ clientOrderId, side, action: "OPEN", size: 1, price, reason: "PAPER_MODE", status: "SIMULATED", details: { lockKey, leverage: config.leverage, capitalPct: config.capitalPct } });
    await saveState({ active_position: { side, entryPrice: price, size: 1, stopLossPoints: Number(config.stopLossPoints) || 200, lockKey, simulated: true, openedAt: new Date().toISOString() }, last_error: null });
    return;
  }
  const product = await delta.product(SYMBOL);
  const contractValue = Number(product?.contract_value);
  if (!Number.isFinite(contractValue) || contractValue <= 0) throw new Error("Cannot verify Delta contract_value; refusing to size order");
  const capital = Number(config.totalCapital);
  const pct = Number(config.capitalPct);
  if (!(capital > 0 && pct > 0 && pct <= 100)) throw new Error("Owner capital settings are invalid");
  // Never infer the user's account currency from the HTML label. Match the selected
  // capital unit against the live product's settlement asset before calculating size.
  const settlementCurrency = String(product?.settling_asset?.symbol || product?.settling_asset_symbol || "").toUpperCase();
  const configuredCurrency = String(process.env.CAPITAL_CURRENCY || "").toUpperCase();
  if (process.env.CAPITAL_CURRENCY_CONFIRMED !== "true" || !settlementCurrency || !configuredCurrency || settlementCurrency !== configuredCurrency) {
    throw new Error(`Capital currency mismatch/unconfirmed (product settles in ${settlementCurrency || "unknown"}; configured ${configuredCurrency || "unset"}). Refusing to size an order.`);
  }
  const notional = capital * pct / 100 * Number(config.leverage);
  const size = Math.floor(notional / (price * contractValue));
  if (!Number.isSafeInteger(size) || size < 1) throw new Error("Calculated contract size is below minimum or invalid");
  const clientOrderId = `imr-${crypto.randomUUID().replaceAll("-","").slice(0,24)}`;
  await delta.setLeverage(PRODUCT_ID, Number(config.leverage));
  const order = await delta.placeOrder({ product_id: PRODUCT_ID, size, side: side === "LONG" ? "buy" : "sell", order_type: "market_order", reduce_only: false, client_order_id: clientOrderId });
  if (!order?.id) throw new Error("Exchange did not return an order ID; no local position was assumed");
  await logTrade({ clientOrderId, exchangeOrderId: String(order.id), side, action: "OPEN", size, price, reason: "DIRECTION_LOCK", status: order.state || "ACCEPTED", details: order });
  // Read the exchange's actual position and use its fill-derived entry price.
  const live = await getPosition();
  if (!live || !Number(live.size)) throw new Error("Entry order accepted but exchange position is not yet visible; reconciliation required");
  const entry = Number(live.entry_price);
  const actualSize = Math.abs(Number(live.size));
  if (!(entry > 0 && actualSize > 0)) throw new Error("Invalid exchange position after entry");
  const stopLossPoints = Number(config.stopLossPoints) || 200;
  if (!Number.isFinite(stopLossPoints) || stopLossPoints <= 0) throw new Error("Owner stop-loss distance is invalid");
  const stopPrice = side === "LONG" ? entry - stopLossPoints : entry + stopLossPoints;
  const stopId = `imr-sl-${crypto.randomUUID().replaceAll("-","").slice(0,20)}`;
  const stop = await delta.placeOrder({ product_id: PRODUCT_ID, size: actualSize, side: side === "LONG" ? "sell" : "buy", order_type: "market_order", stop_order_type: "stop_loss_order", stop_price: String(stopPrice), stop_trigger_method: "last_traded_price", reduce_only: true, client_order_id: stopId });
  if (!stop?.id) throw new Error("Exchange stop-loss order was not confirmed; emergency close required");
  await saveState({ active_position: { side, entryPrice: entry, size: actualSize, stopLossPoints, stopPrice, lockKey, exchangeOrderId: String(order.id), stopOrderId: String(stop.id), openedAt: new Date().toISOString() }, last_error: null });
}
async function closePosition(reason, price, blockLock = false) {
  const state = await dbState();
  const local = state.active_position;
  if (!local) return;
  if (local.simulated || DRY_RUN) {
    const id = `imr-close-${crypto.randomUUID().replaceAll("-","").slice(0,20)}`;
    await logTrade({ clientOrderId: id, side: local.side, action: "CLOSE", size: local.size, price, reason, status: "SIMULATED" });
    await saveState({ active_position: null, blocked_lock_key: blockLock ? local.lockKey : state.blocked_lock_key });
    return;
  }
  if (local.stopOrderId) {
    try { await delta.cancelOrder(local.stopOrderId); } catch (e) { console.warn("Stop cancellation notice:", e.message); }
  }
  const live = await getPosition();
  if (live && Number(live.size)) {
    const side = Number(live.size) > 0 ? "sell" : "buy";
    const id = `imr-cl-${crypto.randomUUID().replaceAll("-","").slice(0,22)}`;
    const order = await delta.placeOrder({ product_id: PRODUCT_ID, size: Math.abs(Number(live.size)), side, order_type: "market_order", reduce_only: true, client_order_id: id });
    if (!order?.id) throw new Error("Close order not confirmed by Delta");
    await logTrade({ clientOrderId: id, exchangeOrderId: String(order.id), side: local.side, action: "CLOSE", size: Math.abs(Number(live.size)), price, reason, status: order.state || "ACCEPTED", details: order });
  }
  const after = await getPosition();
  if (after && Number(after.size) !== 0) throw new Error("Position remains open after close attempt; auto entries halted");
  await saveState({ active_position: null, blocked_lock_key: blockLock ? local.lockKey : state.blocked_lock_key });
}
async function processSignal(signal) {
  const config = await getConfig();
  const state = await dbState();
  if (config.marketType === "OPTIONS") {
    await saveState({ last_signal: { side: signal.compass_side, price: Number(signal.current_price), receivedAt: signal.received_at }, last_error: "Options mode selected. No order sent: option contract discovery, exact product ID, premium-based sizing and option-specific risk/exit checks are not yet implemented." });
    return { action: "OPTIONS_MODE_LOCKED_NO_ORDER", reason: "Options execution requires dedicated contract and risk validation." };
  }
  const price = Number(signal.current_price);
  const side = signal.compass_side;
  const decision = evaluatePosition({
    activePosition: state.active_position,
    signalSide: side,
    price,
    anchorPrice: signal.anchor_price,
    blockedLockKey: state.blocked_lock_key,
    configEnabled: config.enabled,
    halted: state.halted,
    stopLossPoints: Number(config.stopLossPoints) || 200
  });
  await saveState({ last_signal: { side, price, anchorPrice: signal.anchor_price, upVotes: signal.up_votes, downVotes: signal.down_votes, receivedAt: signal.received_at } });

  if (decision.action === "STOP_LOSS_CLOSE") {
    await closePosition("REVERSE_200_POINT_STOP", price, true);
    return { action: decision.action, price };
  }
  if (decision.action === "DIRECTION_FLIP_CLOSE") {
    await closePosition("DIRECTION_FLIP", price, false);
    if (!config.enabled || !config.allowReverseEntry) return { action: "CLOSED_ON_FLIP" };
    await openPosition(decision.reverseSide, price, config, `${side}_${signal.anchor_price || "NO_ANCHOR"}`);
    return { action: "REVERSED_AFTER_CLOSE" };
  }
  if (decision.action === "OPEN") {
    await openPosition(decision.side, price, config, decision.lockKey);
    return { action: DRY_RUN ? "SIMULATED_ENTRY" : "ENTRY_SENT" };
  }
  return { action: decision.action };
}

async function reconcileStartup() {
  // Signed account reads are allowed while trading is disarmed. Reconcile any
  // real exchange exposure before the worker starts processing signals.
  if (!delta.hasCredentials) return;
  const exchangePosition = await getPosition();
  const state = await dbState();
  if (exchangePosition && !state.active_position) {
    await saveState({ halted: true, last_error: "Untracked exchange position detected at startup. Bot halted; owner must reconcile manually." });
    return;
  }
  if (!exchangePosition && state.active_position && !state.active_position.simulated) {
    await saveState({ active_position: null, last_error: "Exchange position is flat; stale local position cleared during reconciliation." });
    return;
  }
  if (exchangePosition && state.active_position) {
    const exchangeSide = directionOf(exchangePosition);
    const exchangeSize = Math.abs(Number(exchangePosition.size));
    if (exchangeSide !== state.active_position.side || exchangeSize !== Number(state.active_position.size)) {
      await saveState({ halted: true, last_error: "Exchange/local position mismatch detected. New entries halted." });
    }
  }
}

async function run() {
  console.log(`IMR worker starting | mode=${process.env.DELTA_ENV || "TESTNET"} | execution=${DRY_RUN ? "PAPER/DISARMED" : "EXCHANGE-ARMED"}`);
  await pool.query("SELECT 1");
  await reconcileStartup();
  while (true) {
    try {
      // Single-worker lease prevents two Render instances from processing orders simultaneously.
      const lock = await pool.query("SELECT pg_try_advisory_lock(591986) AS locked");
      if (lock.rows[0].locked) {
        // Process the freshest Compass lock; stale queued locks must never trigger delayed entries.
        const q = await pool.query("SELECT * FROM imr_at_signals WHERE processed_at IS NULL ORDER BY id DESC LIMIT 1");
        if (q.rowCount) {
          const signal = q.rows[0];
          await pool.query("UPDATE imr_at_signals SET processed_at=NOW(), result=$1::jsonb WHERE processed_at IS NULL AND id < $2", [JSON.stringify({ superseded: true }), signal.id]);
          try {
            const result = await processSignal(signal);
            await pool.query("UPDATE imr_at_signals SET processed_at=NOW(), result=$2::jsonb WHERE id=$1", [signal.id, JSON.stringify(result)]);
          } catch (e) {
            console.error("Signal processing failed:", e.message);
            await saveState({ last_error: e.message, halted: true });
            await pool.query("UPDATE imr_at_signals SET processed_at=NOW(), result=$2::jsonb WHERE id=$1", [signal.id, JSON.stringify({ error: e.message, halted: true })]);
          }
        }
        const config = await getConfig();
        const state = await dbState();
        if (state.active_position) {
          const price = await getPrice();
          const p = state.active_position;
          const adverse = p.side === "LONG" ? p.entryPrice - price : price - p.entryPrice;
          const stopDistance = Number(p.stopLossPoints ?? config.stopLossPoints ?? 200);
          if (!Number.isFinite(stopDistance) || stopDistance <= 0) throw new Error("Invalid active stop-loss distance; worker halted for safety");
          if (adverse >= stopDistance) await closePosition(`REVERSE_${stopDistance}_POINT_STOP`, price, true);
        }
        await pool.query("SELECT pg_advisory_unlock(591986)");
      }
    } catch (e) {
      console.error("Worker loop error:", e.message);
      try { await saveState({ last_error: e.message }); } catch {}
    }
    await sleep(1500);
  }
}
run().catch(error => { console.error(error); process.exit(1); });
