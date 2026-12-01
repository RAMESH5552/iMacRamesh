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
test("SHORT stops at 200 adverse points", () => {
  assert.equal(evaluatePosition({ activePosition: { side: "SHORT", entryPrice: 1000 }, signalSide: "DOWN", price: 1200 }).action, "STOP_LOSS_CLOSE");
});
test("LONG closes on DOWN direction flip", () => {
  assert.equal(evaluatePosition({ activePosition: { side: "LONG", entryPrice: 1000 }, signalSide: "DOWN", price: 990 }).action, "DIRECTION_FLIP_CLOSE");
});
test("SHORT closes on UP direction flip", () => {
  assert.equal(evaluatePosition({ activePosition: { side: "SHORT", entryPrice: 1000 }, signalSide: "UP", price: 1010 }).action, "DIRECTION_FLIP_CLOSE");
});
test("does not open when halted or strategy disabled", () => {
  assert.equal(evaluatePosition({ signalSide: "UP", price: 1000, halted: true }).action, "NO_ENTRY");
  assert.equal(evaluatePosition({ signalSide: "UP", price: 1000, configEnabled: false }).action, "NO_ENTRY");
});
test("invalid price is rejected", () => {
  assert.equal(evaluatePosition({ signalSide: "UP", price: 0 }).action, "INVALID_PRICE");
});
