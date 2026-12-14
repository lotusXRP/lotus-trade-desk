import test from "node:test";
import assert from "node:assert/strict";
import { getExitReason, getLiveConfig, getPositionBudget, isBreakout } from "../lib/risk.js";

test("live trading is not ready without positive caps and secret config", () => {
  const config = getLiveConfig({});
  assert.equal(config.ready, false);
  assert.ok(config.missing.includes("MAX_POSITION_USD"));
  assert.equal(config.liveEnabled, false);
});

test("position budget is bounded by both per-position and total exposure caps", () => {
  const result = getPositionBudget({
    maxPositionUsd: 500,
    maxTotalExposureUsd: 900,
    openExposureUsd: 650,
    dailyPnlUsd: 0,
    maxDailyLossUsd: 100
  });
  assert.deepEqual(result, { allowed: true, budgetUsd: 250 });
});

test("daily loss and exposure limits block new positions", () => {
  const common = { maxPositionUsd: 500, maxTotalExposureUsd: 900, maxDailyLossUsd: 100 };
  assert.equal(getPositionBudget({ ...common, openExposureUsd: 100, dailyPnlUsd: -100 }).allowed, false);
  assert.equal(getPositionBudget({ ...common, openExposureUsd: 900, dailyPnlUsd: 0 }).allowed, false);
});

test("breakout requires positive five-minute momentum and above-average volume", () => {
  assert.equal(isBreakout({ change5m: 3, volume5mUsd: 20, volume1hUsd: 120 }), true);
  assert.equal(isBreakout({ change5m: 0, volume5mUsd: 20, volume1hUsd: 120 }), false);
  assert.equal(isBreakout({ change5m: 3, volume5mUsd: 5, volume1hUsd: 120 }), false);
});

test("stop guard applies the hard stop and only trails after a 25% gain", () => {
  assert.equal(getExitReason({ entryPrice: 100, currentPrice: 88, peakPrice: 110 }), "hard_stop");
  assert.equal(getExitReason({ entryPrice: 100, currentPrice: 87, peakPrice: 130 }), "hard_stop");
  assert.equal(getExitReason({ entryPrice: 100, currentPrice: 97, peakPrice: 140 }), "trailing_stop");
  assert.equal(getExitReason({ entryPrice: 100, currentPrice: 90, peakPrice: 124.99 }), null);
});
