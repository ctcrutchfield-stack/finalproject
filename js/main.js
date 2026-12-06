const CSV_PATH = "data/california_goes_full_2023_2026.csv";
const US_ATLAS_URL = "https://cdn.jsdelivr.net/npm/us-atlas@3/states-10m.json";
const BASE_PLAYBACK_INTERVAL_MS = 165;

const systemDarkQuery = window.matchMedia("(prefers-color-scheme: dark)");
const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");

const state = {
  data: [],
  caStateFeature: null,
  events: [],
  region: "ca",               // "ca" | "norcal" | "central" | "socal"
  view: "gradient",           // "gradient" | "whiplash" | "wildfire" | "explorer"
  lastRenderedModeKey: "",    // Tracks chapter/submode/unit/region changes
  seenAnimations: new Set(),  // Ensures each chapter/submode animates only on first entry
  substep: "buffer",
  whiplashMode: "levels",     // "levels" | "volatility"
  explorerMode: "continuous", // "continuous" | "yoy"
  activeIndex: 568,           // Defaults to 2024-07-22 peak heat dome
  isPlaying: false,
  playbackSpeed: 1,           // 0.5 to 3.0 (step 0.25)
  timer: null,
  tempUnit: "C",              // "C" | "F" (converted live in JS — no script needed)
  themePreference: "auto",    // "auto" | "dark" | "light"
  theme: systemDarkQuery.matches ? "dark" : "light"
};

// ============================================================================
// TEMPERATURE UNIT CONVERSION HELPERS (LIVE °C ↔ °F)
// ============================================================================
function toDisplayTemp(c) {
  if (isNaN(c)) return NaN;
  return state.tempUnit === "F" ? (c * 9 / 5) + 32 : c;
}

function toDisplayDelta(deltaC) {
  if (isNaN(deltaC)) return NaN;
  return state.tempUnit === "F" ? deltaC * 9 / 5 : deltaC;
}

function formatTemp(c, decimals = 1) {
  if (isNaN(c)) return "N/A";
  return `${toDisplayTemp(c).toFixed(decimals)}°${state.tempUnit}`;
}

function formatDelta(deltaC, decimals = 1, showPlus = false) {
  if (isNaN(deltaC)) return "N/A";
  const val = toDisplayDelta(deltaC);
  const sign = showPlus && val > 0 ? "+" : "";
  return `${sign}${val.toFixed(decimals)}°${state.tempUnit}`;
}

function setTemperatureUnit(unit) {
  if (unit !== "C" && unit !== "F") return;
  state.tempUnit = unit;

  document.querySelectorAll(".unit-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.unitChoice === unit);
  });

  const guessTitle = document.getElementById("guess-question-title");
  if (guessTitle) {
    guessTitle.textContent = unit === "F"
      ? "How many days in four years did the hottest 5% of California land top 131°F (55°C)?"
      : "How many days in four years did the hottest 5% of California land top 55°C (131°F)?";
  }

  if (state.data.length) {
    detectExtremeEvents(state.data);
    buildEventJumpButtons();
    updateSubmodeBar();
    updateMap();
    // Instant conversion with no sweep animation so toggling feels responsive
    state.lastRenderedModeKey = `${state.view}|${state.whiplashMode}|${state.explorerMode}|${state.region}|${state.tempUnit}`;
    renderChart(false);
  }
}

// ============================================================================
// AUTO-FADING COASTAL FOG COLD OPEN
// ============================================================================
function initFogColdOpen() {
  const curtain = document.getElementById("fog-curtain");
  if (!curtain) return;

  if (reducedMotionQuery.matches) {
    curtain.classList.add("is-cleared");
    return;
  }

  requestAnimationFrame(() => {
    curtain.classList.add("is-drifting");
  });

  setTimeout(() => {
    curtain.classList.add("is-cleared");
  }, 1900);
}

initFogColdOpen();

// ============================================================================
// THEME SWITCHER
// ============================================================================
function applyThemePreference(pref) {
  state.themePreference = pref;
  const resolved = pref === "auto"
    ? (systemDarkQuery.matches ? "dark" : "light")
    : pref;
  state.theme = resolved;
  document.documentElement.setAttribute("data-theme", resolved);

  const meta = {
    auto: { icon: "💻", label: "Auto" },
    dark: { icon: "🌑", label: "Dark" },
    light: { icon: "☀️", label: "Light" }
  }[pref];

  const iconEl = document.getElementById("theme-icon");
  const labelEl = document.getElementById("theme-label");
  if (iconEl) iconEl.textContent = meta.icon;
  if (labelEl) labelEl.textContent = meta.label;

  document.querySelectorAll(".theme-option").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.themeChoice === pref);
  });

  if (state.data.length) {
    updateMap();
    renderChart(false);
  }
}

applyThemePreference("auto");
systemDarkQuery.addEventListener("change", () => {
  if (state.themePreference === "auto") applyThemePreference("auto");
});

function parseNum(val) {
  if (val === undefined || val === null || String(val).trim() === "") return NaN;
  const n = Number(val);
  return Number.isFinite(n) ? n : NaN;
}

const REGION_ZONES = {
  type: "FeatureCollection",
  features: [
    // LAND SUB-REGIONS (clipped inside California state coastline)
    {
      type: "Feature",
      properties: { id: "norcal", kind: "land", name: "NorCal Land (38°N–42°N)" },
      geometry: { type: "Polygon", coordinates: [[[-125.0, 42.0], [-119.5, 42.0], [-119.5, 38.0], [-125.0, 38.0], [-125.0, 42.0]]] }
    },
    {
      type: "Feature",
      properties: { id: "central", kind: "land", name: "Central Coast & Valley (35°N–38°N)" },
      geometry: { type: "Polygon", coordinates: [[[-124.0, 38.0], [-117.5, 38.0], [-117.5, 35.0], [-124.0, 35.0], [-124.0, 38.0]]] }
    },
    {
      type: "Feature",
      properties: { id: "socal", kind: "land", name: "SoCal Land (32°N–35°N)" },
      geometry: { type: "Polygon", coordinates: [[[-122.0, 35.0], [-114.0, 35.0], [-114.0, 32.0], [-122.0, 32.0], [-122.0, 35.0]]] }
    },
    // OFFSHORE CALIFORNIA CURRENT ZONES (masked cleanly outside CA land)
    {
      type: "Feature",
      properties: { id: "norcal", kind: "ocean", name: "NorCal Current (Offshore)" },
      geometry: { type: "Polygon", coordinates: [[[-126.2, 42.0], [-123.5, 42.0], [-122.5, 38.0], [-125.3, 38.0], [-126.2, 42.0]]] }
    },
    {
      type: "Feature",
      properties: { id: "central", kind: "ocean", name: "Central Coast Ocean (Offshore)" },
      geometry: { type: "Polygon", coordinates: [[[-125.3, 38.0], [-122.0, 38.0], [-120.2, 35.0], [-123.3, 35.0], [-125.3, 38.0]]] }
    },
    {
      type: "Feature",
      properties: { id: "socal", kind: "ocean", name: "SoCal Bight Ocean (Offshore)" },
      geometry: { type: "Polygon", coordinates: [[[-123.3, 35.0], [-119.5, 35.0], [-116.8, 32.5], [-120.3, 32.5], [-123.3, 35.0]]] }
    }
  ]
};

const landColorScale = d3.scaleSequential(d3.interpolateYlOrRd).domain([5, 55]);
const oceanColorScale = d3.scaleSequential(d3.interpolateYlGnBu).domain([22, 10]);
const moistureColorScale = d3.scaleSequential(d3.interpolateGnBu).domain([5, 44]);
const fireMapScale = d3.scaleSequential(d3.interpolateInferno).domain([10, 15000]);

// Map SVG Setup
const mapW = 265;
const mapH = 395;
const mapSvg = d3.select("#map-vis")
  .append("svg")
  .attr("viewBox", `0 0 ${mapW} ${mapH}`)
  .attr("width", "100%")
  .attr("height", "100%")
  .style("max-height", "395px")
  .style("display", "block");

const defs = mapSvg.append("defs");
const projection = d3.geoMercator()
  .center([-120.3, 37.2])
  .scale(1580)
  .translate([mapW / 2 + 12, mapH / 2 - 4]);

const geoPath = d3.geoPath().projection(projection);
const mapOceanGroup = mapSvg.append("g").attr("class", "map-ocean");
const mapLandGroup = mapSvg.append("g").attr("class", "map-land");
const mapOutlineGroup = mapSvg.append("g").attr("class", "map-outline");
const mapAnimGroup = mapSvg.append("g").attr("class", "map-animations");
const mapLabelGroup = mapSvg.append("g").attr("class", "map-labels");

// Main Chart SVG Setup
const margin = { top: 32, right: 62, bottom: 42, left: 54 };
const width = 620 - margin.left - margin.right;
const height = 395 - margin.top - margin.bottom;

const svg = d3.select("#vis")
  .append("svg")
  .attr("viewBox", `0 0 ${width + margin.left + margin.right} ${height + margin.top + margin.bottom}`)
  .append("g")
  .attr("transform", `translate(${margin.left},${margin.top})`);

const gridGroup = svg.append("g").attr("class", "grid");
const plotGroup = svg.append("g").attr("class", "plot");
const annotationGroup = svg.append("g").attr("class", "annotations");
const cursorGroup = svg.append("g").attr("class", "cursor-layer");
const xAxisGroup = svg.append("g").attr("class", "axis x-axis").attr("transform", `translate(0,${height})`);
const yAxisLeftGroup = svg.append("g").attr("class", "axis y-axis-left");
const yAxisRightGroup = svg.append("g").attr("class", "axis y-axis-right").attr("transform", `translate(${width},0)`);
const legendGroup = svg.append("g").attr("class", "legend").attr("transform", "translate(4, -14)");

const chartCard = document.querySelector(".chart-card");
const tooltip = d3.select("#tooltip");
const parseDate = d3.timeParse("%Y-%m-%d");
const formatDate = d3.timeFormat("%b %d, %Y");

let xScaleGlobal = null;
let animFrameId = null;

function addRollingAverage(data, key, windowSize = 7) {
  return data.map((d, idx) => {
    const start = Math.max(0, idx - Math.floor(windowSize / 2));
    const end = Math.min(data.length, idx + Math.ceil(windowSize / 2));
    const slice = data.slice(start, end).map(r => r[key]).filter(v => !isNaN(v));
    return slice.length ? d3.mean(slice) : NaN;
  });
}

Promise.all([
  d3.csv(CSV_PATH, d => ({
    date: parseDate(d.date),
    rawDate: d.date,
    year: +d.date.slice(0, 4),
    ca_land: parseNum(d.ca_land_mean_c),
    ca_land_p95: parseNum(d.ca_land_p95_c),
    ca_ocean: parseNum(d.ca_ocean_mean_c),
    ca_ocean_p95: parseNum(d.ca_ocean_p95_c),
    gradient: parseNum(d.land_sea_gradient_c),
    norcal_land: parseNum(d.norcal_land_c),
    norcal_ocean: parseNum(d.norcal_ocean_c),
    central_land: parseNum(d.central_land_c),
    central_ocean: parseNum(d.central_ocean_c),
    socal_land: parseNum(d.socal_land_c),
    socal_ocean: parseNum(d.socal_ocean_c),
    moisture_mean: parseNum(d.ca_moisture_mean_mm),
    moisture_p95: parseNum(d.ca_moisture_p95_mm),
    high_moisture_pct: parseNum(d.ca_high_moisture_pct),
    ca_fire_pixels: parseNum(d.ca_fire_pixels) || 0,
    ca_fire_frp: parseNum(d.ca_fire_frp_mw) || 0,
    norcal_fire_frp: parseNum(d.norcal_fire_frp_mw) || 0,
    central_fire_frp: parseNum(d.central_fire_frp_mw) || 0,
    socal_fire_frp: parseNum(d.socal_fire_frp_mw) || 0
  })),
  d3.json(US_ATLAS_URL).catch(() => null)
]).then(([raw, usAtlas]) => {
  const clean = raw.filter(d => d.date !== null).sort((a, b) => a.date - b.date);

  const keys = [
    "ca_land", "ca_ocean", "ca_land_p95", "ca_ocean_p95", "gradient",
    "norcal_land", "norcal_ocean", "central_land", "central_ocean",
    "socal_land", "socal_ocean", "moisture_mean", "moisture_p95"
  ];
  keys.forEach(k => {
    const smoothed = addRollingAverage(clean, k, 7);
    clean.forEach((row, i) => { row[`${k}_smooth`] = smoothed[i]; });
  });

  const baselineGrad = d3.mean(clean, d => d.gradient) || 16.0;
  clean.forEach((row, idx) => {
    row.grad_anomaly = !isNaN(row.gradient_smooth) ? (row.gradient_smooth - baselineGrad) : NaN;
    const prev7 = idx >= 7 ? clean[idx - 7] : null;
    row.land_7d_swing = (prev7 && !isNaN(row.ca_land) && !isNaN(prev7.ca_land))
      ? (row.ca_land - prev7.ca_land)
      : NaN;
    const startOfYear = new Date(row.year, 0, 0);
    row.doy = Math.floor((row.date - startOfYear) / (1000 * 60 * 60 * 24));
  });

  state.data = clean;

  if (usAtlas && usAtlas.objects && usAtlas.objects.states) {
    const statesGeo = topojson.feature(usAtlas, usAtlas.objects.states);
    state.caStateFeature = statesGeo.features.find(f => String(f.id) === "06" || f.properties.name === "California");
  }

  detectExtremeEvents(clean);
  buildEventJumpButtons();
  setupGuessCard(clean);

  const slider = document.getElementById("date-slider");
  slider.max = clean.length - 1;
  const defaultIdx = clean.findIndex(d => d.rawDate === "2024-07-22");
  state.activeIndex = defaultIdx >= 0 ? defaultIdx : 200;
  slider.value = state.activeIndex;

  initMap();
  setupInteractions();
  updateSubmodeBar();
  renderAll();
  startOverlayAnimationLoop();
});

// ============================================================================
// GUESS-THEN-REVEAL (LIVE COMPUTED FROM ca_land_p95 > 55)
// ============================================================================
function setupGuessCard(data) {
  const input = document.getElementById("guess-input");
  const decBtn = document.getElementById("guess-dec");
  const incBtn = document.getElementById("guess-inc");
  const revealBtn = document.getElementById("guess-reveal-btn");
  const resultBox = document.getElementById("guess-result");

  if (!input || !revealBtn || !resultBox) return;

  const hotDays = data.filter(d => !isNaN(d.ca_land_p95) && d.ca_land_p95 > 55);
  const totalDays = data.length;
  const actualCount = hotDays.length;
  const ratioRounded = Math.round(totalDays / Math.max(1, actualCount));

  const byYear = [2023, 2024, 2025, 2026].map(yr => ({
    year: yr,
    count: hotDays.filter(d => d.year === yr).length
  }));

  decBtn.addEventListener("click", () => {
    const cur = parseInt(input.value, 10) || 0;
    input.value = Math.max(0, cur - 10);
  });

  incBtn.addEventListener("click", () => {
    const cur = parseInt(input.value, 10) || 0;
    input.value = Math.min(totalDays, cur + 10);
  });

  revealBtn.addEventListener("click", () => {
    const guess = Math.max(0, Math.min(totalDays, parseInt(input.value, 10) || 0));
    input.value = guess;
    const diff = guess - actualCount;

    let comparisonText;
    if (Math.abs(diff) <= 15) {
      comparisonText = `Spot on — your guess of <strong>${guess} days</strong> was within ${Math.abs(diff)} days of the satellite record.`;
    } else if (diff < 0) {
      comparisonText = `You guessed <strong>${guess} days</strong> — <strong>${Math.abs(diff)} days lower</strong> than reality.`;
    } else {
      comparisonText = `You guessed <strong>${guess} days</strong> — <strong>${diff} days higher</strong> than reality.`;
    }

    const yearCardsHtml = byYear.map(y => `
      <div class="year-pill-stat">
        <span>${y.year}</span>
        <strong>${y.count} d</strong>
      </div>
    `).join("");

    resultBox.innerHTML = `
      <p class="guess-headline">${actualCount} days out of ${totalDays.toLocaleString()} — about 1 day in ${ratioRounded}</p>
      <p class="guess-delta">${comparisonText} Here is the breakdown by year:</p>
      <div class="year-breakdown-grid">${yearCardsHtml}</div>
    `;
    resultBox.classList.remove("hidden");
  });
}

function detectExtremeEvents(data) {
  let maxHeatIdx = 0;
  let maxVapourIdx = 0;
  let maxFireIdx = 0;
  let maxSwingIdx = 0;

  data.forEach((d, i) => {
    if (!isNaN(d.ca_land_p95) && d.ca_land_p95 > (data[maxHeatIdx].ca_land_p95 || -999)) maxHeatIdx = i;
    if (!isNaN(d.moisture_p95) && d.moisture_p95 > (data[maxVapourIdx].moisture_p95 || -999)) maxVapourIdx = i;
    if (!isNaN(d.ca_fire_frp) && d.ca_fire_frp > (data[maxFireIdx].ca_fire_frp || -999)) maxFireIdx = i;
    if (!isNaN(d.land_7d_swing) && d.land_7d_swing > (data[maxSwingIdx].land_7d_swing || -999)) maxSwingIdx = i;
  });

  state.events = [
    {
      index: maxHeatIdx,
      date: data[maxHeatIdx].date,
      rawDate: data[maxHeatIdx].rawDate,
      label: `🔥 Peak Heat Dome (${data[maxHeatIdx].rawDate}: ${formatTemp(data[maxHeatIdx].ca_land_p95)} p95)`,
      view: "gradient",
      color: "#ff5a36"
    },
    {
      index: maxSwingIdx,
      date: data[maxSwingIdx].date,
      rawDate: data[maxSwingIdx].rawDate,
      label: `⚡ Fastest 7d Heat Surge (${data[maxSwingIdx].rawDate}: ${formatDelta(data[maxSwingIdx].land_7d_swing, 1, true)})`,
      view: "whiplash",
      submode: "volatility",
      color: "#38bdf8"
    },
    {
      index: maxVapourIdx,
      date: data[maxVapourIdx].date,
      rawDate: data[maxVapourIdx].rawDate,
      label: `💧 Peak Column Vapour (${data[maxVapourIdx].rawDate}: ${data[maxVapourIdx].moisture_p95.toFixed(1)} mm)`,
      view: "whiplash",
      submode: "levels",
      color: "#10b981"
    },
    {
      index: maxFireIdx,
      date: data[maxFireIdx].date,
      rawDate: data[maxFireIdx].rawDate,
      label: `💥 Peak Wildfire Outbreak (${data[maxFireIdx].rawDate}: ${Math.round(data[maxFireIdx].ca_fire_frp).toLocaleString()} MW)`,
      view: "wildfire",
      color: "#f59e0b"
    }
  ];
}

function buildEventJumpButtons() {
  const bar = d3.select("#event-jump-bar");
  bar.selectAll(".jump-pill").remove();
  state.events.forEach(ev => {
    bar.append("button")
      .attr("class", "jump-pill")
      .text(ev.label)
      .on("click", () => {
        if (state.isPlaying) togglePlayback();
        state.activeIndex = ev.index;
        state.view = ev.view;
        if (ev.submode) state.whiplashMode = ev.submode;
        d3.selectAll("#view-pills .pill").classed("active", function () {
          return this.dataset.view === ev.view;
        });
        updateSubmodeBar();
        renderAll();
      });
  });
}

function positionTooltipNearCursor(event, htmlContent) {
  if (state.view === "wildfire") {
    tooltip
      .classed("hidden", false)
      .style("left", "auto")
      .style("top", "auto")
      .style("right", "28px")
      .style("bottom", "56px")
      .html(htmlContent);
    return;
  }

  tooltip.style("bottom", "auto").style("right", "auto");
  const [px, py] = d3.pointer(event, chartCard);
  const cardW = chartCard.clientWidth;
  const cardH = chartCard.clientHeight;
  const left = Math.min(cardW - 255, Math.max(12, px + 18));
  const top = Math.min(cardH - 130, Math.max(12, py - 24));

  tooltip
    .classed("hidden", false)
    .style("left", `${left}px`)
    .style("top", `${top}px`)
    .html(htmlContent);
}

function initMap() {
  if (state.caStateFeature) {
    defs.append("clipPath")
      .attr("id", "ca-state-clip")
      .append("path")
      .datum(state.caStateFeature)
      .attr("d", geoPath);

    mapLandGroup.attr("clip-path", "url(#ca-state-clip)");
    mapOutlineGroup.attr("clip-path", "url(#ca-state-clip)");

    const oceanMask = defs.append("mask").attr("id", "ocean-outside-ca");
    oceanMask.append("rect").attr("width", mapW).attr("height", mapH).attr("fill", "white");
    oceanMask.append("path").datum(state.caStateFeature).attr("d", geoPath).attr("fill", "black");
    mapOceanGroup.attr("mask", "url(#ocean-outside-ca)");
  }

  const oceanFeatures = REGION_ZONES.features.filter(f => f.properties.kind === "ocean");
  const landFeatures = REGION_ZONES.features.filter(f => f.properties.kind === "land");

  mapOceanGroup.selectAll("path")
    .data(oceanFeatures)
    .enter()
    .append("path")
    .attr("class", "region-shape ocean-shape")
    .attr("d", geoPath)
    .attr("stroke", "#475569")
    .attr("stroke-width", 0.8)
    .on("click", handleMapClick)
    .on("mousemove", handleMapHover)
    .on("mouseleave", () => tooltip.classed("hidden", true));

  mapLandGroup.selectAll("path")
    .data(landFeatures)
    .enter()
    .append("path")
    .attr("class", "region-shape land-shape")
    .attr("d", geoPath)
    .attr("stroke", "rgba(128,128,128,0.4)")
    .attr("stroke-width", 0.8)
    .on("click", handleMapClick)
    .on("mousemove", handleMapHover)
    .on("mouseleave", () => tooltip.classed("hidden", true));

  if (state.caStateFeature) {
    mapOutlineGroup.append("path")
      .datum(state.caStateFeature)
      .attr("d", geoPath)
      .attr("fill", "none")
      .attr("stroke", "#ffffff")
      .attr("stroke-width", 1.8)
      .attr("pointer-events", "none");
  }

  const regionLabels = [
    { text: "NorCal", coords: [-122.3, 40.3] },
    { text: "Central", coords: [-120.4, 36.7] },
    { text: "SoCal", coords: [-116.8, 33.8] }
  ];

  regionLabels.forEach(rl => {
    const pt = projection(rl.coords);
    mapLabelGroup.append("text")
      .attr("class", "map-region-text")
      .attr("x", pt[0])
      .attr("y", pt[1])
      .attr("text-anchor", "middle")
      .attr("font-size", "11px")
      .attr("font-weight", "700")
      .attr("pointer-events", "none")
      .text(rl.text);
  });

  mapLabelGroup.append("text")
    .attr("x", 10)
    .attr("y", 18)
    .attr("class", "map-caption")
    .attr("font-size", "11.5px")
    .attr("font-weight", "700")
    .text("California & Current");

  mapLabelGroup.append("circle").attr("cx", 14).attr("cy", mapH - 22).attr("r", 4).attr("fill", "#f59e0b");
  mapLabelGroup.append("text")
    .attr("class", "map-legend-text")
    .attr("x", 24)
    .attr("y", mapH - 18)
    .attr("font-size", "10.5px")
    .text("Pulsing dot = active fire (>15 MW)");

  mapLabelGroup.append("text")
    .attr("class", "map-legend-text")
    .attr("x", 10)
    .attr("y", mapH - 5)
    .attr("font-size", "10.5px")
    .text("Click any region to filter charts");
}

function handleMapClick(event, feature) {
  const clickedRegion = feature.properties.id;
  const preservedIdx = state.activeIndex;
  state.region = state.region === clickedRegion ? "ca" : clickedRegion;
  state.activeIndex = preservedIdx;
  document.getElementById("region-select").value = state.region;
  renderAll();
}

function handleMapHover(event, feature) {
  const d = state.data[state.activeIndex];
  if (!d) return;
  const reg = feature.properties.id;
  const val = feature.properties.kind === "land" ? d[`${reg}_land_smooth`] : d[`${reg}_ocean_smooth`];
  const fireMw = d[`${reg}_fire_frp`] || 0;

  positionTooltipNearCursor(event, `
    <strong>${feature.properties.name}</strong><br/>
    Date: ${d.rawDate}<br/>
    ${feature.properties.kind === "land" ? "Land Mean (7d)" : "Ocean Mean (7d)"}: <strong>${isNaN(val) ? "Missing (Cloud)" : formatTemp(val)}</strong><br/>
    Regional Fire Power: <span style="color:#f59e0b">${Math.round(fireMw).toLocaleString()} MW</span>
  `);
}

function getSeriesKeys() {
  const prefix = state.region;
  return {
    landKey: `${prefix}_land_smooth`,
    oceanKey: `${prefix}_ocean_smooth`,
    fireKey: `${prefix}_fire_frp`
  };
}

function updateKPIs(d) {
  const { landKey, oceanKey, fireKey } = getSeriesKeys();
  const landVal = d[landKey];
  const oceanVal = d[oceanKey];
  const gradVal = (!isNaN(landVal) && !isNaN(oceanVal)) ? (landVal - oceanVal) : NaN;
  const moistVal = d.moisture_p95;
  const fireVal = d[fireKey] || 0;

  const regNames = { ca: "CA", norcal: "NorCal", central: "Central", socal: "SoCal" };
  const rLabel = regNames[state.region] || "CA";

  document.getElementById("kpi-land-label").textContent = `${rLabel} Land (7d)`;
  document.getElementById("kpi-ocean-label").textContent = `${rLabel} Ocean (7d)`;
  document.getElementById("kpi-fire-label").textContent = `${rLabel} Fire Power`;

  document.getElementById("kpi-land").textContent = formatTemp(landVal);
  document.getElementById("kpi-ocean").textContent = formatTemp(oceanVal);
  document.getElementById("kpi-grad").textContent = formatDelta(gradVal);
  document.getElementById("kpi-moist").textContent = isNaN(moistVal) ? "N/A" : `${moistVal.toFixed(1)} mm`;
  document.getElementById("kpi-fire").textContent = `${Math.round(fireVal).toLocaleString()} MW`;
}

function updateMap() {
  const d = state.data[state.activeIndex];
  if (!d) return;

  document.getElementById("active-date-badge").textContent = d.rawDate;
  document.getElementById("date-slider").value = state.activeIndex;
  updateKPIs(d);

  const isLight = state.theme === "light";
  mapLabelGroup.select(".map-caption").attr("fill", isLight ? "#0f172a" : "#f5f5f5");
  mapLabelGroup.selectAll(".map-legend-text").attr("fill", isLight ? "#475569" : "#8a8a8a");
  mapLabelGroup.selectAll(".map-region-text")
    .attr("fill", isLight ? "#0f172a" : "#ffffff")
    .attr("stroke", isLight ? "rgba(255,255,255,0.75)" : "rgba(0,0,0,0.75)")
    .attr("stroke-width", 2.5)
    .attr("paint-order", "stroke");

  mapOutlineGroup.select("path")
    .attr("stroke", isLight ? "#0f172a" : "#ffffff")
    .attr("stroke-width", isLight ? 2.2 : 1.8);

  const missingFill = isLight ? "#cbd5e1" : "#222222";

  mapSvg.selectAll(".region-shape")
    .attr("opacity", f => (state.region === "ca" || state.region === f.properties.id) ? 1 : 0.25)
    .attr("fill", f => {
      const reg = f.properties.id;
      if (state.view === "whiplash") {
        const m = d.moisture_p95_smooth || d.moisture_mean_smooth || 12;
        return f.properties.kind === "ocean"
          ? moistureColorScale(m)
          : (isNaN(d[`${reg}_land_smooth`]) ? missingFill : landColorScale(d[`${reg}_land_smooth`]));
      }
      if (state.view === "wildfire" && f.properties.kind === "land") {
        const frp = d[`${reg}_fire_frp`] || 0;
        return frp > 15 ? fireMapScale(Math.min(15000, frp)) : (isLight ? "#e2e8f0" : "#181818");
      }
      if (f.properties.kind === "land") {
        const t = d[`${reg}_land_smooth`];
        return isNaN(t) ? missingFill : landColorScale(t);
      } else {
        const t = d[`${reg}_ocean_smooth`];
        return isNaN(t) ? missingFill : oceanColorScale(t);
      }
    });
}

function startOverlayAnimationLoop() {
  let phase = 0;

  function tick() {
    phase += 0.045;
    const d = state.data[state.activeIndex];
    mapAnimGroup.selectAll("*").remove();

    if (d) {
      if (state.view === "gradient") {
        const grad = d.gradient || 16;
        const speedFactor = Math.max(0.5, Math.min(2.6, grad / 16));
        const shift = ((phase * speedFactor * 8) % 24);

        const breezeLinks = [
          { ocean: [-124.8, 40.2], land: [-121.6, 40.2] },
          { ocean: [-123.3, 36.8], land: [-120.2, 36.8] },
          { ocean: [-120.2, 33.8], land: [-117.2, 33.8] }
        ];

        breezeLinks.forEach(pair => {
          const p1 = projection(pair.ocean);
          const p2 = projection(pair.land);
          mapAnimGroup.append("line")
            .attr("x1", p1[0]).attr("y1", p1[1])
            .attr("x2", p2[0]).attr("y2", p2[1])
            .attr("stroke", state.theme === "light" ? "#0369a1" : "#38bdf8")
            .attr("stroke-width", 2.3)
            .attr("stroke-dasharray", "6,6")
            .attr("stroke-dashoffset", -shift)
            .attr("opacity", 0.9);
        });
      } else if (state.view === "whiplash") {
        const moist = d.moisture_p95_smooth || 15;
        const isHighVapour = moist >= 30;
        const dashOffset = -((phase * (isHighVapour ? 20 : 9)) % 30);

        const plumes = [
          [[-126.2, 41.0], [-125.1, 40.6], [-124.2, 40.2]],
          [[-125.3, 38.0], [-124.0, 37.5], [-122.7, 36.9]],
          [[-123.2, 34.8], [-121.6, 34.3], [-120.0, 33.8]]
        ];

        const plumeGenerator = d3.line()
          .x(pt => projection(pt)[0])
          .y(pt => projection(pt)[1])
          .curve(d3.curveBasis);

        plumes.forEach(coords => {
          mapAnimGroup.append("path")
            .attr("d", plumeGenerator(coords))
            .attr("fill", "none")
            .attr("stroke", isHighVapour ? "#10b981" : "#38bdf8")
            .attr("stroke-width", isHighVapour ? 3.8 : 1.7)
            .attr("stroke-linecap", "round")
            .attr("stroke-dasharray", "10,7")
            .attr("stroke-dashoffset", dashOffset)
            .attr("opacity", isHighVapour ? 0.92 : 0.5);
        });
      }

      const fireZones = [
        { coords: [-121.6, 39.9], frp: d.norcal_fire_frp || 0 },
        { coords: [-119.8, 36.7], frp: d.central_fire_frp || 0 },
        { coords: [-117.3, 34.1], frp: d.socal_fire_frp || 0 }
      ];

      fireZones.forEach(zone => {
        if (zone.frp > 15) {
          const pt = projection(zone.coords);
          const maxR = Math.min(34, 8 + Math.sqrt(zone.frp) * 0.22);
          const r = 4 + ((phase * 11) % maxR);
          const op = Math.max(0, 0.9 - (r / maxR));

          mapAnimGroup.append("circle")
            .attr("cx", pt[0]).attr("cy", pt[1])
            .attr("r", 4.5)
            .attr("fill", "#f59e0b");

          mapAnimGroup.append("circle")
            .attr("cx", pt[0]).attr("cy", pt[1])
            .attr("r", r)
            .attr("fill", "none")
            .attr("stroke", "#ff5a36")
            .attr("stroke-width", 2)
            .attr("opacity", op);
        }
      });
    }

    animFrameId = requestAnimationFrame(tick);
  }

  if (animFrameId) cancelAnimationFrame(animFrameId);
  animFrameId = requestAnimationFrame(tick);
}

function updateSubmodeBar() {
  const bar = d3.select("#submode-bar");
  bar.html("");
  const unitLabel = `°${state.tempUnit}`;

  if (state.view === "whiplash") {
    bar.classed("hidden", false);
    bar.append("span").style("font-weight", "600").text("Chapter 02 View:");
    [
      { id: "levels", label: "Seasonal Levels (Heat vs. TPWC)" },
      { id: "volatility", label: `7-Day Volatility Swing (±${unitLabel} / Week)` }
    ].forEach(opt => {
      bar.append("button")
        .attr("class", `submode-btn ${state.whiplashMode === opt.id ? "active" : ""}`)
        .text(opt.label)
        .on("click", () => {
          state.whiplashMode = opt.id;
          updateSubmodeBar();
          renderAll();
        });
    });
  } else if (state.view === "explorer") {
    bar.classed("hidden", false);
    bar.append("span").style("font-weight", "600").text("Chapter 04 Comparison:");
    [
      { id: "continuous", label: "Continuous 2023–2026 Timeline" },
      { id: "yoy", label: "Year-over-Year Overlay (2023 Baseline vs. 2024–2026)" }
    ].forEach(opt => {
      bar.append("button")
        .attr("class", `submode-btn ${state.explorerMode === opt.id ? "active" : ""}`)
        .text(opt.label)
        .on("click", () => {
          state.explorerMode = opt.id;
          updateSubmodeBar();
          renderAll();
        });
    });
  } else {
    bar.classed("hidden", true);
  }
}

function renderAll() {
  updateMap();
  const modeKey = `${state.view}|${state.whiplashMode}|${state.explorerMode}|${state.region}|${state.tempUnit}`;
  const modeChanged = modeKey !== state.lastRenderedModeKey;

  if (modeChanged) {
    state.lastRenderedModeKey = modeKey;
    const chapterKey = `${state.view}|${state.whiplashMode}|${state.explorerMode}`;
    const isFirstEntry = !state.seenAnimations.has(chapterKey);
    if (isFirstEntry) state.seenAnimations.add(chapterKey);
    renderChart(isFirstEntry && !reducedMotionQuery.matches);
  } else {
    updateTimelineCursor(true);
  }
}

function animatePathSweep(pathSelection, duration = 2000, delay = 0) {
  const node = pathSelection.node();
  if (!node || typeof node.getTotalLength !== "function") return;
  const totalLen = node.getTotalLength();
  if (!totalLen || !Number.isFinite(totalLen)) return;

  pathSelection
    .attr("stroke-dasharray", `${totalLen} ${totalLen}`)
    .attr("stroke-dashoffset", totalLen)
    .transition()
    .delay(delay)
    .duration(duration)
    .ease(d3.easeCubicInOut)
    .attr("stroke-dashoffset", 0)
    .on("end", function () {
      d3.select(this).attr("stroke-dasharray", null);
    });
}

function drawDatedCallout(xPos, yPos, title, subtitle, color, alignRight = false, animate = false, delayMs = 1400) {
  const g = annotationGroup.append("g").attr("transform", `translate(${xPos}, ${yPos})`);
  const boxW = 198;
  const boxH = 34;
  const xOffset = alignRight ? -boxW - 6 : 6;
  const bgFill = state.theme === "light" ? "rgba(255,255,255,0.94)" : "rgba(10,10,10,0.92)";

  if (animate) {
    g.attr("opacity", 0)
      .transition()
      .delay(delayMs)
      .duration(450)
      .attr("opacity", 1);
  }

  g.append("circle").attr("r", 4).attr("fill", color);
  g.append("rect")
    .attr("x", xOffset)
    .attr("y", -16)
    .attr("width", boxW)
    .attr("height", boxH)
    .attr("rx", 5)
    .attr("fill", bgFill)
    .attr("stroke", color)
    .attr("stroke-width", 1);

  g.append("text")
    .attr("x", xOffset + 7)
    .attr("y", -3)
    .attr("fill", color)
    .attr("font-size", "11px")
    .attr("font-weight", "700")
    .text(title);

  g.append("text")
    .attr("x", xOffset + 7)
    .attr("y", 11)
    .attr("fill", state.theme === "light" ? "#1e293b" : "#d4d4d4")
    .attr("font-size", "10.5px")
    .text(subtitle);
}

function renderChart(animate = false) {
  const data = state.data;
  if (!data.length) return;

  // Always dismiss any open tooltip on view/chapter/unit/region re-render
  tooltip.classed("hidden", true);

  plotGroup.selectAll("*").remove();
  annotationGroup.selectAll("*").remove();
  legendGroup.selectAll("*").remove();
  cursorGroup.selectAll("*").remove();

  const isLight = state.theme === "light";
  const isF = state.tempUnit === "F";
  const unitTag = `°${state.tempUnit}`;
  const textColor = isLight ? "#1e293b" : "#d4d4d4";
  const mutedColor = isLight ? "#475569" : "#8a8a8a";
  const { landKey, oceanKey, fireKey } = getSeriesKeys();

  xScaleGlobal = d3.scaleTime()
    .domain(d3.extent(data, d => d.date))
    .range([0, width]);

  // =========================================================================
  // CHAPTER 01: DIVERGING COASTAL BALANCE ANOMALY
  // =========================================================================
  if (state.view === "gradient") {
    const meanLabel = isF ? "28.8°F" : "16.0°C";
    d3.select("#chart-title h3").text(`Chapter 01 · Departure from 2023–2026 Mean Land–Sea Gradient (${meanLabel})`);
    yAxisRightGroup.transition().duration(300).style("opacity", 0);
    xAxisGroup.transition().duration(450).call(d3.axisBottom(xScaleGlobal).ticks(7));

    const yAnom = d3.scaleLinear().domain([-30, 22]).range([height, 0]);
    yAxisLeftGroup.transition().duration(450).call(
      d3.axisLeft(yAnom).ticks(7).tickFormat(d => {
        const val = Math.round(toDisplayDelta(d));
        return val > 0 ? `+${val}${unitTag}` : `${val}${unitTag}`;
      })
    );
    gridGroup.transition().duration(450).call(d3.axisLeft(yAnom).ticks(7).tickSize(-width).tickFormat(""));

    const zeroY = yAnom(0);

    const areaAbove = d3.area()
      .defined(d => !isNaN(d.grad_anomaly))
      .x(d => xScaleGlobal(d.date))
      .y0(zeroY)
      .y1(d => yAnom(Math.max(0, d.grad_anomaly)));

    const areaBelow = d3.area()
      .defined(d => !isNaN(d.grad_anomaly))
      .x(d => xScaleGlobal(d.date))
      .y0(zeroY)
      .y1(d => yAnom(Math.min(0, d.grad_anomaly)));

    const abovePath = plotGroup.append("path")
      .datum(data)
      .attr("fill", "rgba(255, 90, 54, 0.35)")
      .attr("d", areaAbove);

    const belowPath = plotGroup.append("path")
      .datum(data)
      .attr("fill", "rgba(56, 189, 248, 0.35)")
      .attr("d", areaBelow);

    if (animate) {
      abovePath.attr("opacity", 0).transition().delay(1100).duration(900).attr("opacity", 1);
      belowPath.attr("opacity", 0).transition().delay(1100).duration(900).attr("opacity", 1);
    }

    const line = d3.line()
      .defined(d => !isNaN(d.grad_anomaly))
      .x(d => xScaleGlobal(d.date))
      .y(d => yAnom(d.grad_anomaly));

    const mainLine = plotGroup.append("path")
      .datum(data)
      .attr("fill", "none")
      .attr("stroke", isLight ? "#0f172a" : "#f5f5f5")
      .attr("stroke-width", 1.7)
      .attr("d", line);

    if (animate) animatePathSweep(mainLine, 2000);

    plotGroup.append("line")
      .attr("x1", 0).attr("x2", width)
      .attr("y1", zeroY).attr("y2", zeroY)
      .attr("stroke", mutedColor)
      .attr("stroke-width", 1.3);

    const heatEv = data.find(d => d.rawDate === "2024-07-22");
    if (heatEv && !isNaN(heatEv.grad_anomaly)) {
      drawDatedCallout(
        xScaleGlobal(heatEv.date),
        yAnom(heatEv.grad_anomaly),
        "Jul 22, 2024 · Peak Heat Dome",
        `Land p95 hit ${formatTemp(64.1)}; buffer stalled`,
        "#ff5a36",
        false,
        animate
      );
    }

    drawLegend([
      { color: "#ff5a36", text: `Above ${meanLabel} Mean (Inland Heat Dominance)` },
      { color: "#38bdf8", text: `Below ${meanLabel} Mean (Marine Cooling)` }
    ], textColor);

    attachTimelineHover(data, landKey, oceanKey, fireKey);
  }

  // =========================================================================
  // CHAPTER 02: WHIPLASH LEVELS OR 7-DAY VOLATILITY SWING
  // =========================================================================
  else if (state.view === "whiplash") {
    xAxisGroup.transition().duration(450).call(d3.axisBottom(xScaleGlobal).ticks(7));

    if (state.whiplashMode === "volatility") {
      d3.select("#chart-title h3").text(`Chapter 02b · Week-to-Week Volatility: 7-Day Land Temp Swing (±${unitTag} / Week)`);
      yAxisRightGroup.transition().duration(300).style("opacity", 0);

      const swingExtent = d3.extent(data, d => d.land_7d_swing);
      const minSwing = Math.floor((swingExtent[0] || -28) / 5) * 5 - 5;
      const maxSwing = Math.ceil((swingExtent[1] || 30) / 5) * 5 + 5;

      const ySwing = d3.scaleLinear().domain([minSwing, maxSwing]).range([height, 0]);
      yAxisLeftGroup.transition().duration(450).call(
        d3.axisLeft(ySwing).ticks(7).tickFormat(d => {
          const val = Math.round(toDisplayDelta(d));
          return val > 0 ? `+${val}${unitTag}` : `${val}${unitTag}`;
        })
      );
      gridGroup.transition().duration(450).call(d3.axisLeft(ySwing).ticks(7).tickSize(-width).tickFormat(""));

      const zeroY = ySwing(0);
      const barW = Math.max(1.4, width / data.length);

      const swingBars = plotGroup.selectAll(".swing-bar")
        .data(data.filter(d => !isNaN(d.land_7d_swing)))
        .enter()
        .append("rect")
        .attr("x", d => xScaleGlobal(d.date))
        .attr("width", barW)
        .attr("fill", d => d.land_7d_swing >= 0 ? "#ff5a36" : "#38bdf8")
        .attr("opacity", 0.85);

      if (animate) {
        swingBars
          .attr("y", zeroY)
          .attr("height", 0)
          .transition()
          .duration(1400)
          .ease(d3.easeCubicInOut)
          .attr("y", d => d.land_7d_swing >= 0 ? ySwing(d.land_7d_swing) : zeroY)
          .attr("height", d => Math.abs(ySwing(d.land_7d_swing) - zeroY));
      } else {
        swingBars
          .attr("y", d => d.land_7d_swing >= 0 ? ySwing(d.land_7d_swing) : zeroY)
          .attr("height", d => Math.abs(ySwing(d.land_7d_swing) - zeroY));
      }

      plotGroup.append("line")
        .attr("x1", 0).attr("x2", width)
        .attr("y1", zeroY).attr("y2", zeroY)
        .attr("stroke", mutedColor);

      const swingEv = data.find(d => d.rawDate === "2026-02-27");
      if (swingEv && !isNaN(swingEv.land_7d_swing)) {
        drawDatedCallout(
          xScaleGlobal(swingEv.date),
          ySwing(swingEv.land_7d_swing),
          `Feb 27, 2026 · ${formatDelta(27.6, 1, true)} in 7 Days`,
          `7× typical weekly change (~${formatDelta(4, 0)})`,
          "#ff5a36",
          true,
          animate
        );
      }

      drawLegend([
        { color: "#ff5a36", text: `7-Day Warming Surge (+${unitTag})` },
        { color: "#38bdf8", text: `7-Day Cooling Drop (−${unitTag})` }
      ], textColor);
    } else {
      d3.select("#chart-title h3").text(`Chapter 02a · Land Mean Heat (${unitTag}) vs. Column Water Vapour (TPWC, mm)`);
      yAxisRightGroup.transition().duration(300).style("opacity", 1);

      const midY = height / 2;
      const yTopHeat = d3.scaleLinear().domain([0, 60]).range([midY, 0]);
      const yBotMoist = d3.scaleLinear().domain([0, 48]).range([midY, height]);

      yAxisLeftGroup.transition().duration(450).call(
        d3.axisLeft(yTopHeat).ticks(4).tickFormat(d => `${Math.round(toDisplayTemp(d))}${unitTag}`)
      );
      yAxisRightGroup.transition().duration(450).call(d3.axisRight(yBotMoist).ticks(4).tickFormat(d => `${d}mm`));
      gridGroup.transition().duration(450).call(d3.axisLeft(yTopHeat).ticks(4).tickSize(-width).tickFormat(""));

      const heatArea = d3.area()
        .defined(d => !isNaN(d[landKey]))
        .x(d => xScaleGlobal(d.date))
        .y0(midY)
        .y1(d => yTopHeat(d[landKey]));

      const heatPath = plotGroup.append("path")
        .datum(data)
        .attr("fill", "rgba(255, 90, 54, 0.42)")
        .attr("d", heatArea);

      if (animate) {
        heatPath.attr("opacity", 0).transition().duration(1400).ease(d3.easeCubicInOut).attr("opacity", 1);
      }

      const barW = Math.max(1.3, width / data.length);
      const moistBars = plotGroup.selectAll(".whiplash-moist")
        .data(data.filter(d => !isNaN(d.moisture_p95)))
        .enter()
        .append("rect")
        .attr("x", d => xScaleGlobal(d.date))
        .attr("y", midY)
        .attr("width", barW)
        .attr("fill", d => d.moisture_p95 >= 30 ? "#10b981" : "rgba(16, 185, 129, 0.35)");

      if (animate) {
        moistBars
          .attr("height", 0)
          .transition()
          .duration(1400)
          .ease(d3.easeCubicInOut)
          .attr("height", d => yBotMoist(d.moisture_p95) - midY);
      } else {
        moistBars.attr("height", d => yBotMoist(d.moisture_p95) - midY);
      }

      plotGroup.append("line")
        .attr("x1", 0).attr("x2", width)
        .attr("y1", midY).attr("y2", midY)
        .attr("stroke", isLight ? "#0f172a" : "#ffffff")
        .attr("stroke-width", 1.3);

      const vapEv = data.find(d => d.rawDate === "2026-07-21");
      if (vapEv && !isNaN(vapEv.moisture_p95)) {
        drawDatedCallout(
          xScaleGlobal(vapEv.date),
          yBotMoist(vapEv.moisture_p95) - 24,
          "Jul 21, 2026 · 44.4 mm TPWC",
          "Record summer water vapour peak",
          "#10b981",
          true,
          animate
        );
      }

      drawLegend([
        { color: "#ff5a36", text: `Land Mean Temp (${unitTag}, max ${formatTemp(52.1)})` },
        { color: "#10b981", text: "Column Water Vapour p95 (mm, bright ≥30mm)" }
      ], textColor);
    }

    attachTimelineHover(data, landKey, oceanKey, fireKey);
  }

  // =========================================================================
  // CHAPTER 03: 2D WILDFIRE TINDERBOX QUADRANT
  // =========================================================================
  else if (state.view === "wildfire") {
    d3.select("#chart-title h3").text(`Chapter 03 · Wildfire Danger Quadrant: Land Heat (${unitTag}) × Dryness × Fire Power (MW)`);
    yAxisRightGroup.transition().duration(300).style("opacity", 0);

    const xHeat = d3.scaleLinear().domain([0, 56]).range([0, width]);
    const yDry = d3.scaleLinear().domain([42, 0]).range([height, 0]);
    const rFire = d3.scaleSqrt().domain([0, 55000]).range([2.3, 28]);

    xAxisGroup.transition().duration(450).call(
      d3.axisBottom(xHeat).ticks(7).tickFormat(d => `${Math.round(toDisplayTemp(d))}${unitTag}`)
    );
    yAxisLeftGroup.transition().duration(450).call(d3.axisLeft(yDry).ticks(6).tickFormat(d => `${d}mm`));
    gridGroup.transition().duration(450).call(d3.axisLeft(yDry).ticks(6).tickSize(-width).tickFormat(""));

    plotGroup.append("text")
      .attr("x", 6)
      .attr("y", 14)
      .attr("fill", mutedColor)
      .attr("font-size", "11px")
      .attr("font-weight", "600")
      .text("▲ Drier Air (<15 mm TPWC)");

    const dangerX = xHeat(42);
    const dangerY = yDry(15);
    const dangerBox = plotGroup.append("rect")
      .attr("x", dangerX)
      .attr("y", 0)
      .attr("width", width - dangerX)
      .attr("height", dangerY)
      .attr("fill", "rgba(245, 158, 11, 0.12)")
      .attr("stroke", "#f59e0b")
      .attr("stroke-dasharray", "4,4");

    if (animate) {
      dangerBox.attr("opacity", 0).transition().delay(1800).duration(900).attr("opacity", 1);
    }

    plotGroup.append("text")
      .attr("x", width - 8)
      .attr("y", 16)
      .attr("text-anchor", "end")
      .attr("fill", "#f59e0b")
      .attr("font-size", "10.5px")
      .attr("font-weight", "700")
      .text("DANGER QUADRANT (211 days)");

    plotGroup.append("text")
      .attr("x", width - 8)
      .attr("y", 30)
      .attr("text-anchor", "end")
      .attr("fill", textColor)
      .attr("font-size", "10px")
      .text("63% w/ fire · 40% of total MW");

    const validDays = data.filter(d => !isNaN(d[landKey]) && !isNaN(d.moisture_mean));
    const sortedDays = [...validDays].sort((a, b) => (a[fireKey] || 0) - (b[fireKey] || 0));

    const dots = plotGroup.selectAll(".fire-dot")
      .data(sortedDays)
      .enter()
      .append("circle")
      .attr("cx", d => xHeat(d[landKey]))
      .attr("cy", d => yDry(d.moisture_mean))
      .attr("fill", d => (d[fireKey] || 0) > 10 ? "rgba(245, 158, 11, 0.65)" : (isLight ? "#cbd5e1" : "#262626"))
      .attr("stroke", d => (d[fireKey] || 0) > 10 ? "#ff5a36" : "none")
      .attr("stroke-width", 1.1)
      .on("mousemove", (event, d) => {
        positionTooltipNearCursor(event, `
          <strong>${formatDate(d.date)}</strong><br/>
          Land Mean (7d): <span style="color:#ff5a36">${formatTemp(d[landKey])}</span><br/>
          Mean Water Vapour: <span style="color:#10b981">${d.moisture_mean.toFixed(1)} mm</span><br/>
          Active Fire Power: <strong style="color:#f59e0b">${Math.round(d[fireKey] || 0).toLocaleString()} MW</strong>
        `);
      })
      .on("mouseleave", () => tooltip.classed("hidden", true));

    if (animate) {
      dots
        .attr("r", 0)
        .transition()
        .duration(2600)
        .delay(d => Math.min(1200, (d[landKey] || 0) * 22))
        .ease(d3.easeCubicOut)
        .attr("r", d => (d[fireKey] || 0) > 10 ? rFire(d[fireKey]) : 2.2);
    } else {
      dots.attr("r", d => (d[fireKey] || 0) > 10 ? rFire(d[fireKey]) : 2.2);
    }

    const peakFireDay = data.find(d => d.rawDate === "2024-07-25");
    if (peakFireDay && !isNaN(peakFireDay[landKey]) && !isNaN(peakFireDay.moisture_mean)) {
      drawDatedCallout(
        xHeat(peakFireDay[landKey]),
        yDry(peakFireDay.moisture_mean),
        "Jul 25, 2024 · 54,021 MW",
        "Largest fire day in record (44 pixels)",
        "#f59e0b",
        true,
        animate,
        2650
      );
    }

    const cur = data[state.activeIndex];
    if (cur && !isNaN(cur[landKey]) && !isNaN(cur.moisture_mean)) {
      cursorGroup.append("circle")
        .attr("cx", xHeat(cur[landKey]))
        .attr("cy", yDry(cur.moisture_mean))
        .attr("r", 8)
        .attr("fill", "none")
        .attr("stroke", isLight ? "#0f172a" : "#ffffff")
        .attr("stroke-width", 2);
    }

    drawLegend([
      { color: "#f59e0b", text: "Active Fire Day (Area = True MW up to 54,021 MW)" },
      { color: isLight ? "#cbd5e1" : "#333333", text: "No Major Fire (≤10 MW)" }
    ], textColor);
  }

  // =========================================================================
  // CHAPTER 04 & JULY TIME-LAPSE: FULL 4-YEAR EXPLORER OR YEAR-OVER-YEAR
  // =========================================================================
  else {
    if (state.explorerMode === "yoy") {
      d3.select("#chart-title h3").text(`Chapter 04 · Year-over-Year Land Temp (${unitTag}): 2023 Baseline vs. 2024–2026`);
      yAxisRightGroup.transition().duration(300).style("opacity", 0);

      const xDoy = d3.scaleLinear().domain([1, 366]).range([0, width]);
      const monthTicks = [1, 32, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335];
      const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      xAxisGroup.transition().duration(450).call(d3.axisBottom(xDoy).tickValues(monthTicks).tickFormat((d, i) => monthNames[i]));

      const yTemp = d3.scaleLinear().domain([0, 56]).range([height, 0]);
      yAxisLeftGroup.transition().duration(450).call(
        d3.axisLeft(yTemp).ticks(6).tickFormat(d => `${Math.round(toDisplayTemp(d))}${unitTag}`)
      );
      gridGroup.transition().duration(450).call(d3.axisLeft(yTemp).ticks(6).tickSize(-width).tickFormat(""));

      const yearColors = {
        2023: "#38bdf8",
        2024: "#ff5a36",
        2025: "#f59e0b",
        2026: "#10b981"
      };

      [2023, 2024, 2025, 2026].forEach((yr, yrIdx) => {
        const yrData = data.filter(d => d.year === yr);
        const line = d3.line()
          .defined(d => !isNaN(d[landKey]) && d[landKey] > 0)
          .x(d => xDoy(d.doy))
          .y(d => yTemp(d[landKey]));

        const yrPath = plotGroup.append("path")
          .datum(yrData)
          .attr("fill", "none")
          .attr("stroke", yearColors[yr])
          .attr("stroke-width", yr === 2023 || yr === 2024 ? 2.3 : 1.6)
          .attr("opacity", yr === 2026 ? 0.85 : 0.95)
          .attr("d", line);

        if (animate) animatePathSweep(yrPath, 2000, yrIdx * 120);
      });

      drawDatedCallout(
        xDoy(18),
        yTemp(18.2),
        "Warm Januaries (2025–2026)",
        `${formatTemp(18.2)} vs. ${formatTemp(6.8)} in Jan 2023`,
        "#f59e0b",
        false,
        animate
      );

      drawLegend([
        { color: "#38bdf8", text: "2023 Baseline (42k MW)" },
        { color: "#ff5a36", text: "2024 Peak (353k MW)" },
        { color: "#f59e0b", text: "2025 (312k MW)" },
        { color: "#10b981", text: "2026 (to Nov 15)" }
      ], textColor);
    } else {
      d3.select("#chart-title h3").text(`Chapter 04 · Full 4-Year Diagnostic: Land Heat (${unitTag}), Ocean Buffer & Fire Power`);
      yAxisRightGroup.transition().duration(300).style("opacity", 1);
      xAxisGroup.transition().duration(450).call(d3.axisBottom(xScaleGlobal).ticks(7));

      const yTemp = d3.scaleLinear().domain([0, 60]).range([height, 0]);
      const yFire = d3.scaleSqrt().domain([0, 55000]).range([height, height * 0.25]);

      yAxisLeftGroup.transition().duration(450).call(
        d3.axisLeft(yTemp).ticks(6).tickFormat(d => `${Math.round(toDisplayTemp(d))}${unitTag}`)
      );
      yAxisRightGroup.transition().duration(450).call(d3.axisRight(yFire).tickValues([1000, 10000, 30000, 54000]).tickFormat(d => `${d / 1000}k MW`));
      gridGroup.transition().duration(450).call(d3.axisLeft(yTemp).ticks(6).tickSize(-width).tickFormat(""));

      const barW = Math.max(2.2, width / data.length);
      const fireBars = plotGroup.selectAll(".fire-bar")
        .data(data.filter(d => (d[fireKey] || 0) > 0))
        .enter()
        .append("rect")
        .attr("class", "fire-bar")
        .attr("x", d => xScaleGlobal(d.date))
        .attr("width", barW)
        .attr("fill", "#f59e0b")
        .attr("opacity", 0.9);

      if (animate) {
        fireBars
          .attr("y", height)
          .attr("height", 0)
          .transition()
          .delay(900)
          .duration(1100)
          .ease(d3.easeCubicOut)
          .attr("y", d => Math.min(height - 2, yFire(d[fireKey])))
          .attr("height", d => Math.max(2, height - yFire(d[fireKey])));
      } else {
        fireBars
          .attr("y", d => Math.min(height - 2, yFire(d[fireKey])))
          .attr("height", d => Math.max(2, height - yFire(d[fireKey])));
      }

      const landLine = d3.line()
        .defined(d => !isNaN(d[landKey]))
        .x(d => xScaleGlobal(d.date))
        .y(d => yTemp(d[landKey]));

      const oceanLine = d3.line()
        .defined(d => !isNaN(d[oceanKey]))
        .x(d => xScaleGlobal(d.date))
        .y(d => yTemp(d[oceanKey]));

      const landPath = plotGroup.append("path")
        .datum(data)
        .attr("fill", "none")
        .attr("stroke", "#ff5a36")
        .attr("stroke-width", 2.1)
        .attr("d", landLine);

      const oceanPath = plotGroup.append("path")
        .datum(data)
        .attr("fill", "none")
        .attr("stroke", "#38bdf8")
        .attr("stroke-width", 2.1)
        .attr("d", oceanLine);

      if (animate) {
        animatePathSweep(landPath, 2000);
        animatePathSweep(oceanPath, 2000, 140);
      }

      const peakFireDay = data.find(d => d.rawDate === "2024-07-25");
      if (peakFireDay) {
        drawDatedCallout(
          xScaleGlobal(peakFireDay.date),
          yFire(peakFireDay[fireKey] || 54021),
          "Jul 25, 2024 · 54,021 MW",
          "Record daily fire power (sqrt scale)",
          "#f59e0b",
          false,
          animate
        );
      }

      drawLegend([
        { color: "#ff5a36", text: "Land Mean (7d)" },
        { color: "#38bdf8", text: "Ocean Mean (7d)" },
        { color: "#f59e0b", text: "Daily Fire Power (MW, sqrt scale)" }
      ], textColor);

      attachTimelineHover(data, landKey, oceanKey, fireKey);
    }
  }

  updateTimelineCursor(false);
}

function attachTimelineHover(data, landKey, oceanKey, fireKey) {
  const bisect = d3.bisector(d => d.date).left;
  plotGroup.append("rect")
    .attr("width", width)
    .attr("height", height)
    .attr("fill", "transparent")
    .on("mousemove", (event) => {
      const [mx] = d3.pointer(event);
      const hoveredDate = xScaleGlobal.invert(mx);
      const idx = Math.min(data.length - 1, Math.max(0, bisect(data, hoveredDate)));
      const d = data[idx];
      const landVal = d[landKey];
      const oceanVal = d[oceanKey];
      const fireVal = d[fireKey] || 0;

      positionTooltipNearCursor(event, `
        <strong>${formatDate(d.date)}</strong><br/>
        Land Mean (7d): <span style="color:#ff5a36">${isNaN(landVal) ? "Missing" : formatTemp(landVal)}</span><br/>
        Ocean Mean (7d): <span style="color:#38bdf8">${isNaN(oceanVal) ? "Missing" : formatTemp(oceanVal)}</span><br/>
        Moisture p95 (TPWC): <span style="color:#10b981">${isNaN(d.moisture_p95) ? "Missing" : d.moisture_p95.toFixed(1) + " mm"}</span><br/>
        Daily Fire Power: <strong style="color:#f59e0b">${Math.round(fireVal).toLocaleString()} MW</strong>
      `);
    })
    .on("mouseleave", () => tooltip.classed("hidden", true));
}

function updateTimelineCursor(smoothSlide = false) {
  if (state.view === "wildfire" || (state.view === "explorer" && state.explorerMode === "yoy")) {
    cursorGroup.selectAll("*").remove();
    return;
  }
  const d = state.data[state.activeIndex];
  if (!d || !xScaleGlobal) return;

  const cx = xScaleGlobal(d.date);
  let line = cursorGroup.select(".timeline-cursor-line");
  if (line.empty()) {
    line = cursorGroup.append("line")
      .attr("class", "timeline-cursor-line")
      .attr("y1", 0)
      .attr("y2", height)
      .attr("x1", cx)
      .attr("x2", cx)
      .attr("stroke-width", 1.6)
      .attr("stroke-dasharray", "3,3");
  }

  line.attr("stroke", state.theme === "light" ? "#0f172a" : "#ffffff");

  if (smoothSlide && !reducedMotionQuery.matches) {
    line.transition()
      .duration(360)
      .ease(d3.easeCubicOut)
      .attr("x1", cx)
      .attr("x2", cx);
  } else {
    line.attr("x1", cx).attr("x2", cx);
  }
}

function drawLegend(items, textColor) {
  let offset = 0;
  items.forEach(item => {
    const g = legendGroup.append("g").attr("transform", `translate(${offset}, 0)`);
    g.append("rect").attr("width", 11).attr("height", 11).attr("rx", 2).attr("fill", item.color);
    g.append("text")
      .attr("x", 16)
      .attr("y", 9.5)
      .attr("fill", textColor)
      .attr("font-size", "11.5px")
      .attr("font-weight", "500")
      .text(item.text);
    offset += item.text.length * 6.4 + 28;
  });
}

function advanceOneDay() {
  const loopBadge = document.getElementById("loop-badge");
  if (state.activeIndex + 1 >= state.data.length) {
    state.activeIndex = 0;
    loopBadge.classList.remove("hidden");
  } else {
    state.activeIndex += 1;
    if (state.activeIndex > 15) loopBadge.classList.add("hidden");
  }
  updateMap();
  if (state.view === "wildfire") renderChart(false);
  else updateTimelineCursor(false);
}

function startPlaybackInterval() {
  if (state.timer) clearInterval(state.timer);
  const intervalMs = Math.round(BASE_PLAYBACK_INTERVAL_MS / state.playbackSpeed);
  state.timer = setInterval(advanceOneDay, intervalMs);
}

function togglePlayback() {
  const btn = document.getElementById("play-btn");
  const loopBadge = document.getElementById("loop-badge");
  tooltip.classed("hidden", true);

  if (state.isPlaying) {
    clearInterval(state.timer);
    state.timer = null;
    state.isPlaying = false;
    btn.textContent = "▶ Play";
    loopBadge.classList.add("hidden");
  } else {
    state.isPlaying = true;
    btn.textContent = "⏸ Pause";
    startPlaybackInterval();
  }
}

function setupInteractions() {
  // Unit toggle buttons (°C / °F)
  document.querySelectorAll(".unit-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      setTemperatureUnit(btn.dataset.unitChoice);
    });
  });

  const themeDropdown = document.getElementById("theme-dropdown");
  const themeBtn = document.getElementById("theme-toggle");
  const themeMenu = document.getElementById("theme-menu");

  themeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const isHidden = themeMenu.classList.toggle("hidden");
    themeBtn.setAttribute("aria-expanded", String(!isHidden));
  });

  document.querySelectorAll(".theme-option").forEach(option => {
    option.addEventListener("click", () => {
      applyThemePreference(option.dataset.themeChoice);
      themeMenu.classList.add("hidden");
      themeBtn.setAttribute("aria-expanded", "false");
    });
  });

  document.addEventListener("click", (e) => {
    if (!themeDropdown.contains(e.target)) {
      themeMenu.classList.add("hidden");
      themeBtn.setAttribute("aria-expanded", "false");
    }
  });

  document.getElementById("play-btn").addEventListener("click", togglePlayback);
  document.getElementById("date-slider").addEventListener("input", function () {
    state.activeIndex = +this.value;
    updateMap();
    if (state.view === "wildfire") renderChart(false);
    else updateTimelineCursor(false);
  });

  const speedSlider = document.getElementById("speed-slider");
  const speedLabel = document.getElementById("speed-label");
  if (speedSlider && speedLabel) {
    speedSlider.addEventListener("input", function () {
      const nextSpeed = parseFloat(this.value) || 1;
      state.playbackSpeed = nextSpeed;
      speedLabel.textContent = `${nextSpeed % 1 === 0 ? nextSpeed.toFixed(1) : nextSpeed}×`;
      if (state.isPlaying) {
        startPlaybackInterval();
      }
    });
  }

  d3.select("#region-select").on("change", function () {
    const preservedIdx = state.activeIndex;
    state.region = this.value;
    state.activeIndex = preservedIdx;
    renderAll();
  });

  d3.selectAll("#view-pills .pill").on("click", function () {
    const preservedIdx = state.activeIndex;
    d3.selectAll("#view-pills .pill").classed("active", false);
    d3.select(this).classed("active", true);
    state.view = this.dataset.view;
    state.activeIndex = preservedIdx;
    updateSubmodeBar();
    renderAll();
  });

  const steps = document.querySelectorAll(".step");
  const observer = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        steps.forEach(s => s.classList.remove("is-active"));
        entry.target.classList.add("is-active");

        const targetView = entry.target.dataset.view;
        const targetSubstep = entry.target.dataset.substep;
        const targetDate = entry.target.dataset.date;
        const targetRegion = entry.target.dataset.region;

        if (targetView) {
          state.view = targetView;
          if (targetSubstep === "levels" || targetSubstep === "volatility") {
            state.whiplashMode = targetSubstep;
          }
          if (targetDate) {
            if (state.isPlaying) togglePlayback();
            const foundIdx = state.data.findIndex(d => d.rawDate === targetDate);
            if (foundIdx >= 0) state.activeIndex = foundIdx;
          }
          if (targetRegion) {
            state.region = targetRegion;
            const regSelect = document.getElementById("region-select");
            if (regSelect) regSelect.value = targetRegion;
          }
          d3.selectAll("#view-pills .pill").classed("active", function () {
            return this.dataset.view === targetView;
          });
          updateSubmodeBar();
          renderAll();
        }
      }
    });
  }, { rootMargin: "-30% 0px -45% 0px", threshold: 0.1 });

  steps.forEach(step => observer.observe(step));
}