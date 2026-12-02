import test from "node:test";
import assert from "node:assert/strict";
import { validateCompassExecutionSignal } from "./signal-guard.js";
const now = Date.parse("2026-12-02T10:00:00.000Z");
const base = { compass_side: "UP", current_price: 90000, anchor_price: 89990, up_votes: 5, down_votes: 1, direction_score: 62, received_at: new Date(now - 1000).toISOString() };
test("accepts fresh confirmed Compass lock when Delta price basis is aligned", () => {
  assert.deepEqual(validateCompassExecutionSignal({ signal: base, deltaPrice: 90002, nowMs: now }), { ok: true, executionPrice: 90002, compassPrice: 90000, driftPoints: 2, ageMs: 1000 });
});
test("rejects stale Compass signal", () => {
  assert.match(validateCompassExecutionSignal({ signal: { ...base, received_at: new Date(now - 31000).toISOString() }, deltaPrice: 90000, nowMs: now }).reason, /stale/);
});
test("rejects price basis divergence", () => {
  assert.match(validateCompassExecutionSignal({ signal: base, deltaPrice: 90150, nowMs: now }).reason, /differ/);
});
test("rejects less than 4 aligned votes", () => {
  assert.match(validateCompassExecutionSignal({ signal: { ...base, up_votes: 3 }, deltaPrice: 90000, nowMs: now }).reason, /4\/6/);
});
test("rejects directional score below Compass threshold", () => {
  assert.match(validateCompassExecutionSignal({ signal: { ...base, direction_score: 56 }, deltaPrice: 90000, nowMs: now }).reason, /57%/);
});
test("rejects invalid anchor", () => {
  assert.match(validateCompassExecutionSignal({ signal: { ...base, anchor_price: 0 }, deltaPrice: 90000, nowMs: now }).reason, /invalid/);
});
