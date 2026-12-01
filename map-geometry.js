const mapGeometry = (() => {
  const radians = Math.PI / 180;

  function rangeBounds(center, meters) {
    const latitude = center.lat * radians;
    const eccentricity = 0.00669437999014;
    const denominator = 1 - eccentricity * Math.sin(latitude) ** 2;
    const east = meters / (6378137 * Math.cos(latitude) / Math.sqrt(denominator)) / radians;
    const north = meters / (6378137 * (1 - eccentricity) / denominator ** 1.5) / radians;
    return L.latLngBounds([center.lat - north, center.lng - east], [center.lat + north, center.lng + east]);
  }

  function intersect(a, b) {
    const south = Math.max(a.getSouth(), b.getSouth());
    const north = Math.min(a.getNorth(), b.getNorth());
    const west = Math.max(a.getWest(), b.getWest());
    const east = Math.min(a.getEast(), b.getEast());
    return south < north && west < east ? L.latLngBounds([south, west], [north, east]) : null;
  }

  function positionToLatLng(coords) {
    const [x, y] = coords;
    if (x >= 120 && x <= 136 && y >= 30 && y <= 43) return L.latLng(y, x);
    if (x < 13e6 || x > 16e6 || y < 3e6 || y > 6e6 || !Number.isFinite(x + y)) {
      throw Error("coordinates");
    }
    return L.CRS.EPSG3857.unproject(L.point(x, y));
  }

  function readFeatures(payload) {
    if (!Array.isArray(payload.features) || payload.type !== "FeatureCollection") throw Error("features");
    if (payload.crs?.properties?.name && !/(?:3857|900913|4326|CRS.?84)$/i.test(payload.crs.properties.name)) {
      throw Error("projection");
    }
    return payload.features.filter((feature) => feature.type === "Feature" && feature.geometry &&
      ["Point", "MultiPoint", "LineString", "MultiLineString", "Polygon", "MultiPolygon"].includes(feature.geometry.type));
  }

  function officialName(group, properties) {
    const attrs = Object.fromEntries(Object.entries(properties || {}).map(([name, value]) => [name.toLowerCase(), value]));
    const field = {
      parcel: ["jibun", "pnu"],
      facility: ["dgm_nm", "fal_nm", "fac_nm", "facility_name", "uname", "명칭", "시설명", "name", "drawing_no"],
      plan: ["dgm_nm", "plan_name", "uname", "명칭", "name"],
      zoning: ["uname", "u_nm", "용도지역명", "dgm_nm", "name"],
      district: ["uname", "u_nm", "용도지구명", "dgm_nm", "name"],
      zone: ["uname", "u_nm", "용도구역명", "dgm_nm", "name"]
    };
    for (const key of field[group] || ["uname", "dgm_nm", "name", "title", "명칭"]) {
      if (typeof attrs[key] !== "string" && typeof attrs[key] !== "number") continue;
      const value = String(attrs[key]).normalize("NFKC").trim().replace(/\s+/g, " ");
      if (value && !/^(?:-|null|미분류|미확인)$/i.test(value)) return value.slice(0, 160);
    }
    return "";
  }

  function containsPoint(point, rings) {
    return rings.reduce((inside, ring) => {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i], b = ring[j];
        if ((a.y > point.y) !== (b.y > point.y) &&
            point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
      }
      return inside;
    }, false);
  }

  function clippedMidpoint(a, b, rect) {
    let start = 0, end = 1;
    const dx = b.x - a.x, dy = b.y - a.y;
    for (const [p, q] of [[-dx, a.x - rect.min.x], [dx, rect.max.x - a.x],
      [-dy, a.y - rect.min.y], [dy, rect.max.y - a.y]]) {
      if (!p) {
        if (q < 0) return null;
      } else if (p < 0) start = Math.max(start, q / p);
      else end = Math.min(end, q / p);
      if (start > end) return null;
    }
    const middle = (start + end) / 2;
    return { point: L.point(a.x + dx * middle, a.y + dy * middle), score: Math.hypot(dx, dy) * (end - start) };
  }

  function lineAnchor(points, rect) {
    let largest = null;
    for (let i = 1; i < points.length; i++) {
      const candidate = clippedMidpoint(points[i - 1], points[i], rect);
      if (candidate && (!largest || candidate.score > largest.score)) largest = candidate;
    }
    return largest;
  }

  function polygonAnchor(rings, rect) {
    const bounds = L.bounds(rings[0]);
    if (!bounds.isValid() || !bounds.intersects(rect)) return null;
    const minX = Math.max(bounds.min.x, rect.min.x), maxX = Math.min(bounds.max.x, rect.max.x);
    const minY = Math.max(bounds.min.y, rect.min.y), maxY = Math.min(bounds.max.y, rect.max.y);
    const score = (maxX - minX) * (maxY - minY);
    for (const [fx, fy] of [[.5, .5], [.25, .5], [.75, .5], [.5, .25], [.5, .75],
      [.25, .25], [.75, .75], [.25, .75], [.75, .25]]) {
      const point = L.point(minX + (maxX - minX) * fx, minY + (maxY - minY) * fy);
      if (containsPoint(point, rings)) return { point, score };
    }
    const edge = lineAnchor(rings[0], rect);
    return edge ? { point: edge.point, score } : null;
  }

  function visibleAnchor(geometry, map, view) {
    const rect = L.bounds(map.latLngToContainerPoint(view.getNorthWest()), map.latLngToContainerPoint(view.getSouthEast()));
    const point = (coords) => map.latLngToContainerPoint(positionToLatLng(coords));
    const line = (coords) => lineAnchor(coords.map(point), rect);
    const polygon = (coords) => polygonAnchor(coords.map((ring) => ring.map(point)), rect);
    const pointAnchor = (coords) => {
      const pixel = point(coords);
      return rect.contains(pixel) ? { point: pixel, score: 1 } : null;
    };
    const coords = geometry.coordinates;
    let candidates;
    switch (geometry.type) {
      case "Polygon": candidates = [polygon(coords)]; break;
      case "MultiPolygon": candidates = coords.map(polygon); break;
      case "LineString": candidates = [line(coords)]; break;
      case "MultiLineString": candidates = coords.map(line); break;
      case "Point": candidates = [pointAnchor(coords)]; break;
      case "MultiPoint": candidates = coords.map(pointAnchor); break;
      default: return null;
    }
    return candidates.reduce((best, item) => item && (!best || item.score > best.score) ? item : best, null);
  }

  return { rangeBounds, intersect, readFeatures, positionToLatLng, officialName, visibleAnchor };
})();
