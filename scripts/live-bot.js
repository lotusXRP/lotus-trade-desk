import fs from "node:fs/promises";
import path from "node:path";
import bs58 from "bs58";
import { Connection, Keypair, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { getExitReason, getLiveConfig, getPositionBudget } from "../lib/risk.js";

const usdcMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const jupiterBase = process.env.JUPITER_API_BASE || "https://lite-api.jup.ag/swap/v1";
const statePath = path.resolve(process.env.BOT_STATE_FILE || ".lotus-state/state.json");
const liveConfig = getLiveConfig(process.env);

async function readJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(12_000),
    headers: {
      "Content-Type": "application/json",
      ...(process.env.JUPITER_API_KEY ? { "x-api-key": process.env.JUPITER_API_KEY } : {}),
      ...options.headers
    }
  });
  if (!response.ok) throw new Error(`Upstream ${response.status}: ${(await response.text()).slice(0, 200)}`);
  return response.json();
}

async function loadState() {
  try {
    return JSON.parse(await fs.readFile(statePath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") {
      return { day: new Date().toISOString().slice(0, 10), dailyRealizedPnlUsd: 0, positions: [], fills: [], pending: null };
    }
    throw error;
  }
}

async function saveState(state) {
  await fs.mkdir(path.dirname(statePath), { recursive: true });
  await fs.writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

function parseSigner() {
  const raw = process.env.TRADING_WALLET_SECRET_KEY?.trim();
  if (!raw) throw new Error("TRADING_WALLET_SECRET_KEY is missing");
  const secret = raw.startsWith("[") ? Uint8Array.from(JSON.parse(raw)) : bs58.decode(raw);
  const signer = Keypair.fromSecretKey(secret);
  if (signer.publicKey.toBase58() !== process.env.TRADING_WALLET_PUBLIC_KEY) {
    throw new Error("Secret key does not match TRADING_WALLET_PUBLIC_KEY");
  }
  return signer;
}

async function scanMarket() {
  const boosts = await readJson("https://api.dexscreener.com/token-boosts/latest/v1");
  const addresses = [...new Set((boosts || [])
    .filter(item => item.chainId === "solana")
    .map(item => item.tokenAddress)
    .filter(Boolean))]
    .slice(0, 20);

  const pairs = [];
  for (const address of addresses) {
    try {
      const result = await readJson(`https://api.dexscreener.com/latest/dex/tokens/${address}`);
      const pair = (result.pairs || [])
        .filter(item => item.chainId === "solana" && item.baseToken?.address === address)
        .sort((a, b) => Number(b.liquidity?.usd || 0) - Number(a.liquidity?.usd || 0))[0];
      if (!pair) continue;
      if (Number(pair.liquidity?.usd || 0) < Number(process.env.MIN_LIQUIDITY_USD || 50_000)) continue;
      if (Number(pair.volume?.m5 || 0) <= 0 || Number(pair.priceUsd || 0) <= 0) continue;

      const report = await readJson(`https://api.rugcheck.xyz/v1/tokens/${address}/report/summary`);
      const risks = Array.isArray(report.risks) ? report.risks : [];
      const markets = Array.isArray(report.markets) ? report.markets : [];
      const holders = Array.isArray(report.topHolders) ? report.topHolders : [];
      const token = report.token || report.tokenMeta || {};
      const locked = markets.reduce((max, market) => {
        const pct = Number(market.lp?.lpLockedPct ?? market.lpLockedPct ?? 0);
        return Number.isFinite(pct) ? Math.max(max, pct) : max;
      }, 0);
      const largestHolder = holders.reduce((max, holder) => {
        const pct = Number(holder.pct ?? holder.percentage ?? 0);
        return Number.isFinite(pct) ? Math.max(max, pct) : max;
      }, 0);
      const authoritiesRevoked = token.mintAuthority === null && token.freezeAuthority === null;
      const noHighRisks = risks.every(risk =>
        !["danger", "high", "critical"].includes(String(risk.level || "").toLowerCase())
      );

      pairs.push({
        address,
        symbol: String(pair.baseToken?.symbol || "TOKEN").slice(0, 12),
        priceUsd: Number(pair.priceUsd),
        change5m: Number(pair.priceChange?.m5 || 0),
        volume5mUsd: Number(pair.volume?.m5 || 0),
        volume1hUsd: Number(pair.volume?.h1 || 0),
        liquidityUsd: Number(pair.liquidity?.usd || 0),
        rugVerified: authoritiesRevoked && locked >= 80 && largestHolder <= 15 && noHighRisks
      });
    } catch (error) {
      console.error(`Skipping ${address}: ${error.message}`);
    }
  }
  return pairs;
}

function isBreakout(pair) {
  return pair.change5m > 0
    && pair.volume5mUsd > 0
    && pair.volume1hUsd > 0
    && pair.volume5mUsd >= pair.volume1hUsd / 12;
}

async function askAi(pairs, state) {
  const response = await readJson(process.env.AI_BASE_URL || "https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.AI_API_KEY}` },
    body: JSON.stringify({
      model: process.env.AI_MODEL,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: "You are a trading decision component. Return JSON only with action, address, reason. Action is BUY, SELL, or HOLD. BUY only for safeCandidates. SELL only for openPositions. Prefer HOLD with weak evidence."
        },
        {
          role: "user",
          content: JSON.stringify({
            safeCandidates: pairs.filter(pair => pair.rugVerified).map(pair => ({
              address: pair.address,
              priceUsd: pair.priceUsd,
              change5m: pair.change5m,
              volume5mUsd: pair.volume5mUsd,
              liquidityUsd: pair.liquidityUsd
            })),
            openPositions: state.positions,
            dailyPnlUsd: state.dailyRealizedPnlUsd,
            maxDailyLossUsd: liveConfig.maxDailyLossUsd,
            maxPositionUsd: liveConfig.maxPositionUsd,
            maxTotalExposureUsd: liveConfig.maxTotalExposureUsd
          })
        }
      ]
    })
  });
  const content = response.choices?.[0]?.message?.content;
  if (!content) throw new Error("AI did not return a decision");
  const decision = JSON.parse(content);
  if (!["BUY", "SELL", "HOLD"].includes(decision.action)) throw new Error("Invalid AI action");
  return decision;
}

async function executeSwap(connection, signer, inputMint, outputMint, amountRaw, state, action, address) {
  if (state.pending) throw new Error("Pending transaction requires reconciliation");
  const quoteUrl = new URL(`${jupiterBase}/quote`);
  quoteUrl.searchParams.set("inputMint", inputMint);
  quoteUrl.searchParams.set("outputMint", outputMint);
  quoteUrl.searchParams.set("amount", amountRaw);
  quoteUrl.searchParams.set("slippageBps", String(process.env.MAX_SLIPPAGE_BPS || 150));
  quoteUrl.searchParams.set("restrictIntermediateTokens", "true");
  const quote = await readJson(quoteUrl);
  const impact = Number(quote.priceImpactPct || 0) * 100;
  if (!quote.outAmount || impact > Number(process.env.MAX_PRICE_IMPACT_PCT || 2)) {
    throw new Error("Quote failed price-impact guard");
  }

  const built = await readJson(`${jupiterBase}/swap`, {
    method: "POST",
    body: JSON.stringify({
      quoteResponse: quote,
      userPublicKey: signer.publicKey.toBase58(),
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: "auto"
    })
  });

  const transaction = VersionedTransaction.deserialize(Buffer.from(built.swapTransaction, "base64"));
  transaction.sign([signer]);
  state.pending = { action, address, createdAt: new Date().toISOString() };
  await saveState(state);
  let signature;
  try {
    signature = await connection.sendRawTransaction(transaction.serialize(), { maxRetries: 3, skipPreflight: false });
    state.pending.signature = signature;
    await saveState(state);
    await connection.confirmTransaction(signature, "confirmed");
  } catch (error) {
    if (!state.pending.signature) {
      state.pending = null;
      await saveState(state);
    }
    throw error;
  }
  return { signature, quote };
}

async function closePosition(connection, signer, state, position) {
  const accounts = await connection.getParsedTokenAccountsByOwner(signer.publicKey, {
    mint: new PublicKey(position.address)
  }, "confirmed");
  const amountRaw = accounts.value.reduce((total, account) =>
    total + BigInt(account.account.data.parsed.info.tokenAmount.amount), 0n
  ).toString();
  if (amountRaw === "0") throw new Error(`No balance for ${position.symbol}`);
  const result = await executeSwap(connection, signer, position.address, usdcMint, amountRaw, state, "SELL", position.address);
  const receivedUsd = Number(result.quote.outAmount) / 1_000_000;
  const pnl = receivedUsd - position.entryUsd;
  state.dailyRealizedPnlUsd += pnl;
  state.positions = state.positions.filter(item => item.address !== position.address);
  state.fills.unshift({
    action: "SELL",
    address: position.address,
    symbol: position.symbol,
    pnlUsd: pnl,
    outputUsd: receivedUsd,
    signature: result.signature,
    createdAt: new Date().toISOString()
  });
  state.pending = null;
}

async function openPosition(connection, signer, state, pair, budgetUsd) {
  if (state.positions.some(position => position.address === pair.address)) throw new Error("Position already open");
  if (!pair.rugVerified) throw new Error("Rug check failed");
  if (!isBreakout(pair)) throw new Error("Breakout was not confirmed");

  const usdcAccounts = await connection.getParsedTokenAccountsByOwner(signer.publicKey, {
    mint: new PublicKey(usdcMint)
  }, "confirmed");
  const usdcAvailable = usdcAccounts.value.reduce((total, account) =>
    total + Number(account.account.data.parsed.info.tokenAmount.uiAmount || 0), 0
  );
  if (usdcAvailable < budgetUsd) throw new Error("Dedicated wallet has insufficient USDC");

  const mintInfo = await connection.getParsedAccountInfo(new PublicKey(pair.address), "confirmed");
  const decimals = mintInfo.value?.data?.parsed?.info?.decimals;
  if (!Number.isInteger(decimals)) throw new Error("Token decimals unavailable");
  const amountRaw = BigInt(Math.floor(budgetUsd * 1_000_000)).toString();
  const result = await executeSwap(connection, signer, usdcMint, pair.address, amountRaw, state, "BUY", pair.address);
  const amount = Number(result.quote.outAmount) / (10 ** decimals);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("Invalid token amount");
  state.positions.push({
    address: pair.address,
    symbol: pair.symbol,
    amount,
    entryUsd: budgetUsd,
    entryPriceUsd: budgetUsd / amount,
    peakPriceUsd: budgetUsd / amount,
    openedAt: new Date().toISOString()
  });
  state.fills.unshift({
    action: "BUY",
    address: pair.address,
    symbol: pair.symbol,
    inputUsd: budgetUsd,
    signature: result.signature,
    createdAt: new Date().toISOString()
  });
  state.pending = null;
}

if (!process.env.LIVE_TRADING_ENABLED || process.env.LIVE_TRADING_ENABLED !== "true") {
  throw new Error("LIVE_TRADING_ENABLED is not true");
}
if (!liveConfig.ready) {
  throw new Error(`Live bot configuration missing: ${liveConfig.missing.join(", ")}`);
}

const signer = parseSigner();
const connection = new Connection(process.env.SOLANA_RPC_URL, "confirmed");
if (await connection.getGenesisHash() !== "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp") {
  throw new Error("RPC is not Solana mainnet");
}
const state = await loadState();
if (state.pending) throw new Error("Pending transaction requires reconciliation");

const today = new Date().toISOString().slice(0, 10);
if (state.day !== today) {
  state.day = today;
  state.dailyRealizedPnlUsd = 0;
}

const pairs = await scanMarket();
const pairByAddress = new Map(pairs.map(pair => [pair.address, pair]));

for (const position of [...state.positions]) {
  const pair = pairByAddress.get(position.address);
  if (!pair) throw new Error(`Price unavailable for open position ${position.symbol}; bot paused`);
  position.peakPriceUsd = Math.max(position.peakPriceUsd, pair.priceUsd);
  const reason = getExitReason({
    entryPrice: position.entryPriceUsd,
    currentPrice: pair.priceUsd,
    peakPrice: position.peakPriceUsd
  });
  if (reason) {
    console.log(`Stop guard closing ${position.symbol}: ${reason}`);
    await closePosition(connection, signer, state, position);
  }
}

const unrealized = state.positions.reduce((total, position) => {
  const market = pairByAddress.get(position.address);
  return market ? total + (market.priceUsd - position.entryPriceUsd) * position.amount : total;
}, 0);
const dailyPnl = state.dailyRealizedPnlUsd + unrealized;

if (dailyPnl <= -liveConfig.maxDailyLossUsd) {
  await saveState(state);
  console.log("Daily loss limit reached; no new entries");
} else {
  const decision = await askAi(pairs, state);
  if (decision.action === "BUY") {
    const pair = pairByAddress.get(decision.address);
    if (!pair) throw new Error("AI selected an unknown address");
    const openExposure = state.positions.reduce((total, position) => total + position.entryUsd, 0);
    const budget = getPositionBudget({
      maxPositionUsd: liveConfig.maxPositionUsd,
      maxTotalExposureUsd: liveConfig.maxTotalExposureUsd,
      openExposureUsd: openExposure,
      dailyPnlUsd: dailyPnl,
      maxDailyLossUsd: liveConfig.maxDailyLossUsd
    });
    if (budget.allowed) await openPosition(connection, signer, state, pair, budget.budgetUsd);
  } else if (decision.action === "SELL") {
    const position = state.positions.find(item => item.address === decision.address);
    if (position) await closePosition(connection, signer, state, position);
  }
  await saveState(state);
}
