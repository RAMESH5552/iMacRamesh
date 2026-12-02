import pg from "pg";
import crypto from "node:crypto";
import { DeltaClient, availableBalanceForAsset } from "./delta-client.js";
import { evaluatePosition } from "./strategy.js";
import { validateCompassExecutionSignal } from "./signal-guard.js";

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
async function waitForPosition({ expectedSide, timeoutMs = 12000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await getPosition();
    if (last && Number(last.size) !== 0 && (!expectedSide || directionOf(last) === expectedSide)) return last;
    await sleep(500);
  }
  return last;
}
async function waitUntilFlat(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const position = await getPosition();
    if (!position || Number(position.size) === 0) return true;
    await sleep(500);
  }
  return false;
}
async function recoverOrderByClientId(clientOrderId) {
  try { return await delta.orderByClientOrderId(clientOrderId); }
  catch (error) {
    throw new Error("Exchange order outcome is uncertain; do not retry. Reconcile client_order_id manually: " + error.message);
  }
}
async function emergencyCloseAndVerify(reason, expectedSide) {
  const live = await getPosition();
  if (!live || Number(live.size) === 0) return true;
  const closeId = `imr-em-${crypto.randomUUID().replaceAll("-", "").slice(0, 22)}`;
  const closeSide = Number(live.size) > 0 ? "sell" : "buy";
  try {
    let result;
    try {
      result = await delta.placeOrder({ product_id: PRODUCT_ID, size: Math.abs(Number(live.size)), side: closeSide, order_type: "market_order", reduce_only: true, client_order_id: closeId });
    } catch {
      result = await recoverOrderByClientId(closeId);
    }
    if (!result?.id) result = await recoverOrderByClientId(closeId);
    if (!result?.id) throw new Error("No exchange order ID for emergency close");
    await logTrade({ clientOrderId: closeId, exchangeOrderId: String(result.id), side: expectedSide || directionOf(live), action: "EMERGENCY_CLOSE", size: Math.abs(Number(live.size)), reason, status: result.state || "ACCEPTED", details: result });
  } catch (error) {
    await saveState({ halted: true, last_error: "CRITICAL emergency close uncertain: " + error.message });
    return false;
  }
  const flat = await waitUntilFlat();
  if (!flat) {
    await saveState({ halted: true, last_error: "CRITICAL: emergency reduce-only close not confirmed flat. Inspect Delta position immediately." });
    return false;
  }
  await saveState({ active_position: null, halted: true, last_error: "Position flattened by emergency recovery: " + reason });
  return true;
}
async function openPosition(side, price, config, lockKey) {
  if (DRY_RUN) {
    const clientOrderId = `imr-paper-${crypto.randomUUID().replaceAll("-","").slice(0,20)}`;
    await logTrade({ clientOrderId, side, action: "OPEN", size: 1, price, reason: "PAPER_MODE", status: "SIMULATED", details: { lockKey, leverage: config.leverage, capitalPct: config.capitalPct } });
    await saveState({ active_position: { side, entryPrice: price, size: 1, stopLossPoints: Number(config.stopLossPoints) || 200, lockKey, simulated: true, openedAt: new Date().toISOString() }, last_error: null });
    return;
  }
  const product = await delta.product(SYMBOL);
  if (!product || Number(product.id) !== PRODUCT_ID || String(product.symbol || "").toUpperCase() !== SYMBOL) {
    throw new Error(`Delta product identity mismatch: expected ${SYMBOL} product_id=${PRODUCT_ID}; received ${product?.symbol || "unknown"} id=${product?.id || "unknown"}`);
  }
  if (product.state && !["live", "trading"].includes(String(product.state).toLowerCase())) {
    throw new Error(`Delta product is not in a tradable state: ${product.state}`);
  }
  const contractValue = Number(product?.contract_value);
  if (!Number.isFinite(contractValue) || contractValue <= 0) throw new Error("Cannot verify Delta contract_value; refusing to size order");
  const pct = Number(config.capitalPct);
  const leverage = Number(config.leverage);
  if (!(pct > 0 && pct <= 100 && Number.isFinite(leverage) && leverage >= 1 && leverage <= 200)) {
    throw new Error("Owner capital percentage or leverage setting is invalid");
  }
  // Size from the account's current free collateral, never a stale dashboard value.
  const settlementCurrency = String(product?.settling_asset?.symbol || product?.settling_asset_symbol || "").toUpperCase();
  if (!settlementCurrency) throw new Error("Delta product settlement asset is missing; refusing to size order");
  const confirmedCurrency = String(process.env.CAPITAL_CURRENCY || "").trim().toUpperCase();
  if (process.env.CAPITAL_CURRENCY_CONFIRMED !== "true" || !confirmedCurrency || confirmedCurrency !== settlementCurrency) {
    throw new Error(`Capital currency is not owner-confirmed for this product. Delta reports ${settlementCurrency}; set CAPITAL_CURRENCY to the exact symbol and CAPITAL_CURRENCY_CONFIRMED=true only after verifying your account collateral.`);
  }
  const wallet = await delta.walletBalances();
  const availableCapital = availableBalanceForAsset(wallet, settlementCurrency);
  if (!(availableCapital > 0)) throw new Error(`No available ${settlementCurrency} collateral for a new position`);
  const capital = availableCapital * pct / 100;
  const notional = capital * leverage;
  const size = Math.floor(notional / (price * contractValue));
  if (!Number.isSafeInteger(size) || size < 1) throw new Error("Calculated contract size is below minimum or invalid");
  const clientOrderId = `imr-${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`;
  await delta.setLeverage(PRODUCT_ID, Number(config.leverage));
  let order;
  try {
    order = await delta.placeOrder({ product_id: PRODUCT_ID, size, side: side === "LONG" ? "buy" : "sell", order_type: "market_order", reduce_only: false, client_order_id: clientOrderId });
  } catch {
    // A timeout may happen after the exchange accepted the order. Recover the
    // original request by its client ID; never create a blind duplicate entry.
    order = await recoverOrderByClientId(clientOrderId);
  }
  if (!order?.id) order = await recoverOrderByClientId(clientOrderId);
  if (!order?.id) throw new Error("Entry order is unconfirmed; new entries halted for reconciliation");
  await logTrade({ clientOrderId, exchangeOrderId: String(order.id), side, action: "OPEN", size, price, reason: "DIRECTION_LOCK", status: order.state || "ACCEPTED", details: order });
  // Market orders can be partially filled. Cancel any remaining quantity before
  // placing protection, then use the exchange's actual net position size.
  let latestOrder = order;
  if (Number(latestOrder.unfilled_size) > 0 || ["open", "pending"].includes(String(latestOrder.state || "").toLowerCase())) {
    await delta.cancelOrder(order.id);
    latestOrder = await recoverOrderByClientId(clientOrderId);
    if (["open", "pending"].includes(String(latestOrder?.state || "").toLowerCase()) && Number(latestOrder?.unfilled_size) > 0) {
      await emergencyCloseAndVerify("Entry order remainder could not be cancelled", side);
      throw new Error("Entry order remainder remains active; emergency close attempted and worker halted");
    }
  }
  const live = await waitForPosition({ expectedSide: side, timeoutMs: 15000 });
  if (!live || !Number(live.size)) throw new Error("Entry position not visible after 15 seconds; reconcile order before retry");
  const entry = Number(live.entry_price);
  const actualSize = Math.abs(Number(live.size));
  if (!(entry > 0 && actualSize > 0)) {
    await emergencyCloseAndVerify("Invalid exchange position after entry", side);
    throw new Error("Invalid exchange position data; emergency close attempted");
  }
  const stopLossPoints = Number(config.stopLossPoints) || 200;
  if (!Number.isFinite(stopLossPoints) || stopLossPoints <= 0) {
    await emergencyCloseAndVerify("Invalid stop-loss distance", side);
    throw new Error("Invalid stop-loss distance; emergency close attempted");
  }
  const stopPrice = side === "LONG" ? entry - stopLossPoints : entry + stopLossPoints;
  if (!(stopPrice > 0)) {
    await emergencyCloseAndVerify("Invalid calculated stop price", side);
    throw new Error("Invalid stop price; emergency close attempted");
  }
  const stopId = `imr-sl-${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
  let stop;
  try {
    stop = await delta.placeOrder({ product_id: PRODUCT_ID, size: actualSize, side: side === "LONG" ? "sell" : "buy", order_type: "market_order", stop_order_type: "stop_loss_order", stop_price: String(stopPrice), stop_trigger_method: "last_traded_price", reduce_only: true, client_order_id: stopId });
  } catch {
    try { stop = await recoverOrderByClientId(stopId); } catch {}
  }
  if (!stop?.id) {
    await emergencyCloseAndVerify("Protective stop not confirmed", side);
    throw new Error("Protective stop failed; emergency close attempted and worker halted");
  }
  let activeOrders;
  try { activeOrders = await delta.openOrders(PRODUCT_ID); }
  catch {
    await emergencyCloseAndVerify("Unable to verify protective stop visibility", side);
    throw new Error("Could not verify protective stop; emergency close attempted");
  }
  const orders = Array.isArray(activeOrders) ? activeOrders : (activeOrders?.result || []);
  const stopVisible = orders.some(item => String(item.id) === String(stop.id) && item.reduce_only === true);
  if (!stopVisible) {
    await emergencyCloseAndVerify("Protective stop missing from active orders", side);
    throw new Error("Protective stop visibility check failed; emergency close attempted");
  }
  await saveState({ active_position: { side, entryPrice: entry, size: actualSize, stopLossPoints, stopPrice, lockKey, exchangeOrderId: String(order.id), entryClientOrderId: clientOrderId, stopOrderId: String(stop.id), stopClientOrderId: stopId, openedAt: new Date().toISOString(), protected: true }, last_error: null });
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
    // Never reverse into a new position while the previous side's protective
    // stop could still be resting at the exchange.
    try {
      await delta.cancelOrder(local.stopOrderId);
    } catch (cancelError) {
      // Cancellation may have succeeded despite a lost response; verify exchange state below.
      console.warn("Stop cancellation response uncertain:", cancelError.message);
    }
    const remaining = await delta.openOrders(PRODUCT_ID);
    const orders = Array.isArray(remaining) ? remaining : (remaining?.result || []);
    if (orders.some(order => String(order.id) === String(local.stopOrderId) && ["open", "pending"].includes(String(order.state || "").toLowerCase()))) {
      throw new Error("Previous protective stop is still active; refusing close/reverse until it is cancelled");
    }
  }
  const live = await getPosition();
  if (live && Number(live.size)) {
    const side = Number(live.size) > 0 ? "sell" : "buy";
    const id = `imr-cl-${crypto.randomUUID().replaceAll("-","").slice(0,22)}`;
    let order;
    try {
      order = await delta.placeOrder({ product_id: PRODUCT_ID, size: Math.abs(Number(live.size)), side, order_type: "market_order", reduce_only: true, client_order_id: id });
    } catch {
      // Delta may accept the close even when the HTTP response times out.
      // Resolve the original client_order_id instead of sending a duplicate close.
      order = await recoverOrderByClientId(id);
    }
    if (!order?.id) order = await recoverOrderByClientId(id);
    if (!order?.id) throw new Error("Close order outcome is uncertain; reconcile the exchange position before retrying");
    await logTrade({ clientOrderId: id, exchangeOrderId: String(order.id), side: local.side, action: "CLOSE", size: Math.abs(Number(live.size)), price, reason, status: order.state || "ACCEPTED", details: order });
  }
  const flat = await waitUntilFlat(15000);
  if (!flat) throw new Error("Position remains open after reduce-only close attempt; worker halted and owner must reconcile");
  await saveState({ active_position: null, blocked_lock_key: blockLock ? local.lockKey : state.blocked_lock_key });
}
async function processManualRequest(request) {
  const requestId = request.request_id;
  if (DRY_RUN) throw new Error("EXCHANGE_TRADING_DISARMED: manual orders require the separate server-side exchange trading safety approval. Auto OFF does not disable manual controls, but this deployment is not armed.");
  if (!delta.hasCredentials) throw new Error("Delta credentials are unavailable on the execution worker");
  if (request.action === "OPEN") {
    const existing = await getPosition();
    if (existing) throw new Error("Manual entry refused: an exchange position already exists. Use Manual Close or reconcile it first.");
    const product = await delta.product(SYMBOL);
    if (!product || Number(product.id) !== PRODUCT_ID || String(product.symbol || "").toUpperCase() !== SYMBOL) throw new Error("Delta product identity mismatch");
    if (product.state && !["live","trading"].includes(String(product.state).toLowerCase())) throw new Error("Delta product is not tradable");
    const size = Number(request.size);
    if (!Number.isSafeInteger(size) || size < 1) throw new Error("Manual contract size is invalid");
    const side = request.side;
    const config = await getConfig();
    await delta.setLeverage(PRODUCT_ID, Number(config.leverage) || 1);
    const clientOrderId = "imr-mn-" + crypto.randomUUID().replaceAll("-","").slice(0,24);
    let order;
    try { order = await delta.placeOrder({ product_id: PRODUCT_ID, size, side: side === "LONG" ? "buy" : "sell", order_type: "market_order", reduce_only: false, client_order_id: clientOrderId }); }
    catch { order = await recoverOrderByClientId(clientOrderId); }
    if (!order?.id) order = await recoverOrderByClientId(clientOrderId);
    if (!order?.id) throw new Error("Manual entry outcome is uncertain; do not retry");
    if (Number(order.unfilled_size) > 0 || ["open","pending"].includes(String(order.state || "").toLowerCase())) {
      await delta.cancelOrder(order.id);
      order = await recoverOrderByClientId(clientOrderId);
      if (["open","pending"].includes(String(order?.state || "").toLowerCase()) && Number(order?.unfilled_size) > 0) {
        await emergencyCloseAndVerify("Manual entry remainder could not be cancelled", side);
        throw new Error("Manual entry remainder remains active; emergency close attempted");
      }
    }
    const live = await waitForPosition({ expectedSide: side, timeoutMs: 15000 });
    if (!live || !Number(live.size)) throw new Error("Manual entry position not confirmed; reconcile Delta before retry");
    const entry = Number(live.entry_price), actualSize = Math.abs(Number(live.size));
    const stopLossPoints = Number(request.stop_loss_points);
    const stopPrice = side === "LONG" ? entry - stopLossPoints : entry + stopLossPoints;
    if (!(entry > 0 && actualSize > 0 && stopPrice > 0 && stopLossPoints > 0)) {
      await emergencyCloseAndVerify("Invalid manual entry or stop data", side);
      throw new Error("Manual entry data invalid; emergency close attempted");
    }
    const stopClientId = "imr-ms-" + crypto.randomUUID().replaceAll("-","").slice(0,22);
    let stop;
    try { stop = await delta.placeOrder({ product_id: PRODUCT_ID, size: actualSize, side: side === "LONG" ? "sell" : "buy", order_type: "market_order", stop_order_type: "stop_loss_order", stop_price: String(stopPrice), stop_trigger_method: "last_traded_price", reduce_only: true, client_order_id: stopClientId }); }
    catch { stop = await recoverOrderByClientId(stopClientId); }
    if (!stop?.id) { await emergencyCloseAndVerify("Manual protective stop not confirmed", side); throw new Error("Manual protective stop failed; emergency close attempted"); }
    const activeOrders = await delta.openOrders(PRODUCT_ID);
    const orders = Array.isArray(activeOrders) ? activeOrders : (activeOrders?.result || []);
    if (!orders.some(item => String(item.id) === String(stop.id) && item.reduce_only === true)) {
      await emergencyCloseAndVerify("Manual protective stop not visible", side);
      throw new Error("Manual protective stop visibility failed; emergency close attempted");
    }
    await logTrade({ clientOrderId, exchangeOrderId: String(order.id), side, action: "MANUAL_OPEN", size: actualSize, price: entry, reason: "OWNER_MANUAL", status: order.state || "ACCEPTED", details: { order, stopOrderId: String(stop.id), stopPrice } });
    await saveState({ active_position: { origin: "MANUAL", side, entryPrice: entry, size: actualSize, stopLossPoints, stopPrice, stopOrderId: String(stop.id), stopClientOrderId: stopClientId, entryClientOrderId: clientOrderId, exchangeOrderId: String(order.id), openedAt: new Date().toISOString(), protected: true }, last_error: null });
    return { action: "MANUAL_OPEN", side, size: actualSize, entryPrice: entry, stopPrice };
  }
  if (request.action === "CLOSE") {
    const live = await getPosition();
    if (!live || !Number(live.size)) {
      await saveState({ active_position: null });
      return { action: "ALREADY_FLAT" };
    }
    const state = await dbState();
    if (state.active_position?.stopOrderId) {
      try { await delta.cancelOrder(state.active_position.stopOrderId); } catch (e) { throw new Error("Could not confirm protective stop cancellation before manual close: " + e.message); }
    }
    const closeId = "imr-mc-" + crypto.randomUUID().replaceAll("-","").slice(0,22);
    const side = Number(live.size) > 0 ? "sell" : "buy";
    let order;
    try { order = await delta.placeOrder({ product_id: PRODUCT_ID, size: Math.abs(Number(live.size)), side, order_type: "market_order", reduce_only: true, client_order_id: closeId }); }
    catch { order = await recoverOrderByClientId(closeId); }
    if (!order?.id) throw new Error("Manual close outcome uncertain; inspect Delta before retry");
    if (!await waitUntilFlat(20000)) throw new Error("Manual close submitted but exchange has not confirmed flat; worker halted for reconciliation");
    await logTrade({ clientOrderId: closeId, exchangeOrderId: String(order.id), side: directionOf(live), action: "MANUAL_CLOSE", size: Math.abs(Number(live.size)), reason: "OWNER_MANUAL_CLOSE", status: order.state || "ACCEPTED", details: order });
    await saveState({ active_position: null, blocked_lock_key: state.active_position?.lockKey || state.blocked_lock_key, last_error: null });
    return { action: "MANUAL_CLOSE", flat: true };
  }
  throw new Error("Unknown manual request action");
}

async function processManualQueue(client) {
  const q = await client.query("SELECT * FROM imr_at_manual_requests WHERE status='QUEUED' ORDER BY id ASC LIMIT 1 FOR UPDATE SKIP LOCKED");
  if (!q.rowCount) return false;
  const request = q.rows[0];
  await client.query("UPDATE imr_at_manual_requests SET status='PROCESSING',updated_at=NOW() WHERE id=$1", [request.id]);
  try {
    const result = await processManualRequest(request);
    await client.query("UPDATE imr_at_manual_requests SET status='COMPLETED',result=$2::jsonb,updated_at=NOW() WHERE id=$1", [request.id, JSON.stringify(result)]);
  } catch (error) {
    await client.query("UPDATE imr_at_manual_requests SET status='FAILED',result=$2::jsonb,updated_at=NOW() WHERE id=$1", [request.id, JSON.stringify({ error: error.message })]);
    await saveState({ last_error: error.message, halted: true });
  }
  return true;
}

async function processSignal(signal) {
  const config = await getConfig();
  const state = await dbState();
  const deltaPrice = await getPrice();
  const guard = validateCompassExecutionSignal({
    signal,
    deltaPrice,
    maxAgeMs: Number(process.env.MAX_COMPASS_SIGNAL_AGE_MS || 30000),
    maxDriftPoints: Number(process.env.MAX_SIGNAL_PRICE_DRIFT_POINTS || 100)
  });
  if (!guard.ok) {
    await saveState({ last_signal: { side: signal.compass_side, compassPrice: Number(signal.current_price), deltaPrice, receivedAt: signal.received_at, rejected: guard.reason }, last_error: "Compass signal rejected: " + guard.reason });
    return { action: "SIGNAL_REJECTED", reason: guard.reason, deltaPrice };
  }
  if (config.marketType === "OPTIONS") {
    await saveState({ last_signal: { side: signal.compass_side, price: Number(signal.current_price), receivedAt: signal.received_at }, last_error: "Options mode selected. No order sent: option contract discovery, exact product ID, premium-based sizing and option-specific risk/exit checks are not yet implemented." });
    return { action: "OPTIONS_MODE_LOCKED_NO_ORDER", reason: "Options execution requires dedicated contract and risk validation." };
  }
  // Direction is determined by the original Compass vote set, but all entry,
  // exit and stop calculations use the execution venue's current BTCUSD price.
  const price = guard.executionPrice;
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
  await saveState({ last_signal: { side, price, compassPrice: Number(signal.current_price), priceSource: "DELTA_INDIA_BTCUSD", anchorPrice: signal.anchor_price, upVotes: signal.up_votes, downVotes: signal.down_votes, directionScore: Number(signal.direction_score), priceDriftPoints: guard.driftPoints, receivedAt: signal.received_at }, last_error: null });

  if (decision.action === "STOP_LOSS_CLOSE") {
    await closePosition("REVERSE_200_POINT_STOP", price, true);
    return { action: decision.action, price };
  }
  if (decision.action === "DIRECTION_FLIP_CLOSE") {
    await closePosition("DIRECTION_FLIP", price, false);
    if (state.halted || !config.enabled || !config.allowReverseEntry || !decision.reverseSide) return { action: "CLOSED_ON_FLIP" };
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
  if (!delta.hasCredentials) {
    const stateWithoutCredentials = await dbState();
    if (stateWithoutCredentials.active_position && !stateWithoutCredentials.active_position.simulated) {
      await saveState({ halted: true, last_error: "A real local position exists but Delta API credentials are unavailable. Exchange reconciliation is impossible; owner must inspect Delta manually." });
    }
    return;
  }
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
      return;
    }
    const activeOrders = await delta.openOrders(PRODUCT_ID);
    const orders = Array.isArray(activeOrders) ? activeOrders : (activeOrders?.result || []);
    const protectedStop = orders.some(order =>
      String(order.id) === String(state.active_position.stopOrderId) &&
      order.reduce_only === true &&
      order.stop_order_type === "stop_loss_order" &&
      ["open", "pending"].includes(String(order.state).toLowerCase())
    );
    if (!protectedStop) {
      await saveState({ halted: true, last_error: "Active exchange position has no verified protective stop order. New entries halted; owner must inspect Delta immediately." });
      return;
    }
  }
}

async function run() {
  console.log(`IMR worker starting | mode=${process.env.DELTA_ENV || "TESTNET"} | execution=${DRY_RUN ? "PAPER/DISARMED" : "EXCHANGE-ARMED"}`);
  await pool.query("SELECT 1");
  await reconcileStartup();
  while (true) {
    try {
      // Independent heartbeat lets the API report whether this worker is alive.
      await pool.query("UPDATE imr_at_state SET worker_heartbeat_at=NOW(), updated_at=NOW() WHERE id=1");
      // Acquire and release the advisory lock on the SAME checked-out DB
      // connection. Pool.query() may use different sessions and is unsafe here.
      const client = await pool.connect();
      let locked = false;
      try {
        const lock = await client.query("SELECT pg_try_advisory_lock(591986) AS locked");
        locked = Boolean(lock.rows[0]?.locked);
        if (locked) {
          const manualHandled = await processManualQueue(client);
          if (!manualHandled) {
          const q = await client.query("SELECT * FROM imr_at_signals WHERE processed_at IS NULL ORDER BY id DESC LIMIT 1");
          if (q.rowCount) {
            const signal = q.rows[0];
            await client.query("UPDATE imr_at_signals SET processed_at=NOW(), result=$1::jsonb WHERE processed_at IS NULL AND id < $2", [JSON.stringify({ superseded: true }), signal.id]);
            try {
              const result = await processSignal(signal);
              await client.query("UPDATE imr_at_signals SET processed_at=NOW(), result=$2::jsonb WHERE id=$1", [signal.id, JSON.stringify(result)]);
            } catch (e) {
              console.error("Signal processing failed:", e.message);
              await saveState({ last_error: e.message, halted: true });
              await client.query("UPDATE imr_at_signals SET processed_at=NOW(), result=$2::jsonb WHERE id=$1", [signal.id, JSON.stringify({ error: e.message, halted: true })]);
            }
          }
          }
          const config = await getConfig();
          const state = await dbState();
          if (state.active_position && !state.active_position.simulated && delta.hasCredentials) {
            const price = await getPrice();
            const p = state.active_position;
            const adverse = p.side === "LONG" ? Number(p.entryPrice) - price : price - Number(p.entryPrice);
            const stopDistance = Number(p.stopLossPoints ?? config.stopLossPoints ?? 200);
            if (!Number.isFinite(stopDistance) || stopDistance <= 0) throw new Error("Invalid active stop-loss distance; worker halted for safety");
            if (adverse >= stopDistance) await closePosition(`REVERSE_${stopDistance}_POINT_STOP`, price, true);
          }
        }
      } finally {
        if (locked) {
          try { await client.query("SELECT pg_advisory_unlock(591986)"); }
          catch (unlockError) { console.error("Advisory unlock failed:", unlockError.message); }
        }
        client.release();
      }
    } catch (e) {
      console.error("Worker loop error:", e.message);
      try { await saveState({ last_error: e.message, halted: true }); } catch {}
    }
    await sleep(1500);
  }
}
run().catch(error => { console.error(error); process.exit(1); });
