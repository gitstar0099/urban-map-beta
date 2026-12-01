const mapSymbols = (() => {
  const cache = new Map();
  let revision = 0;
  const direct = (node, name) => Array.from(node?.children || []).find((item) => item.localName === name);
  const children = (node, name) => Array.from(node?.children || []).filter((item) => item.localName === name);
  const text = (node) => node?.textContent?.trim() || "";
  const named = (node, key) => text(Array.from(node?.children || []).find((item) =>
    ["CssParameter","SvgParameter"].includes(item.localName) && item.getAttribute("name") === key));
  const limits = (value, fallback, min, max) => {
    const n = Number(value);
    return value !== "" && Number.isFinite(n) && n >= min && n <= max ? n : fallback;
  };

  function color(raw, fallback) {
    if (/^#[0-9a-f]{6}$/i.test(raw)) return raw;
    return /^#[0-9a-f]{3}$/i.test(raw) ? "#" + [...raw.slice(1)].map(c=>c+c).join("") : fallback;
  }

  function filter(node) {
    if (!node) return () => true;
    const type = node.localName;
    const tests = Array.from(node.children);
    if (type === "Filter" || type === "And" || type === "Or" || type === "Not") {
      if (!tests.length || (type === "Not" && tests.length !== 1)) throw Error("filter");
      const predicates = tests.map(filter);
      if (type === "Or") return (attrs) => predicates.some((fn)=>fn(attrs));
      if (type === "Not") return (attrs) => !predicates[0](attrs);
      return (attrs) => predicates.every((fn)=>fn(attrs));
    }
    const property = text(direct(node,"PropertyName") || direct(node,"ValueReference")).toLowerCase().split(":").at(-1);
    if (!property || !/^[a-z0-9_\u3131-\ud79d]+$/i.test(property)) throw Error("field");
    const literal = text(direct(node,"Literal"));
    const ignoreCase = node.getAttribute("matchCase") === "false";
    const norm = (value) => ignoreCase ? String(value ?? "").toLowerCase() : String(value ?? "");
    if (type === "PropertyIsEqualTo") return (attrs) => norm(attrs[property]) === norm(literal);
    if (type === "PropertyIsNotEqualTo") return (attrs) => attrs[property] != null && norm(attrs[property]) !== norm(literal);
    if (type === "PropertyIsNull" || type === "PropertyIsNil") return (attrs) => attrs[property] == null;
    if (type === "PropertyIsLike") {
      const wild = node.getAttribute("wildCard") || "*";
      const single = node.getAttribute("singleChar") || "?";
      const escape = node.getAttribute("escapeChar") || node.getAttribute("escape") || "\\";
      if (literal.length > 120 || [...literal].filter((c)=>c === wild).length > 4) throw Error("pattern");
      let expression = "^", quoted = false;
      for (const char of norm(literal)) {
        if (!quoted && char === escape) { quoted = true; continue; }
        expression += !quoted && char === wild ? ".*" : !quoted && char === single ? "." :
          char.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
        quoted = false;
      }
      const regex = new RegExp(expression + "$");
      return (attrs) => attrs[property] != null && regex.test(norm(attrs[property]).slice(0,240));
    }
    if (["PropertyIsGreaterThan","PropertyIsGreaterThanOrEqualTo","PropertyIsLessThan","PropertyIsLessThanOrEqualTo"].includes(type)) {
      const limit = Number(literal);
      if (!literal || !Number.isFinite(limit)) throw Error("numeric filter");
      return (attrs) => {
        if (attrs[property] == null || attrs[property] === "") return false;
        const value = Number(attrs[property]);
        if (type === "PropertyIsGreaterThan") return value > limit;
        if (type === "PropertyIsGreaterThanOrEqualTo") return value >= limit;
        if (type === "PropertyIsLessThan") return value < limit;
        return value <= limit;
      };
    }
    throw Error("unsupported filter");
  }

  function dashArray(stroke) {
    const single = named(stroke,"stroke-dasharray");
    if (!single) return undefined;
    const values = single.split(/[ ,]+/).map(Number);
    if (values.length > 12 || values.some((v)=>!Number.isFinite(v) || v < 0 || v > 64) || !values.some(Boolean))
      throw Error("dash");
    return values.join(" ");
  }

  function hatchFill(fill) {
    const repeat = direct(fill,"GraphicFill");
    if (!repeat) return null;
    const graphic = direct(repeat,"Graphic");
    const mark = direct(graphic,"Mark");
    if (!mark || direct(graphic,"ExternalGraphic")) throw Error("external graphic");
    const name = text(direct(mark,"WellKnownName")).toLowerCase().replace(/^shape:\/\//,"");
    const stroke = direct(mark,"Stroke");
    const orientation = {
      slash:[45], backslash:[-45], times:[45,-45], cross:[0,90],
      horline:[0], vertline:[90], hline:[0], vline:[90], line:[0]
    }[name];
    const rawRotation = text(direct(graphic,"Rotation"));
    if (!orientation || !stroke || (rawRotation && !Number.isFinite(Number(rawRotation)))) throw Error("hatch");
    const rotation = limits(rawRotation,0,-360,360);
    const angles = orientation.map((angle)=>((angle+rotation)%180+180)%180);
    if (angles.some((angle)=>angle % 45 !== 0)) throw Error("hatch angle");
    return {
      angles, size:limits(text(direct(graphic,"Size")),8,2,64),
      color:color(named(stroke,"stroke"),"#000000"),
      weight:limits(named(stroke,"stroke-width"),1,.1,12),
      alpha:limits(named(stroke,"stroke-opacity"),1,0,1) * limits(text(direct(graphic,"Opacity")),1,0,1)
    };
  }

  function paint(rule) {
    const symbols = ["PolygonSymbolizer","LineSymbolizer","PointSymbolizer"].flatMap((type)=>children(rule,type));
    if (!symbols.length) return null;
    if (symbols.length !== 1) throw Error("multiple symbols");
    const symbol = symbols[0];
    let fill = direct(symbol,"Fill"), stroke = direct(symbol,"Stroke");
    let radius;
    if (symbol.localName === "PointSymbolizer") {
      const graphic = direct(symbol,"Graphic");
      const mark = direct(graphic,"Mark");
      if (!mark || direct(graphic,"ExternalGraphic") || !["","circle"].includes(text(direct(mark,"WellKnownName")).toLowerCase()))
        throw Error("point symbol");
      fill = direct(mark,"Fill");
      stroke = direct(mark,"Stroke");
      radius = limits(text(direct(graphic,"Size")),6,1,48) / 2;
    }
    if (direct(stroke,"GraphicStroke") || direct(stroke,"GraphicFill") || direct(symbol,"Geometry")) throw Error("complex symbol");
    const hatch = hatchFill(fill);
    const fillColor = color(named(fill,"fill"),hatch ? null : "#808080");
    const label = direct(rule,"TextSymbolizer");
    return {
      kind: symbol.localName, stroke:color(named(stroke,"stroke"),"#000000"), strokeEnabled:Boolean(stroke),
      strokeOpacity:limits(named(stroke,"stroke-opacity"),1,0,1),
      weight:limits(named(stroke,"stroke-width"),1,0,32), lineDash:dashArray(stroke),
      fill:fillColor, fillEnabled:Boolean(fill), opacity:100 * (1 - limits(named(fill,"fill-opacity"),1,0,1)),
      hatch, radius,
      text:color(named(direct(label,"Fill"),"fill"),undefined),
      size:limits(named(direct(label,"Font"),"font-size"),undefined,6,48)
    };
  }

  function parse(xml) {
    if (typeof xml !== "string" || xml.length > 1600000 || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error("style size");
    let document = new DOMParser().parseFromString(xml,"application/xml");
    if (document.querySelector("parsererror")) throw Error("XML");
    let nodes = Array.from(document.getElementsByTagNameNS("*","Rule"));
    if (!nodes.length && document.documentElement.textContent.includes("<StyledLayerDescriptor")) {
      const descriptor = document.documentElement.textContent.trim();
      if (/<!DOCTYPE|<!ENTITY/i.test(descriptor)) throw Error("unsafe descriptor");
      document = new DOMParser().parseFromString(descriptor,"application/xml");
      if (document.querySelector("parsererror")) throw Error("XML");
      nodes = Array.from(document.getElementsByTagNameNS("*","Rule"));
    }
    if (!nodes.length || nodes.length > 700) throw Error("missing styles");
    const rules = nodes.map((node) => {
      try {
        return { paint:paint(node), title:text(direct(node,"Title") || direct(node,"Name")).slice(0,150),
          test:filter(direct(node,"Filter")), otherwise:Boolean(direct(node,"ElseFilter")),
          min:limits(text(direct(node,"MinScaleDenominator")),0,0,1e12), max:limits(text(direct(node,"MaxScaleDenominator")),Infinity,0,1e12) };
      } catch {
        return { unsupported:true };
      }
    });
    if (!rules.some((r)=>r.paint) || rules.some((r)=>r.unsupported)) throw Error("unavailable symbols");
    return rules;
  }

  function forFeature(rules, properties, denominator, geometry) {
    const attrs = Object.fromEntries(Object.entries(properties || {}).map(([k,v])=>[k.toLowerCase(),v]));
    const inScale = (r) => denominator >= r.min && denominator < r.max;
    const matchesGeometry = (rule) => !geometry || (rule.paint.kind === "PointSymbolizer" ? /Point$/.test(geometry)
      : rule.paint.kind === "PolygonSymbolizer" ? /Polygon$/.test(geometry) : /(?:LineString|Polygon)$/.test(geometry));
    const selected = rules.filter((r)=>r.paint && matchesGeometry(r) && inScale(r) && !r.otherwise && r.test(attrs));
    if (selected.length > 1) return undefined;
    if (selected.length === 1) return { applied:selected[0].paint, title:selected[0].title };
    const fallback = rules.filter((r)=>r.paint && matchesGeometry(r) && inScale(r) && r.otherwise);
    return fallback.length === 1 ? { applied:fallback[0].paint,title:fallback[0].title }
      : rules.some((r)=>r.paint && matchesGeometry(r) && !inScale(r) && r.test(attrs)) ? { suppressed:true } : undefined;
  }

  async function load(code, signal) {
    if (cache.has(code)) return cache.get(code);
    const requested = revision;
    const result = await webMap.request("symbols", {layer:code}, signal);
    if (!result.ok) throw Error("official symbols");
    const rules = parse(await result.text());
    if (requested !== revision || signal.aborted) throw Error("style request expired");
    if (cache.size >= 96) cache.delete(cache.keys().next().value);
    cache.set(code,rules);
    return rules;
  }

  const patterns = new Map();
  const CanvasSymbolizer = L.Canvas.extend({
    _fillStroke(context, layer) {
      const options = layer.options;
      const hatch = options.fill && options.hatch;
      if (!hatch) return L.Canvas.prototype._fillStroke.call(this,context,layer);
      const fillRule = options.fillRule || "evenodd";
      if (options.fillColor) {
        context.globalAlpha = options.fillOpacity;
        context.fillStyle = options.fillColor;
        context.fill(fillRule);
      }
      const key = JSON.stringify(hatch);
      if (!patterns.has(key)) {
        const tile = document.createElement("canvas");
        tile.width = tile.height = Math.max(2,Math.round(hatch.size));
        const pen = tile.getContext("2d");
        pen.strokeStyle = hatch.color;
        pen.lineWidth = hatch.weight;
        const size = tile.width;
        for (const angle of hatch.angles) {
          pen.beginPath();
          if (angle === 0) { pen.moveTo(0,size/2); pen.lineTo(size,size/2); }
          else if (angle === 90) { pen.moveTo(size/2,0); pen.lineTo(size/2,size); }
          else for (const shift of [-size,0,size]) {
            pen.moveTo(0,(angle === 45 ? size : 0)+shift);
            pen.lineTo(size,(angle === 45 ? 0 : size)+shift);
          }
          pen.stroke();
        }
        if (patterns.size >= 180) patterns.clear();
        patterns.set(key,tile);
      }
      const pattern = context.createPattern(patterns.get(key),"repeat");
      if (pattern) {
        context.globalAlpha = hatch.alpha * options.fillOpacity;
        context.fillStyle = pattern;
        context.fill(fillRule);
      }
      if (options.stroke && options.weight !== 0) {
        context.setLineDash(options._dashArray || []);
        context.globalAlpha = options.opacity;
        context.lineWidth = options.weight;
        context.strokeStyle = options.color;
        context.lineCap = options.lineCap;
        context.lineJoin = options.lineJoin;
        context.stroke();
      }
    }
  });
  return {load,forFeature,parse,CanvasSymbolizer,clear() { revision++; cache.clear(); }};
})();
