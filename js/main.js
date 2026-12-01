const CSV_PATH = "data/california_goes_full_2023_2026.csv";
const US_ATLAS_URL = "https://cdn.jsdelivr.net/npm/us-atlas@3/states-10m.json";

const state = {
  data: [],
  caStateFeature: null,
  events: [],
  region: "ca",        // "ca" | "norcal" | "central" | "socal"
  view: "gradient",    // "gradient" | "whiplash" | "wildfire" | "explorer"
  activeIndex: 200,
  isPlaying: false,
  timer: null,
  theme: "dark"
};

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
    // OFFSHORE CALIFORNIA CURRENT ZONES
    {
      type: "Feature",
      properties: { id: "norcal", kind: "ocean", name: "NorCal Current (Offshore)" },
      geometry: { type: "Polygon", coordinates: [[[-126.2, 42.0], [-124.2, 42.0], [-123.7, 39.5], [-123.0, 38.0], [-125.3, 38.0], [-126.2, 42.0]]] }
    },
    {
      type: "Feature",
      properties: { id: "central", kind: "ocean", name: "Central Coast Ocean (Offshore)" },
      geometry: { type: "Polygon", coordinates: [[[-125.3, 38.0], [-123.0, 38.0], [-122.4, 37.5], [-121.8, 36.4], [-120.6, 35.0], [-123.3, 35.0], [-125.3, 38.0]]] }
    },
    {
      type: "Feature",
      properties: { id: "socal", kind: "ocean", name: "SoCal Bight Ocean (Offshore)" },
      geometry: { type: "Polygon", coordinates: [[[-123.3, 35.0], [-120.6, 35.0], [-120.4, 34.4], [-118.4, 33.9], [-117.1, 32.5], [-120.3, 32.5], [-123.3, 35.0]]] }
    }
  ]
};

// Color Scales
const landColorScale = d3.scaleSequential(d3.interpolateYlOrRd).domain([10, 58]);
const oceanColorScale = d3.scaleSequential(d3.interpolateYlGnBu).domain([23, 11]);
const moistureColorScale = d3.scaleSequential(d3.interpolateGnBu).domain([5, 42]);
const fireMapScale = d3.scaleSequential(d3.interpolateInferno).domain([0, 3500]);

// Map SVG Setup
const mapW = 265;
const mapH = 385;
const mapSvg = d3.select("#map-vis")
  .append("svg")
  .attr("viewBox", `0 0 ${mapW} ${mapH}`);

const defs = mapSvg.append("defs");
const projection = d3.geoMercator()
  .center([-120.3, 37.2])
  .scale(1580)
  .translate([mapW / 2 + 12, mapH / 2]);

const geoPath = d3.geoPath().projection(projection);
const mapOceanGroup = mapSvg.append("g").attr("class", "map-ocean");
const mapLandGroup = mapSvg.append("g").attr("class", "map-land");
const mapOutlineGroup = mapSvg.append("g").attr("class", "map-outline");
const mapAnimGroup = mapSvg.append("g").attr("class", "map-animations");
const mapLabelGroup = mapSvg.append("g").attr("class", "map-labels");

// Main Chart SVG Setup
const margin = { top: 28, right: 56, bottom: 38, left: 50 };
const width = 620 - margin.left - margin.right;
const height = 385 - margin.top - margin.bottom;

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
const legendGroup = svg.append("g").attr("class", "legend").attr("transform", "translate(6, -12)");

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
    ca_land: +d.ca_land_mean_c,
    ca_land_p95: +d.ca_land_p95_c,
    ca_ocean: +d.ca_ocean_mean_c,
    ca_ocean_p95: +d.ca_ocean_p95_c,
    gradient: +d.land_sea_gradient_c,
    norcal_land: +d.norcal_land_c,
    norcal_ocean: +d.norcal_ocean_c,
    central_land: +d.central_land_c,
    central_ocean: +d.central_ocean_c,
    socal_land: +d.socal_land_c,
    socal_ocean: +d.socal_ocean_c,
    moisture_mean: +d.ca_moisture_mean_mm,
    moisture_p95: +d.ca_moisture_p95_mm,
    high_moisture_pct: +d.ca_high_moisture_pct,
    ca_fire_pixels: +(d.ca_fire_pixels || 0),
    ca_fire_frp: +(d.ca_fire_frp_mw || 0),
    norcal_fire_frp: +(d.norcal_fire_frp_mw || 0),
    central_fire_frp: +(d.central_fire_frp_mw || 0),
    socal_fire_frp: +(d.socal_fire_frp_mw || 0)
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

  // Compute baseline thermal gradient departure (mean gradient ~18.5°C)
  const baselineGrad = d3.mean(clean, d => d.gradient) || 18.5;
  clean.forEach(row => {
    row.grad_anomaly = !isNaN(row.gradient_smooth) ? (row.gradient_smooth - baselineGrad) : NaN;
  });

  state.data = clean;

  if (usAtlas && usAtlas.objects && usAtlas.objects.states) {
    const statesGeo = topojson.feature(usAtlas, usAtlas.objects.states);
    state.caStateFeature = statesGeo.features.find(f => String(f.id) === "06" || f.properties.name === "California");
  }

  detectExtremeEvents(clean);
  buildEventJumpButtons();

  const slider = document.getElementById("date-slider");
  slider.max = clean.length - 1;
  slider.value = Math.min(200, clean.length - 1);
  state.activeIndex = +slider.value;

  initMap();
  setupInteractions();
  renderAll();
  startOverlayAnimationLoop();
});

function detectExtremeEvents(data) {
  let maxHeatIdx = 0;
  let maxMoistIdx = 0;
  let maxFireIdx = 0;

  data.forEach((d, i) => {
    if (!isNaN(d.ca_land_p95) && d.ca_land_p95 > (data[maxHeatIdx].ca_land_p95 || -999)) maxHeatIdx = i;
    if (!isNaN(d.moisture_p95) && d.moisture_p95 > (data[maxMoistIdx].moisture_p95 || -999)) maxMoistIdx = i;
    if (!isNaN(d.ca_fire_frp) && d.ca_fire_frp > (data[maxFireIdx].ca_fire_frp || -999)) maxFireIdx = i;
  });

  state.events = [
    {
      index: maxHeatIdx,
      date: data[maxHeatIdx].date,
      rawDate: data[maxHeatIdx].rawDate,
      label: `🔥 Peak Heat Dome (${data[maxHeatIdx].rawDate})`,
      view: "gradient",
      color: "#ff5a36"
    },
    {
      index: maxMoistIdx,
      date: data[maxMoistIdx].date,
      rawDate: data[maxMoistIdx].rawDate,
      label: `🌧️ Peak Atmospheric River (${data[maxMoistIdx].rawDate})`,
      view: "whiplash",
      color: "#10b981"
    },
    {
      index: maxFireIdx,
      date: data[maxFireIdx].date,
      rawDate: data[maxFireIdx].rawDate,
      label: `💥 Peak Wildfire Outbreak (${data[maxFireIdx].rawDate})`,
      view: "wildfire",
      color: "#f59e0b"
    }
  ];
}

function buildEventJumpButtons() {
  const bar = d3.select("#event-jump-bar");
  state.events.forEach(ev => {
    bar.append("button")
      .attr("class", "jump-pill")
      .text(ev.label)
      .on("click", () => {
        if (state.isPlaying) togglePlayback();
        state.activeIndex = ev.index;
        state.view = ev.view;
        d3.selectAll("#view-pills .pill").classed("active", function () {
          return this.dataset.view === ev.view;
        });
        renderAll();
      });
  });
}

function initMap() {
  if (state.caStateFeature) {
    defs.append("clipPath")
      .attr("id", "ca-state-clip")
      .append("path")
      .datum(state.caStateFeature)
      .attr("d", geoPath);

    mapLandGroup.attr("clip-path", "url(#ca-state-clip)");
  }

  const oceanFeatures = REGION_ZONES.features.filter(f => f.properties.kind === "ocean");
  const landFeatures = REGION_ZONES.features.filter(f => f.properties.kind === "land");

  mapOceanGroup.selectAll("path")
    .data(oceanFeatures)
    .enter()
    .append("path")
    .attr("class", "region-shape ocean-shape")
    .attr("d", geoPath)
    .attr("stroke", "#2a2a2a")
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
    .attr("stroke", "rgba(255,255,255,0.22)")
    .attr("stroke-width", 0.7)
    .on("click", handleMapClick)
    .on("mousemove", handleMapHover)
    .on("mouseleave", () => tooltip.classed("hidden", true));

  if (state.caStateFeature) {
    mapOutlineGroup.append("path")
      .datum(state.caStateFeature)
      .attr("d", geoPath)
      .attr("fill", "none")
      .attr("stroke", "#ffffff")
      .attr("stroke-width", 1.35)
      .attr("pointer-events", "none");
  }

  mapLabelGroup.append("text")
    .attr("x", 10)
    .attr("y", 18)
    .attr("class", "map-caption")
    .attr("font-size", "11px")
    .attr("font-weight", "700")
    .text("California & Current");

  mapLabelGroup.append("text")
    .attr("x", 10)
    .attr("y", mapH - 10)
    .attr("font-size", "10px")
    .attr("fill", "#7a7a7a")
    .text("Click any region to isolate");
}

function handleMapClick(event, feature) {
  const clickedRegion = feature.properties.id;
  state.region = state.region === clickedRegion ? "ca" : clickedRegion;
  document.getElementById("region-select").value = state.region;
  renderAll();
}

function handleMapHover(event, feature) {
  const d = state.data[state.activeIndex];
  if (!d) return;
  const reg = feature.properties.id;
  const val = feature.properties.kind === "land" ? d[`${reg}_land_smooth`] : d[`${reg}_ocean_smooth`];
  const fireMw = d[`${reg}_fire_frp`] || 0;

  tooltip
    .classed("hidden", false)
    .style("left", "20px")
    .style("top", "155px")
    .html(`
      <strong>${feature.properties.name}</strong><br/>
      Date: ${d.rawDate}<br/>
      ${feature.properties.kind === "land" ? "Land Temp" : "Ocean Temp"}: <strong>${isNaN(val) ? "N/A" : val.toFixed(1) + "°C"}</strong><br/>
      Regional Fire Power: <span style="color:#f59e0b">${fireMw.toFixed(0)} MW</span><br/>
      <em>Click region to filter charts</em>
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

  document.getElementById("kpi-land").textContent = isNaN(landVal) ? "--" : `${landVal.toFixed(1)}°C`;
  document.getElementById("kpi-ocean").textContent = isNaN(oceanVal) ? "--" : `${oceanVal.toFixed(1)}°C`;
  document.getElementById("kpi-grad").textContent = isNaN(gradVal) ? "--" : `${gradVal.toFixed(1)}°C`;
  document.getElementById("kpi-moist").textContent = isNaN(moistVal) ? "--" : `${moistVal.toFixed(1)} mm`;
  document.getElementById("kpi-fire").textContent = `${fireVal.toFixed(0)} MW`;
}

function updateMap() {
  const d = state.data[state.activeIndex];
  if (!d) return;

  document.getElementById("active-date-badge").textContent = d.rawDate;
  document.getElementById("date-slider").value = state.activeIndex;
  updateKPIs(d);

  const isLight = state.theme === "light";
  mapLabelGroup.select(".map-caption").attr("fill", isLight ? "#111318" : "#f5f5f5");
  mapOutlineGroup.select("path").attr("stroke", isLight ? "#111318" : "#ffffff");

  mapSvg.selectAll(".region-shape")
    .attr("opacity", f => (state.region === "ca" || state.region === f.properties.id) ? 1 : 0.22)
    .attr("fill", f => {
      const reg = f.properties.id;
      if (state.view === "whiplash") {
        const m = d.moisture_p95_smooth || d.moisture_mean_smooth || 12;
        return f.properties.kind === "ocean"
          ? moistureColorScale(m)
          : (isNaN(d[`${reg}_land_smooth`]) ? "#222222" : landColorScale(d[`${reg}_land_smooth`]));
      }
      if (state.view === "wildfire" && f.properties.kind === "land") {
        const frp = d[`${reg}_fire_frp`] || 0;
        return frp > 20 ? fireMapScale(Math.min(3500, frp)) : (isLight ? "#e5e7eb" : "#181818");
      }
      if (f.properties.kind === "land") {
        const t = d[`${reg}_land_smooth`];
        return isNaN(t) ? "#222222" : landColorScale(t);
      } else {
        const t = d[`${reg}_ocean_smooth`];
        return isNaN(t) ? "#161616" : oceanColorScale(t);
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
        // Chapter 01 Animation: Onshore Coastal Breeze Flow
        const grad = d.gradient || 20;
        const speedFactor = Math.max(0.5, Math.min(2.6, grad / 18));
        const shift = ((phase * speedFactor * 8) % 24);

        const breezeLinks = [
          { ocean: [-124.9, 40.2], land: [-121.6, 40.2] },
          { ocean: [-123.5, 36.8], land: [-120.2, 36.8] },
          { ocean: [-120.6, 33.8], land: [-117.2, 33.8] }
        ];

        breezeLinks.forEach(pair => {
          const p1 = projection(pair.ocean);
          const p2 = projection(pair.land);
          mapAnimGroup.append("line")
            .attr("x1", p1[0]).attr("y1", p1[1])
            .attr("x2", p2[0]).attr("y2", p2[1])
            .attr("stroke", "#38bdf8")
            .attr("stroke-width", 2.3)
            .attr("stroke-dasharray", "6,6")
            .attr("stroke-dashoffset", -shift)
            .attr("opacity", 0.9);
        });
      } else if (state.view === "whiplash") {
        // Chapter 02 Animation: Sweeping Atmospheric River Moisture Plumes
        const moist = d.moisture_p95_smooth || 15;
        const isAR = moist >= 28;
        const dashOffset = -((phase * (isAR ? 22 : 9)) % 30);

        const plumes = [
          [[-126.5, 41.2], [-123.5, 40.6], [-120.2, 39.8]],
          [[-125.8, 38.2], [-122.4, 37.5], [-119.0, 36.6]],
          [[-124.0, 35.0], [-120.0, 34.3], [-116.5, 33.5]]
        ];

        const plumeGenerator = d3.line()
          .x(pt => projection(pt)[0])
          .y(pt => projection(pt)[1])
          .curve(d3.curveBasis);

        plumes.forEach(coords => {
          mapAnimGroup.append("path")
            .attr("d", plumeGenerator(coords))
            .attr("fill", "none")
            .attr("stroke", isAR ? "#10b981" : "#38bdf8")
            .attr("stroke-width", isAR ? 4.2 : 1.7)
            .attr("stroke-linecap", "round")
            .attr("stroke-dasharray", "12,8")
            .attr("stroke-dashoffset", dashOffset)
            .attr("opacity", isAR ? 0.95 : 0.45);
        });
      } else if (state.view === "wildfire" || state.view === "explorer") {
        // Chapter 03/04 Animation: Active Wildfire Flare Beacons scaled by Regional FRP
        const fireZones = [
          { coords: [-121.6, 39.9], frp: d.norcal_fire_frp || 0 },
          { coords: [-119.8, 36.7], frp: d.central_fire_frp || 0 },
          { coords: [-117.3, 34.1], frp: d.socal_fire_frp || 0 }
        ];

        fireZones.forEach(zone => {
          if (zone.frp > 15) {
            const pt = projection(zone.coords);
            const maxR = Math.min(34, 8 + Math.sqrt(zone.frp) * 0.45);
            const r = 4 + ((phase * 12) % maxR);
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
    }

    animFrameId = requestAnimationFrame(tick);
  }

  if (animFrameId) cancelAnimationFrame(animFrameId);
  animFrameId = requestAnimationFrame(tick);
}

function renderAll() {
  updateMap();
  renderChart();
}

function renderChart() {
  const data = state.data;
  if (!data.length) return;

  plotGroup.selectAll("*").remove();
  annotationGroup.selectAll("*").remove();
  legendGroup.selectAll("*").remove();
  cursorGroup.selectAll("*").remove();

  const isLight = state.theme === "light";
  const textColor = isLight ? "#3c424d" : "#b8b8b8";
  const mutedColor = isLight ? "#68707e" : "#7a7a7a";
  const { landKey, oceanKey, fireKey } = getSeriesKeys();

  xScaleGlobal = d3.scaleTime()
    .domain(d3.extent(data, d => d.date))
    .range([0, width]);

  // =========================================================================
  // CHAPTER 01: DIVERGING COASTAL BALANCE ANOMALY CHART
  // =========================================================================
  if (state.view === "gradient") {
    d3.select("#chart-title h3").text("Chapter 01 · Coastal Thermal Balance Departure (°C vs. Normal)");
    yAxisRightGroup.style("opacity", 0);

    xAxisGroup.call(d3.axisBottom(xScaleGlobal).ticks(7));

    const yAnom = d3.scaleLinear().domain([-18, 18]).range([height, 0]);
    yAxisLeftGroup.call(d3.axisLeft(yAnom).ticks(7).tickFormat(d => (d > 0 ? `+${d}°C` : `${d}°C`)));
    gridGroup.call(d3.axisLeft(yAnom).ticks(7).tickSize(-width).tickFormat(""));

    const zeroY = yAnom(0);

    // Above zero = Inland Heat Overpowering Buffer (Orange/Red)
    const areaAbove = d3.area()
      .defined(d => !isNaN(d.grad_anomaly))
      .x(d => xScaleGlobal(d.date))
      .y0(zeroY)
      .y1(d => yAnom(Math.max(0, d.grad_anomaly)));

    // Below zero = Strong Cold Marine Cooling (Sky Blue)
    const areaBelow = d3.area()
      .defined(d => !isNaN(d.grad_anomaly))
      .x(d => xScaleGlobal(d.date))
      .y0(zeroY)
      .y1(d => yAnom(Math.min(0, d.grad_anomaly)));

    plotGroup.append("path").datum(data).attr("fill", "rgba(255, 90, 54, 0.35)").attr("d", areaAbove);
    plotGroup.append("path").datum(data).attr("fill", "rgba(56, 189, 248, 0.35)").attr("d", areaBelow);

    const line = d3.line()
      .defined(d => !isNaN(d.grad_anomaly))
      .x(d => xScaleGlobal(d.date))
      .y(d => yAnom(d.grad_anomaly));

    plotGroup.append("path")
      .datum(data)
      .attr("fill", "none")
      .attr("stroke", isLight ? "#111318" : "#f5f5f5")
      .attr("stroke-width", 1.7)
      .attr("d", line);

    // Center Normal Equilibrium Line
    plotGroup.append("line")
      .attr("x1", 0).attr("x2", width)
      .attr("y1", zeroY).attr("y2", zeroY)
      .attr("stroke", mutedColor)
      .attr("stroke-width", 1.2);

    plotGroup.append("text")
      .attr("x", 8).attr("y", yAnom(13))
      .attr("fill", "#ff5a36").attr("font-size", "10px").attr("font-weight", "600")
      .text("▲ Extreme Inland Heat Surge (Marine Buffer Stalled)");

    plotGroup.append("text")
      .attr("x", 8).attr("y", yAnom(-14))
      .attr("fill", "#38bdf8").attr("font-size", "10px").attr("font-weight", "600")
      .text("▼ Strong Coastal Upwelling & Fog Cooling");

    attachTimelineHover(data, landKey, oceanKey, fireKey);
  }

  // =========================================================================
  // CHAPTER 02: MIRRORED BUTTERFLY WHIPLASH SPINE (HEAT UP / MOISTURE DOWN)
  // =========================================================================
  else if (state.view === "whiplash") {
    d3.select("#chart-title h3").text("Chapter 02 · Hydroclimate Whiplash: Heat Domes (Up) vs. Atmospheric Rivers (Down)");
    yAxisRightGroup.style("opacity", 1);

    xAxisGroup.call(d3.axisBottom(xScaleGlobal).ticks(7));

    const midY = height / 2;
    // Top half: Land Heat (0 to 65°C)
    const yTopHeat = d3.scaleLinear().domain([0, 65]).range([midY, 0]);
    // Bottom half: Atmospheric Moisture inverted (0 to 45mm)
    const yBotMoist = d3.scaleLinear().domain([0, 45]).range([midY, height]);

    yAxisLeftGroup.call(d3.axisLeft(yTopHeat).ticks(4).tickFormat(d => `${d}°C`));
    yAxisRightGroup.call(d3.axisRight(yBotMoist).ticks(4).tickFormat(d => `${d}mm`));
    gridGroup.call(d3.axisLeft(yTopHeat).ticks(4).tickSize(-width).tickFormat(""));

    // Top Heat Area
    const heatArea = d3.area()
      .defined(d => !isNaN(d[landKey]))
      .x(d => xScaleGlobal(d.date))
      .y0(midY)
      .y1(d => yTopHeat(d[landKey]));

    plotGroup.append("path").datum(data).attr("fill", "rgba(255, 90, 54, 0.42)").attr("d", heatArea);

    // Bottom Inverted Moisture Bars
    const barW = Math.max(1.3, width / data.length);
    plotGroup.selectAll(".whiplash-moist")
      .data(data.filter(d => !isNaN(d.moisture_p95)))
      .enter()
      .append("rect")
      .attr("x", d => xScaleGlobal(d.date))
      .attr("y", midY)
      .attr("width", barW)
      .attr("height", d => yBotMoist(d.moisture_p95) - midY)
      .attr("fill", d => d.moisture_p95 >= 30 ? "#10b981" : "rgba(16, 185, 129, 0.35)");

    // Center Spine
    plotGroup.append("line")
      .attr("x1", 0).attr("x2", width)
      .attr("y1", midY).attr("y2", midY)
      .attr("stroke", isLight ? "#111318" : "#ffffff")
      .attr("stroke-width", 1.3);

    // Atmospheric River Threshold Line (30mm)
    plotGroup.append("line")
      .attr("x1", 0).attr("x2", width)
      .attr("y1", yBotMoist(30)).attr("y2", yBotMoist(30))
      .attr("stroke", "#10b981").attr("stroke-dasharray", "4,4");

    plotGroup.append("text")
      .attr("x", 8).attr("y", yBotMoist(30) - 5)
      .attr("fill", "#10b981").attr("font-size", "10px").attr("font-weight", "600")
      .text("▼ Atmospheric River Flood Threshold (≥30 mm)");

    drawLegend([
      { color: "#ff5a36", text: "Inland Heat Spike (°C)" },
      { color: "#10b981", text: "Atmospheric Moisture Plume (mm)" }
    ], textColor);

    attachTimelineHover(data, landKey, oceanKey, fireKey);
  }

  // =========================================================================
  // CHAPTER 03: 2D WILDFIRE TINDERBOX QUADRANT (HEAT x DRYNESS x FIRE POWER)
  // =========================================================================
  else if (state.view === "wildfire") {
    d3.select("#chart-title h3").text("Chapter 03 · The Wildfire Tinderbox: Land Heat × Atmospheric Dryness × Fire Power");
    yAxisRightGroup.style("opacity", 0);

    // X-Axis: Land Surface Temp (10°C to 62°C)
    const xHeat = d3.scaleLinear().domain([10, 62]).range([0, width]);
    // Y-Axis: Atmospheric Moisture inverted so TOP = BONE DRY (0mm) and BOTTOM = WET (42mm)
    const yDry = d3.scaleLinear().domain([42, 0]).range([height, 0]);
    const rFire = d3.scaleSqrt().domain([0, 4000]).range([2.2, 20]);

    xAxisGroup.call(d3.axisBottom(xHeat).ticks(7).tickFormat(d => `${d}°C`));
    yAxisLeftGroup.call(d3.axisLeft(yDry).ticks(6).tickFormat(d => `${d}mm`));
    gridGroup.call(d3.axisLeft(yDry).ticks(6).tickSize(-width).tickFormat(""));

    // Highlight Top-Right Extreme Danger Quadrant (>42°C & <15mm Moisture)
    const dangerX = xHeat(42);
    const dangerY = yDry(15);
    plotGroup.append("rect")
      .attr("x", dangerX)
      .attr("y", 0)
      .attr("width", width - dangerX)
      .attr("height", dangerY)
      .attr("fill", "rgba(245, 158, 11, 0.11)")
      .attr("stroke", "rgba(245, 158, 11, 0.45)")
      .attr("stroke-dasharray", "4,4");

    plotGroup.append("text")
      .attr("x", dangerX + 8)
      .attr("y", 16)
      .attr("fill", "#f59e0b")
      .attr("font-size", "10px")
      .attr("font-weight", "700")
      .text("EXTREME FIRE DANGER ZONE (Hot + Bone Dry)");

    // Plot daily points (non-fire days subtle, active fire days bright & sized by MW)
    const validDays = data.filter(d => !isNaN(d[landKey]) && !isNaN(d.moisture_mean));

    plotGroup.selectAll(".fire-dot")
      .data(validDays)
      .enter()
      .append("circle")
      .attr("cx", d => xHeat(d[landKey]))
      .attr("cy", d => yDry(d.moisture_mean))
      .attr("r", d => (d[fireKey] || 0) > 10 ? rFire(d[fireKey]) : 2.1)
      .attr("fill", d => (d[fireKey] || 0) > 10 ? "#f59e0b" : (isLight ? "#cbd5e1" : "#262626"))
      .attr("stroke", d => (d[fireKey] || 0) > 10 ? "#ff5a36" : "none")
      .attr("stroke-width", 1.1)
      .attr("opacity", d => (d[fireKey] || 0) > 10 ? 0.85 : 0.45)
      .on("mousemove", (event, d) => {
        const idx = data.indexOf(d);
        if (idx >= 0) {
          state.activeIndex = idx;
          updateMap();
        }
        tooltip
          .classed("hidden", false)
          .style("right", "24px")
          .style("top", "175px")
          .html(`
            <strong>${formatDate(d.date)}</strong><br/>
            Land Surface Temp: <span style="color:#ff5a36">${d[landKey].toFixed(1)}°C</span><br/>
            Atmospheric Moisture: <span style="color:#10b981">${d.moisture_mean.toFixed(1)} mm</span><br/>
            Active Fire Power: <strong style="color:#f59e0b">${(d[fireKey] || 0).toFixed(0)} MW</strong>
          `);
      })
      .on("mouseleave", () => tooltip.classed("hidden", true));

    // Active scrubbed day highlight ring in scatter plot
    const cur = data[state.activeIndex];
    if (cur && !isNaN(cur[landKey]) && !isNaN(cur.moisture_mean)) {
      cursorGroup.append("circle")
        .attr("cx", xHeat(cur[landKey]))
        .attr("cy", yDry(cur.moisture_mean))
        .attr("r", 8)
        .attr("fill", "none")
        .attr("stroke", isLight ? "#111318" : "#ffffff")
        .attr("stroke-width", 2);
    }

    drawLegend([
      { color: "#f59e0b", text: "Active Wildfire Day (Size = Fire Power MW)" },
      { color: isLight ? "#cbd5e1" : "#333333", text: "No Major Fire" }
    ], textColor);
  }

  // =========================================================================
  // CHAPTER 04: FULL 4-YEAR MULTI-METRIC EXPLORER WITH FIRE SPIKES
  // =========================================================================
  else {
    d3.select("#chart-title h3").text("Chapter 04 · Full 4-Year Diagnostic: Land Heat, Ocean Buffer & Wildfire Spikes");
    yAxisRightGroup.style("opacity", 1);

    xAxisGroup.call(d3.axisBottom(xScaleGlobal).ticks(7));

    const yTemp = d3.scaleLinear().domain([0, 65]).range([height, 0]);
    const yFire = d3.scaleLinear().domain([0, 4000]).range([height, height * 0.45]);

    yAxisLeftGroup.call(d3.axisLeft(yTemp).ticks(6).tickFormat(d => `${d}°C`));
    yAxisRightGroup.call(d3.axisRight(yFire).ticks(4).tickFormat(d => `${d}MW`));
    gridGroup.call(d3.axisLeft(yTemp).ticks(6).tickSize(-width).tickFormat(""));

    // Wildfire Radiative Power Spikes at Bottom
    const barW = Math.max(1.5, width / data.length);
    plotGroup.selectAll(".fire-bar")
      .data(data.filter(d => (d[fireKey] || 0) > 10))
      .enter()
      .append("rect")
      .attr("x", d => xScaleGlobal(d.date))
      .attr("y", d => yFire(Math.min(4000, d[fireKey])))
      .attr("width", barW)
      .attr("height", d => height - yFire(Math.min(4000, d[fireKey])))
      .attr("fill", "#f59e0b")
      .attr("opacity", 0.85);

    const landLine = d3.line()
      .defined(d => !isNaN(d[landKey]))
      .x(d => xScaleGlobal(d.date))
      .y(d => yTemp(d[landKey]));

    const oceanLine = d3.line()
      .defined(d => !isNaN(d[oceanKey]))
      .x(d => xScaleGlobal(d.date))
      .y(d => yTemp(d[oceanKey]));

    plotGroup.append("path")
      .datum(data)
      .attr("fill", "none")
      .attr("stroke", "#ff5a36")
      .attr("stroke-width", 2.1)
      .attr("d", landLine);

    plotGroup.append("path")
      .datum(data)
      .attr("fill", "none")
      .attr("stroke", "#38bdf8")
      .attr("stroke-width", 2.1)
      .attr("d", oceanLine);

    drawLegend([
      { color: "#ff5a36", text: "Land Temp" },
      { color: "#38bdf8", text: "Ocean Temp" },
      { color: "#f59e0b", text: "Wildfire Power (MW)" }
    ], textColor);

    attachTimelineHover(data, landKey, oceanKey, fireKey);
  }

  updateTimelineCursor();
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
      state.activeIndex = idx;
      updateMap();
      updateTimelineCursor();

      const d = data[idx];
      const landVal = d[landKey];
      const oceanVal = d[oceanKey];
      const fireVal = d[fireKey] || 0;

      tooltip
        .classed("hidden", false)
        .style("right", "24px")
        .style("top", "175px")
        .html(`
          <strong>${formatDate(d.date)}</strong><br/>
          Land Temp: <span style="color:#ff5a36">${isNaN(landVal) ? "N/A" : landVal.toFixed(1) + "°C"}</span><br/>
          Ocean Temp: <span style="color:#38bdf8">${isNaN(oceanVal) ? "N/A" : oceanVal.toFixed(1) + "°C"}</span><br/>
          Moisture (p95): <span style="color:#10b981">${isNaN(d.moisture_p95) ? "N/A" : d.moisture_p95.toFixed(1) + " mm"}</span><br/>
          Fire Power: <strong style="color:#f59e0b">${fireVal.toFixed(0)} MW</strong>
        `);
    })
    .on("mouseleave", () => tooltip.classed("hidden", true));
}

function updateTimelineCursor() {
  if (state.view === "wildfire") return; // Scatter plot draws its own highlight ring
  cursorGroup.selectAll("*").remove();
  const d = state.data[state.activeIndex];
  if (!d || !xScaleGlobal) return;

  const cx = xScaleGlobal(d.date);
  cursorGroup.append("line")
    .attr("x1", cx).attr("x2", cx)
    .attr("y1", 0).attr("y2", height)
    .attr("stroke", state.theme === "light" ? "#111318" : "#ffffff")
    .attr("stroke-width", 1.5)
    .attr("stroke-dasharray", "3,3");
}

function drawLegend(items, textColor) {
  let offset = 0;
  items.forEach(item => {
    const g = legendGroup.append("g").attr("transform", `translate(${offset}, 0)`);
    g.append("rect").attr("width", 10).attr("height", 10).attr("rx", 2).attr("fill", item.color);
    g.append("text")
      .attr("x", 15)
      .attr("y", 9)
      .attr("fill", textColor)
      .attr("font-size", "10.5px")
      .text(item.text);
    offset += item.text.length * 6.2 + 28;
  });
}

function togglePlayback() {
  const btn = document.getElementById("play-btn");
  if (state.isPlaying) {
    clearInterval(state.timer);
    state.isPlaying = false;
    btn.textContent = "▶ Play";
  } else {
    state.isPlaying = true;
    btn.textContent = "⏸ Pause";
    state.timer = setInterval(() => {
      state.activeIndex = (state.activeIndex + 2) % state.data.length;
      updateMap();
      if (state.view === "wildfire") renderChart();
      else updateTimelineCursor();
    }, 65);
  }
}

function setupInteractions() {
  const themeBtn = document.getElementById("theme-toggle");
  themeBtn.addEventListener("click", () => {
    state.theme = state.theme === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", state.theme);
    document.getElementById("theme-icon").textContent = state.theme === "dark" ? "☀️" : "🌙";
    document.getElementById("theme-label").textContent = state.theme === "dark" ? "Light Mode" : "Dark Mode";
    renderAll();
  });

  document.getElementById("play-btn").addEventListener("click", togglePlayback);
  document.getElementById("date-slider").addEventListener("input", function () {
    state.activeIndex = +this.value;
    updateMap();
    if (state.view === "wildfire") renderChart();
    else updateTimelineCursor();
  });

  d3.select("#region-select").on("change", function () {
    state.region = this.value;
    renderAll();
  });

  d3.selectAll("#view-pills .pill").on("click", function () {
    d3.selectAll("#view-pills .pill").classed("active", false);
    d3.select(this).classed("active", true);
    state.view = this.dataset.view;
    renderAll();
  });

  const steps = document.querySelectorAll(".step");
  const observer = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        steps.forEach(s => s.classList.remove("is-active"));
        entry.target.classList.add("is-active");

        const targetView = entry.target.dataset.view;
        if (targetView) {
          state.view = targetView;
          d3.selectAll("#view-pills .pill").classed("active", function () {
            return this.dataset.view === targetView;
          });
          renderAll();
        }
      }
    });
  }, { rootMargin: "-35% 0px -45% 0px", threshold: 0.1 });

  steps.forEach(step => observer.observe(step));
}