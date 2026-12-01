import crypto from "node:crypto";

export function availableBalanceForAsset(balances, assetSymbol) {
  const wanted = String(assetSymbol || "").trim().toUpperCase();
  if (!wanted || !Array.isArray(balances)) throw new Error("Wallet balance response or settlement asset is invalid");
  const matches = balances.filter(row => String(row?.asset_symbol || "").trim().toUpperCase() === wanted);
  if (matches.length !== 1) throw new Error(`Expected exactly one ${wanted} wallet balance row; found ${matches.length}`);
  const available = Number(matches[0].available_balance);
  if (!Number.isFinite(available) || available < 0) throw new Error(`Delta returned an invalid available ${wanted} balance`);
  return available;
}

const BASES = {
  TESTNET: "https://cdn-ind.testnet.deltaex.org",
  LIVE: "https://api.india.delta.exchange"
};

export class DeltaClient {
  constructor() {
    this.mode = process.env.DELTA_ENV || "TESTNET";
    if (!["TESTNET", "LIVE"].includes(this.mode)) throw new Error("DELTA_ENV must be TESTNET or LIVE");
    this.base = BASES[this.mode];
    this.key = process.env.DELTA_API_KEY || "";
    this.secret = process.env.DELTA_API_SECRET || "";
    this.tradingAllowed = process.env.TRADING_ARMED === "true" && (this.mode !== "LIVE" || process.env.LIVE_TRADING_UNLOCKED === "true");
  }

  get hasCredentials() { return Boolean(this.key && this.secret); }

  async request(method, path, { query = "", body = null, auth = true, trade = false } = {}) {
    const payload = body === null ? "" : JSON.stringify(body);
    const queryString = query ? (query.startsWith("?") ? query : `?${query}`) : "";
    const url = this.base + path + queryString;
    const headers = { "Accept": "application/json", "User-Agent": "imr-auto-trading/1.0", "Content-Type": "application/json" };
    if (auth) {
      if (!this.hasCredentials) throw new Error("Delta API credentials are not configured");
      if (trade && !this.tradingAllowed) throw new Error("Exchange trading is disarmed by server safety settings");
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const prehash = method.toUpperCase() + timestamp + path + queryString + payload;
      const signature = crypto.createHmac("sha256", this.secret).update(prehash).digest("hex");
      headers["api-key"] = this.key;
      headers.timestamp = timestamp;
      headers.signature = signature;
    }
    const response = await fetch(url, { method, headers, body: payload || undefined, signal: AbortSignal.timeout(10000) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.success === false) {
      const message = data?.error?.message || data?.error?.code || data?.message || `Delta HTTP ${response.status}`;
      throw new Error(message);
    }
    return data.result;
  }

  product(symbol = "BTCUSD") { return this.request("GET", `/v2/products/${encodeURIComponent(symbol)}`, { auth: false }); }
  ticker(symbol = "BTCUSD") { return this.request("GET", `/v2/tickers/${encodeURIComponent(symbol)}`, { auth: false }); }
  walletBalances() { return this.request("GET", "/v2/wallet/balances"); }
  position(productId) { return this.request("GET", "/v2/positions", { query: `product_id=${encodeURIComponent(productId)}` }); }
  async setLeverage(productId, leverage) { return this.request("POST", `/v2/products/${productId}/orders/leverage`, { body: { leverage }, trade: true }); }
  async placeOrder(order) { return this.request("POST", "/v2/orders", { body: order, trade: true }); }
  async cancelOrder(id) { return this.request("DELETE", `/v2/orders/${encodeURIComponent(id)}`, { trade: true }); }
  async openOrders(productId) { return this.request("GET", "/v2/orders", { query: `product_id=${encodeURIComponent(productId)}&state=open` }); }
  async orderByClientOrderId(clientOrderId) {
    return this.request("GET", `/v2/orders/client_order_id/${encodeURIComponent(clientOrderId)}`);
  }
  async orders(productId, state = "open") {
    return this.request("GET", "/v2/orders", { query: `product_id=${encodeURIComponent(productId)}&state=${encodeURIComponent(state)}` });
  }
}
