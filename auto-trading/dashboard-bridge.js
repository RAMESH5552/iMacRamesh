/* iMR Auto Trading dashboard bridge.
 * Sends only confirmed Compass signals to the private backend.
 * Exchange credentials must exist only in Render environment variables.
 */
(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const apiUrl = () => String($("at-api-key")?.value || "").trim().replace(/\/$/, "");
  const ownerToken = () => String($("at-api-secret")?.value || "").trim();
  let lastSubmittedLock = "";
  let pendingLock = "";
  let lastStatusAt = 0;
  const stateKey = "imr_delta_autotrade_state_v1";

  async function api(path, options = {}) {
    const base = apiUrl();
    const token = ownerToken();
    if (!base || !/^https:\/\//i.test(base)) throw new Error("Render Backend HTTPS URL-ஐ உள்ளிடவும்");
    if (!token || token.length < 32) throw new Error("Owner Access Token (32+ characters) உள்ளிடவும்");
    const response = await fetch(base + path, {
      ...options,
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token, ...(options.headers || {}) },
      cache: "no-store"
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw new Error(data.error || ("Backend HTTP " + response.status));
    return data;
  }

  function cleanLocalState() {
    try {
      const saved = JSON.parse(localStorage.getItem(stateKey) || "{}");
      saved.apiKey = "";
      saved.apiSecret = "";
      saved.webhookUrl = "";
      saved.enabled = false;
      localStorage.setItem(stateKey, JSON.stringify(saved));
    } catch {}
    const key = $("at-api-key");
    const secret = $("at-api-secret");
    if (key) key.value = "";
    if (secret) secret.value = "";
  }

  window.saveDeltaAutoTradeConfig = function () {
    const env = $("at-env-mode");
    const capital = $("at-total-capital");
    const leverage = $("at-leverage-input");
    const pct = $("at-cap-pct-input");
    const stopLoss = $("at-rev-pts-input") || $("at-rev-pts-slider");
    const marketType = $("at-market-type");
    const optionType = $("at-option-type");
    const optionStrike = $("at-option-strike");
    const optionExpiry = $("at-option-expiry");
    const optionFields = $("at-options-contract-fields");
    if (optionFields) optionFields.classList.toggle("hidden", (marketType?.value || "FUTURES") !== "OPTIONS");
    if (deltaAutoTradeState) {
      deltaAutoTradeState.envMode = "TESTNET";
      deltaAutoTradeState.apiKey = "";
      deltaAutoTradeState.apiSecret = "";
      deltaAutoTradeState.webhookUrl = "";
      if (capital) deltaAutoTradeState.totalCapital = Math.max(0, Number(capital.value) || 0);
      if (leverage) deltaAutoTradeState.leverage = Math.min(20, Math.max(1, Number(leverage.value) || 1));
      if (pct) deltaAutoTradeState.capitalPct = Math.min(100, Math.max(1, Number(pct.value) || 5));
      deltaAutoTradeState.marketType = marketType?.value === "OPTIONS" ? "OPTIONS" : "FUTURES";
      deltaAutoTradeState.optionType = optionType?.value === "PUT" ? "PUT" : "CALL";
      deltaAutoTradeState.optionStrike = Number(optionStrike?.value) || null;
      deltaAutoTradeState.optionExpiry = optionExpiry?.value || "";
      try {
        const safe = { ...deltaAutoTradeState, apiKey: "", apiSecret: "", webhookUrl: "", enabled: false };
        localStorage.setItem(stateKey, JSON.stringify(safe));
      } catch {}
    }
    if (env) env.value = "TESTNET";
    // Preserve the owner's selected market mode in the UI. Options remain
    // execution-locked by the API, but must not silently switch back to Futures.
    if (optionFields) optionFields.classList.toggle("hidden", (marketType?.value || "FUTURES") !== "OPTIONS");
  };

  window.toggleDeltaAutoTradePermission = async function () {
    try {
      window.saveDeltaAutoTradeConfig();
      const nextEnabled = !(deltaAutoTradeState?.enabled);
      const data = await api("/api/config", {
        method: "PUT",
        body: JSON.stringify({
          enabled: nextEnabled,
          leverage: Number($("at-leverage-input")?.value || 1),
          totalCapital: Number($("at-total-capital")?.value || 0),
          capitalPct: Number($("at-cap-pct-input")?.value || 5),
          stopLossPoints: Number(($("at-rev-pts-input") || $("at-rev-pts-slider"))?.value || 200),
          marketType: $("at-market-type")?.value || "FUTURES",
          optionType: $("at-option-type")?.value || "CALL",
          optionStrike: Number($("at-option-strike")?.value) || null,
          optionExpiry: $("at-option-expiry")?.value || ""
        })
      });
      deltaAutoTradeState.enabled = Boolean(data.config.enabled);
      const pill = $("at-master-status-pill");
      const txt = $("at-master-toggle-txt");
      if (pill) pill.textContent = data.config.enabled ? "🟢 AUTO-TRADE: ON (BACKEND PAPER/TESTNET)" : "⛔ AUTO-TRADE: OFF";
      if (txt) txt.textContent = data.config.enabled ? "Disable Auto-Trade" : "Enable Auto-Trade";
      const status = $("at-conn-status-txt");
      if (status) status.textContent = data.config.marketType === "OPTIONS" ? "Options selected. Contract discovery, product ID and premium-risk validation are required; exchange execution remains locked." : "Futures selected. Execution remains server-disarmed until Testnet validation.";
    } catch (error) {
      const status = $("at-conn-status-txt");
      if (status) status.textContent = "Backend error: " + error.message;
      console.error("IMR backend config:", error);
    }
  };

  window.testDeltaExchangeConnection = async function () {
    const status = $("at-conn-status-txt");
    try {
      const base = apiUrl();
      if (!base) throw new Error("Render Backend URL உள்ளிடவும்");
      const health = await fetch(base + "/health", { cache: "no-store" }).then(r => r.json());
      if (!health.ok) throw new Error("Backend health check failed");
      const [stateData, configData] = await Promise.all([api("/api/status"), api("/api/config")]);
      deltaAutoTradeState.enabled = Boolean(configData.config?.enabled);
      if ($("at-market-type")) $("at-market-type").value = configData.config?.marketType || "FUTURES";
      const savedStop = Number(configData.config?.stopLossPoints) || 200;
      if ($("at-rev-pts-input")) $("at-rev-pts-input").value = String(savedStop);
      if ($("at-rev-pts-slider")) $("at-rev-pts-slider").value = String(savedStop);
      if ($("at-option-type")) $("at-option-type").value = configData.config?.optionType || "CALL";
      if ($("at-option-strike")) $("at-option-strike").value = configData.config?.optionStrike || "";
      if ($("at-option-expiry")) $("at-option-expiry").value = configData.config?.optionExpiry || "";
      if ($("at-options-contract-fields")) $("at-options-contract-fields").classList.toggle("hidden", (configData.config?.marketType || "FUTURES") !== "OPTIONS");
      const pill = $("at-master-status-pill");
      const txt = $("at-master-toggle-txt");
      if (pill) pill.textContent = deltaAutoTradeState.enabled ? "🟢 AUTO-TRADE: ON (BACKEND)" : "⛔ AUTO-TRADE: OFF";
      if (txt) txt.textContent = deltaAutoTradeState.enabled ? "Disable Auto-Trade" : "Enable Auto-Trade";
      if (status) status.textContent = "✅ Backend connected • " + health.mode + " • worker " + (stateData.state?.worker_healthy ? "ONLINE" : "OFFLINE / STALE HEARTBEAT") + (stateData.state?.halted ? " • HALTED" : " • READY") + " • exchange orders disarmed";
    } catch (error) {
      if (status) status.textContent = "Backend connection: " + error.message;
    }
  };

  window.evaluateDeltaAutoTradeExecution = async function (currentPrice, compassSide, anchorPrice, upVotes, dnVotes, upPct, dnPct) {
    const side = String(compassSide || "UNKNOWN").toUpperCase();
    // A neutral Compass state releases the dedupe key so a later fresh lock
    // at the same rounded anchor can be delivered again.
    if (side !== "UP" && side !== "DOWN") {
      if (!pendingLock) lastSubmittedLock = "";
      return;
    }
    if (!deltaAutoTradeState?.enabled) return;
    const anchor = Number(anchorPrice) || 0;
    const lockKey = side + "_" + anchor;
    const votes = side === "UP" ? Number(upVotes) || 0 : Number(dnVotes) || 0;
    const score = side === "UP" ? Number(upPct) || 0 : Number(dnPct) || 0;
    if (anchor <= 0 || votes < 4 || score < 57) return;
    if (lockKey === lastSubmittedLock || lockKey === pendingLock) return;
    pendingLock = lockKey;
    try {
      await api("/api/signals", {
        method: "POST",
        body: JSON.stringify({
          signalId: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random()),
          compassSide: side,
          currentPrice: Number(currentPrice),
          anchorPrice: anchor,
          upVotes: Number(upVotes) || 0,
          downVotes: Number(dnVotes) || 0,
          directionScore: score,
          signalPriceSource: "BINANCE_FUTURES_BTCUSDT"
        })
      });
      lastSubmittedLock = lockKey;
      const status = $("at-conn-status-txt");
      if (status) status.textContent = "✅ Direction Lock sent to Cloud Backend: " + side + " • " + Math.round(Number(currentPrice));
    } catch (error) {
      const status = $("at-conn-status-txt");
      if (status) status.textContent = "Signal delivery failed: " + error.message;
      console.error("IMR signal bridge:", error);
    } finally {
      pendingLock = "";
    }
  };

  window.submitImrManualOrder = async function () {
    const status = $("at-manual-status");
    try {
      const side = $("at-manual-side")?.value || "LONG";
      const size = Number($("at-manual-size")?.value);
      const stopLossPoints = Number($("at-manual-sl")?.value);
      if (!Number.isSafeInteger(size) || size < 1) throw new Error("Contracts எண்ணிக்கை 1 அல்லது அதற்கு மேல் முழு எண்ணாக இருக்க வேண்டும்.");
      if (!Number.isFinite(stopLossPoints) || stopLossPoints < 1) throw new Error("சரியான Stop Loss Points உள்ளிடவும்.");
      if (!confirm(side + " manual market order அனுப்ப வேண்டுமா? Position ஏற்கெனவே இருந்தால் புதிய Entry மறுக்கப்படும்.")) return;
      const data = await api("/api/manual/order", { method: "POST", body: JSON.stringify({ side, size, stopLossPoints }) });
      if (status) status.textContent = "Manual request queued: " + data.requestId + " • Exchange execution இன்னும் safety gate-க்கு உட்பட்டது.";
      await refreshImrManualRequests();
    } catch (error) { if (status) status.textContent = "Manual order: " + error.message; }
  };

  window.submitImrManualClose = async function () {
    const status = $("at-manual-status");
    try {
      if (!confirm("Delta Exchange-இல் உள்ள உண்மையான BTCUSD position-ஐ reduce-only market order மூலம் முழுமையாக Close செய்ய வேண்டுமா?")) return;
      const data = await api("/api/manual/close", { method: "POST", body: JSON.stringify({}) });
      if (status) status.textContent = "Manual Close queued: " + data.requestId + " • Exchange flat confirmation வரும் வரை மீண்டும் அழுத்த வேண்டாம்.";
      await refreshImrManualRequests();
    } catch (error) { if (status) status.textContent = "Manual close: " + error.message; }
  };

  window.refreshImrManualRequests = async function () {
    const target = $("at-manual-requests");
    try {
      const data = await api("/api/manual/requests");
      if (target) target.textContent = data.requests.length
        ? data.requests.slice(0,8).map(x => x.action + " • " + x.status + " • " + x.request_id + (x.result?.error ? " • " + x.result.error : "")).join(" | ")
        : "No manual requests yet.";
    } catch (error) { if (target) target.textContent = "Request status: " + error.message; }
  };

  // Prevent the legacy browser-side Delta signing/order path from ever being used.
  window.dispatchDeltaRelayOrder = async function () {
    console.warn("Legacy browser order path blocked. Orders are server-controlled.");
  };

  window.loadDeltaAutoTradeState = function () {
    try {
      const saved = JSON.parse(localStorage.getItem(stateKey) || "{}");
      if (deltaAutoTradeState) Object.assign(deltaAutoTradeState, saved, { apiKey: "", apiSecret: "", webhookUrl: "", enabled: false });
    } catch {}
    cleanLocalState();
    const env = $("at-env-mode");
    if (env) env.value = "TESTNET";
    const rev = $("at-rev-pts-input");
    const revSlider = $("at-rev-pts-slider");
    if (rev) rev.value = "200";
    if (revSlider) revSlider.value = "200";
    const status = $("at-conn-status-txt");
    if (status) status.textContent = "Cloud Backend URL + Owner Token required. Delta credentials are stored only in Render.";
  };

  // Refresh status only when the owner opens the Auto Trade panel / tests the connection.
  window.refreshImrAutoTradeStatus = async function () {
    try {
      const data = await api("/api/status");
      const status = $("at-conn-status-txt");
      if (status) status.textContent = "Cloud worker " + (data.state?.worker_healthy ? "ONLINE" : "OFFLINE / STALE HEARTBEAT") + (data.state?.halted ? " • HALTED" : " • READY") + " • pending signals: " + data.pendingSignals;
    } catch {}
  };

  cleanLocalState();
})();
