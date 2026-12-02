export function evaluatePosition({ activePosition, signalSide, price, blockedLockKey, anchorPrice = null, configEnabled = true, halted = false, stopLossPoints = 200 }) {
  const side = String(signalSide || "UNKNOWN").toUpperCase();
  const value = Number(price);
  if (!Number.isFinite(value) || value <= 0) return { action: "INVALID_PRICE" };

  // Auto OFF disables signal-driven entries, reversals and exits. Exchange-side
  // protective stops and the independent risk monitor remain active.
  if (!configEnabled) return { action: "AUTO_DISABLED_NO_ACTION" };

  if (activePosition) {
    const entry = Number(activePosition.entryPrice);
    if (!Number.isFinite(entry) || entry <= 0) return { action: "INVALID_ACTIVE_ENTRY" };
    const adverse = activePosition.side === "LONG" ? entry - value : value - entry;
    const stopDistance = Number(activePosition.stopLossPoints ?? stopLossPoints);
    if (!Number.isFinite(stopDistance) || stopDistance <= 0) return { action: "INVALID_STOP_LOSS" };
    if (adverse >= stopDistance) return { action: "STOP_LOSS_CLOSE", blockCurrentLock: true };

    const flipped = (activePosition.side === "LONG" && side === "DOWN") ||
      (activePosition.side === "SHORT" && side === "UP");
    if (flipped) return halted
      ? { action: "DIRECTION_FLIP_CLOSE" }
      : { action: "DIRECTION_FLIP_CLOSE", reverseSide: side === "UP" ? "LONG" : "SHORT" };
    return { action: "HOLD" };
  }

  if (!configEnabled || halted || !["UP", "DOWN"].includes(side)) return { action: "NO_ENTRY" };
  const lockKey = `${side}_${anchorPrice || "NO_ANCHOR"}`;
  if (blockedLockKey && blockedLockKey === lockKey) return { action: "WAIT_FOR_NEW_DIRECTION_LOCK" };
  return { action: "OPEN", side: side === "UP" ? "LONG" : "SHORT", lockKey };
}
