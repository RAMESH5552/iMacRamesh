import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { DeltaClient } from "./delta-client.js";

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };

function restore() {
  globalThis.fetch = originalFetch;
  for (const key of ["DELTA_ENV", "DELTA_API_KEY", "DELTA_API_SECRET", "TRADING_ARMED", "LIVE_TRADING_UNLOCKED"]) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
}

test("signed GET uses Delta HMAC-SHA256 prehash and India production host", async () => {
  try {
    process.env.DELTA_ENV = "LIVE";
    process.env.DELTA_API_KEY = "unit-test-key";
    process.env.DELTA_API_SECRET = "unit-test-secret";
    process.env.TRADING_ARMED = "false";
    process.env.LIVE_TRADING_UNLOCKED = "false";
    let captured;
    globalThis.fetch = async (url, options) => {
      captured = { url: String(url), options };
      return { ok: true, status: 200, json: async () => ({ success: true, result: [{ size: 0 }] }) };
    };
    const client = new DeltaClient();
    const result = await client.position(27);
    assert.deepEqual(result, [{ size: 0 }]);
    assert.match(captured.url, /^https:\/\/api\.india\.delta\.exchange\/v2\/positions\?product_id=27$/);
    const timestamp = captured.options.headers.timestamp;
    const expected = crypto.createHmac("sha256", "unit-test-secret")
      .update("GET" + timestamp + "/v2/positions?product_id=27")
      .digest("hex");
    assert.equal(captured.options.headers.signature, expected);
    assert.equal(captured.options.headers["api-key"], "unit-test-key");
    assert.equal(captured.options.headers["User-Agent"], "imr-auto-trading/1.0");
  } finally { restore(); }
});

test("trade requests remain blocked when disarmed", async () => {
  try {
    process.env.DELTA_ENV = "LIVE";
    process.env.DELTA_API_KEY = "unit-test-key";
    process.env.DELTA_API_SECRET = "unit-test-secret";
    process.env.TRADING_ARMED = "false";
    process.env.LIVE_TRADING_UNLOCKED = "false";
    let called = false;
    globalThis.fetch = async () => { called = true; throw new Error("must not call network"); };
    const client = new DeltaClient();
    await assert.rejects(() => client.placeOrder({ product_id: 27 }), /disarmed/);
    assert.equal(called, false);
  } finally { restore(); }
});

test("signed account reads are allowed while trading is disarmed", async () => {
  try {
    process.env.DELTA_ENV = "LIVE";
    process.env.DELTA_API_KEY = "unit-test-key";
    process.env.DELTA_API_SECRET = "unit-test-secret";
    process.env.TRADING_ARMED = "false";
    process.env.LIVE_TRADING_UNLOCKED = "false";
    let called = false;
    globalThis.fetch = async () => {
      called = true;
      return { ok: true, status: 200, json: async () => ({ success: true, result: [] }) };
    };
    const client = new DeltaClient();
    await client.openOrders(27);
    assert.equal(called, true);
  } finally { restore(); }
});

test("wallet balance read is signed against the India endpoint and allowed while disarmed", async () => {
  try {
    process.env.DELTA_ENV = "LIVE";
    process.env.DELTA_API_KEY = "unit-test-key";
    process.env.DELTA_API_SECRET = "unit-test-secret";
    process.env.TRADING_ARMED = "false";
    process.env.LIVE_TRADING_UNLOCKED = "false";
    let captured;
    globalThis.fetch = async (url, options) => {
      captured = { url: String(url), options };
      return { ok: true, status: 200, json: async () => ({ success: true, result: [{ asset_symbol: "INR", available_balance: "10000" }] }) };
    };
    const client = new DeltaClient();
    const result = await client.walletBalances();
    assert.deepEqual(result, [{ asset_symbol: "INR", available_balance: "10000" }]);
    assert.equal(captured.url, "https://api.india.delta.exchange/v2/wallet/balances");
    const timestamp = captured.options.headers.timestamp;
    const expected = crypto.createHmac("sha256", "unit-test-secret")
      .update("GET" + timestamp + "/v2/wallet/balances")
      .digest("hex");
    assert.equal(captured.options.headers.signature, expected);
    assert.equal(captured.options.headers["api-key"], "unit-test-key");
    assert.equal(captured.options.body, undefined);
  } finally { restore(); }
});

test("wallet balance read fails clearly when API credentials are absent", async () => {
  try {
    process.env.DELTA_ENV = "LIVE";
    delete process.env.DELTA_API_KEY;
    delete process.env.DELTA_API_SECRET;
    let called = false;
    globalThis.fetch = async () => { called = true; throw new Error("must not call network"); };
    const client = new DeltaClient();
    await assert.rejects(() => client.walletBalances(), /credentials are not configured/);
    assert.equal(called, false);
  } finally { restore(); }
});

import { availableBalanceForAsset } from "./delta-client.js";

test("available collateral is selected by the product settlement asset", () => {
  const balances = [
    { asset_symbol: "BTC", available_balance: "0.02" },
    { asset_symbol: "INR", available_balance: "1250.50" }
  ];
  assert.equal(availableBalanceForAsset(balances, "inr"), 1250.5);
});

test("wallet sizing rejects missing, duplicate, negative and malformed balances", () => {
  assert.throws(() => availableBalanceForAsset([], "INR"), /found 0/);
  assert.throws(() => availableBalanceForAsset([
    { asset_symbol: "INR", available_balance: "1" },
    { asset_symbol: "INR", available_balance: "2" }
  ], "INR"), /found 2/);
  assert.throws(() => availableBalanceForAsset([{ asset_symbol: "INR", available_balance: "-1" }], "INR"), /invalid available/);
  assert.throws(() => availableBalanceForAsset([{ asset_symbol: "INR", available_balance: "NaN" }], "INR"), /invalid available/);
});
