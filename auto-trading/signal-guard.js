export function validateCompassExecutionSignal({ signal, deltaPrice, nowMs = Date.now(), maxAgeMs = 30000, maxDriftPoints = 100 }) {
  const side = String(signal?.compass_side || "").toUpperCase();
  const compassPrice = Number(signal?.current_price);
  const anchorPrice = Number(signal?.anchor_price);
  const upVotes = Number(signal?.up_votes) || 0;
  const downVotes = Number(signal?.down_votes) || 0;
  const score = Number(signal?.direction_score);
  const livePrice = Number(deltaPrice);
  const receivedAt = Date.parse(signal?.received_at);
  if (!["UP", "DOWN"].includes(side)) return { ok: false, reason: "Compass direction is not a confirmed UP/DOWN lock" };
  if (![compassPrice, anchorPrice, livePrice].every(Number.isFinite) || compassPrice <= 0 || anchorPrice <= 0 || livePrice <= 0) return { ok: false, reason: "Compass, anchor or Delta execution price is invalid" };
  if (!Number.isFinite(receivedAt)) return { ok: false, reason: "Compass signal timestamp is missing or invalid" };
  const ageMs = nowMs - receivedAt;
  if (ageMs < -5000 || ageMs > maxAgeMs) return { ok: false, reason: "Compass signal is stale or timestamp is outside the allowed window" };
  if (side === "UP" && (upVotes < 4 || upVotes <= downVotes)) return { ok: false, reason: "UP signal fails the 4/6 directional confluence check" };
  if (side === "DOWN" && (downVotes < 4 || downVotes <= upVotes)) return { ok: false, reason: "DOWN signal fails the 4/6 directional confluence check" };
  if (!Number.isFinite(score) || score < 57 || score > 85) return { ok: false, reason: "Compass directional score is below the 57% lock threshold or invalid" };
  if (!Number.isFinite(maxDriftPoints) || maxDriftPoints < 0) return { ok: false, reason: "Maximum signal price drift setting is invalid" };
  const driftPoints = Math.abs(compassPrice - livePrice);
  if (driftPoints > maxDriftPoints) return { ok: false, reason: `Binance Compass price and Delta execution price differ by ${driftPoints.toFixed(2)} points (limit ${maxDriftPoints})` };
  return { ok: true, executionPrice: livePrice, compassPrice, driftPoints, ageMs };
}
