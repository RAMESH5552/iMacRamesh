import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const bridge = readFileSync(new URL("./dashboard-bridge.js", import.meta.url), "utf8");

test("server execution bridge loads after the dashboard's inline declarations", () => {
  const inlineExecution = html.indexOf("function evaluateDeltaAutoTradeExecution(");
  const bridgeScript = html.lastIndexOf('<script src="./auto-trading/dashboard-bridge.js"></script>');
  assert.ok(inlineExecution >= 0, "legacy inline function declaration remains present");
  assert.ok(bridgeScript > inlineExecution, "backend bridge must load after inline declarations so it owns the global callback");
  assert.match(bridge, /window\.evaluateDeltaAutoTradeExecution\s*=\s*async function/);
});

test("Master Direction Compass forwards only its final locked decision to the bridge", () => {
  const start = html.indexOf("function updateMasterDirectionCompass(");
  const end = html.indexOf("async function fetchAllData()", start);
  assert.ok(start >= 0 && end > start, "Master Compass function must remain present");
  const compass = html.slice(start, end);
  assert.match(
    compass,
    /evaluateDeltaAutoTradeExecution\(\s*currentPrice,\s*mdcState\.lockedSide,\s*mdcState\.anchorPrice,\s*upVotes,\s*dnVotes,\s*upPct,\s*dnPct\s*\)/
  );
});

test("bridge ignores unlocked/neutral states and forwards only confirmed UP/DOWN locks", () => {
  assert.match(bridge, /side !== "UP" && side !== "DOWN"/);
  assert.match(bridge, /votes < 4 \|\| score < 57/);
  assert.match(bridge, /compassSide: side/);
  assert.match(bridge, /anchorPrice: anchor/);
});
