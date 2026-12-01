const byId = (id) => document.getElementById(id);
const modes = {
  parcel: { hint: "예: 과천시 중앙동 61", zoom: 18 },
  road: { hint: "예: 과천시 관문로 69", zoom: 18 },
  place: { hint: "예: 정부과천청사", zoom: 17 }
};
const overlays = [
  { id: "zoning", label: "용도지역", zoom: 12, codes: ["lt_c_uq111", "lt_c_uq112", "lt_c_uq113", "lt_c_uq114"] },
  { id: "district", label: "용도지구", zoom: 13, codes: ["lt_c_uq121", "lt_c_uq123", "lt_c_uq124", "lt_c_uq125", "lt_c_uq126", "lt_c_uq128", "lt_c_uq129", "lt_c_uq130"] },
  { id: "zone", label: "용도구역", zoom: 12, codes: ["lt_c_uq141", "lt_c_ud801", "lt_c_uq162"] },
  { id: "facility", label: "도시계획시설", zoom: 14, codes: Array.from({ length: 9 }, (_, i) => "lt_c_upisuq15" + (i + 1)) },
  { id: "plan", label: "지구단위계획구역", zoom: 13, codes: ["lt_c_upisuq161"] },
  { id: "parcel", label: "연속지적도", zoom: 14, codes: ["lp_pa_cbnd_bubun"] }
];

const map = L.map("map", {
  minZoom: 6, maxZoom: 19, zoomSnap: 0, zoomControl: false, attributionControl: false,
  maxBounds: [[31, 121], [41.5, 135]], maxBoundsViscosity: 1
}).setView([36.55, 127.85], 7);

L.control.attribution({ prefix: false }).addAttribution("지도·데이터 © 공간정보 오픈플랫폼(브이월드)").addTo(map);
L.control.scale({ imperial: false, maxWidth: 72, position: "bottomleft" }).addTo(map);

const preferences = layerStyles.state;
const layerOrder = ["zoning", "district", "zone", "facility", "plan", "parcel"];
function layerRank(item) {
  const rank = layerOrder.indexOf(item.id);
  return rank < 0 ? layerOrder.length : rank;
}
const graphicsPanes = Array.from({ length: layerOrder.length + 1 }, (_, rank) => {
  const raster = "theme-raster-" + rank;
  const vector = "theme-vector-" + rank;
  map.createPane(raster).style.zIndex = 225 + rank * 10;
  map.createPane(vector).style.zIndex = 226 + rank * 10;
  return { raster, vector, renderer: new mapSymbols.CanvasSymbolizer({ pane: vector, padding: .1 }) };
});
const labelPane = map.createPane("customNames");
labelPane.style.zIndex = 610;
function fitRange(center) {
  const bounds = mapGeometry.rangeBounds(L.latLng(center),preferences.range);
  const zoom = map.getBoundsZoom(bounds,false,L.point(38,32));
  map.setView(center,zoom,{animate:false});
  if (sceneView.active) {
    const point = L.latLng(center);
    sceneView.aim({lat:point.lat,lng:point.lng,height:preferences.range * 2.8});
  }
  scheduleMap();
}

function selectRange(radius) {
  preferences.range = radius;
  layerStyles.persist();
  document.querySelectorAll("[data-range]").forEach((button) => {
    button.setAttribute("aria-pressed", String(Number(button.dataset.range) === radius));
  });
  fitRange(sceneView.center || map.getCenter());
}

const layerPanel = byId("layer-panel");
const mode = byId("search-mode");
const query = byId("query");
const chosen = new Set(preferences.enabled);
let baseName = "Base";
let base;
let connected = webMap.hasKey();
let credentialRevision = 0;
let target;
let marker;
let searchController;
let mapTimer;
let mapController;
let currentImages = [];
let currentVectors = [];
let vectorLayers = [];
let labelNames = new Map();
const observedSymbols = new Map();
let catalogItems;
let catalogLoad;
const builtInLayerCount = overlays.length;
let footprint;
let sceneFailure = "";

function showStatus(message, retry = false) {
  if (sceneFailure) {
    message = sceneFailure;
    retry = true;
  }
  byId("map-status").hidden = !message;
  byId("map-status-text").textContent = message;
  byId("retry-map").hidden = !retry;
}

function cancelMapRequest() {
  clearTimeout(mapTimer);
  mapController?.abort();
  mapController = undefined;
}

function clearImages() {
  for (const entry of currentImages) {
    entry.layer.remove();
    URL.revokeObjectURL(entry.url);
  }
  currentImages = [];
  currentVectors = [];
  clearVectors();
  labelNames = new Map();
  layerStyles.refreshNames(labelNames);
  footprint = undefined;
}

function syncConnection() {
  mapSymbols.clear();
  observedSymbols.clear();
  byId("connect-message").hidden = connected;
  cancelMapRequest();
  clearImages();
  refreshBase();
  catalogItems = undefined;
  catalogLoad = undefined;
  overlays.splice(builtInLayerCount);
  byId("overlays").replaceChildren();
  overlays.forEach(addLayerRow);
  syncLayers();
  if (connected && preferences.extras.length) loadCatalog();
  scheduleMap();
}

function refreshBase() {
  base?.remove();
  if (!connected || sceneView.active) return;
  let loadedCount = 0;
  let failedCount = 0;
  const newBase = L.tileLayer(webMap.tileUrl(baseName), {
    minZoom: 6, maxNativeZoom: 19, maxZoom: 19, noWrap: true, keepBuffer: 1,
    updateWhenIdle: true, detectRetina: false
  }).addTo(map);
  base = newBase;
  newBase.on("loading", () => { loadedCount = 0; failedCount = 0; });
  newBase.on("tileload", () => loadedCount++);
  newBase.on("tileerror", () => failedCount++);
  newBase.on("load", () => {
    if (base !== newBase) return;
    const unavailable = loadedCount === 0 && failedCount > 0;
    byId("connect-text").textContent = "배경지도를 불러오지 못했습니다. API 키 또는 인터넷 연결을 확인하세요.";
    byId("connect-button").textContent = "API 설정";
    byId("connect-message").hidden = !unavailable;
  });
}

function scheduleMap() {
  cancelMapRequest();
  if (sceneView.active) {
    sceneView.refresh();
    return;
  }
  if (connected) mapTimer = setTimeout(refreshMap, 250);
  else showStatus("");
}

function mapExtent() {
  const window = map.getBounds();
  const korea = L.latLngBounds([30,120],[44,136]);
  const view = mapGeometry.intersect(window,korea);
  const bounds = mapGeometry.intersect(window.pad(.12),korea);
  if (!bounds || !view) return null;
  const crs = map.options.crs;
  const lo = crs.project(bounds.getSouthWest());
  const hi = crs.project(bounds.getNorthEast());
  const nw = map.latLngToContainerPoint(bounds.getNorthWest());
  const se = map.latLngToContainerPoint(bounds.getSouthEast());
  const size = se.subtract(nw);
  const ratio = Math.min(1, 896 / Math.max(size.x, size.y));
  return {
    bounds, view, vectorSize: Math.max(hi.x - lo.x, hi.y - lo.y),
    bbox: [lo.x, lo.y, hi.x, hi.y].map((n) => n.toFixed(2)).join(","),
    width: Math.max(64, Math.round(size.x * ratio)),
    height: Math.max(64, Math.round(size.y * ratio))
  };
}

async function loadImage(codes, extent, signal) {
  const request = new URLSearchParams({
    layers: codes.join(","), bbox: extent.bbox, width: extent.width, height: extent.height
  });
  const objectUrl = webMap.imageUrl(request);
  try {
    const preloaded = new Image();
    preloaded.src = objectUrl;
    await preloaded.decode();
    return objectUrl;
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

async function loadVector(code, extent, signal) {
  const request = new URLSearchParams({ layer: code, bbox: extent.bbox });
  const reply = await webMap.request("features", request, signal);
  if (!reply.ok) throw Error("WFS");
  const features = mapGeometry.readFeatures(await reply.json());
  let points = 0;
  const validate = (coords) => {
    if (!Array.isArray(coords) || !coords.length) throw Error("geometry");
    if (Array.isArray(coords[0])) coords.forEach(validate);
    else {
      mapGeometry.positionToLatLng(coords);
      if (++points > 50000) throw Error("geometry");
    }
  };
  features.forEach((feature) => validate(feature.geometry.coordinates));
  return { features, points };
}

async function runMapJobs(jobs, signal, run) {
  const results = Array(jobs.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (!signal.aborted && next < jobs.length) {
      const index = next++;
      try {
        results[index] = await run(jobs[index]);
      } catch {
        // Each failed layer can fall back independently.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, jobs.length) }, worker));
  return results;
}

function splitWms(codes) {
  const batches = [];
  for (let i = 0; i < codes.length; i += 4) batches.push(codes.slice(i, i + 4));
  return batches;
}

function wmsBatches(entries) {
  const byRank = new Map();
  for (const { code, rank } of entries) {
    if (!byRank.has(rank)) byRank.set(rank, []);
    byRank.get(rank).push(code);
  }
  return [...byRank.keys()].sort((a, b) => a - b).flatMap((rank) =>
    splitWms(byRank.get(rank)).map((codes) => ({ rank, codes })));
}

async function styledVector(job, extent, signal) {
  const result = await loadVector(job.code, extent, signal);
  if (!result.features.length) return { ...result, styled: [] };
  const rules = await mapSymbols.load(job.code, signal);
  const center = extent.bounds.getCenter();
  const unit = map.latLngToContainerPoint(center);
  const denominator = map.distance(center, map.containerPointToLatLng(unit.add([100, 0]))) / .028;
  const styled = [];
  for (const feature of result.features) {
    const match = mapSymbols.forFeature(rules, feature.properties, denominator, feature.geometry.type);
    if (!match) throw Error("official style");
    if (match.suppressed) continue;
    const name = mapGeometry.officialName(job.item.id, feature.properties) || match.title;
    styled.push({ feature, name, original: match.applied });
  }
  return { ...result, styled };
}

function clearVectors() {
  vectorLayers.forEach((layer) => layer.remove());
  vectorLayers = [];
  labelPane.replaceChildren();
}

function visibleNames(view) {
  const candidates = [];
  const groups = new Map();
  const displayNames = new Set();
  const metrics = document.createElement("canvas").getContext("2d");
  for (const { item, styled } of currentVectors) {
    const styleFor = layerStyles.resolve(item.id);
    const best = new Map();
    for (const { feature, name, original } of styled) {
      if (!name) continue;
      const anchor = mapGeometry.visibleAnchor(feature.geometry, map, view);
      if (anchor && (!best.has(name) || anchor.score > best.get(name).score)) {
        best.set(name, { ...anchor, style: styleFor(name, original) });
      }
    }
    groups.set(item.id, [...best.keys()]);
    for (const { style, ...anchor } of best.values()) {
      if (style.visible) candidates.push({ ...anchor, name: style.alias, style, kind: item.id });
    }
  }  const bounds = L.bounds(map.latLngToContainerPoint(view.getNorthWest()), map.latLngToContainerPoint(view.getSouthEast()));
  const canvas = map.getContainer().getBoundingClientRect();
  const occupied = [...document.querySelectorAll(".map-tools, .map-actions, .tool-status")]
    .map((element)=>element.getBoundingClientRect()).filter((rect)=>rect.width && rect.height)
    .map((rect)=>L.bounds([rect.left - canvas.left,rect.top - canvas.top],[rect.right - canvas.left,rect.bottom - canvas.top]));
  labelPane.replaceChildren();
  const parcelLimit = map.getZoom() < 16.8 ? 8 : map.getZoom() < 18 ? 24 : Infinity;
  let parcelCount = 0;
  for (const label of candidates.sort((a, b) => b.score - a.score)) {
    if (displayNames.has(label.name) || (label.kind === "parcel" && parcelCount >= parcelLimit)) continue;
    metrics.font = "700 " + label.style.size + "px system-ui";
    const width = Math.min(bounds.getSize().x, 200, metrics.measureText(label.name).width + 8);
    const half = L.point(width / 2 + 3, label.style.size * .72 + 2);
    for (const delta of [0, -18, 18, -36, 36]) {
      const minX = bounds.min.x + half.x, maxX = bounds.max.x - half.x;
      const center = L.point(Math.max(minX, Math.min(label.point.x, maxX)), label.point.y + delta);
      const rect = L.bounds(center.subtract(half), center.add(half));
      if (!bounds.contains(rect) || occupied.some((prior) => prior.intersects(rect))) continue;
      const el = document.createElement("span");
      el.className = "custom-map-label";
      el.textContent = label.name;
      el.style.maxWidth = width + "px";
      el.style.color = label.style.text;
      el.style.fontSize = label.style.size + "px";
      const location = map.containerPointToLayerPoint(center);
      el.style.left = location.x + "px";
      el.style.top = location.y + "px";
      labelPane.append(el);
      occupied.push(rect);
      displayNames.add(label.name);
      if (label.kind === "parcel") parcelCount++;
      break;
    }
  }
  labelNames = groups;
  layerStyles.refreshNames(groups);
}

function renderVectors(view) {
  clearVectors();
  for (const { item, styled } of currentVectors) {
    const resolve = layerStyles.resolve(item.id);
    const configured = new Map(styled.map(({ feature, name, original }) => [feature, resolve(name, original)]));
    const { vector: pane, renderer } = graphicsPanes[layerRank(item)];
    const style = (feature) => {
      const value = configured.get(feature);
      return { color: value.stroke, stroke: value.strokeEnabled, weight: value.weight,
        opacity: value.strokeOpacity, dashArray: value.lineDash, fill: value.fillEnabled,
        fillColor: value.fill, fillOpacity: 1 - value.opacity / 100, hatch: value.hatch };
    };
    vectorLayers.push(L.geoJSON(styled.map(({ feature }) => feature), {
      pane, renderer, style, interactive: false, coordsToLatLng: mapGeometry.positionToLatLng,
      filter: (feature) => configured.get(feature).visible,
      pointToLayer: (feature, latlng) => L.circleMarker(latlng, {
        ...style(feature), pane, renderer, radius: configured.get(feature).radius ?? 4, interactive: false
      })
    }).addTo(map));
  }
  visibleNames(view);
}
async function refreshMap() {
  const zoom = map.getZoom();
  const extent = mapExtent();
  if (!extent) return;
  const active = overlays.filter((item) => chosen.has(item.id) && zoom >= item.zoom);
  const waiting = overlays.some((item) => chosen.has(item.id) && zoom < item.zoom);
  const zoomHint = waiting ? "더 확대하면 선택한 주제도가 표시됩니다." : "";
  const compact = extent.vectorSize <= 3180;
  const custom = compact ? active.filter(isCustom) : [];
  const regular = active.filter((item) => !compact || !isCustom(item));
  const scaleHint = !compact && active.some(isCustom) ? "확대하면 내 설정을 표시합니다." : zoomHint;
  const signature = zoom + ":" + regular.map(({ id }) => id).join(",") + ":" + custom.map(({ id }) => id).join(",");
  if (!active.length) {
    clearImages();
    showStatus(zoomHint);
    return;
  }
  if (footprint?.signature === signature && footprint.bounds.contains(extent.view)) {
    if (currentVectors.length) visibleNames(extent.view);
    showStatus(footprint.notice || scaleHint, Boolean(footprint.notice));
    return;
  }
  const controller = new AbortController();
  const signal = controller.signal;
  const jobs = [
    ...wmsBatches(regular.flatMap((item) => item.codes.map((code) => ({ code, rank: layerRank(item) })))),
    ...custom.flatMap((item) => item.codes.map((code) => ({ item, code })))
  ];
  mapController = controller;
  showStatus("주제도를 불러오는 중…");
  const results = await runMapJobs(jobs, signal, (job) => job.item
    ? styledVector(job, extent, signal) : loadImage(job.codes, extent, signal));
  const images = [];
  const vectors = new Map();
  const fallbackCodes = [];
  let imageFailures = 0;
  let points = 0;
  for (const [index, job] of jobs.entries()) {
    const result = results[index];
    if (!job.item) {
      if (result) images.push({ url: result, rank: job.rank });
      else imageFailures++;
    } else if (result && points + result.points <= 80000) {
      points += result.points;
      if (!vectors.has(job.item.id)) vectors.set(job.item.id, { item: job.item, styled: [] });
      const collected = vectors.get(job.item.id).styled;
      for (const styled of result.styled) collected.push(styled);
    } else {
      fallbackCodes.push({ code: job.code, rank: layerRank(job.item) });
    }
  }
  if (!signal.aborted && fallbackCodes.length) {
    const batches = wmsBatches(fallbackCodes);
    const sources = await runMapJobs(batches, signal, ({ codes }) => loadImage(codes, extent, signal));
    sources.forEach((url, index) => {
      if (url) images.push({ url, rank: batches[index].rank });
      else imageFailures++;
    });
  }
  if (mapController !== controller || signal.aborted) {
    images.forEach(({ url }) => URL.revokeObjectURL(url));
    return;
  }  mapController = undefined;
  if (!images.length && !vectors.size) {
    showStatus("주제도를 불러오지 못했습니다.", true);
    return;
  }
  clearImages();
  currentImages = images.map(({ url, rank }, index) => ({
    url, layer: L.imageOverlay(url, extent.bounds, {
      pane: graphicsPanes[rank].raster, opacity: 1, interactive: false, zIndex: index + 1
    }).addTo(map)
  }));
  currentVectors = [...vectors.values()];
  for (const { item, styled } of currentVectors) {
    if (!observedSymbols.has(item.id)) observedSymbols.set(item.id, new Map());
    const symbols = observedSymbols.get(item.id);
    for (const { name, original } of styled) {
      if (name && (symbols.has(name) || symbols.size < 300)) symbols.set(name, original);
    }
  }  if (currentVectors.length) renderVectors(extent.view);
  const notice = imageFailures ? "일부 주제도를 불러오지 못했습니다."
    : fallbackCodes.length ? "일부 자료는 기본 스타일을 확인할 수 없어 원본 지도로 표시합니다." : scaleHint;
  if (!imageFailures) footprint = {
    signature, bounds: extent.bounds, notice: fallbackCodes.length ? notice : ""
  };
  showStatus(notice, imageFailures > 0 || fallbackCodes.length > 0);
}


function isCustom(item) {
  return item.wfs !== false && layerStyles.get(item.id).display === "custom";
}

function syncLayers() {
  const count = byId("layer-count");
  count.textContent = overlays.filter((item) => chosen.has(item.id)).length;
  count.hidden = count.textContent === "0";
  for (const item of overlays) {
    const hint = byId("zoom-" + item.id);
    if (!hint) continue;
    const display = isCustom(item) ? "내 설정" : "원본 지도";
    hint.textContent = display + (map.getZoom() < item.zoom ? " · 확대 시 표시" : "");
  }
}

function saveEnabled() {
  preferences.enabled = [...chosen];
  layerStyles.persist();
}

async function stylePreview(item) {
  const initial = new Map(observedSymbols.get(item.id));
  if (!connected) return initial;
  const revision = credentialRevision;
  const signal = AbortSignal.timeout ? AbortSignal.timeout(18000) : new AbortController().signal;
  const results = await runMapJobs(item.codes, signal, (code) => mapSymbols.load(code, signal));
  if (revision !== credentialRevision) return new Map();
  const rules = results.filter(Boolean).flat().filter((rule) => rule.paint);
  for (const { title, paint } of rules) {
    if (/[가-힣]/.test(title) && !initial.has(title)) initial.set(title, paint);
  }
  if (rules.length && results.every(Boolean) && rules.every(({ paint }) =>
    JSON.stringify(paint) === JSON.stringify(rules[0].paint))) initial.set("", rules[0].paint);
  return initial;
}

function addLayerRow(item) {  const row = document.createElement("div");
  const label = document.createElement("label");
  const input = document.createElement("input");
  const name = document.createElement("span");
  const hint = document.createElement("small");
  const button = document.createElement("button");
  row.className = "overlay-row";
  name.className = "overlay-name";
  input.type = "checkbox";
  input.checked = chosen.has(item.id);
  input.setAttribute("aria-label", item.label);
  hint.id = "zoom-" + item.id;
  name.append(document.createTextNode(item.label), hint);
  button.type = "button";
  button.className = "quiet";
  button.textContent = "설정";
  button.setAttribute("aria-label", item.label + " 설정");
  input.addEventListener("change", () => {
    if (input.checked) chosen.add(item.id);
    else {
      chosen.delete(item.id);
      clearImages();
    }
    saveEnabled();
    syncLayers();
    scheduleMap();
  });
  button.addEventListener("click", () => {
    layerStyles.open(item, labelNames.get(item.id) || [], new Map(observedSymbols.get(item.id)), () => stylePreview(item), (group, previous, current) => {
      syncLayers();
      if (!chosen.has(group.id)) return;
      if (current.display !== previous.display) {
        clearImages();
        scheduleMap();
      } else if (current.display === "custom") {
        const extent = mapExtent();
        if (extent && currentVectors.length) renderVectors(extent.view);
      }
    });
  });
  label.append(input, name);
  row.append(label, button);
  byId("overlays").append(row);
}

function registerExtra(item, enable) {
  if (!/^[a-z][a-z0-9_]{1,79}$/.test(item.id) || overlays.some((group) => group.codes.includes(item.id))) return;
  const group = { id: item.id, label: item.name || item.id, zoom: 14, codes: [item.id], wfs: item.wfs };
  if (enable) {
    chosen.add(group.id);
    preferences.extras.push(group.id);
    saveEnabled();
  }
  overlays.push(group);
  addLayerRow(group);
  syncLayers();
}

function renderCatalog() {
  const list = byId("catalog-list");
  const status = byId("catalog-message");
  list.replaceChildren();
  if (!catalogItems) return;
  const search = byId("catalog-query").value.trim().toLowerCase();
  const used = new Set(overlays.flatMap((group) => group.codes));
  const matches = catalogItems.filter((item) => !used.has(item.id) && (item.name + " " + item.id).toLowerCase().includes(search));
  status.textContent = matches.length > 60
    ? matches.length + "개 중 앞 60개입니다. 이름으로 좁혀 보세요."
    : matches.length ? "" : "추가할 레이어가 없습니다.";
  for (const item of matches.slice(0, 60)) {
    const row = document.createElement("li");
    const name = document.createElement("span");
    const code = document.createElement("small");
    const add = document.createElement("button");
    code.textContent = item.id;
    name.append(document.createTextNode(item.name), code);
    add.type = "button";
    add.textContent = "추가";
    add.setAttribute("aria-label", item.name + " 레이어 추가");
    add.addEventListener("click", () => {
      registerExtra(item, true);
      byId("layer-catalog").close();
      scheduleMap();
    });
    row.append(name, add);
    list.append(row);
  }
}

function loadCatalog() {
  if (!connected) {
    byId("catalog-message").textContent = "API 키를 연결한 뒤 확인할 수 있습니다.";
    return;
  }
  if (catalogLoad) return catalogLoad;
  const revision = credentialRevision;
  const status = byId("catalog-message");
  const retry = byId("catalog-retry");
  retry.hidden = true;
  status.textContent = "레이어 목록을 불러오는 중…";
  catalogLoad = (async () => {
    try {
      const reply = await webMap.request("catalog");
      if (!reply.ok) throw Error("catalog");
      const result = await reply.json();
      if (revision !== credentialRevision) return;
      if (!Array.isArray(result.items)) throw Error("catalog");
      catalogItems = result.items.filter((item) => typeof item.name === "string" && typeof item.id === "string")
        .sort((a, b) => a.name.localeCompare(b.name, "ko"));
      for (const item of catalogItems) {
        if (preferences.extras.includes(item.id)) registerExtra(item, false);
      }
      renderCatalog();
      scheduleMap();
    } catch {
      if (revision !== credentialRevision) return;
      status.textContent = webMap.relay
        ? "레이어 목록을 불러오지 못했습니다." : "연결 서버를 설정하면 추가 레이어를 불러올 수 있습니다.";
      retry.hidden = false;
    } finally {
      if (revision === credentialRevision) catalogLoad = undefined;
    }
  })();
  return catalogLoad;
}

function openCatalog() {
  byId("layer-catalog").showModal();
  if (catalogItems) renderCatalog();
  else loadCatalog();
}


function closeResults() {
  searchController?.abort();
  searchController = undefined;
  byId("search-results").hidden = true;
}

function selectResult(result) {
  target = { point: [result.lat, result.lon] };
  marker?.remove();
  const label = document.createElement("span");
  label.textContent = result.title;
  marker = L.marker(target.point, {
    title: result.title, alt: result.title,
    icon: L.divIcon({ className: "target-icon", html: "<span></span>", iconSize: [26, 31], iconAnchor: [13, 27] })
  }).addTo(map).bindTooltip(label, { direction: "top", offset: [0, -25] });
  closeResults();
  byId("go-target").hidden = false;
  goToTarget();
}

function goToTarget() {
  if (!target) return;
  fitRange(target.point);
  marker.openTooltip();
  sceneView.draw();
}

function displayResults(items, searchMode, zoom) {
  const list = byId("result-list");
  const seen = new Set();
  for (const item of items) {
    const rawLon = item.point?.x;
    const rawLat = item.point?.y;
    if (rawLon == null || rawLon === "" || rawLat == null || rawLat === "") continue;
    const lon = Number(rawLon);
    const lat = Number(rawLat);
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || lon < 121 || lon > 135 || lat < 31 || lat > 41.5) continue;
    const road = item.address?.road;
    const parcel = item.address?.parcel;
    const address = searchMode === "road" ? road || parcel : parcel || road;
    const title = String(item.title || address || "").replace(/<\/?b>/gi, "").trim();
    if (!title) continue;
    const id = [title, lat, lon].join("|");
    if (seen.has(id)) continue;
    seen.add(id);
    const row = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = title;
    if (address && address !== title) {
      const detail = document.createElement("small");
      detail.textContent = address;
      button.append(detail);
    }
    button.addEventListener("click", () => selectResult({ title, lat, lon, zoom: zoom || modes[searchMode].zoom }));
    row.append(button);
    list.append(row);
  }
  return seen.size;
}

async function search(event) {
  event.preventDefault();
  if (mode.value === "boundary") {
    closeResults();
    byId("boundary-options").showModal();
    return;
  }
  const keyword = query.value.trim();
  if (!keyword) return;
  if (!connected) {
    query.blur();
    webMap.openSettings();
    return;
  }
  searchController?.abort();
  const controller = new AbortController();
  searchController = controller;
  const category = mode.value;
  const pane = byId("search-results");
  const status = byId("search-status");
  byId("result-list").replaceChildren();
  pane.hidden = false;
  status.textContent = "검색 중…";
  query.blur();
  try {
    const args = new URLSearchParams({ mode: category, query: keyword });
    const reply = await webMap.request("search", args, controller.signal);
    if (!reply.ok) throw Error(reply.status === 401 || reply.status === 403 ? "key" : "connect");
    const { response } = await reply.json();
    if (searchController !== controller) return;
    if (response?.status === "NOT_FOUND") {
      status.textContent = "검색 결과가 없습니다.";
      return;
    }
    if (response?.status !== "OK") {
      const code = String(response?.error?.code || "");
      throw Error(/KEY|DOMAIN|AUTHOR|AUTH/i.test(code) ? "key" : "connect");
    }
    const items = response.result?.items;
    status.textContent = Array.isArray(items) && displayResults(items, category, response.mobileZoom) ? "" : "지도에서 표시할 검색 결과가 없습니다.";
  } catch (error) {
    if (searchController !== controller) return;
    status.textContent = error.message === "key"
      ? "API 키 또는 검색 API 사용 권한을 확인하세요."
      : "검색에 실패했습니다. 인터넷 연결을 확인하고 다시 시도하세요.";
  }
}

byId("layer-more").addEventListener("click", openCatalog);
byId("catalog-query").addEventListener("input", renderCatalog);
byId("catalog-retry").addEventListener("click", loadCatalog);
document.querySelectorAll("[data-range]").forEach((button) => {
  button.addEventListener("click", () => selectRange(Number(button.dataset.range)));
});

const tools = mobileMapTools.init(map,(bounds)=>{
  if (bounds && sceneView.active) {
    const c = bounds.getCenter();
    sceneView.aim({lat:c.lat,lng:c.lng,height:Math.max(250,map.distance(bounds.getNorthWest(),bounds.getSouthEast()) * 1.5)});
  }
  sceneView.draw();
});
let before3d = "Base";
let buildingMode = "detailed";
const buildingButton = byId("building-mode");

function showBuildingMode(value, pending = false) {
  const mode = value || buildingMode;
  const detailed = mode === "detailed";
  buildingButton.disabled = pending || !value;
  buildingButton.setAttribute("aria-pressed", String(detailed));
  buildingButton.title = pending ? "건물 모형을 불러오는 중" : !value ? "건물 모형을 전환할 수 없습니다."
    : detailed ? "누르면 기본 건물로 전환" : "누르면 상세 건물로 전환";
  byId("building-mode-label").textContent = value || pending ? detailed ? "상세" : "기본" : "없음";
}
const sceneView = mobileMapScene.init({
  run:runMapJobs,
  codes(height) {
    const zoom = Math.log2(60000000 / Math.max(height,60));
    return overlays.filter((item) => chosen.has(item.id) && zoom >= item.zoom)
      .sort((a, b) => layerRank(a) - layerRank(b)).flatMap((item) => item.codes);
  },
  graphics: () => ({...tools.graphics(),target:target?.point || null}),
  picked:tools.pick,
  notice:showStatus,
  buildings(mode) {
    if (mode) buildingMode = mode;
    showBuildingMode(mode);
  },
  ready() {
    clearImages();
    base?.remove();
  },
  failure(message) {
    chooseBase(before3d);
    sceneFailure = message;
    showStatus(message, true);
  }
});

function chooseBase(name) {
  const previous = sceneView.center;
  sceneFailure = "";
  if (name === "3d" && !connected) {
    byId("basemaps").querySelector('input[value="' + baseName + '"]').checked = true;
    layerPanel.close();
    webMap.openSettings();
    return;
  }
  if (name === "3d" && !webMap.relay) {
    byId("basemaps").querySelector('input[value="' + baseName + '"]').checked = true;
    layerPanel.close();
    showStatus("3D는 브이월드 연결 서버가 필요합니다.");
    return;
  }
  baseName = name;
  const radio = byId("basemaps").querySelector('input[value="' + name + '"]');
  if (radio) radio.checked = true;
  const share = byId("share-map");
  share.disabled = name === "3d";
  buildingButton.hidden = name !== "3d";
  share.title = name === "3d" ? "2D 화면에서 지도 링크를 공유할 수 있습니다." : "현재 지도의 링크 공유";
  if (name === "3d") {
    layerPanel.close();
    cancelMapRequest();
    byId("connect-message").hidden = true;
    const c = map.getCenter();
    const span = map.distance(map.getBounds().getNorthWest(),map.getBounds().getNorthEast());
    showBuildingMode(buildingMode, true);
    sceneView.start({lat:c.lat,lng:c.lng,height:Math.max(250,span * .88)}, buildingMode);
  } else {
    if (sceneView.active) {
      sceneView.stop();
      if (previous && previous.lat >= 31 && previous.lat <= 41.5 && previous.lng >= 121 && previous.lng <= 135) {
        map.panTo(previous,{animate:false});
      }
    }
    refreshBase();
    scheduleMap();
  }
}

function syncSearchMode() {
  const boundary = mode.value === "boundary";
  query.required = !boundary;
  query.readOnly = boundary;
  query.placeholder = boundary ? "파일·그리기" : modes[mode.value].hint;
  if (boundary) query.value = "";
  byId("search-submit").textContent = boundary ? "선택" : "검색";
  closeResults();
}

document.querySelectorAll("[data-zoom]").forEach((button)=>button.addEventListener("click",()=>{
  const direction = Number(button.dataset.zoom);
  if (sceneView.active) sceneView.zoom(direction);
  else map.setZoom(map.getZoom() + direction,{animate:false});
}));
document.querySelectorAll("[data-tool]").forEach((button)=>button.addEventListener("click",()=>tools.start(button.dataset.tool)));
byId("boundary-draw").addEventListener("click",()=>{
  byId("boundary-options").close();
  tools.start("boundary");
});
byId("share-map").addEventListener("click", async () => {
  try {
    const center = map.getCenter();
    await webMap.shareLocation(center, map.getZoom());
    showStatus("지도 링크를 공유했습니다.");
  } catch (error) {
    if (error.name !== "AbortError") showStatus("이 브라우저에서 링크를 공유할 수 없습니다. 주소창에서 복사하세요.");
  }
});

buildingButton.addEventListener("click", () => {
  showBuildingMode(buildingMode, true);
  sceneView.buildings(buildingMode === "detailed" ? "basic" : "detailed");
});

byId("basemaps").addEventListener("change",(event)=>{
  if (baseName !== "3d") before3d = baseName;
  chooseBase(event.target.value);
});
byId("search-form").addEventListener("submit", search);
mode.addEventListener("change", syncSearchMode);
byId("close-results").addEventListener("click", closeResults);
byId("go-target").addEventListener("click", goToTarget);
byId("retry-map").addEventListener("click", () => {
  footprint = undefined;
  if (sceneFailure) chooseBase("3d");
  else if (sceneView.active) sceneView.refresh(true);
  else scheduleMap();
});
byId("layers-button").addEventListener("click", () => { closeResults(); layerPanel.showModal(); });
document.querySelectorAll("[data-close]").forEach((button) => {
  button.addEventListener("click", () => byId(button.dataset.close).close());
});
window.mobileMapKeyChanged = (hasKey) => {
  closeResults();
  if (sceneView.active) chooseBase(before3d);
  sceneFailure = "";
  credentialRevision++;
  connected = Boolean(hasKey);
  byId("connect-text").textContent = "브이월드 API 키를 연결해 지도를 불러오세요.";
  byId("connect-button").textContent = "API 키 입력";
  syncConnection();
  return true;
};
window.closeMapPanel = () => {
  if (byId("layer-style").open) byId("layer-style").close();
  else if (byId("layer-catalog").open) byId("layer-catalog").close();
  else if (byId("web-settings").open) byId("web-settings").close();
  else if (byId("boundary-options").open) byId("boundary-options").close();
  else if (!byId("search-results").hidden) closeResults();
  else return tools.close();
  return true;
};
map.on("movestart zoomstart", cancelMapRequest);

map.on("moveend", scheduleMap);
new ResizeObserver(() => {
  const bottom = document.querySelector(".toolbar").getBoundingClientRect().bottom;
  document.documentElement.style.setProperty("--toolbar-edge", Math.ceil(bottom + 4) + "px");
  map.invalidateSize({ pan: false, animate: false });

}).observe(document.querySelector(".toolbar"));
const orientation = matchMedia("(orientation: portrait)");
orientation.addEventListener("change", () => requestAnimationFrame(() => map.invalidateSize({pan:false})));
map.on("zoomend", syncLayers);
map.on("dragstart", closeResults);
selectRange(preferences.range);
const sharedView = webMap.locationView();
if (sharedView) map.setView([sharedView.lat, sharedView.lng], sharedView.zoom, {animate:false});
syncConnection();
