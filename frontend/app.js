/* PricePulse frontend — vanilla JS SPA on top of the FastAPI ML API.
   Screens: welcome, home, details, compare, predict, alerts, about. */
"use strict";

/* ------------------------------------------------------------ helpers */
const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

const fmtNum = (n) => Number(n).toLocaleString("en-US");
const fmtMoney = (n) => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtPct = (n) => (n > 0 ? "+" : "") + Number(n).toFixed(1) + "%";
const esc = (s) => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const changeClass = (pct) => (pct > 0.05 ? "up" : pct < -0.05 ? "down" : "flat");
const PALETTE = ["#A78BFA", "#22D3EE", "#F472B6", "#FACC15", "#34D399"];

async function api(path) {
  const r = await fetch(path);
  if (!r.ok) {
    let detail = "Request failed (" + r.status + ")";
    try { detail = (await r.json()).detail || detail; } catch (e) { /* keep default */ }
    const err = new Error(detail);
    err.status = r.status;
    throw err;
  }
  return r.json();
}

function animateValue(el, target, formatter, duration) {
  if (!el) return;
  const dur = duration || 950;
  const start = performance.now();
  function frame(now) {
    const t = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - t, 3);
    el.textContent = formatter(target * eased);
    if (t < 1) requestAnimationFrame(frame);
    else el.textContent = formatter(target);
  }
  requestAnimationFrame(frame);
}

/* ------------------------------------------------------------ charts */
Chart.defaults.color = "#C6C4DE";
Chart.defaults.font.family = "system-ui, -apple-system, 'Segoe UI', sans-serif";
Chart.defaults.borderColor = "rgba(59,45,102,0.5)";

/* Stitch chart stroke: deep violet -> white horizontal gradient. */
function historyStroke(c) {
  const area = c.chart.chartArea;
  if (!area) return "#7C3AED";
  const g = c.chart.ctx.createLinearGradient(area.left, 0, area.right, 0);
  g.addColorStop(0, "#6D28D9");
  g.addColorStop(1, "#FFFFFF");
  return g;
}

const charts = {};
function makeChart(canvasId, config) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return null;
  if (charts[canvasId]) charts[canvasId].destroy();
  charts[canvasId] = new Chart(canvas.getContext("2d"), config);
  return charts[canvasId];
}

function lineGradient(ctx, color) {
  const g = ctx.createLinearGradient(0, 0, 0, ctx.canvas.height || 300);
  g.addColorStop(0, color + "55");
  g.addColorStop(1, color + "00");
  return g;
}

function baseLineOptions(yTitle) {
  return {
    responsive: true, maintainAspectRatio: false,
    interaction: { mode: "index", intersect: false },
    plugins: {
      legend: { labels: { usePointStyle: true, boxWidth: 7 } },
      tooltip: {
        backgroundColor: "rgba(23,18,51,0.95)", borderColor: "rgba(167,139,250,0.4)",
        borderWidth: 1, titleColor: "#fff", bodyColor: "#EDE9FE", padding: 10,
        callbacks: { label: (c) => " " + c.dataset.label + ": " + fmtMoney(c.parsed.y) },
      },
    },
    scales: {
      x: { ticks: { maxTicksLimit: 9, maxRotation: 0 }, grid: { display: false } },
      y: {
        title: { display: !!yTitle, text: yTitle || "" },
        ticks: { callback: (v) => "$" + v, font: { family: "ui-monospace, Menlo, monospace", size: 11 } },
        grid: { color: "rgba(59,45,102,0.45)", borderDash: [4, 4] },
      },
    },
  };
}

/* ------------------------------------------------------------ state */
let PRODUCTS = [];
let SUMMARY = null;
const historyCache = {};

async function getHistory(productKey) {
  if (!historyCache[productKey]) {
    historyCache[productKey] = await api("/history?product_key=" + productKey);
  }
  return historyCache[productKey];
}

/* ------------------------------------------------------------ navigation */
const inited = {};
function showScreen(name) {
  $$(".screen").forEach((s) => s.classList.toggle("active", s.id === "screen-" + name));
  $$("#mainNav .nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.nav === name));
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (!inited[name]) {
    inited[name] = true;
    const init = SCREEN_INIT[name];
    if (init) init();
  }
  if (location.hash !== "#" + name) history.replaceState(null, "", "#" + name);
}
document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-nav]");
  if (t) showScreen(t.dataset.nav);
});

/* ------------------------------------------------------------ product picker */
/* Search box + native select (synced) + dropdown + selected chip,
   fed by the cached /products list. product_key is always handled as a
   string — the keys are 64-bit hashes that exceed JS safe integers. */
const pickerSelects = [];
function refreshPickerSelects() {
  pickerSelects.forEach((sel) => {
    const current = sel.value;
    sel.innerHTML = '<option value="">Select a product...</option>' + PRODUCTS.map((p) =>
      '<option value="' + esc(String(p.product_key)) + '">' + esc(p.name || ("Product " + p.product_key)) + "</option>"
    ).join("");
    if (current) sel.value = current;
  });
}

function createPicker(container, opts) {
  const options = Object.assign({ placeholder: "Type part of a product name or brand...", onSelect: null, keepSelection: true, selectOnly: false, searchLabel: "Search product", selectLabel: "Select product" }, opts || {});
  if (options.selectOnly) container.classList.add("picker-select-only");
  container.innerHTML =
    '<div class="picker-grid">' +
    (options.selectOnly ? "" :
      '<label class="field"><span class="field-label">' + esc(options.searchLabel) + '</span>' +
      '<span class="input-wrap">' +
      '<svg class="input-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></svg>' +
      '<input type="text" placeholder="' + esc(options.placeholder) + '" autocomplete="off">' +
      "</span></label>") +
    '<label class="field"><span class="field-label">' + esc(options.selectLabel) + '</span>' +
    '<select class="picker-select"><option value="">Select a product...</option></select></label>' +
    "</div>" +
    '<div class="picker-results"></div>' +
    '<div class="picker-selected hidden"></div>';
  const input = $("input", container);
  const select = $(".picker-select", container);
  const results = $(".picker-results", container);
  const selectedBox = $(".picker-selected", container);
  let selected = null;
  pickerSelects.push(select);
  if (PRODUCTS.length) refreshPickerSelects();

  function choose(p) {
    selected = p;
    if (select) select.value = p ? String(p.product_key) : "";
    if (input) input.value = "";
    results.classList.remove("open");
    renderSelected();
    if (options.onSelect) options.onSelect(p);
  }

  if (select) {
    select.addEventListener("change", () => {
      const p = PRODUCTS.find((x) => String(x.product_key) === select.value);
      if (p) choose(p);
    });
  }

  function renderResults() {
    const q = input.value.trim().toLowerCase();
    const matches = PRODUCTS.filter((p) =>
      !q || (p.name && p.name.toLowerCase().includes(q)) || (p.brand_name || "").toLowerCase().includes(q)
    ).slice(0, 40);
    if (!matches.length) {
      results.innerHTML = '<div class="result-empty">No product matches that search.</div>';
    } else {
      results.innerHTML = matches.map((p) =>
        '<button class="result-row" data-key="' + p.product_key + '">' +
        '<span class="result-name">' + esc(p.name || ("Product " + p.product_key)) + "</span>" +
        '<span class="result-brand">' + esc(p.brand_name) + "</span>" +
        '<span class="result-price">' + fmtMoney(p.last_price) + "</span></button>"
      ).join("");
    }
    results.classList.add("open");
  }

  function renderSelected() {
    if (selected && options.keepSelection) {
      selectedBox.innerHTML =
        '<span class="result-name">' + esc(selected.name || ("Product " + selected.product_key)) + "</span>" +
        '<span class="result-brand">' + esc(selected.brand_name) + " · " + fmtMoney(selected.last_price) + "</span>" +
        '<button class="clear-btn" type="button">Change</button>';
      selectedBox.classList.remove("hidden");
      $(".clear-btn", selectedBox).addEventListener("click", () => {
        clearSelection();
        if (input) input.focus();
      });
    } else {
      selectedBox.classList.add("hidden");
      selectedBox.innerHTML = "";
    }
  }

  function clearSelection() {
    selected = null;
    if (input) input.value = "";
    if (select) select.value = "";
    renderSelected();
    if (options.onSelect) options.onSelect(null);
  }

  if (input) {
    input.addEventListener("focus", renderResults);
    input.addEventListener("input", renderResults);
    input.addEventListener("click", renderResults);
  }
  results.addEventListener("click", (e) => {
    const row = e.target.closest("[data-key]");
    if (!row) return;
    const p = PRODUCTS.find((x) => String(x.product_key) === row.dataset.key);
    if (!p) return;
    choose(p);
  });
  document.addEventListener("click", (e) => {
    if (!container.contains(e.target)) results.classList.remove("open");
  });

  return {
    getSelected: () => selected,
    setSelected: (p) => {
      selected = p;
      if (select) select.value = p ? String(p.product_key) : "";
      renderSelected();
      if (options.onSelect) options.onSelect(p);
    },
    clear: clearSelection,
  };
}

/* ------------------------------------------------------------ HOME */
async function initHome() {
  try {
    SUMMARY = await api("/summary");
  } catch (e) {
    $("#statProducts").textContent = "API offline";
    return;
  }
  animateValue($("#statProducts"), SUMMARY.products, (v) => fmtNum(Math.round(v)));
  animateValue($("#statRecords"), SUMMARY.records, (v) => fmtNum(Math.round(v)));
  animateValue($("#statMedian"), SUMMARY.median_price, (v) => fmtMoney(v));
  animateValue($("#statSnapshots"), SUMMARY.snapshots, (v) => Math.round(v) + " weeks");
  $("#statBrands").textContent = fmtNum(SUMMARY.brands);
  $("#statRange").textContent = SUMMARY.date_min + " to " + SUMMARY.date_max;
  $("#heroProducts").textContent = fmtNum(SUMMARY.products);
  $("#heroSnapshots").textContent = SUMMARY.snapshots;

  // About page fills
  const fills = {
    products: fmtNum(SUMMARY.products), records: fmtNum(SUMMARY.records),
    snapshots: SUMMARY.snapshots, sellers: fmtNum(SUMMARY.sellers),
    synthetic: SUMMARY.synthetic_pct, outliers: fmtNum(SUMMARY.outliers),
    datemax: SUMMARY.date_max,
  };
  $$("[data-fill]").forEach((el) => {
    const v = fills[el.dataset.fill];
    if (v !== undefined && v !== null) el.textContent = v;
  });

  renderMovers(SUMMARY.top_movers || []);
  initHomeSelect();
}

/* Home: native product select + selected-product summary (Stitch layout). */
let homeSelected = null;
function initHomeSelect() {
  const sel = $("#homeSelect");
  if (!sel || sel.dataset.ready) return;
  sel.dataset.ready = "1";
  sel.innerHTML = '<option value="">Select a product...</option>' + PRODUCTS.map((p) =>
    '<option value="' + esc(String(p.product_key)) + '">' + esc(p.name || ("Product " + p.product_key)) + "</option>"
  ).join("");
  sel.addEventListener("change", () => {
    const p = PRODUCTS.find((x) => String(x.product_key) === sel.value);
    if (p) renderHomeSelection(p);
  });
  $("#homeDetailsLink").addEventListener("click", () => {
    if (homeSelected && pickers.details) { pickers.details.setSelected(homeSelected); showScreen("details"); }
  });
  if (PRODUCTS.length) renderHomeSelection(PRODUCTS[0]);
}

async function renderHomeSelection(product) {
  homeSelected = product;
  const sel = $("#homeSelect");
  if (sel) sel.value = String(product.product_key);
  $("#homeEmpty").classList.add("hidden");
  $("#homeSummary").classList.remove("hidden");
  $("#homeProductName").textContent = product.name || ("Product " + product.product_key);
  let data;
  try {
    data = await getHistory(product.product_key);
  } catch (e) {
    $("#homeProductName").textContent = "Could not load this product: " + e.message;
    return;
  }
  const rows = data.history;
  const prices = rows.map((r) => r.price);
  const first = prices[0], last = prices[prices.length - 1];
  const min = Math.min.apply(null, prices);
  const minDate = rows[prices.indexOf(min)].date;
  const change = first > 0 ? (last - first) / first * 100 : 0;
  $("#hsLast").textContent = fmtMoney(last);
  $("#hsLastNote").textContent = "Snapshot: " + rows[rows.length - 1].date;
  $("#hsMin").textContent = fmtMoney(min);
  $("#hsMinNote").textContent = "Observed: " + minDate;
  const hsChange = $("#hsChange");
  hsChange.textContent = fmtPct(change);
  hsChange.className = "stat-value " + changeClass(change);
  $("#hsChangeNote").textContent = (change < 0 ? "-" : "+") + fmtMoney(Math.abs(last - first)) + " from " + fmtMoney(first);
  $("#homeChartSub").textContent = (data.name || product.name || "") + " · " + rows.length +
    " weekly snapshots (" + rows[0].date + " – " + rows[rows.length - 1].date + ")";
  makeChart("homeChart", {
    type: "line",
    data: {
      labels: rows.map((r) => r.date),
      datasets: [{
        label: "Price", data: prices, borderColor: historyStroke, borderWidth: 3,
        pointRadius: 2.5, pointBackgroundColor: "#D2BBFF", tension: 0.3, fill: true,
        backgroundColor: (c) => lineGradient(c.chart.ctx, "#6D28D9"),
      }],
    },
    options: baseLineOptions(""),
  });
}

function renderMovers(movers) {
  const grid = $("#moversGrid");
  if (!movers.length) { grid.innerHTML = '<div class="loading">No movers available.</div>'; return; }
  grid.innerHTML = movers.map((m, i) =>
    '<article class="mover-card" data-mover="' + m.product_key + '">' +
    '<div class="mover-name">' + esc(m.name || ("Product " + m.product_key)) + "</div>" +
    '<div class="mover-brand">' + esc(m.brand_name) + "</div>" +
    '<div class="mover-spark"><canvas id="spark-' + i + '"></canvas></div>' +
    '<div class="mover-foot"><span class="mover-price">' + fmtMoney(m.last_price) + "</span>" +
    '<span class="mover-change ' + changeClass(m.change_pct) + '">' + fmtPct(m.change_pct) + "</span></div></article>"
  ).join("");
  movers.forEach(async (m, i) => {
    try {
      const h = await getHistory(m.product_key);
      const canvas = document.getElementById("spark-" + i);
      if (!canvas) return;
      const color = m.change_pct >= 0 ? "#F472B6" : "#34D399";
      makeChart("spark-" + i, {
        type: "line",
        data: {
          labels: h.history.map((d) => d.date),
          datasets: [{
            data: h.history.map((d) => d.price),
            borderColor: color, borderWidth: 2, pointRadius: 0, tension: 0.35, fill: true,
            backgroundColor: (c) => lineGradient(c.chart.ctx, color === "#F472B6" ? "#F472B6" : "#34D399"),
          }],
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false }, tooltip: { enabled: false } },
          scales: { x: { display: false }, y: { display: false } },
          events: [],
        },
      });
    } catch (e) { /* sparkline is decorative — skip on failure */ }
  });
  grid.addEventListener("click", (e) => {
    const card = e.target.closest("[data-mover]");
    if (!card) return;
    const p = PRODUCTS.find((x) => String(x.product_key) === card.dataset.mover);
    if (p && pickers.details) { pickers.details.setSelected(p); showScreen("details"); }
  });
}

/* Home live search */
function initHomeSearch() {
  const input = $("#homeSearch");
  const box = $("#homeResults");
  input.addEventListener("input", () => {
    const q = input.value.trim().toLowerCase();
    if (!q) { box.innerHTML = ""; return; }
    const matches = PRODUCTS.filter((p) =>
      (p.name && p.name.toLowerCase().includes(q)) || (p.brand_name || "").toLowerCase().includes(q)
    ).slice(0, 15);
    box.innerHTML = matches.length
      ? matches.map((p) =>
          '<button class="result-row" data-key="' + p.product_key + '">' +
          '<span class="result-name">' + esc(p.name || ("Product " + p.product_key)) + "</span>" +
          '<span class="result-brand">' + esc(p.brand_name) + " · " + p.snapshots + " snapshots</span>" +
          '<span class="result-price">' + fmtMoney(p.last_price) + "</span></button>").join("")
      : '<div class="result-empty">No product matches that search.</div>';
  });
  box.addEventListener("click", (e) => {
    const row = e.target.closest("[data-key]");
    if (!row) return;
    const p = PRODUCTS.find((x) => String(x.product_key) === row.dataset.key);
    if (p) { renderHomeSelection(p); box.innerHTML = ""; input.value = ""; }
  });
}

/* ------------------------------------------------------------ DETAILS */
async function renderDetails(product) {
  const body = $("#detailsBody");
  const empty = $("#detailsEmpty");
  if (!product) { body.classList.add("hidden"); empty.classList.remove("hidden"); return; }
  empty.classList.add("hidden");
  body.classList.remove("hidden");
  $("#detailsName").textContent = "Loading...";
  let data;
  try {
    data = await getHistory(product.product_key);
  } catch (e) {
    $("#detailsName").textContent = "Could not load this product: " + e.message;
    return;
  }
  const rows = data.history;
  const prices = rows.map((r) => r.price);
  const first = prices[0], last = prices[prices.length - 1];
  const change = first > 0 ? (last - first) / first * 100 : 0;
  $("#detailsName").textContent = data.name || product.name || ("Product " + product.product_key);
  $("#detailsMeta").innerHTML =
    "Brand: <strong>" + esc(data.brand_name) + "</strong>" +
    (data.asin ? " · ASIN: " + esc(data.asin) : "") +
    (data.url ? ' · <a href="' + esc(data.url) + '" target="_blank" rel="noopener">Amazon link</a>' : "") +
    " · " + rows.length + " snapshots · " + rows[0].date + " to " + rows[rows.length - 1].date;
  const min = Math.min.apply(null, prices);
  const max = Math.max.apply(null, prices);
  $("#dLast").textContent = fmtMoney(last);
  $("#dLastNote").textContent = "Snapshot: " + rows[rows.length - 1].date;
  $("#dMin").textContent = fmtMoney(min);
  $("#dMinNote").textContent = "Observed: " + rows[prices.indexOf(min)].date;
  $("#dMax").textContent = fmtMoney(max);
  $("#dMaxNote").textContent = "Observed: " + rows[prices.indexOf(max)].date;
  $("#dAvg").textContent = fmtMoney(prices.reduce((a, b) => a + b, 0) / prices.length);
  $("#dAvgNote").textContent = "Across " + rows.length + " snapshots";
  const dChange = $("#dChange");
  dChange.textContent = fmtPct(change);
  dChange.className = "stat-value " + changeClass(change);
  $("#detailsChartSub").textContent = (data.name || product.name || "") + " · Weekly observations";
  $("#detailsTableNote").textContent = "Showing all " + rows.length + " weekly records";

  makeChart("detailsChart", {
    type: "line",
    data: {
      labels: rows.map((r) => r.date),
      datasets: [{
        label: "Price", data: prices, borderColor: historyStroke, borderWidth: 3,
        pointRadius: 2.5, pointBackgroundColor: "#D2BBFF", tension: 0.3, fill: true,
        backgroundColor: (c) => lineGradient(c.chart.ctx, "#6D28D9"),
      }],
    },
    options: baseLineOptions("Price ($)"),
  });

  $("#detailsTable").innerHTML = rows.slice().reverse().map((r, i, arr) => {
    const prev = arr[i + 1];
    const week = rows.length - i;
    let chg = '<span class="flat">—</span>';
    if (prev) {
      const pct = prev.price > 0 ? (r.price - prev.price) / prev.price * 100 : 0;
      chg = '<span class="' + changeClass(pct) + '">' + fmtPct(pct) + "</span>";
    }
    return "<tr><td>" + r.date + "</td><td>W" + week + '</td><td class="num">' + fmtMoney(r.price) + '</td><td class="num">' + chg + "</td></tr>";
  }).join("");
}

/* ------------------------------------------------------------ COMPARE */
const compareList = []; // [{product, data}]
async function renderCompare() {
  const empty = $("#compareEmpty");
  const chips = $("#compareChips");
  const count = $("#compareCount");
  if (count) count.textContent = "Selected products (" + compareList.length + " of 4)";
  chips.innerHTML = compareList.map((c, i) =>
    '<span class="chip" style="border-color:' + PALETTE[i] + '">' +
    '<span class="chip-dot" style="background:' + PALETTE[i] + '"></span>' +
    esc(c.product.name || ("Product " + c.product.product_key)) +
    '<button data-remove="' + i + '" aria-label="Remove">×</button></span>'
  ).join("");
  if (compareList.length < 2) {
    empty.classList.remove("hidden");
    empty.textContent = compareList.length === 0
      ? "Add at least 2 products to start comparing."
      : "Add one more product to start comparing.";
    if (charts.compareChart) charts.compareChart.destroy();
    $("#compareTable").innerHTML = "";
    return;
  }
  empty.classList.add("hidden");
  const allDates = Array.from(new Set(compareList.flatMap((c) => c.data.history.map((r) => r.date)))).sort();
  makeChart("compareChart", {
    type: "line",
    data: {
      labels: allDates,
      datasets: compareList.map((c, i) => {
        const byDate = {};
        c.data.history.forEach((r) => { byDate[r.date] = r.price; });
        return {
          label: (c.product.name || ("Product " + c.product.product_key)).slice(0, 42),
          data: allDates.map((d) => (d in byDate ? byDate[d] : null)),
          borderColor: PALETTE[i], backgroundColor: PALETTE[i], borderWidth: 2.4,
          pointRadius: 2, tension: 0.3, spanGaps: true,
        };
      }),
    },
    options: baseLineOptions("Price ($)"),
  });
  $("#compareTable").innerHTML = compareList.map((c) => {
    const prices = c.data.history.map((r) => r.price);
    const first = prices[0], last = prices[prices.length - 1];
    const avg = prices.reduce((a, b) => a + b, 0) / prices.length;
    const chg = first > 0 ? (last - first) / first * 100 : 0;
    return "<tr><td>" + esc(c.product.name || ("Product " + c.product.product_key)) +
      '</td><td class="num">' + fmtMoney(last) + '</td><td class="num">' + fmtMoney(Math.min.apply(null, prices)) +
      '</td><td class="num">' + fmtMoney(Math.max.apply(null, prices)) + '</td><td class="num">' + fmtMoney(avg) +
      '</td><td class="num"><span class="' + changeClass(chg) + '">' + fmtPct(chg) + "</span></td></tr>";
  }).join("");
}

/* ------------------------------------------------------------ PREDICT */
let predictHorizon = 7;
async function runPredict() {
  const picker = pickers.predict;
  const product = picker && picker.getSelected();
  const errBox = $("#predictError");
  const result = $("#predictResult");
  const empty = $("#predictEmpty");
  errBox.classList.add("hidden");
  if (!product) {
    errBox.textContent = "Pick a product first, then press Predict price.";
    errBox.classList.remove("hidden");
    return;
  }
  const btn = $("#predictBtn");
  btn.disabled = true;
  btn.textContent = "Predicting...";
  try {
    const [pred, hist] = await Promise.all([
      api("/predict?product_key=" + product.product_key + "&horizon=" + predictHorizon),
      getHistory(product.product_key),
    ]);
    empty.classList.add("hidden");
    result.classList.remove("hidden");
    $("#predValue").textContent = fmtMoney(pred.predicted_price);
    $("#predLabel").textContent = "Predicted price in " + pred.horizon_days + " days";
    const targetDate = new Date(pred.last_known_date + "T00:00:00");
    targetDate.setDate(targetDate.getDate() + pred.horizon_days);
    const targetStr = targetDate.toISOString().slice(0, 10);
    $("#predTarget").textContent = "Expected on " + targetStr + " (" + pred.horizon_days + "-day horizon)";
    $("#predLast").textContent = fmtMoney(pred.last_known_price);
    const chgEl = $("#predChange");
    const delta = pred.predicted_price - pred.last_known_price;
    chgEl.textContent = (delta > 0 ? "+" : delta < 0 ? "-" : "") + fmtMoney(Math.abs(delta)) + " (" + fmtPct(pred.change_pct) + ")";
    chgEl.className = changeClass(pred.change_pct);
    $("#predHorizon").textContent = pred.horizon_days + " days";
    const verdict = $("#predVerdict");
    verdict.classList.add("show");
    if (pred.change_pct < -0.05) {
      verdict.className = "verdict-pill show good";
      verdict.textContent = "Wait to buy · " + fmtPct(pred.change_pct) + " expected";
    } else if (pred.change_pct > 0.05) {
      verdict.className = "verdict-pill show warn";
      verdict.textContent = "Price expected to rise · " + fmtPct(pred.change_pct) + " expected";
    } else {
      verdict.className = "verdict-pill show neutral";
      verdict.textContent = "Price looks stable · " + fmtPct(pred.change_pct) + " expected";
    }
    $("#predictChartSub").textContent = (product.name || "") + " · Forecast extends to " + targetStr;

    const rows = hist.history;
    const labels = rows.map((r) => r.date).concat([targetStr]);
    makeChart("predictChart", {
      type: "line",
      data: {
        labels: labels,
        datasets: [
          {
            label: "Price history",
            data: rows.map((r) => r.price).concat([null]),
            borderColor: historyStroke, borderWidth: 3, pointRadius: 2.5,
            pointBackgroundColor: "#D2BBFF", tension: 0.3, fill: true,
            backgroundColor: (c) => lineGradient(c.chart.ctx, "#6D28D9"),
          },
          {
            label: "Forecast",
            data: rows.map((r, i) => (i === rows.length - 1 ? r.price : null)).concat([pred.predicted_price]),
            borderColor: "#F472B6", backgroundColor: "#F472B6", borderWidth: 2.6,
            borderDash: [7, 5], pointRadius: [0],
            pointBackgroundColor: "#F472B6", tension: 0.2, spanGaps: false,
          },
        ],
      },
      options: baseLineOptions("Price ($)"),
    });
    // make the forecast end point stand out
    const chart = charts.predictChart;
    if (chart) {
      chart.data.datasets[1].pointRadius = rows.map((r, i) => (i === rows.length - 1 ? 3 : 0)).concat([7]);
      chart.update();
    }
  } catch (e) {
    result.classList.add("hidden");
    errBox.textContent = e.status === 422
      ? "This product does not have enough history to forecast: " + e.message
      : "Prediction failed: " + e.message;
    errBox.classList.remove("hidden");
  } finally {
    btn.disabled = false;
    btn.textContent = "Predict price";
  }
}

/* ------------------------------------------------------------ ALERTS */
function runAlert() {
  const product = pickers.alerts && pickers.alerts.getSelected();
  const target = parseFloat($("#alertTarget").value);
  const box = $("#alertResult");
  const empty = $("#alertsEmpty");
  if (!product) { empty.textContent = "Pick a product first."; empty.classList.remove("hidden"); return; }
  if (isNaN(target) || target < 0) { empty.textContent = "Enter a valid target price."; empty.classList.remove("hidden"); box.classList.add("hidden"); return; }
  empty.classList.add("hidden");
  const last = product.last_price;
  const diff = last - target;
  const pct = target > 0 ? Math.abs(diff) / target * 100 : 0;
  box.classList.remove("hidden");
  const bellOff = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 9a6 6 0 1 0-12 0c0 6-2.5 7-2.5 7h17S18 15 18 9Z"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/><path d="M9.5 4.5h5"/></svg>';
  const bellOn = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 9a6 6 0 1 0-12 0c0 6-2.5 7-2.5 7h17S18 15 18 9Z"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/></svg>';
  const stats =
    '<div class="alert-stats">' +
    '<div class="alert-stat"><span class="stat-label">Latest price</span><span class="alert-stat-value">' + fmtMoney(last) + "</span></div>" +
    '<div class="alert-stat"><span class="stat-label">Your target</span><span class="alert-stat-value">' + fmtMoney(target) + "</span></div>" +
    '<div class="alert-stat"><span class="stat-label">Difference</span><span class="alert-stat-value">' +
    (diff > 0 ? "+" : diff < 0 ? "-" : "") + fmtMoney(Math.abs(diff)) + "</span></div></div>";
  if (last <= target) {
    box.innerHTML =
      '<div class="alert-status"><span class="stat-label">Alert status</span>' +
      '<h3 class="alert-product">' + esc(product.name || "") + "</h3>" +
      '<span class="status-pill reached">' + bellOn + "Target reached</span>" +
      '<p class="alert-message">The latest recorded snapshot (<strong>' + product.last_date + "</strong>) is <strong>" +
      fmtMoney(Math.abs(diff)) + " (" + pct.toFixed(1) + "%)</strong> below your target price of <strong>" +
      fmtMoney(target) + "</strong>. By this demo's logic, this is a good moment to buy.</p>" + stats + "</div>";
  } else {
    box.innerHTML =
      '<div class="alert-status"><span class="stat-label">Alert status</span>' +
      '<h3 class="alert-product">' + esc(product.name || "") + "</h3>" +
      '<span class="status-pill above">' + bellOff + "Above target</span>" +
      '<p class="alert-message">The latest recorded snapshot (<strong>' + product.last_date + "</strong>) is <strong>" +
      fmtMoney(diff) + " (" + pct.toFixed(1) + "%)</strong> above your target price of <strong>" +
      fmtMoney(target) + "</strong>. The alert would fire when the price drops to " + fmtMoney(target) + " or lower.</p>" + stats + "</div>";
  }
}

/* ------------------------------------------------------------ screen init */
const pickers = {};
const SCREEN_INIT = {
  home: function () { initHomeSearch(); },
  details: function () {
    pickers.details = createPicker($("#detailsPicker"), { onSelect: renderDetails, selectOnly: true, selectLabel: "Select product" });
  },
  compare: function () {
    pickers.compare = createPicker($("#comparePicker"), {
      keepSelection: false,
      placeholder: "Add another product (up to 4)...",
      searchLabel: "Add product to comparison",
      selectLabel: "Select product",
      onSelect: async (p) => {
        if (!p) return;
        if (compareList.some((c) => c.product.product_key === p.product_key)) return;
        if (compareList.length >= 4) {
          $("#compareEmpty").textContent = "Maximum 4 products in the comparison — remove one to add another.";
          $("#compareEmpty").classList.remove("hidden");
          return;
        }
        try {
          const data = await getHistory(p.product_key);
          compareList.push({ product: p, data: data });
          pickers.compare.clear();
          renderCompare();
        } catch (e) { /* ignore failed product load */ }
      },
    });
    $("#compareChips").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-remove]");
      if (!btn) return;
      compareList.splice(Number(btn.dataset.remove), 1);
      renderCompare();
    });
  },
  predict: function () {
    pickers.predict = createPicker($("#predictPicker"), { searchLabel: "Search product", selectLabel: "Select product" });
    $$("#horizonToggle .seg-btn").forEach((b) => b.addEventListener("click", () => {
      $$("#horizonToggle .seg-btn").forEach((x) => x.classList.toggle("active", x === b));
      predictHorizon = Number(b.dataset.horizon);
    }));
    $("#predictBtn").addEventListener("click", runPredict);
  },
  alerts: function () {
    pickers.alerts = createPicker($("#alertsPicker"), {
      selectLabel: "Select product",
      onSelect: async (p) => {
        const hint = $("#alertRange");
        if (!p) { hint.textContent = ""; return; }
        $("#alertTarget").value = (p.last_price * 0.9).toFixed(2);
        try {
          const data = await getHistory(p.product_key);
          const prices = data.history.map((r) => r.price);
          hint.textContent = "Historical range for this product: " + fmtMoney(Math.min.apply(null, prices)) +
            " – " + fmtMoney(Math.max.apply(null, prices)) + ".";
        } catch (e) { hint.textContent = ""; }
      },
    });
    $("#alertBtn").addEventListener("click", runAlert);
  },
};

/* ------------------------------------------------------------ boot */
(async function boot() {
  // Details/compare/predict pickers must exist before Home cards can deep-link.
  ["details", "compare", "predict", "alerts"].forEach((n) => {
    if (!inited[n]) { inited[n] = true; SCREEN_INIT[n](); }
  });
  try {
    PRODUCTS = await api("/products");
    PRODUCTS.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
  } catch (e) {
    PRODUCTS = [];
  }
  refreshPickerSelects();
  initHome();
  const start = (location.hash || "#welcome").slice(1);
  showScreen(["welcome", "home", "details", "compare", "predict", "alerts", "about"].includes(start) ? start : "welcome");
})();
