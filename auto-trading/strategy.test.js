import test from "node:test";
import assert from "node:assert/strict";
import { evaluatePosition } from "./strategy.js";

test("UP lock opens LONG", () => {
  assert.deepEqual(evaluatePosition({ signalSide: "UP", price: 1000 }), { action: "OPEN", side: "LONG", lockKey: "UP_NO_ANCHOR" });
});
test("DOWN lock opens SHORT", () => {
  assert.equal(evaluatePosition({ signalSide: "DOWN", price: 1000 }).side, "SHORT");
});
test("LONG holds while market moves in favorable direction", () => {
  assert.equal(evaluatePosition({ activePosition: { side: "LONG", entryPrice: 1000 }, signalSide: "UP", price: 1500 }).action, "HOLD");
});
test("LONG stops at 200 adverse points", () => {
  assert.equal(evaluatePosition({ activePosition: { side: "LONG", entryPrice: 1000 }, signalSide: "UP", price: 800 }).action, "STOP_LOSS_CLOSE");
});
test("SHORT stops at 200 adverse points by default", () => {
  assert.equal(evaluatePosition({ activePosition: { side: "SHORT", entryPrice: 1000 }, signalSide: "DOWN", price: 1200 }).action, "STOP_LOSS_CLOSE");
});
test("Owner-selected 75 point stop loss is applied to LONG", () => {
  assert.equal(evaluatePosition({ activePosition: { side: "LONG", entryPrice: 1000 }, signalSide: "UP", price: 925, stopLossPoints: 75 }).action, "STOP_LOSS_CLOSE");
});
test("Owner-selected 350 point stop loss is applied to SHORT", () => {
  assert.equal(evaluatePosition({ activePosition: { side: "SHORT", entryPrice: 1000 }, signalSide: "DOWN", price: 1350, stopLossPoints: 350 }).action, "STOP_LOSS_CLOSE");
});
test("position-specific stop loss is retained after owner setting changes", () => {
  assert.equal(evaluatePosition({ activePosition: { side: "LONG", entryPrice: 1000, stopLossPoints: 100 }, signalSide: "UP", price: 899, stopLossPoints: 500 }).action, "STOP_LOSS_CLOSE");
  assert.equal(evaluatePosition({ activePosition: { side: "LONG", entryPrice: 1000, stopLossPoints: 100 }, signalSide: "UP", price: 950, stopLossPoints: 500 }).action, "HOLD");
});
test("LONG closes on DOWN direction flip", () => {
  assert.equal(evaluatePosition({ activePosition: { side: "LONG", entryPrice: 1000 }, signalSide: "DOWN", price: 990 }).action, "DIRECTION_FLIP_CLOSE");
});
test("SHORT closes on UP direction flip", () => {
  assert.equal(evaluatePosition({ activePosition: { side: "SHORT", entryPrice: 1000 }, signalSide: "UP", price: 1010 }).action, "DIRECTION_FLIP_CLOSE");
});
test("does not open when halted", () => {
  assert.equal(evaluatePosition({ signalSide: "UP", price: 1000, halted: true }).action, "NO_ENTRY");
});
test("Auto OFF ignores signals even when an Auto-created position is open", () => {
  const activePosition = { side: "LONG", entryPrice: 1000, stopLossPoints: 200 };
  assert.equal(evaluatePosition({ activePosition, signalSide: "DOWN", price: 990, configEnabled: false }).action, "AUTO_DISABLED_NO_ACTION");
  assert.equal(evaluatePosition({ activePosition, signalSide: "UP", price: 700, configEnabled: false }).action, "AUTO_DISABLED_NO_ACTION");
});
test("invalid price is rejected", () => {
  assert.equal(evaluatePosition({ signalSide: "UP", price: 0 }).action, "INVALID_PRICE");
});

test("halted worker may close a flipped position but must not authorize a reverse entry", () => {
  assert.deepEqual(
    evaluatePosition({ activePosition: { side: "LONG", entryPrice: 1000 }, signalSide: "DOWN", price: 990, halted: true }),
    { action: "DIRECTION_FLIP_CLOSE" }
  );
});
test("non-halted direction flip carries the reverse side", () => {
  assert.deepEqual(
    evaluatePosition({ activePosition: { side: "LONG", entryPrice: 1000 }, signalSide: "DOWN", price: 990, halted: false }),
    { action: "DIRECTION_FLIP_CLOSE", reverseSide: "SHORT" }
  );
});
