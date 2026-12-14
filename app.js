const demoPairs = [
  { symbol: "$SOL", icon: "S", chain: "SOL", price: 184.27, change: 4.82, volume: "$18.42M", high: "$186.91", low: "$175.20", vwap: "$181.44", contract: "So11111111111111111111111111111111111111112" },
  { symbol: "$JUP", icon: "J", chain: "SOL", price: 1.184, change: 8.16, volume: "$9.81M", high: "$1.21", low: "$1.07", vwap: "$1.14", contract: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" },
  { symbol: "$WIF", icon: "W", chain: "SOL", price: 2.846, change: 6.04, volume: "$12.55M", high: "$2.91", low: "$2.61", vwap: "$2.74", contract: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm" },
  { symbol: "$BONK", icon: "B", chain: "SOL", price: 0.0000324, change: 3.72, volume: "$7.22M", high: "$0.000033", low: "$0.000030", vwap: "$0.000031", contract: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6jwM1wSfcg2g" },
  { symbol: "$PYTH", icon: "P", chain: "SOL", price: 0.428, change: 2.31, volume: "$4.38M", high: "$0.441", low: "$0.405", vwap: "$0.419", contract: "HZ1JovNiVvGrGNiiYvEozEVgGap3Zw8B9wE9V7aR" }
];

let pairs = demoPairs;
let selectedPair = pairs[0];
let backendAuthenticated = false;
let backendState = null;
let liveMarket = false;

function formatPrice(price) {
  const value = Number(price);
  if (!Number.isFinite(value)) return "—";
  if (value < 0.001) return "$" + value.toFixed(7);
  if (value < 10) return "$" + value.toFixed(3);
  return "$" + value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatMoney(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return number < 0
    ? `-$${Math.abs(number).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : `$${number.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function getAddress(pair) {
  return pair.address || pair.contract || "";
}

function getPrice(pair) {
  return Number(pair.priceUsd ?? pair.price);
}

function getChange(pair) {
  return Number(pair.change5m ?? pair.change ?? 0);
}

function renderPairs() {
  const list = document.getElementById("pairList");
  list.replaceChildren();
  pairs.forEach((pair, index) => {
    const button = document.createElement("button");
    button.className = `pair ${pair === selectedPair ? "active" : ""}`;
    button.type = "button";
    button.dataset.index = String(index);

    const icon = document.createElement("div");
    icon.className = "mini-icon";
    icon.textContent = String(pair.symbol || "?").replace("$", "").slice(0, 1);

    const main = document.createElement("div");
    main.className = "pair-main";
    const symbol = document.createElement("strong");
    symbol.textContent = pair.symbol;
    const chain = document.createElement("span");
    chain.textContent = `${pair.chain || "SOL"} · ${liveMarket ? "5m" : "DEMO"}`;
    main.append(symbol, chain);

    const stats = document.createElement("div");
    stats.className = "pair-price";
    const price = document.createElement("strong");
    price.textContent = formatPrice(getPrice(pair));
    const change = document.createElement("span");
    const changeValue = getChange(pair);
    change.textContent = `${changeValue >= 0 ? "+" : ""}${changeValue.toFixed(2)}%`;
    change.classList.toggle("positive", changeValue >= 0);
    if (changeValue < 0) change.style.color = "var(--red)";
    stats.append(price, change);
    button.append(icon, main, stats);
    button.addEventListener("click", () => selectPair(pair));
    list.append(button);
  });
}

function updateRugCheck(pair) {
  const rug = pair.rug;
  const safe = rug?.verified === true;
  const score = safe ? 100 : rug ? 0 : null;
  document.getElementById("scoreText").textContent = score === null ? "—" : String(score);
  document.getElementById("rugScore").textContent = score === null
    ? "DEMO · UNVERIFIED"
    : `${score} / 100`;
  document.getElementById("scoreRing").style.borderColor = safe ? "var(--green)" : "var(--red)";
  const labels = [
    ["Liquidity lock", rug?.lockedLiquidityPct >= 80 ? `${rug.lockedLiquidityPct.toFixed(1)}% locked` : "Not verified"],
    ["Largest holder", rug?.largestHolderPct > 0 ? `${rug.largestHolderPct.toFixed(2)}% of supply` : "Not verified"],
    ["Authorities", rug?.authoritiesRevoked ? "Mint and freeze revoked" : "Not verified"],
    ["Risk findings", rug?.risks?.length ? rug.risks.join(", ") : (safe ? "No high-risk findings" : "Not verified")]
  ];
  document.querySelectorAll("#rugItems > div").forEach((row, index) => {
    const [label, detail] = labels[index];
    row.querySelector(".check").textContent = safe ? "✓" : "!";
    row.querySelector(".check").classList.toggle("unsafe", !safe);
    row.querySelector("p").firstChild.textContent = label;
    row.querySelector("small").textContent = detail;
  });
}

function selectPair(pair) {
  selectedPair = pair;
  const price = getPrice(pair);
  const change = getChange(pair);
  document.getElementById("symbol").textContent = pair.symbol;
  document.getElementById("tokenIcon").textContent = String(pair.symbol || "?").replace("$", "").slice(0, 1);
  document.getElementById("contract").textContent = getAddress(pair) || "Contract unavailable";
  document.getElementById("livePrice").textContent = formatPrice(price);
  document.getElementById("liveChange").textContent = `${change >= 0 ? "+" : ""}${change.toFixed(2)}%`;
  document.getElementById("liveChange").classList.toggle("positive", change >= 0);
  document.getElementById("volume").textContent = pair.volume5mUsd
    ? formatMoney(pair.volume5mUsd)
    : pair.volume || "—";
  document.getElementById("high").textContent = pair.high || "—";
  document.getElementById("low").textContent = pair.low || "—";
  document.getElementById("vwap").textContent = pair.vwap || "—";
  updateRugCheck(pair);
  renderPairs();
  drawChart();
}

function drawChart() {
  const canvas = document.getElementById("chart");
  const ctx = canvas.getContext("2d");
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  ctx.scale(dpr, dpr);
  const w = rect.width;
  const h = rect.height;
  ctx.clearRect(0, 0, w, h);

  ctx.strokeStyle = "#202426";
  ctx.lineWidth = 1;
  for (let i = 1; i < 5; i++) {
    const y = i * h / 5;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
  }
  for (let i = 1; i < 8; i++) {
    const x = i * w / 8;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
  }

  const seed = selectedPair.symbol.length * 17;
  const bars = 64;
  const gap = 3;
  const barW = (w - 20) / bars - gap;
  for (let i = 0; i < bars; i++) {
    const wave = Math.sin((i + seed) * 0.34) * 24;
    const trend = i * 1.15;
    const noise = ((i * 13 + seed) % 17) * 1.4;
    const barH = 28 + ((wave + trend + noise + 80) % 86);
    const x = 10 + i * ((w - 20) / bars);
    const y = h - barH - 20;
    ctx.fillStyle = i > bars - 14 ? "#56d36d" : (i % 7 === 0 ? "#9fb45d" : "#6b9d78");
    ctx.globalAlpha = i > bars - 14 ? 0.9 : 0.42;
    ctx.fillRect(x, y, barW, barH);
  }
  ctx.globalAlpha = 1;

  ctx.beginPath();
  ctx.strokeStyle = "#71a8bc";
  ctx.lineWidth = 1.5;
  for (let i = 0; i < 90; i++) {
    const x = i * w / 89;
    const y = h * 0.64 - i * 0.62 + Math.sin(i * 0.23 + seed) * 8;
    if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  }
  ctx.stroke();
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = "#e8c66a";
  ctx.beginPath();
  ctx.moveTo(0, h * 0.35); ctx.lineTo(w, h * 0.35); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = "#e8c66a";
  ctx.font = "9px Inter, Arial";
  ctx.fillText("ILLUSTRATIVE", w - 80, h * 0.35 - 6);
}

async function apiRequest(url, options = {}) {
  const apiBase = String(document.querySelector('meta[name="lotus-api-base"]')?.content || "").replace(/\/$/, "");
  const response = await fetch(apiBase ? `${apiBase}${url}` : url, {
    ...options,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...options.headers }
  });
  const contentType = response.headers.get("content-type") || "";
  const body = contentType.includes("application/json") ? await response.json() : null;
  if (!response.ok) throw new Error(body?.error || `Backend request failed (${response.status})`);
  if (!body) throw new Error("Backend returned an invalid response");
  return body;
}

function renderFills(fills = []) {
  const log = document.getElementById("fillLog");
  log.replaceChildren();
  document.getElementById("fillCount").textContent = `${fills.length} FILL${fills.length === 1 ? "" : "S"}`;
  document.getElementById("logEmpty").hidden = fills.length > 0;
  fills.slice(0, 6).forEach(fill => {
    const row = document.createElement("div");
    row.className = "fill-row";
    const action = document.createElement("strong");
    action.textContent = fill.action;
    if (fill.action === "SELL") action.style.color = "var(--red)";
    const details = document.createElement("span");
    details.textContent = `${fill.symbol || fill.address.slice(0, 6)} · ${new Date(fill.createdAt).toLocaleTimeString()}`;
    const total = document.createElement("b");
    total.textContent = fill.pnlUsd === undefined ? formatMoney(fill.inputUsd) : formatMoney(fill.pnlUsd);
    row.append(action, details, total);
    log.append(row);
  });
}

function renderBotState(status) {
  backendState = status;
  backendAuthenticated = true;
  const connected = status.configured && status.liveEnabled;
  document.getElementById("networkLabel").textContent = "SOLANA MAINNET";
  document.getElementById("backendStatus").textContent = status.botEnabled ? "BOT ACTIVE" : (connected ? "BOT READY" : "LIVE LOCKED");
  document.getElementById("botButtonLabel").textContent = status.botEnabled
    ? "STOP AI BOT"
    : (connected ? "START AI BOT" : (status.configured ? "ENABLE LIVE IN RENDER" : "SETUP REQUIRED"));
  document.getElementById("botToggle").disabled = !connected && !status.botEnabled;
  document.getElementById("connectButton").textContent = "CONNECTED";
  document.getElementById("connectButtonSecondary").textContent = "CONNECTED";

  const reason = status.botEnabled
    ? "AI bot running · server risk guards active"
    : (status.configured
      ? (status.liveEnabled ? "Ready · start the AI bot" : "Set LIVE_TRADING_ENABLED=true in Render")
      : `Missing: ${status.missing.join(", ")}`);
  document.getElementById("stopStatus").textContent = reason;
  document.getElementById("positionPct").textContent = connected ? "CONFIGURED" : "NOT CONFIGURED";
  document.getElementById("positionValue").textContent = connected ? `≤ ${formatMoney(status.limits.maxPositionUsd)}` : "LIVE TRADING LOCKED";
  document.getElementById("tokenAmount").textContent = connected
    ? `Total cap ${formatMoney(status.limits.maxTotalExposureUsd)}`
    : "Set caps in Render";
  document.getElementById("openExposure").textContent = formatMoney(
    status.positions.reduce((total, position) => total + position.entryUsd, 0)
  );
  document.getElementById("realizedPnl").textContent = formatMoney(status.dailyPnlUsd);
  document.getElementById("equity").textContent = status.walletBalances
    ? `${status.walletBalances.sol.toFixed(3)} SOL`
    : "—";
  document.getElementById("availableBalance").textContent = status.walletBalances
    ? formatMoney(status.walletBalances.usdc)
    : "—";
  document.getElementById("equityNote").textContent = `Dedicated wallet ${status.wallet || "not configured"}`;
  renderFills(status.fills);
}

async function refreshState() {
  try {
    const status = await apiRequest("/api/state");
    renderBotState(status);
    return true;
  } catch (error) {
    if (error.message.includes("Authentication required")) {
      backendAuthenticated = false;
      backendState = null;
      document.getElementById("networkLabel").textContent = "DEMO MODE";
      document.getElementById("backendStatus").textContent = "BOT OFF";
      document.getElementById("botButtonLabel").textContent = "CONNECT FIRST";
      document.getElementById("botToggle").disabled = true;
      document.getElementById("connectButton").textContent = "CONNECT";
      document.getElementById("connectButtonSecondary").textContent = "CONNECT";
    }
    return false;
  }
}

async function refreshMarket() {
  try {
    const result = await apiRequest("/api/market");
    if (!Array.isArray(result.pairs) || result.pairs.length === 0) throw new Error("No live market data");
    pairs = result.pairs.map(pair => ({ ...pair, symbol: `$${pair.symbol}`, chain: "SOL" }));
    liveMarket = true;
    const currentAddress = getAddress(selectedPair);
    selectedPair = pairs.find(pair => getAddress(pair) === currentAddress) || pairs[0];
    document.getElementById("networkLabel").textContent = "LIVE MARKET · SOL";
    document.getElementById("volume").previousElementSibling.textContent = "5m volume";
    selectPair(selectedPair);
  } catch {
    if (!liveMarket) {
      pairs = demoPairs;
      selectedPair = pairs[0];
      document.getElementById("networkLabel").textContent = "DEMO MODE";
      renderPairs();
      selectPair(selectedPair);
    }
  }
}

const loginDialog = document.getElementById("loginDialog");
const loginForm = document.getElementById("loginForm");
const openLogin = () => {
  if (!loginDialog.open) loginDialog.showModal();
  document.getElementById("dashboardPassword").focus();
};

document.getElementById("connectButton").addEventListener("click", openLogin);
document.getElementById("connectButtonSecondary").addEventListener("click", openLogin);
document.getElementById("cancelLogin").addEventListener("click", () => loginDialog.close());
loginForm.addEventListener("submit", async event => {
  event.preventDefault();
  const errorLabel = document.getElementById("loginError");
  errorLabel.textContent = "";
  try {
    await apiRequest("/api/login", {
      method: "POST",
      body: JSON.stringify({ password: document.getElementById("dashboardPassword").value })
    });
    document.getElementById("dashboardPassword").value = "";
    loginDialog.close();
    await refreshState();
  } catch (error) {
    errorLabel.textContent = error.message;
  }
});

document.getElementById("botToggle").addEventListener("click", async () => {
  if (!backendAuthenticated || !backendState?.configured) return;
  const action = backendState.botEnabled ? "stop" : "start";
  try {
    const status = await apiRequest("/api/bot", {
      method: "POST",
      body: JSON.stringify({ action })
    });
    renderBotState(status);
  } catch (error) {
    document.getElementById("stopStatus").textContent = error.message;
  }
});

document.getElementById("refreshScanner").addEventListener("click", async event => {
  event.currentTarget.style.transform = "rotate(180deg)";
  setTimeout(() => event.currentTarget.style.transform = "", 220);
  await refreshMarket();
});

document.querySelectorAll(".tab").forEach(tab => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach(item => item.classList.remove("active"));
    tab.classList.add("active");
  });
});

renderPairs();
selectPair(selectedPair);
void refreshState();
void refreshMarket();
window.addEventListener("resize", drawChart);
setInterval(() => {
  void refreshMarket();
  if (backendAuthenticated) void refreshState();
}, 60_000);
