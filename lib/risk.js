export function getLiveConfig(env) {
  const maxPositionUsd = Number(env.MAX_POSITION_USD);
  const maxTotalExposureUsd = Number(env.MAX_TOTAL_EXPOSURE_USD);
  const maxDailyLossUsd = Number(env.MAX_DAILY_LOSS_USD);
  const required = [
    ["SOLANA_RPC_URL", env.SOLANA_RPC_URL],
    ["TRADING_WALLET_SECRET_KEY", env.TRADING_WALLET_SECRET_KEY],
    ["TRADING_WALLET_PUBLIC_KEY", env.TRADING_WALLET_PUBLIC_KEY],
    ["AI_API_KEY", env.AI_API_KEY],
    ["AI_MODEL", env.AI_MODEL],
    ["JUPITER_API_KEY", env.JUPITER_API_KEY],
    ["DASHBOARD_PASSWORD", env.DASHBOARD_PASSWORD],
    ["MAX_POSITION_USD", maxPositionUsd],
    ["MAX_TOTAL_EXPOSURE_USD", maxTotalExposureUsd],
    ["MAX_DAILY_LOSS_USD", maxDailyLossUsd]
  ];
  const missing = required
    .filter(([, value]) => value === undefined || value === "" || (typeof value === "number" && (!Number.isFinite(value) || value <= 0)))
    .map(([name]) => name);

  if (env.DASHBOARD_PASSWORD && env.DASHBOARD_PASSWORD.length < 24) {
    missing.push("DASHBOARD_PASSWORD (must be at least 24 characters)");
  }

  return {
    ready: missing.length === 0,
    missing,
    maxPositionUsd,
    maxTotalExposureUsd,
    maxDailyLossUsd,
    liveEnabled: env.LIVE_TRADING_ENABLED === "true"
  };
}

export function getPositionBudget({ maxPositionUsd, maxTotalExposureUsd, openExposureUsd, dailyPnlUsd, maxDailyLossUsd }) {
  if (dailyPnlUsd <= -maxDailyLossUsd) return { allowed: false, reason: "Daily loss limit reached" };
  const remainingExposure = maxTotalExposureUsd - openExposureUsd;
  const budgetUsd = Math.min(maxPositionUsd, remainingExposure);
  if (budgetUsd <= 0) return { allowed: false, reason: "Total exposure limit reached" };
  return { allowed: true, budgetUsd };
}

export function isBreakout({ change5m, volume5mUsd, volume1hUsd }) {
  return Number.isFinite(change5m)
    && Number.isFinite(volume5mUsd)
    && Number.isFinite(volume1hUsd)
    && change5m > 0
    && volume5mUsd > 0
    && volume1hUsd > 0
    && volume5mUsd >= volume1hUsd / 12;
}

export function getExitReason({ entryPrice, currentPrice, peakPrice }) {
  if (![entryPrice, currentPrice, peakPrice].every(Number.isFinite) || entryPrice <= 0 || currentPrice <= 0) {
    return null;
  }
  if (currentPrice <= entryPrice * 0.88) return "hard_stop";
  if (peakPrice >= entryPrice * 1.25 && currentPrice <= peakPrice * 0.7) return "trailing_stop";
  return null;
}
