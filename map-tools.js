const mobileMapTools = (() => {
  const deg = Math.PI / 180;
  const a = 6378137;
  const f = 1 / 298.257223563;
  const b = a * (1 - f);
  const e = Math.sqrt(f * (2 - f));
  const get = (id) => document.getElementById(id);
  const specs = {
    distance: { text: "거리", minimum: 2 }, area: { text: "면적", minimum: 3 },
    radius: { text: "반경", minimum: 2 }, boundary: { text: "구역계", minimum: 3 }
  };

  function distance(start, end) {
    const u1 = Math.atan((1 - f) * Math.tan(start.lat * deg));
    const u2 = Math.atan((1 - f) * Math.tan(end.lat * deg));
    const s1 = Math.sin(u1), s2 = Math.sin(u2), c1 = Math.cos(u1), c2 = Math.cos(u2);
    const target = (end.lng - start.lng) * deg;
    let lambda = target, sig = 0, cosSig = 1, sinSig = 0, cosSq = 0, middle = 0;
    for (let i = 0; i < 100; i++) {
      const sin = Math.sin(lambda), cos = Math.cos(lambda);
      sinSig = Math.hypot(c2 * sin, c1 * s2 - s1 * c2 * cos);
      if (!sinSig) return 0;
      cosSig = s1 * s2 + c1 * c2 * cos;
      sig = Math.atan2(sinSig, cosSig);
      const alpha = c1 * c2 * sin / sinSig;
      cosSq = Math.max(0, 1 - alpha * alpha);
      middle = cosSq > 1e-12 ? cosSig - 2 * s1 * s2 / cosSq : 0;
      const c = f / 16 * cosSq * (4 + f * (4 - 3 * cosSq));
      const next = target + (1 - c) * f * alpha * (sig + c * sinSig * (middle + c * cosSig * (-1 + 2 * middle * middle)));
      if (Math.abs(next - lambda) < 1e-12) {
        const u = cosSq * (a * a - b * b) / (b * b);
        const aa = 1 + u / 16384 * (4096 + u * (-768 + u * (320 - 175 * u)));
        const bb = u / 1024 * (256 + u * (-128 + u * (74 - 47 * u)));
        const correction = bb * sinSig * (middle + bb / 4 * (cosSig * (-1 + 2 * middle * middle) -
          bb / 6 * middle * (-3 + 4 * sinSig * sinSig) * (-3 + 4 * middle * middle)));
        return b * aa * (sig - correction);
      }
      lambda = next;
    }
    return L.CRS.Earth.distance(start, end);
  }

  function authalic(lat) {
    const sin = Math.sin(lat * deg);
    return (1 - e * e) * (sin / (1 - e * e * sin * sin) + Math.atanh(e * sin) / e);
  }

  function signedArea(points) {
    if (points.length < 3) return 0;
    const polar = authalic(90);
    const radius = a * Math.sqrt(polar / 2);
    const center = Math.asin(authalic(points[0].lat) / polar);
    const cos = Math.cos(center), sin = Math.sin(center);
    const projected = points.map((point) => {
      const lat = Math.asin(authalic(point.lat) / polar);
      const d = (point.lng - points[0].lng) * deg;
      const cl = Math.cos(lat), sl = Math.sin(lat), cd = Math.cos(d);
      const k = radius * Math.sqrt(2 / (1 + sin * sl + cos * cl * cd));
      return [k * cl * Math.sin(d), k * (cos * sl - sin * cl * cd)];
    });
    let area = 0;
    for (let i = 0, j = projected.length - 1; i < projected.length; j = i++) {
      area += projected[j][0] * projected[i][1] - projected[i][0] * projected[j][1];
    }
    return area / 2;
  }

  function validPolygon(points) {
    if (points.length < 3 || Math.abs(signedArea(points)) < .01) return false;
    const orientation = (a, b, c) => (b.lng - a.lng) * (c.lat - a.lat) - (b.lat - a.lat) * (c.lng - a.lng);
    const boundsOverlap = (a, b, c, d, dim) =>
      Math.min(a[dim], b[dim]) <= Math.max(c[dim], d[dim]) && Math.min(c[dim], d[dim]) <= Math.max(a[dim], b[dim]);
    for (let i = 0; i < points.length; i++) {
      const a = points[i], b = points[(i + 1) % points.length];
      for (let j = i + 2; j < points.length; j++) {
        if (i === 0 && j === points.length - 1) continue;
        const c = points[j], d = points[(j + 1) % points.length];
        if (boundsOverlap(a, b, c, d, "lat") && boundsOverlap(a, b, c, d, "lng") &&
            orientation(a,b,c) * orientation(a,b,d) <= 0 && orientation(c,d,a) * orientation(c,d,b) <= 0) return false;
      }
    }
    return true;
  }

  function boundaryGeometry(raw) {
    const crs = raw?.crs?.properties?.name;
    if (crs && !/(?:4326|CRS.?84)$/i.test(crs)) throw Error("GeoJSON은 WGS84 경위도 좌표여야 합니다.");
    const features = raw?.type === "FeatureCollection" ? raw.features
      : raw?.type === "Feature" ? [raw] : [{ geometry: raw }];
    if (!Array.isArray(features) || !features.length || features.length > 256) throw Error("면 구역계를 선택하세요.");
    const polygons = [];
    let total = 0;
    for (const { geometry } of features) {
      const parts = geometry?.type === "Polygon" ? [geometry.coordinates]
        : geometry?.type === "MultiPolygon" ? geometry.coordinates : null;
      if (!Array.isArray(parts) || !parts.length) throw Error("면 구역계만 불러올 수 있습니다.");
      for (const polygon of parts) {
        if (!Array.isArray(polygon) || !polygon.length || polygons.length >= 256) throw Error("구역계 구성을 확인하세요.");
        polygons.push(polygon.map((ring) => {
          if (!Array.isArray(ring) || ring.length < 4 || (total += ring.length) > 24000) throw Error("구역계 꼭짓점 수를 확인하세요.");
          const clean = ring.map((item) => {
            if (!Array.isArray(item) || !Number.isFinite(item[0]) || !Number.isFinite(item[1]) ||
                item[0] < 120 || item[0] > 136 || item[1] < 30 || item[1] > 44) throw Error("구역계 좌표계를 확인하세요.");
            return item.slice(0, 2);
          });
          const first = clean[0], last = clean.at(-1);
          if (first[0] !== last[0] || first[1] !== last[1]) throw Error("닫힌 면 구역계가 필요합니다.");
          if (Math.abs(signedArea(clean.map(([x,y]) => L.latLng(y,x)))) < .01) throw Error("면적이 없는 구역계가 있습니다.");
          return clean;
        }));
      }
    }
    return { type:"MultiPolygon", coordinates:polygons };
  }

  function format(value, area) {
    const large = value >= (area ? 1000000 : 1000);
    const scale = large ? (area ? 1000000 : 1000) : 1;
    return (value / scale).toLocaleString("ko-KR", { maximumFractionDigits:large ? 3 : 1 }) +
      " " + (area ? (large ? "㎢" : "㎡") : (large ? "km" : "m"));
  }

  function init(map, changed) {
    const drawings = L.layerGroup().addTo(map);
    const status = get("tool-status");
    const undo = get("measure-undo");
    const done = get("measure-done");
    const message = get("measure-value");
    const boundaryNotice = get("boundary-info");
    let kind, points = [], complete = false, boundary, boundaryLayer, shapes = [];

    function showBoundary(raw, focus = true) {
      const geometry = boundaryGeometry(raw);
      const layer = L.geoJSON(geometry, { color:"#ce4c2d", weight:3, fillColor:"#ffb95c",fillOpacity:.18,interactive:false });
      boundaryLayer?.remove();
      boundary = geometry;
      boundaryLayer = layer.addTo(map);
      get("boundary-clear").hidden = false;
      boundaryNotice.hidden = false;
      boundaryNotice.textContent = "구역계를 표시했습니다.";
      if (focus) map.fitBounds(layer.getBounds(), { padding:[22,22],maxZoom:18,animate:false });
      changed(focus ? layer.getBounds() : null);
    }

    function refresh(note) {
      drawings.clearLayers();
      shapes = [];
      if (!kind) return;
      let value = "";
      const line = { color:"#146962", weight:3, interactive:false };
      for (const point of points) L.circleMarker(point,{...line,radius:4,fillOpacity:1}).addTo(drawings);
      if (kind === "radius" && points.length === 2) {
        const meters = distance(points[0],points[1]);
        L.circle(points[0],{...line,radius:meters,fillOpacity:.15}).addTo(drawings);
        L.polyline(points,line).addTo(drawings);
        shapes = [{kind:"circle",center:[points[0].lng,points[0].lat],meters}, {kind:"line",points:points.map(p=>[p.lng,p.lat])}];
        value = format(meters,false);
      } else if ((kind === "area" || kind === "boundary") && points.length > 2) {
        L.polygon(points,{...line,fillOpacity:.15}).addTo(drawings);
        shapes = [{kind:"polygon",points:points.map(p=>[p.lng,p.lat])}];
        value = format(Math.abs(signedArea(points)),true);
      } else if (points.length > 1) {
        L.polyline(points,line).addTo(drawings);
        shapes = [{kind:"line",points:points.map(p=>[p.lng,p.lat])}];
        if (kind === "distance") value = format(points.slice(1).reduce((sum,p,i)=>sum+distance(points[i],p),0),false);
      }
      message.textContent = note || (value ? specs[kind].text + " " + value : kind === "radius"
        ? "중심과 반경의 끝점을 선택하세요." : "지도에서 점을 선택하세요.");
      undo.hidden = complete;
      undo.disabled = !points.length;
      done.hidden = complete;
      done.disabled = points.length < specs[kind].minimum;
      changed();
    }

    function start(type) {
      kind = type;
      points = [];
      complete = false;
      status.hidden = false;
      document.body.classList.add("tool-open");
      document.querySelectorAll("[data-tool]").forEach((button) =>
        button.setAttribute("aria-pressed", String(button.dataset.tool === kind)));
      refresh();
    }

    function close() {
      if (!kind) return false;
      kind = undefined;
      points = [];
      shapes = [];
      drawings.clearLayers();
      status.hidden = true;
      document.body.classList.remove("tool-open");
      document.querySelectorAll("[data-tool]").forEach((button) => button.setAttribute("aria-pressed","false"));
      changed();
      return true;
    }

    function pick(latlng) {
      if (!kind || complete || points.length >= 256) return;
      if (kind === "radius" && points.length === 2) points.pop();
      if (points.length && distance(points.at(-1),latlng) < .05) return;
      points.push(latlng);
      refresh();
    }

    done.addEventListener("click", () => {
      if ((kind === "area" || kind === "boundary") && !validPolygon(points)) {
        refresh("겹치지 않는 경계를 그려 주세요.");
        return;
      }
      if (kind === "boundary") {
        const ring = points.map(p=>[p.lng,p.lat]);
        showBoundary({ type:"Polygon",coordinates:[[...ring,ring[0]]] },false);
        close();
        return;
      }
      complete = true;
      refresh();
    });
    undo.addEventListener("click", () => { points.pop(); refresh(); });
    get("measure-close").addEventListener("click",close);
    get("boundary-clear").addEventListener("click", () => {
      boundary = undefined;
      boundaryLayer?.remove();
      boundaryLayer = undefined;
      get("boundary-clear").hidden = true;
      boundaryNotice.hidden = true;
      changed();
    });
    map.on("click", (event) => pick(event.latlng));
    const upload = get("boundary-upload");
    get("boundary-file").addEventListener("click", () => upload.click());
    upload.addEventListener("change", async () => {
      if (!get("boundary-options").open) get("boundary-options").showModal();
      boundaryNotice.hidden = false;
      try {
        const file = upload.files?.[0];
        if (!file) return;
        if (file.size > 6 * 1024 * 1024) throw Error("6MB 이하 GeoJSON을 선택하세요.");
        showBoundary(JSON.parse(await file.text()));
        get("boundary-options").close();
      } catch (error) {
        boundaryNotice.textContent = error instanceof SyntaxError ? "GeoJSON 형식을 확인하세요." : error.message;
      } finally {
        upload.value = "";
      }
    });
    return { start,close,pick,graphics:()=>({boundary,shapes}),measureActive:()=>Boolean(kind && !complete) };
  }
  return { init,distance,signedArea,boundaryGeometry };
})();
