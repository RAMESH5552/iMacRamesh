import http from "node:http";
import crypto from "node:crypto";
import pg from "pg";

const { Pool } = pg;
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_URL?.includes("localhost") ? false : { rejectUnauthorized: false }, max: 5 });
const PORT = Number(process.env.PORT || 10000);
const OWNER_TOKEN = process.env.OWNER_ACCESS_TOKEN || "";
const ALLOWED_ORIGIN = process.env.DASHBOARD_ORIGIN || "";

function json(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(data));
}
function authorized(req) {
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  return OWNER_TOKEN.length >= 32 && token.length === OWNER_TOKEN.length &&
    crypto.timingSafeEqual(Buffer.from(token), Buffer.from(OWNER_TOKEN));
}
async function body(req) {
  let raw = "";
  for await (const chunk of req) { raw += chunk; if (raw.length > 20000) throw new Error("Request too large"); }
  return raw ? JSON.parse(raw) : {};
}
async function ensureSchema() {
  const fs = await import("node:fs/promises");
  await pool.query(await fs.readFile(new URL("./schema.sql", import.meta.url), "utf8"));
}
const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGIN && origin === ALLOWED_ORIGIN) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
    res.setHeader("Vary", "Origin");
  }
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (req.method === "GET" && url.pathname === "/health") return json(res, 200, { ok: true, service: "imr-auto-trading-api", time: new Date().toISOString(), mode: process.env.DELTA_ENV || "TESTNET", liveArmed: process.env.LIVE_TRADING_UNLOCKED === "true" });
    if (!authorized(req)) return json(res, 401, { ok: false, error: "Owner authorization required" });

    if (req.method === "GET" && url.pathname === "/api/config") {
      const r = await pool.query("SELECT config, updated_at FROM imr_at_config WHERE id=1");
      return json(res, 200, { ok: true, config: r.rows[0]?.config || null, updatedAt: r.rows[0]?.updated_at });
    }
    if (req.method === "PUT" && url.pathname === "/api/config") {
      const input = await body(req);
      const marketType = String(input.marketType || "FUTURES").toUpperCase();
      if (!["FUTURES", "OPTIONS"].includes(marketType)) return json(res, 400, { ok: false, error: "marketType must be FUTURES or OPTIONS" });
      const optionType = String(input.optionType || "CALL").toUpperCase();
      if (!["CALL", "PUT"].includes(optionType)) return json(res, 400, { ok: false, error: "optionType must be CALL or PUT" });
      const optionStrike = input.optionStrike == null || input.optionStrike === "" ? null : Number(input.optionStrike);
      if (optionStrike !== null && (!Number.isFinite(optionStrike) || optionStrike <= 0)) return json(res, 400, { ok: false, error: "Option strike must be a positive number" });
      const optionExpiry = String(input.optionExpiry || "");
      if (optionExpiry && !/^\d{4}-\d{2}-\d{2}$/.test(optionExpiry)) return json(res, 400, { ok: false, error: "Option expiry must use YYYY-MM-DD" });
      const currentConfig = await pool.query("SELECT config FROM imr_at_config WHERE id=1");
      const currentMode = currentConfig.rows[0]?.config?.marketType || "FUTURES";
      const currentState = await pool.query("SELECT active_position FROM imr_at_state WHERE id=1");
      if (currentMode !== marketType && currentState.rows[0]?.active_position) return json(res, 409, { ok: false, error: "Close and reconcile the current position before switching Futures/Options mode." });
      const stopLossPoints = Number(input.stopLossPoints ?? currentConfig.rows[0]?.config?.stopLossPoints ?? 200);
      if (!Number.isFinite(stopLossPoints) || stopLossPoints < 1 || stopLossPoints > 50000) return json(res, 400, { ok: false, error: "stopLossPoints must be between 1 and 50000 points" });
      const config = {
        enabled: marketType === "FUTURES" && input.enabled === true,
        marketType,
        optionType,
        optionStrike,
        optionExpiry,
        symbol: marketType === "FUTURES" ? "BTCUSD" : null,
        leverage: Math.min(20, Math.max(1, Math.round(Number(input.leverage) || 1))),
        totalCapital: Math.max(0, Number(input.totalCapital) || 0),
        capitalPct: Math.min(100, Math.max(1, Number(input.capitalPct) || 5)),
        stopLossPoints,
        minConfluence: 4,
        exitMode: "HOLD_UNTIL_FLIP",
        allowReverseEntry: true
      };
      // Enabling the strategy is allowed in paper mode. Exchange orders remain separately disarmed by TRADING_ARMED.
      if (config.enabled && process.env.DELTA_ENV === "LIVE" && process.env.LIVE_TRADING_UNLOCKED !== "true") return json(res, 409, { ok: false, error: "Live trading is locked. Use Testnet/paper mode until all validations are complete." });
      const r = await pool.query("UPDATE imr_at_config SET config=$1::jsonb, updated_at=NOW() WHERE id=1 RETURNING config, updated_at", [JSON.stringify(config)]);
      return json(res, 200, { ok: true, config: r.rows[0].config, updatedAt: r.rows[0].updated_at, notice: marketType === "OPTIONS" ? "Options preference saved. Options execution is intentionally locked pending contract discovery, exact product ID, premium sizing and option-specific exit validation." : null });
    }
    if (req.method === "POST" && url.pathname === "/api/manual/order") {
      const input = await body(req);
      const side = String(input.side || "").toUpperCase();
      const size = Number(input.size);
      const stopLossPoints = Number(input.stopLossPoints);
      if (!["LONG", "SHORT"].includes(side)) return json(res, 400, { ok: false, error: "side must be LONG or SHORT" });
      if (!Number.isSafeInteger(size) || size < 1 || size > 1000000) return json(res, 400, { ok: false, error: "size must be a positive whole number of contracts" });
      if (!Number.isFinite(stopLossPoints) || stopLossPoints < 1 || stopLossPoints > 50000) return json(res, 400, { ok: false, error: "stopLossPoints must be between 1 and 50000" });
      const state = await pool.query("SELECT active_position, halted FROM imr_at_state WHERE id=1");
      if (state.rows[0]?.halted) return json(res, 409, { ok: false, error: "Worker is halted. Reconcile account state before manual execution." });
      const pending = await pool.query("SELECT 1 FROM imr_at_manual_requests WHERE status IN ('QUEUED','PROCESSING') LIMIT 1");
      if (pending.rowCount) return json(res, 409, { ok: false, error: "Another manual request is already pending." });
      const requestId = "imr-manual-" + crypto.randomUUID();
      await pool.query("INSERT INTO imr_at_manual_requests(request_id,action,side,size,stop_loss_points) VALUES($1,'OPEN',$2,$3,$4)", [requestId, side, size, stopLossPoints]);
      return json(res, 202, { ok: true, requestId, status: "QUEUED", note: "Manual order queued for the single account execution worker. Check status before retrying." });
    }
    if (req.method === "POST" && url.pathname === "/api/manual/close") {
      const pending = await pool.query("SELECT 1 FROM imr_at_manual_requests WHERE status IN ('QUEUED','PROCESSING') LIMIT 1");
      if (pending.rowCount) return json(res, 409, { ok: false, error: "Another manual request is already pending." });
      const requestId = "imr-manual-close-" + crypto.randomUUID();
      await pool.query("INSERT INTO imr_at_manual_requests(request_id,action) VALUES($1,'CLOSE')", [requestId]);
      return json(res, 202, { ok: true, requestId, status: "QUEUED", note: "Manual close queued. Verify exchange flat status before any retry." });
    }
    if (req.method === "GET" && url.pathname === "/api/manual/requests") {
      const r = await pool.query("SELECT request_id,action,side,size,status,result,created_at,updated_at FROM imr_at_manual_requests ORDER BY id DESC LIMIT 20");
      return json(res, 200, { ok: true, requests: r.rows });
    }
    if (req.method === "POST" && url.pathname === "/api/signals") {
      const input = await body(req);
      const side = String(input.compassSide || "").toUpperCase();
      const price = Number(input.currentPrice);
      const up = Number(input.upVotes) || 0;
      const down = Number(input.downVotes) || 0;
      const confluence = Math.max(up, down);
      const directionScore = Number(input.directionScore);
      const anchorPrice = Number(input.anchorPrice);
      if (!["UP", "DOWN"].includes(side) || !Number.isFinite(price) || price <= 0 || !Number.isFinite(anchorPrice) || anchorPrice <= 0) return json(res, 400, { ok: false, error: "Invalid Compass direction, price or anchor" });
      if ((side === "UP" && (up < 4 || up <= down || !Number.isFinite(directionScore) || directionScore < 57)) ||
          (side === "DOWN" && (down < 4 || down <= up || !Number.isFinite(directionScore) || directionScore < 57))) {
        return json(res, 422, { ok: false, error: "Direction lock must meet the Compass 4/6 and 57% directional-score rules" });
      }
      const signalId = String(input.signalId || crypto.randomUUID()).slice(0, 100);
      const r = await pool.query(
        "INSERT INTO imr_at_signals(signal_id, compass_side, anchor_price, current_price, up_votes, down_votes, confluence, direction_score) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(signal_id) DO NOTHING RETURNING id",
        [signalId, side, anchorPrice, price, up, down, confluence, directionScore]
      );
      return json(res, 202, { ok: true, accepted: r.rowCount === 1, signalId });
    }
    if (req.method === "GET" && url.pathname === "/api/status") {
      const [state, trades, pending] = await Promise.all([
        pool.query("SELECT active_position, blocked_lock_key, last_signal, last_error, halted, worker_heartbeat_at, (worker_heartbeat_at > NOW() - INTERVAL '15 seconds') AS worker_healthy, updated_at FROM imr_at_state WHERE id=1"),
        pool.query("SELECT id, symbol, side, action, size, price, reason, status, created_at FROM imr_at_trades ORDER BY id DESC LIMIT 25"),
        pool.query("SELECT count(*)::int AS count FROM imr_at_signals WHERE processed_at IS NULL")
      ]);
      return json(res, 200, { ok: true, state: state.rows[0], trades: trades.rows, pendingSignals: pending.rows[0].count, executionMode: process.env.DELTA_ENV || "TESTNET", tradingArmed: process.env.TRADING_ARMED === "true" });
    }
    if (req.method === "POST" && url.pathname === "/api/reset-halt") {
      const r = await pool.query("SELECT active_position FROM imr_at_state WHERE id=1");
      if (r.rows[0]?.active_position) return json(res, 409, { ok: false, error: "Cannot reset while a bot-tracked position is recorded. Reconcile the exchange position first." });
      await pool.query("UPDATE imr_at_state SET halted=false, last_error=NULL, updated_at=NOW() WHERE id=1");
      return json(res, 200, { ok: true, halted: false });
    }
    if (req.method === "POST" && url.pathname === "/api/emergency-stop") {
      await pool.query("UPDATE imr_at_config SET config=jsonb_set(config,'{enabled}','false'::jsonb), updated_at=NOW() WHERE id=1");
      await pool.query("UPDATE imr_at_state SET halted=true, updated_at=NOW() WHERE id=1");
      return json(res, 200, { ok: true, halted: true, note: "New entries stopped. Existing exchange position must be closed/verified separately." });
    }
    return json(res, 404, { ok: false, error: "Not found" });
  } catch (error) {
    console.error("API error:", error.message);
    return json(res, 500, { ok: false, error: error.message });
  }
});
ensureSchema().then(() => server.listen(PORT, "0.0.0.0", () => console.log(`IMR Auto Trading API listening on ${PORT}`))).catch(error => { console.error("Database/schema startup failed:", error); process.exit(1); });
