const CSV_PATH = "data/california_goes_full_2023_2026.csv";

const state = {
  data: [],
  region: "ca",        // "ca" | "norcal" | "central" | "socal"
  view: "gradient",    // "gradient" | "extremes" | "moisture"
  activeIndex: 200,
  isPlaying: false,
  timer: null,
  theme: "dark"
};

// GeoJSON Polygons for California Land & Adjacent California Current Ocean Zones
const CA_GEOJSON = {
  type: "FeatureCollection",
  features: [
    // LAND REGIONS
    {
      type: "Feature",
      properties: { id: "norcal", kind: "land", name: "NorCal Land (38°N–42°N)", center: [-122.0, 40.0] },
      geometry: {
        type: "Polygon",
        coordinates: [[[-124.2, 42.0], [-120.0, 42.0], [-120.0, 38.0], [-123.0, 38.0], [-123.8, 39.5], [-124.2, 42.0]]]
      }
    },
    {
      type: "Feature",
      properties: { id: "central", kind: "land", name: "Central Coast & Valley (35°N–38°N)", center: [-120.2, 36.6] },
      geometry: {
        type: "Polygon",
        coordinates: [[[-123.0, 38.0], [-120.0, 38.0], [-117.8, 35.0], [-120.6, 35.0], [-121.9, 36.6], [-122.5, 37.7], [-123.0, 38.0]]]
      }
    },
    {
      type: "Feature",
      properties: { id: "socal", kind: "land", name: "SoCal Land (32°N–35°N)", center: [-116.8, 33.6] },
      geometry: {
        type: "Polygon",
        coordinates: [[[-120.6, 35.0], [-117.8, 35.0], [-114.6, 34.8], [-114.6, 32.7], [-117.1, 32.5], [-118.4, 33.9], [-120.6, 34.5], [-120.6, 35.0]]]
      }
    },
    // OFFSHORE CALIFORNIA CURRENT OCEAN ZONES
    {
      type: "Feature",
      properties: { id: "norcal", kind: "ocean", name: "NorCal Current (Offshore)", center: [-125.0, 40.0] },
      geometry: {
        type: "Polygon",
        coordinates: [[[-126.0, 42.0], [-124.2, 42.0], [-123.8, 39.5], [-123.0, 38.0], [-125.2, 38.0], [-126.0, 42.0]]]
      }
    },
    {
      type: "Feature",
      properties: { id: "central", kind: "ocean", name: "Central Coast Ocean (Offshore)", center: [-123.5, 36.5] },
      geometry: {
        type: "Polygon",
        coordinates: [[[-125.2, 38.0], [-123.0, 38.0], [-122.5, 37.7], [-121.9, 36.6], [-120.6, 35.0], [-123.2, 35.0], [-125.2, 38.0]]]
      }
    },
    {
      type: "Feature",
      properties: { id: "socal", kind: "ocean", name: "SoCal Bight Ocean (Offshore)", center: [-120.5, 33.4] },
      geometry: {
        type: "Polygon",
        coordinates: [[[-123.2, 35.0], [-120.6, 35.0], [-120.6, 34.5], [-118.4, 33.9], [-117.1, 32.5], [-120.2, 32.5], [-123.2, 35.0]]]
      }
    }
  ]
};

// Color Scales
const landColorScale = d3.scaleSequential(d3.interpolateYlOrRd).domain([10, 58]);
const oceanColorScale = d3.scaleSequential(d3.interpolateYlGnBu).domain([23, 11]); // Darker blue = colder upwelling
const moistureColorScale = d3.scaleSequential(d3.interpolateGnBu).domain([5, 42]);

// Map SVG Setup
const mapW = 260;
const mapH = 380;
const mapSvg = d3.select("#map-vis")
  .append("svg")
  .attr("viewBox", `0 0 ${mapW} ${mapH}`);

const projection = d3.geoMercator()
  .center([-120.4, 37.2])
  .scale(1550)
  .translate([mapW / 2 + 12, mapH / 2]);

const geoPath = d3.geoPath().projection(projection);
const mapShapesGroup = mapSvg.append("g").attr("class", "map-shapes");
const mapAnimGroup = mapSvg.append("g").attr("class", "map-animations");
const mapLabelGroup = mapSvg.append("g").attr("class", "map-labels");

// Timeline SVG Setup
const margin = { top: 24, right: 54, bottom: 34, left: 46 };
const width = 620 - margin.left - margin.right;
const height = 380 - margin.top - margin.bottom;

const svg = d3.select("#vis")
  .append("svg")
  .attr("viewBox", `0 0 ${width + margin.left + margin.right} ${height + margin.top + margin.bottom}`)
  .append("g")
  .attr("transform", `translate(${margin.left},${margin.top})`);

const gridGroup = svg.append("g").attr("class", "grid");
const plotGroup = svg.append("g").attr("class", "plot");
const cursorGroup = svg.append("g").attr("class", "cursor-layer");
const xAxisGroup = svg.append("g").attr("class", "axis x-axis").attr("transform", `translate(0,${height})`);
const yAxisLeftGroup = svg.append("g").attr("class", "axis y-axis-left");
const yAxisRightGroup = svg.append("g").attr("class", "axis y-axis-right").attr("transform", `translate(${width},0)`);
const legendGroup = svg.append("g").attr("class", "legend").attr("transform", "translate(6, -8)");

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
  high_moisture_pct: +d.ca_high_moisture_pct
})).then(raw => {
  const clean = raw.filter(d => d.date !== null).sort((a, b) => a.date - b.date);

  const keys = [
    "ca_land", "ca_ocean", "ca_land_p95", "ca_ocean_p95",
    "norcal_land", "norcal_ocean", "central_land", "central_ocean",
    "socal_land", "socal_ocean", "moisture_mean", "moisture_p95"
  ];
  keys.forEach(k => {
    const smoothed = addRollingAverage(clean, k, 7);
    clean.forEach((row, i) => { row[`${k}_smooth`] = smoothed[i]; });
  });

  state.data = clean;
  const slider = document.getElementById("date-slider");
  slider.max = clean.length - 1;
  slider.value = Math.min(200, clean.length - 1);
  state.activeIndex = +slider.value;

  initMap();
  setupInteractions();
  renderAll();
  startOverlayAnimationLoop();
});

function initMap() {
  mapShapesGroup.selectAll("path")
    .data(CA_GEOJSON.features)
    .enter()
    .append("path")
    .attr("class", "region-shape")
    .attr("d", geoPath)
    .attr("stroke", "#64748b")
    .attr("stroke-width", 1.1)
    .on("click", (event, feature) => {
      const clickedRegion = feature.properties.id;
      state.region = state.region === clickedRegion ? "ca" : clickedRegion;
      document.getElementById("region-select").value = state.region;
      renderAll();
    })
    .on("mousemove", (event, feature) => {
      const d = state.data[state.activeIndex];
      if (!d) return;
      const reg = feature.properties.id;
      const val = feature.properties.kind === "land" ? d[`${reg}_land_smooth`] : d[`${reg}_ocean_smooth`];
      tooltip
        .classed("hidden", false)
        .style("left", "20px")
        .style("top", "110px")
        .html(`
          <strong>${feature.properties.name}</strong><br/>
          Date: ${d.rawDate}<br/>
          ${feature.properties.kind === "land" ? "Land Temp" : "Ocean Temp"}: <strong>${isNaN(val) ? "N/A" : val.toFixed(1) + "°C"}</strong><br/>
          <em>Click map region to filter timeline</em>
        `);
    })
    .on("mouseleave", () => tooltip.classed("hidden", true));

  // Map Caption
  mapLabelGroup.append("text")
    .attr("x", 10)
    .attr("y", 18)
    .attr("class", "map-caption")
    .attr("font-size", "11px")
    .attr("font-weight", "700")
    .text("CA & California Current");

  mapLabelGroup.append("text")
    .attr("x", 10)
    .attr("y", mapH - 10)
    .attr("font-size", "10px")
    .attr("fill", "#8fa3b8")
    .text("Click any region to isolate");
}

function updateMap() {
  const d = state.data[state.activeIndex];
  if (!d) return;

  document.getElementById("active-date-badge").textContent = d.rawDate;
  document.getElementById("date-slider").value = state.activeIndex;

  const captionColor = state.theme === "light" ? "#0f172a" : "#e6edf5";
  mapLabelGroup.select(".map-caption").attr("fill", captionColor);

  mapShapesGroup.selectAll("path")
    .attr("opacity", f => (state.region === "ca" || state.region === f.properties.id) ? 1 : 0.28)
    .attr("stroke", f => (state.region === f.properties.id) ? "#38bdf8" : "#64748b")
    .attr("stroke-width", f => (state.region === f.properties.id) ? 2.2 : 1)
    .attr("fill", f => {
      const reg = f.properties.id;
      if (state.view === "moisture") {
        const m = d.moisture_p95_smooth || d.moisture_mean_smooth || 12;
        return f.properties.kind === "ocean"
          ? moistureColorScale(m)
          : d3.color(moistureColorScale(m)).darker(0.35);
      }
      if (f.properties.kind === "land") {
        const t = state.view === "extremes" ? (d.ca_land_p95_smooth || d[`${reg}_land_smooth`]) : d[`${reg}_land_smooth`];
        return isNaN(t) ? "#334155" : landColorScale(t);
      } else {
        const t = state.view === "extremes" ? (d.ca_ocean_p95_smooth || d[`${reg}_ocean_smooth`]) : d[`${reg}_ocean_smooth`];
        return isNaN(t) ? "#1e293b" : oceanColorScale(t);
      }
    });
}

// Continuous Mode-Specific SVG Overlay Animations on the California Map
function startOverlayAnimationLoop() {
  let phase = 0;

  function tick() {
    phase += 0.04;
    const d = state.data[state.activeIndex];
    mapAnimGroup.selectAll("*").remove();

    if (d) {
      if (state.view === "gradient") {
        // Mode 1 Animation: Onshore Coastal Breeze / Thermal Gradient Vectors
        const grad = d.gradient || 20;
        const speedFactor = Math.max(0.5, Math.min(2.5, grad / 18));
        const shift = ((phase * speedFactor * 8) % 24);

        const breezeLinks = [
          { ocean: [-124.8, 40.2], land: [-121.6, 40.2] },
          { ocean: [-123.5, 36.8], land: [-120.2, 36.8] },
          { ocean: [-120.6, 33.8], land: [-117.2, 33.8] }
        ];

        breezeLinks.forEach(pair => {
          const p1 = projection(pair.ocean);
          const p2 = projection(pair.land);
          mapAnimGroup.append("line")
            .attr("x1", p1[0])
            .attr("y1", p1[1])
            .attr("x2", p2[0])
            .attr("y2", p2[1])
            .attr("stroke", "#38bdf8")
            .attr("stroke-width", 2.2)
            .attr("stroke-dasharray", "6,6")
            .attr("stroke-dashoffset", -shift)
            .attr("opacity", 0.85);
        });
      } else if (state.view === "extremes") {
        // Mode 2 Animation: Pulsing Heat Dome Shockwaves over Inland Hotspots
        const p95 = d.ca_land_p95_smooth || 45;
        const intensity = Math.max(0.2, (p95 - 25) / 35);
        const pulseRadius = 10 + ((phase * 14) % 34) * intensity;
        const pulseOpacity = Math.max(0, 0.85 - ((phase * 14) % 34) / 36);

        const hotspots = [
          [-121.5, 39.8], // Sacramento Valley
          [-119.6, 36.4], // San Joaquin Valley
          [-116.2, 33.7]  // Coachella / Mojave Desert
        ];

        hotspots.forEach(coords => {
          const pt = projection(coords);
          mapAnimGroup.append("circle")
            .attr("cx", pt[0])
            .attr("cy", pt[1])
            .attr("r", pulseRadius)
            .attr("fill", "none")
            .attr("stroke", "#ff6b4a")
            .attr("stroke-width", 2)
            .attr("opacity", pulseOpacity);
        });
      } else if (state.view === "moisture") {
        // Mode 3 Animation: Sweeping Pacific Atmospheric River Plumes
        const moist = d.moisture_p95_smooth || 15;
        const isAR = moist >= 28;
        const dashOffset = -((phase * (isAR ? 22 : 10)) % 30);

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
            .attr("stroke", isAR ? "#34d399" : "#38bdf8")
            .attr("stroke-width", isAR ? 4.2 : 1.8)
            .attr("stroke-linecap", "round")
            .attr("stroke-dasharray", "12,8")
            .attr("stroke-dashoffset", dashOffset)
            .attr("opacity", isAR ? 0.9 : 0.45);
        });
      }
    }

    animFrameId = requestAnimationFrame(tick);
  }

  if (animFrameId) cancelAnimationFrame(animFrameId);
  animFrameId = requestAnimationFrame(tick);
}

function getSeriesKeys() {
  if (state.view === "extremes") {
    return { landKey: "ca_land_p95_smooth", oceanKey: "ca_ocean_p95_smooth" };
  }
  const prefix = state.region;
  return {
    landKey: `${prefix}_land_smooth`,
    oceanKey: `${prefix}_ocean_smooth`
  };
}

function renderAll() {
  updateMap();
  renderTimeline();
}

function renderTimeline() {
  const data = state.data;
  if (!data.length) return;

  plotGroup.selectAll("*").remove();
  legendGroup.selectAll("*").remove();

  xScaleGlobal = d3.scaleTime()
    .domain(d3.extent(data, d => d.date))
    .range([0, width]);

  xAxisGroup.call(d3.axisBottom(xScaleGlobal).ticks(7));

  const { landKey, oceanKey } = getSeriesKeys();
  const yTemp = d3.scaleLinear().domain([0, 65]).range([height, 0]);

  yAxisLeftGroup.call(d3.axisLeft(yTemp).ticks(6).tickFormat(d => `${d}°C`));
  gridGroup.call(d3.axisLeft(yTemp).ticks(6).tickSize(-width).tickFormat(""));

  const legendTextColor = state.theme === "light" ? "#334155" : "#cbd5e1";

  if (state.view === "moisture") {
    d3.select("#chart-title h3").text("Hydroclimate Whiplash: Land Heat (°C) vs. Moisture (mm)");
    yAxisRightGroup.style("opacity", 1);

    const yMoist = d3.scaleLinear().domain([0, 45]).range([height, 0]);
    yAxisRightGroup.call(d3.axisRight(yMoist).ticks(6).tickFormat(d => `${d}mm`));

    const barW = Math.max(1.2, width / data.length);
    plotGroup.selectAll(".moist-bar")
      .data(data.filter(d => !isNaN(d.moisture_p95)))
      .enter()
      .append("rect")
      .attr("x", d => xScaleGlobal(d.date))
      .attr("y", d => yMoist(d.moisture_p95))
      .attr("width", barW)
      .attr("height", d => height - yMoist(d.moisture_p95))
      .attr("fill", d => d.moisture_p95 >= 30 ? "#10b981" : "rgba(16, 185, 129, 0.25)");

    const landLine = d3.line()
      .defined(d => !isNaN(d[landKey]))
      .x(d => xScaleGlobal(d.date))
      .y(d => yTemp(d[landKey]));

    plotGroup.append("path")
      .datum(data)
      .attr("fill", "none")
      .attr("stroke", "#ff6b4a")
      .attr("stroke-width", 2.1)
      .attr("d", landLine);

    drawLegend([
      { color: "#ff6b4a", text: "Land Temp" },
      { color: "#10b981", text: "p95 Moisture (≥30mm AR)" }
    ], legendTextColor);
  } else {
    yAxisRightGroup.style("opacity", 0);
    const titleText = state.view === "extremes"
      ? "Extreme Heat Thresholds: Top 5% Land vs. Ocean Pixels (°C)"
      : "Thermal Gradient: Inland Surface Heat vs. Coastal Ocean (°C)";
    d3.select("#chart-title h3").text(titleText);

    const area = d3.area()
      .defined(d => !isNaN(d[landKey]) && !isNaN(d[oceanKey]))
      .x(d => xScaleGlobal(d.date))
      .y0(d => yTemp(d[oceanKey]))
      .y1(d => yTemp(d[landKey]));

    plotGroup.append("path")
      .datum(data)
      .attr("fill", "rgba(255, 107, 74, 0.15)")
      .attr("d", area);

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
      .attr("stroke", "#ff6b4a")
      .attr("stroke-width", 2.2)
      .attr("d", landLine);

    plotGroup.append("path")
      .datum(data)
      .attr("fill", "none")
      .attr("stroke", "#38bdf8")
      .attr("stroke-width", 2.2)
      .attr("d", oceanLine);

    drawLegend([
      { color: "#ff6b4a", text: "Land Surface Temp" },
      { color: "#38bdf8", text: "Coastal Sea Surface Temp" }
    ], legendTextColor);
  }

  // Click/Hover Scrubbing on Timeline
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
      const gradVal = (!isNaN(landVal) && !isNaN(oceanVal)) ? (landVal - oceanVal).toFixed(1) : "N/A";

      tooltip
        .classed("hidden", false)
        .style("right", "24px")
        .style("top", "115px")
        .html(`
          <strong>${formatDate(d.date)}</strong><br/>
          Land Temp: <span style="color:#ff6b4a">${isNaN(landVal) ? "N/A" : landVal.toFixed(1) + "°C"}</span><br/>
          Ocean Temp: <span style="color:#38bdf8">${isNaN(oceanVal) ? "N/A" : oceanVal.toFixed(1) + "°C"}</span><br/>
          Thermal Gradient: <strong>${gradVal}°C</strong><br/>
          Moisture (p95): <span style="color:#10b981">${isNaN(d.moisture_p95) ? "N/A" : d.moisture_p95.toFixed(1) + " mm"}</span>
        `);
    })
    .on("mouseleave", () => tooltip.classed("hidden", true));

  updateTimelineCursor();
}

function updateTimelineCursor() {
  cursorGroup.selectAll("*").remove();
  const d = state.data[state.activeIndex];
  if (!d || !xScaleGlobal) return;

  const cx = xScaleGlobal(d.date);
  cursorGroup.append("line")
    .attr("x1", cx)
    .attr("x2", cx)
    .attr("y1", 0)
    .attr("y2", height)
    .attr("stroke", state.theme === "light" ? "#0f172a" : "#f8fafc")
    .attr("stroke-width", 1.5)
    .attr("stroke-dasharray", "3,3");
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
      .attr("font-size", "11px")
      .text(item.text);
    offset += item.text.length * 6.5 + 32;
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
      updateTimelineCursor();
    }, 65);
  }
}

function setupInteractions() {
  // Light / Dark Theme Switch
  const themeBtn = document.getElementById("theme-toggle");
  themeBtn.addEventListener("click", () => {
    state.theme = state.theme === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", state.theme);
    document.getElementById("theme-icon").textContent = state.theme === "dark" ? "☀️" : "🌙";
    document.getElementById("theme-label").textContent = state.theme === "dark" ? "Light Mode" : "Dark Mode";
    renderAll();
  });

  // Playback Controls
  document.getElementById("play-btn").addEventListener("click", togglePlayback);
  document.getElementById("date-slider").addEventListener("input", function () {
    state.activeIndex = +this.value;
    updateMap();
    updateTimelineCursor();
  });

  // Region Dropdown
  d3.select("#region-select").on("change", function () {
    state.region = this.value;
    renderAll();
  });

  // View Pills
  d3.selectAll("#view-pills .pill").on("click", function () {
    d3.selectAll("#view-pills .pill").classed("active", false);
    d3.select(this).classed("active", true);
    state.view = this.dataset.view;
    renderAll();
  });

  // Scrollytelling Observer
  const steps = document.querySelectorAll(".step");
  const observer = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        steps.forEach(s => s.classList.remove("is-active"));
        entry.target.classList.add("is-active");

        const targetView = entry.target.dataset.view;
        if (targetView && targetView !== "explorer") {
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