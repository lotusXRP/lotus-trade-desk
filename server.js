import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import express from "express";
import bs58 from "bs58";
import { Connection, Keypair, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { getExitReason, getLiveConfig, getPositionBudget, isBreakout } from "./lib/risk.js";

const app = express();
const port = Number(process.env.PORT || 3000);
const root = process.cwd();
const stateFile = process.env.STATE_FILE || path.join(root, "data", "state.json");
const usdcMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const jupiterBase = (process.env.JUPITER_API_BASE || "https://api.jup.ag/swap/v1").replace(/\/$/, "");
const config = getLiveConfig(process.env);
const sessions = new Map();
const loginAttempts = new Map();
const marketCache = { updatedAt: 0, pairs: [] };
let connection;
let signer;
let state;
let loopRunning = false;
let botEnabled = false;
let botTimer;
let scanPromise;

function emptyState() {
  return { day: new Date().toISOString().slice(0, 10), dailyRealizedPnlUsd: 0, positions: [], fills: [], pending: null };
}

async function loadState() {
  await fs.mkdir(path.dirname(stateFile), { recursive: true });
  try {
    const raw = await fs.readFile(stateFile, "utf8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed.positions) || !Array.isArray(parsed.fills)) {
      throw new Error("State file has an invalid shape");
    }
    return { ...emptyState(), ...parsed };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return emptyState();
  }
}

async function saveState() {
  const temporary = `${stateFile}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
  await fs.rename(temporary, stateFile);
}

function parseSigner() {
  const raw = process.env.TRADING_WALLET_SECRET_KEY;
  if (!raw) throw new Error("Trading wallet secret is not configured");
  let secret;
  try {
    secret = raw.trim().startsWith("[")
      ? Uint8Array.from(JSON.parse(raw))
      : bs58.decode(raw.trim());
  } catch {
    throw new Error("Trading wallet secret must be a base58 key or JSON byte array");
  }
  const wallet = Keypair.fromSecretKey(secret);
  if (wallet.publicKey.toBase58() !== process.env.TRADING_WALLET_PUBLIC_KEY) {
    throw new Error("Trading key does not match the configured dedicated wallet address");
  }
  return wallet;
}

function safeNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function resetDailyPnlIfNeeded() {
  const today = new Date().toISOString().slice(0, 10);
  if (state.day !== today) {
    state.day = today;
    state.dailyRealizedPnlUsd = 0;
  }
}

function currentExposureUsd() {
  return state.positions.reduce((total, position) => total + position.entryUsd, 0);
}

function dailyPnlUsd() {
  const marketByMint = new Map(marketCache.pairs.map(pair => [pair.address, pair]));
  const unrealized = state.positions.reduce((total, position) => {
    const price = marketByMint.get(position.address)?.priceUsd;
    if (!price) return total;
    return total + (price - position.entryPriceUsd) * position.amount;
  }, 0);
  return state.dailyRealizedPnlUsd + unrealized;
}

function rateLimitKey(request) {
  return request.ip || request.socket.remoteAddress || "unknown";
}

function sessionCookie(value, maxAge) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  const sameSite = process.env.DASHBOARD_ALLOWED_ORIGIN ? "; SameSite=None" : "; SameSite=Strict";
  return `lotus_session=${value}; HttpOnly${sameSite}; Path=/; Max-Age=${maxAge}${secure}`;
}

function requireSession(request, response, next) {
  const cookie = request.headers.cookie || "";
  const token = cookie.split(";").map(value => value.trim()).find(value => value.startsWith("lotus_session="))?.slice("lotus_session=".length);
  const expiresAt = token && sessions.get(token);
  if (!expiresAt || expiresAt <= Date.now()) {
    if (token) sessions.delete(token);
    return response.status(401).json({ error: "Authentication required" });
  }
  next();
}

async function publicStatus() {
  let walletBalances = null;
  if (process.env.SOLANA_RPC_URL && process.env.TRADING_WALLET_SECRET_KEY && process.env.TRADING_WALLET_PUBLIC_KEY) {
    if (!connection) connection = new Connection(process.env.SOLANA_RPC_URL, "confirmed");
    if (!signer) signer = parseSigner();
    const [lamports, tokenAccounts] = await Promise.all([
      connection.getBalance(signer.publicKey, "confirmed"),
      connection.getParsedTokenAccountsByOwner(signer.publicKey, { mint: new PublicKey(usdcMint) }, "confirmed")
    ]);
    const usdc = tokenAccounts.value.reduce((sum, account) => {
      return sum + safeNumber(account.account.data.parsed.info.tokenAmount.uiAmount);
    }, 0);
    walletBalances = { sol: lamports / 1_000_000_000, usdc };
  }
  return {
    mode: config.liveEnabled && config.ready ? "live-ready" : "disabled",
    configured: config.ready,
    liveEnabled: config.liveEnabled,
    botEnabled,
    missing: config.missing,
    wallet: process.env.TRADING_WALLET_PUBLIC_KEY || null,
    walletBalances,
    limits: {
      maxPositionUsd: config.maxPositionUsd || null,
      maxTotalExposureUsd: config.maxTotalExposureUsd || null,
      maxDailyLossUsd: config.maxDailyLossUsd || null
    },
    dailyPnlUsd: dailyPnlUsd(),
    positions: state.positions,
    fills: state.fills.slice(0, 30),
    pending: state.pending
  };
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(12000) });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Upstream request failed (${response.status}): ${detail.slice(0, 180)}`);
  }
  return response.json();
}

async function getRugCheck(address) {
  const report = await fetchJson(`https://api.rugcheck.xyz/v1/tokens/${encodeURIComponent(address)}/report/summary`);
  const token = report.token || report.tokenMeta || {};
  const risks = Array.isArray(report.risks) ? report.risks : [];
  const markets = Array.isArray(report.markets) ? report.markets : [];
  const topHolders = Array.isArray(report.topHolders) ? report.topHolders : [];
  const lockedLiquidityPct = markets.reduce((maximum, market) => {
    const percent = safeNumber(market.lp?.lpLockedPct ?? market.lpLockedPct);
    return Math.max(maximum, percent);
  }, 0);
  const largestHolderPct = topHolders.reduce((maximum, holder) => Math.max(maximum, safeNumber(holder.pct ?? holder.percentage)), 0);
  const authoritiesKnown = Object.hasOwn(token, "mintAuthority") && Object.hasOwn(token, "freezeAuthority");
  const authoritiesRevoked = authoritiesKnown && token.mintAuthority === null && token.freezeAuthority === null;
  const holdersKnown = topHolders.length > 0;
  const liquidityKnown = markets.length > 0;
  const noHighRiskFindings = risks.every(risk => !["danger", "high", "critical"].includes(String(risk.level || "").toLowerCase()));
  const verified = authoritiesRevoked && holdersKnown && liquidityKnown
    && lockedLiquidityPct >= 80 && largestHolderPct <= 15 && noHighRiskFindings;
  return {
    verified,
    authoritiesRevoked,
    lockedLiquidityPct,
    largestHolderPct,
    risks: risks.map(risk => String(risk.name || risk.description || risk.level || "Risk finding")).slice(0, 8)
  };
}

async function scanMarketNow() {
  const boosts = await fetchJson("https://api.dexscreener.com/token-boosts/latest/v1");
  const addresses = [...new Set((Array.isArray(boosts) ? boosts : [])
    .filter(token => token.chainId === "solana" && typeof token.tokenAddress === "string")
    .map(token => token.tokenAddress))];
  for (const position of state.positions) {
    if (!addresses.includes(position.address)) addresses.push(position.address);
  }
  addresses.splice(20);
  const groups = await Promise.all(addresses.map(async address => {
    try {
      const result = await fetchJson(`https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(address)}`);
      return (result.pairs || []).filter(pair => pair.chainId === "solana" && pair.baseToken?.address === address);
    } catch (error) {
      console.error("Market lookup failed:", error.message);
      return [];
    }
  }));
  const heldAddresses = new Set(state.positions.map(position => position.address));
  const rankedPairs = groups.flat()
    .filter(pair => heldAddresses.has(pair.baseToken?.address)
      || safeNumber(pair.liquidity?.usd) >= Number(process.env.MIN_LIQUIDITY_USD || 50000))
    .filter(pair => heldAddresses.has(pair.baseToken?.address)
      || (safeNumber(pair.volume?.m5) > 0 && safeNumber(pair.priceUsd) > 0))
    .sort((a, b) => safeNumber(b.volume?.m5) - safeNumber(a.volume?.m5));
  const heldPairs = rankedPairs.filter(pair => heldAddresses.has(pair.baseToken?.address));
  const pairs = [
    ...heldPairs,
    ...rankedPairs.filter(pair => !heldAddresses.has(pair.baseToken?.address)).slice(0, Math.max(0, 15 - heldPairs.length))
  ];

  const checked = await Promise.all(pairs.map(async pair => {
    try {
      const rug = await getRugCheck(pair.baseToken.address);
      return {
        address: pair.baseToken.address,
        symbol: String(pair.baseToken.symbol || "TOKEN").slice(0, 12),
        chain: "SOL",
        priceUsd: safeNumber(pair.priceUsd),
        change5m: safeNumber(pair.priceChange?.m5),
        volume5mUsd: safeNumber(pair.volume?.m5),
        volume1hUsd: safeNumber(pair.volume?.h1),
        liquidityUsd: safeNumber(pair.liquidity?.usd),
        rug
      };
    } catch (error) {
      console.error(`Rug check failed for ${pair.baseToken.address}:`, error.message);
      return {
        address: pair.baseToken.address,
        symbol: String(pair.baseToken.symbol || "TOKEN").slice(0, 12),
        chain: "SOL",
        priceUsd: safeNumber(pair.priceUsd),
        change5m: safeNumber(pair.priceChange?.m5),
        volume5mUsd: safeNumber(pair.volume?.m5),
        volume1hUsd: safeNumber(pair.volume?.h1),
        liquidityUsd: safeNumber(pair.liquidity?.usd),
        rug: { verified: false, error: "Rug check unavailable", risks: ["Rug check unavailable"] }
      };
    }
  }));
  marketCache.pairs = checked.filter(pair => pair && (
    state.positions.some(position => position.address === pair.address)
    || isBreakout({
      change5m: pair.change5m,
      volume5mUsd: pair.volume5mUsd,
      volume1hUsd: pair.volume1hUsd
    })
  ));
  marketCache.updatedAt = Date.now();
  return marketCache.pairs;
}

async function scanMarket() {
  if (!scanPromise) {
    scanPromise = scanMarketNow();
  }
  try {
    return await scanPromise;
  } finally {
    scanPromise = null;
  }
}

async function jupiter(pathname, payload) {
  const headers = { "Content-Type": "application/json" };
  if (process.env.JUPITER_API_KEY) headers["x-api-key"] = process.env.JUPITER_API_KEY;
  const url = new URL(`${jupiterBase}/${pathname}`);
  if (pathname === "quote") {
    for (const [key, value] of Object.entries(payload)) url.searchParams.set(key, String(value));
    return fetchJson(url, { headers });
  }
  return fetchJson(url, { method: "POST", headers, body: JSON.stringify(payload) });
}

async function executeSwap({ inputMint, outputMint, amountRaw, entryUsd, action, address }) {
  if (state.pending) throw new Error("A previous transaction needs manual reconciliation");
  const slippageBps = Math.min(300, Math.max(50, Number(process.env.MAX_SLIPPAGE_BPS || 150)));
  const quote = await jupiter("quote", {
    inputMint,
    outputMint,
    amount: amountRaw,
    slippageBps,
    restrictIntermediateTokens: true
  });
  const priceImpactPct = Number(quote.priceImpactPct || 0) * 100;
  if (!quote.outAmount || priceImpactPct > Number(process.env.MAX_PRICE_IMPACT_PCT || 2)) {
    throw new Error("Swap quote failed the price-impact guard");
  }
  const built = await jupiter("swap", {
    quoteResponse: quote,
    userPublicKey: signer.publicKey.toBase58(),
    wrapAndUnwrapSol: true,
    dynamicComputeUnitLimit: true,
    prioritizationFeeLamports: "auto"
  });
  const transaction = VersionedTransaction.deserialize(Buffer.from(built.swapTransaction, "base64"));
  transaction.sign([signer]);
  state.pending = { action, address, entryUsd, createdAt: new Date().toISOString() };
  await saveState();
  let signature;
  try {
    signature = await connection.sendRawTransaction(transaction.serialize(), { maxRetries: 3, skipPreflight: false });
    state.pending.signature = signature;
    await saveState();
    await connection.confirmTransaction(signature, "confirmed");
  } catch (error) {
    if (!state.pending.signature) {
      state.pending = null;
      await saveState();
    }
    throw error;
  }

  const fill = {
    id: crypto.randomUUID(),
    action,
    address,
    inputUsd: entryUsd,
    outputRaw: quote.outAmount,
    signature,
    createdAt: new Date().toISOString()
  };
  return { fill, quote };
}

async function openPosition(pair, requestedUsd) {
  if (state.pending) throw new Error("A previous transaction needs manual reconciliation");
  const budget = getPositionBudget({
    maxPositionUsd: config.maxPositionUsd,
    maxTotalExposureUsd: config.maxTotalExposureUsd,
    openExposureUsd: currentExposureUsd(),
    dailyPnlUsd: dailyPnlUsd(),
    maxDailyLossUsd: config.maxDailyLossUsd
  });
  if (!budget.allowed) throw new Error(budget.reason);
  if (!pair.rug.verified) throw new Error("Token did not pass all rug checks");
  if (state.positions.some(position => position.address === pair.address)) throw new Error("A position already exists for this token");
  const amountUsd = Math.min(requestedUsd, budget.budgetUsd);
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) throw new Error("Order size is outside configured limits");

  const amountRaw = BigInt(Math.floor(amountUsd * 1_000_000)).toString();
  const usdcAccounts = await connection.getParsedTokenAccountsByOwner(signer.publicKey, {
    mint: new PublicKey(usdcMint)
  }, "confirmed");
  const availableUsdc = usdcAccounts.value.reduce((sum, account) => {
    return sum + safeNumber(account.account.data.parsed.info.tokenAmount.uiAmount);
  }, 0);
  if (availableUsdc < amountUsd) throw new Error("Dedicated wallet has insufficient USDC for this position");
  const mintInfo = await connection.getParsedAccountInfo(new PublicKey(pair.address), "confirmed");
  const decimals = mintInfo.value?.data?.parsed?.info?.decimals;
  if (!Number.isInteger(decimals)) throw new Error("Could not verify token decimals before buy");
  const { fill, quote } = await executeSwap({
    inputMint: usdcMint,
    outputMint: pair.address,
    amountRaw,
    entryUsd: amountUsd,
    action: "BUY",
    address: pair.address
  });
  const amount = Number(quote.outAmount) / (10 ** decimals);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("Swap quote returned an invalid token amount; reconcile the pending transaction");
  }
  const position = {
    address: pair.address,
    symbol: pair.symbol,
    amount,
    entryUsd: amountUsd,
    entryPriceUsd: amountUsd / amount,
    peakPriceUsd: amountUsd / amount,
    decimals,
    openedAt: fill.createdAt
  };
  state.positions.push(position);
  fill.symbol = pair.symbol;
  state.fills.unshift(fill);
  state.fills = state.fills.slice(0, 100);
  state.pending = null;
  await saveState();
  return fill;
}

async function closePosition(position) {
  const tokenAccounts = await connection.getParsedTokenAccountsByOwner(signer.publicKey, {
    mint: new PublicKey(position.address)
  }, "confirmed");
  const amountRaw = tokenAccounts.value.reduce((sum, account) => {
    return sum + BigInt(account.account.data.parsed.info.tokenAmount.amount);
  }, 0n).toString();
  if (amountRaw === "0") throw new Error(`No sellable balance found for ${position.symbol}`);

  const { fill } = await executeSwap({
    inputMint: position.address,
    outputMint: usdcMint,
    amountRaw,
    entryUsd: position.entryUsd,
    action: "SELL",
    address: position.address
  });
  const receivedUsd = Number(fill.outputRaw) / 1_000_000;
  const pnl = receivedUsd - position.entryUsd;
  state.dailyRealizedPnlUsd += pnl;
  state.positions = state.positions.filter(item => item.address !== position.address);
  state.fills.unshift({ ...fill, symbol: position.symbol, outputUsd: receivedUsd, pnlUsd: pnl });
  state.fills = state.fills.slice(0, 100);
  state.pending = null;
  await saveState();
  return fill;
}

async function askAi(pairs) {
  const response = await fetchJson(process.env.AI_BASE_URL || "https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.AI_API_KEY}`
    },
    body: JSON.stringify({
      model: process.env.AI_MODEL,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: "You are a trading decision component. Choose only BUY, SELL, or HOLD from the supplied data. Never invent token addresses. Return JSON with action, address, reason. A BUY can only use an address in safeCandidates; a SELL can only use an address in openPositions. Prefer HOLD when evidence is weak. Do not exceed the supplied risk limits."
        },
        {
          role: "user",
          content: JSON.stringify({
            safeCandidates: pairs.filter(pair => pair.rug.verified).map(pair => ({
              address: pair.address,
              priceUsd: pair.priceUsd,
              change5m: pair.change5m,
              volume5mUsd: pair.volume5mUsd,
              volume1hUsd: pair.volume1hUsd,
              liquidityUsd: pair.liquidityUsd
            })),
            openPositions: state.positions.map(position => {
              const market = pairs.find(pair => pair.address === position.address);
              return {
                address: position.address,
                entryPriceUsd: position.entryPriceUsd,
                currentPriceUsd: market?.priceUsd || null,
                peakPriceUsd: position.peakPriceUsd
              };
            }),
            maxPositionUsd: config.maxPositionUsd,
            maxTotalExposureUsd: config.maxTotalExposureUsd,
            dailyPnlUsd: dailyPnlUsd(),
            maxDailyLossUsd: config.maxDailyLossUsd
          })
        }
      ]
    })
  });
  const content = response.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new Error("AI response did not contain a decision");
  const decision = JSON.parse(content);
  if (!["BUY", "SELL", "HOLD"].includes(decision.action)) throw new Error("AI returned an unsupported action");
  return decision;
}

async function botTick() {
  if (loopRunning || !botEnabled) return;
  loopRunning = true;
  try {
    resetDailyPnlIfNeeded();
    const pairs = await scanMarket();
    const pairByAddress = new Map(pairs.map(pair => [pair.address, pair]));
    const unpricedPosition = state.positions.find(position => !pairByAddress.get(position.address)?.priceUsd);
    if (unpricedPosition) {
      throw new Error(`Price unavailable for open position ${unpricedPosition.symbol}; trading paused`);
    }

    for (const position of [...state.positions]) {
      const pair = pairByAddress.get(position.address);
      if (!pair) continue;
      position.peakPriceUsd = Math.max(position.peakPriceUsd, pair.priceUsd);
      const reason = getExitReason({
        entryPrice: position.entryPriceUsd,
        currentPrice: pair.priceUsd,
        peakPrice: position.peakPriceUsd
      });
      if (reason) {
        console.info(`Stop guard closing ${position.symbol}: ${reason}`);
        await closePosition(position);
      }
    }
    await saveState();

    if (dailyPnlUsd() <= -config.maxDailyLossUsd) {
      console.warn("Daily loss cap reached; new entries are paused");
      return;
    }

    const decision = await askAi(pairs);
    if (decision.action === "BUY") {
      const pair = pairByAddress.get(decision.address);
      if (!pair || !pair.rug.verified) throw new Error("AI selected an unverified token");
      const budget = getPositionBudget({
        maxPositionUsd: config.maxPositionUsd,
        maxTotalExposureUsd: config.maxTotalExposureUsd,
        openExposureUsd: currentExposureUsd(),
        dailyPnlUsd: dailyPnlUsd(),
        maxDailyLossUsd: config.maxDailyLossUsd
      });
      if (budget.allowed) await openPosition(pair, budget.budgetUsd);
    } else if (decision.action === "SELL") {
      const position = state.positions.find(item => item.address === decision.address);
      if (position) await closePosition(position);
    }
  } catch (error) {
    console.error("AI trading tick failed:", error.message);
  } finally {
    loopRunning = false;
  }
}

async function startBot() {
  if (!config.liveEnabled || !config.ready) {
    throw new Error("Live trading is disabled or required secrets and limits are missing");
  }
  if (state.pending) throw new Error("A previous transaction needs manual reconciliation");
  if (!connection) connection = new Connection(process.env.SOLANA_RPC_URL, "confirmed");
  if (!signer) signer = parseSigner();
  const genesisHash = await connection.getGenesisHash();
  if (genesisHash !== "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp") {
    throw new Error("Configured RPC is not Solana mainnet");
  }
  botEnabled = true;
  clearInterval(botTimer);
  botTimer = setInterval(botTick, 60_000);
  void botTick();
}

app.disable("x-powered-by");
app.use(express.json({ limit: "32kb" }));
app.use((request, response, next) => {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "same-origin");
  const allowedOrigin = process.env.DASHBOARD_ALLOWED_ORIGIN;
  if (allowedOrigin) {
    const origin = request.headers.origin;
    if (origin === allowedOrigin) {
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.setHeader("Access-Control-Allow-Credentials", "true");
      response.setHeader("Vary", "Origin");
    }
  }
  if (request.method === "OPTIONS") {
    response.setHeader("Access-Control-Allow-Headers", "Content-Type");
    response.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    return response.status(204).end();
  }
  next();
});

app.get("/api/health", (_request, response) => response.json({ ok: true }));
app.get("/api/market", async (_request, response) => {
  try {
    if (Date.now() - marketCache.updatedAt > 55_000) await scanMarket();
    response.json({ updatedAt: marketCache.updatedAt, pairs: marketCache.pairs });
  } catch (error) {
    response.status(502).json({ error: `Market feed unavailable: ${error.message}` });
  }
});

app.post("/api/login", (request, response) => {
  const password = request.body?.password;
  const configured = process.env.DASHBOARD_PASSWORD;
  if (typeof password !== "string" || !configured || configured.length < 24) {
    return response.status(503).json({ error: "Dashboard authentication is not configured" });
  }
  const key = rateLimitKey(request);
  const attempt = loginAttempts.get(key) || { count: 0, resetAt: Date.now() + 15 * 60_000 };
  if (attempt.resetAt <= Date.now()) {
    attempt.count = 0;
    attempt.resetAt = Date.now() + 15 * 60_000;
  }
  if (attempt.count >= 5) return response.status(429).json({ error: "Too many login attempts" });
  attempt.count++;
  loginAttempts.set(key, attempt);

  const supplied = crypto.createHash("sha256").update(password).digest();
  const expected = crypto.createHash("sha256").update(configured).digest();
  if (!crypto.timingSafeEqual(supplied, expected)) {
    return response.status(401).json({ error: "Invalid password" });
  }
  loginAttempts.delete(key);
  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(token, Date.now() + 12 * 60 * 60_000);
  response.setHeader("Set-Cookie", sessionCookie(token, 12 * 60 * 60));
  response.json({ ok: true });
});

app.post("/api/logout", requireSession, (request, response) => {
  const token = (request.headers.cookie || "").split(";").map(value => value.trim())
    .find(value => value.startsWith("lotus_session="))?.slice("lotus_session=".length);
  if (token) sessions.delete(token);
  response.setHeader("Set-Cookie", sessionCookie("", 0));
  response.json({ ok: true });
});

app.get("/api/state", requireSession, async (_request, response) => {
  try {
    response.json(await publicStatus());
  } catch (error) {
    response.status(502).json({ error: `Wallet status unavailable: ${error.message}` });
  }
});
app.post("/api/bot", requireSession, async (request, response) => {
  try {
    if (request.body?.action === "start") await startBot();
    else if (request.body?.action === "stop") {
      botEnabled = false;
      clearInterval(botTimer);
    } else return response.status(400).json({ error: "Action must be start or stop" });
    response.json(await publicStatus());
  } catch (error) {
    response.status(400).json({ error: error.message, state: await publicStatus() });
  }
});

app.get("/", (_request, response) => response.sendFile(path.join(root, "index.html")));
app.get("/styles.css", (_request, response) => response.sendFile(path.join(root, "styles.css")));
app.get("/app.js", (_request, response) => response.sendFile(path.join(root, "app.js")));

state = await loadState();
app.listen(port, () => {
  console.info(`Lotus Trade Desk listening on port ${port}`);
  if (!config.ready) console.warn(`Live mode is locked; missing configuration: ${config.missing.join(", ")}`);
});
