const pairs = [
  { symbol: "$SOL", icon: "S", chain: "SOL", price: 184.27, change: 4.82, volume: "$18.42M", high: "$186.91", low: "$175.20", vwap: "$181.44", contract: "So11111111111111111111111111111111111111112", score: 92 },
  { symbol: "$JUP", icon: "J", chain: "SOL", price: 1.184, change: 8.16, volume: "$9.81M", high: "$1.21", low: "$1.07", vwap: "$1.14", contract: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", score: 88 },
  { symbol: "$WIF", icon: "W", chain: "SOL", price: 2.846, change: 6.04, volume: "$12.55M", high: "$2.91", low: "$2.61", vwap: "$2.74", contract: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", score: 84 },
  { symbol: "$BONK", icon: "B", chain: "SOL", price: 0.0000324, change: 3.72, volume: "$7.22M", high: "$0.000033", low: "$0.000030", vwap: "$0.000031", contract: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6jwM1wSfcg2g", score: 79 },
  { symbol: "$PYTH", icon: "P", chain: "SOL", price: 0.428, change: 2.31, volume: "$4.38M", high: "$0.441", low: "$0.405", vwap: "$0.419", contract: "HZ1JovNiVvGrGNiiYvEozEVgGap3Zw8B9wE9V7aR", score: 91 }
];

let selectedPair = pairs[0];
let positionSize = 620.41;
let positionOpen = false;
let fillCount = 0;
let equity = 24816.42;

function formatPrice(price) {
  if (price < 0.001) return "$" + price.toFixed(7);
  if (price < 10) return "$" + price.toFixed(3);
  return "$" + price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function renderPairs() {
  const list = document.getElementById("pairList");
  list.innerHTML = pairs.map((pair, index) => `
    <button class="pair ${pair.symbol === selectedPair.symbol ? "active" : ""}" data-index="${index}">
      <div class="mini-icon">${pair.icon}</div>
      <div class="pair-main"><strong>${pair.symbol}</strong><span>${pair.chain} · 24h</span></div>
      <div class="pair-price"><strong>${formatPrice(pair.price)}</strong><span class="positive">+${pair.change.toFixed(2)}%</span></div>
    </button>
  `).join("");
  list.querySelectorAll(".pair").forEach(button => {
    button.addEventListener("click", () => selectPair(pairs[Number(button.dataset.index)]));
  });
}

function selectPair(pair) {
  selectedPair = pair;
  document.getElementById("symbol").textContent = pair.symbol;
  document.getElementById("tokenIcon").textContent = pair.icon;
  document.getElementById("contract").textContent = pair.contract;
  document.getElementById("livePrice").textContent = formatPrice(pair.price);
  document.getElementById("liveChange").textContent = `+${pair.change.toFixed(2)}%`;
  document.getElementById("volume").textContent = pair.volume;
  document.getElementById("high").textContent = pair.high;
  document.getElementById("low").textContent = pair.low;
  document.getElementById("vwap").textContent = pair.vwap;
  document.getElementById("scoreText").textContent = pair.score;
  document.getElementById("rugScore").textContent = `${pair.score} / 100`;
  renderPairs();
  drawChart();
  updateSize(document.querySelector(".size-button.active"));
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
  const points = [];
  for (let i = 0; i < 90; i++) {
    const x = i * w / 89;
    const y = h * 0.64 - i * 0.62 + Math.sin(i * 0.23 + seed) * 8;
    points.push([x, y]);
  }
  points.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]));
  ctx.stroke();

  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = "#e8c66a";
  ctx.beginPath();
  ctx.moveTo(0, h * 0.35); ctx.lineTo(w, h * 0.35); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = "#e8c66a";
  ctx.font = "9px Inter, Arial";
  ctx.fillText("RESISTANCE", w - 78, h * 0.35 - 6);
}

function updateSize(button) {
  document.querySelectorAll(".size-button").forEach(b => b.classList.remove("active"));
  button.classList.add("active");
  const percent = Number(button.dataset.size);
  positionSize = equity * percent / 100;
  document.getElementById("positionPct").textContent = `${percent}% of equity`;
  document.getElementById("positionValue").textContent = `$${positionSize.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  document.getElementById("buyTotal").textContent = `$${positionSize.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const amount = positionSize / selectedPair.price;
  document.getElementById("tokenAmount").textContent = `≈ ${amount.toFixed(amount < 1 ? 4 : 3)} ${selectedPair.symbol.replace("$", "")}`;
}

document.querySelectorAll(".size-button").forEach(button => {
  button.addEventListener("click", () => updateSize(button));
});

document.getElementById("buyButton").addEventListener("click", () => {
  if (positionOpen) return;
  positionOpen = true;
  fillCount++;
  document.getElementById("fillCount").textContent = `${fillCount} FILL${fillCount === 1 ? "" : "S"}`;
  document.getElementById("logEmpty").hidden = true;
  document.getElementById("fillLog").insertAdjacentHTML("afterbegin", `
    <div class="fill-row"><strong>BUY</strong><span>${selectedPair.symbol} · ${formatPrice(selectedPair.price)}</span><b>$${positionSize.toFixed(2)}</b></div>
  `);
  document.getElementById("buyButton").disabled = true;
  document.getElementById("buyButton").style.opacity = ".55";
  document.getElementById("sellButton").disabled = false;
  document.getElementById("stopStatus").textContent = "Armed · -12.0%";
});

document.getElementById("sellButton").addEventListener("click", () => {
  if (!positionOpen) return;
  positionOpen = false;
  fillCount++;
  document.getElementById("fillCount").textContent = `${fillCount} FILLS`;
  document.getElementById("fillLog").insertAdjacentHTML("afterbegin", `
    <div class="fill-row"><strong style="color:var(--red)">SELL</strong><span>${selectedPair.symbol} · ${formatPrice(selectedPair.price)}</span><b>$${positionSize.toFixed(2)}</b></div>
  `);
  document.getElementById("buyButton").disabled = false;
  document.getElementById("buyButton").style.opacity = "1";
  document.getElementById("sellButton").disabled = true;
  document.getElementById("stopStatus").textContent = "No position";
});

document.getElementById("refreshScanner").addEventListener("click", event => {
  event.currentTarget.style.transform = "rotate(180deg)";
  setTimeout(() => event.currentTarget.style.transform = "", 220);
  drawChart();
});

document.querySelectorAll(".tab").forEach(tab => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach(t => t.classList.remove("active"));
    tab.classList.add("active");
  });
});

renderPairs();
drawChart();
window.addEventListener("resize", drawChart);
