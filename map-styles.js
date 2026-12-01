const layerStyles = (() => {
  const storageKey = "urban-map-web-v1:" + new URL(".",location.href).pathname;
  const ranges = [500, 1000, 2000, 3000, 5000];
  const legacyDefaults = {
    display: "original", stroke: "#14574e", weight: 2, dash: "solid", fill: "#4cac87",
    opacity: 73, text: "#182d30", size: 13
  };
  const zoningNames = [
    "제1종전용주거지역", "제2종전용주거지역", "제1종일반주거지역", "제2종일반주거지역", "제3종일반주거지역",
    "준주거지역", "중심상업지역", "일반상업지역", "근린상업지역", "유통상업지역",
    "전용공업지역", "일반공업지역", "준공업지역", "보전녹지지역", "생산녹지지역", "자연녹지지역",
    "보전관리지역", "생산관리지역", "계획관리지역", "농림지역", "자연환경보전지역"
  ];
  const fields = ["stroke", "weight", "dash", "hatchMode", "fill", "opacity", "text", "size"];
  const dialog = document.getElementById("layer-style");
  const form = document.getElementById("style-form");
  const classSelect = document.getElementById("style-class");
  const classDetails = document.getElementById("class-details");
  let active;

  function restore() {
    try {
      return JSON.parse(localStorage.getItem(storageKey) || "{}") || {};
    } catch {
      return {};
    }
  }

  const raw = restore();
  const validLayers = (value) => Array.isArray(value)
    ? value.filter((id) => typeof id === "string" && /^[a-z][a-z0-9_]{1,79}$/.test(id)) : [];
  const state = {
    range: ranges.includes(raw.range) ? raw.range : 1000,
    enabled: Array.isArray(raw.enabled) ? validLayers(raw.enabled) : ["parcel"],
    extras: validLayers(raw.extras),
    styles: new Map(Object.entries(raw.styles || {}))
  };

  function persist() {
    try {
      localStorage.setItem(storageKey, JSON.stringify({ ...state, styles: Object.fromEntries(state.styles) }));
      return true;
    } catch {
      return false;
    }
  }

  function color(value, fallback) {
    return /^#[0-9a-f]{6}$/i.test(String(value)) ? value : fallback;
  }

  function number(value, min, max, fallback) {
    const parsed = value == null || value === "" ? NaN : Number(value);
    return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
  }

  function validated(name, value) {
    switch (name) {
      case "stroke": case "fill": case "text": return color(value);
      case "weight": return number(value, 0, 32);
      case "opacity": return number(value, 0, 100);
      case "size": return number(value, 6, 48);
      case "dash": return ["dot", "solid", "official"].includes(value) ? value : undefined;
      case "hatchMode": return ["none", "official"].includes(value) ? value : undefined;
    }
  }

  function overrides(values = {}) {
    const result = {};
    for (const name of fields) {
      const value = validated(name, values[name]);
      if (value !== undefined) result[name] = value;
    }
    return result;
  }

  function get(id) {
    const style = state.styles.get(id) || {};
    // Older versions saved factory values with every user change.
    const values = style.overrides || Object.fromEntries(fields
      .filter((key) => style[key] !== legacyDefaults[key]).map((key) => [key, style[key]]));
    return {
      overrides: overrides(values), display: style.display === "custom" ? "custom" : "original",
      names: Array.isArray(style.names) ? style.names.filter((pair) =>
        Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string") : [],
      classes: Array.isArray(style.classes) ? style.classes.filter((pair) =>
        Array.isArray(pair) && typeof pair[0] === "string" && pair[1] && typeof pair[1] === "object").map(
          ([name, item]) => [name, { ...overrides(item), visible: item.visible !== false, alias: item.alias }]) : []
    };
  }

  function resolve(id) {
    const base = get(id);
    const classes = new Map(base.classes);
    const aliases = new Map(base.names);
    return (name, original) => {
      const item = classes.get(name) || {};
      const changes = { ...base.overrides, ...item };
      return {
        ...original, text: original.text ?? legacyDefaults.text, size: original.size ?? legacyDefaults.size,
        ...changes,
        strokeEnabled: original.strokeEnabled || changes.stroke !== undefined || changes.weight > 0,
        fillEnabled: original.fillEnabled || changes.fill !== undefined,
        lineDash: changes.dash === "dot" ? "3 5" : changes.dash === "solid" ? undefined : original.lineDash,
        hatch: changes.hatchMode === "none" ? null : original.hatch,
        visible: item.visible !== false,
        alias: typeof item.alias === "string" ? item.alias || name : aliases.get(name) || name
      };
    };
  }
  function field(name) {
    return form.elements.namedItem(name);
  }

  function updateMode() {
    document.getElementById("style-fields").hidden = field("display").value !== "custom";
  }

  function showClass() {
    const saved = active.classes.get(active.current) || {};
    const original = active.symbols.get(active.current);
    const values = {
      stroke: original?.strokeEnabled ? original.stroke : "",
      weight: original?.strokeEnabled ? original.weight : "",
      dash: "official", hatchMode: "official", fill: original?.fill || "",
      opacity: original?.fillEnabled ? Number(original.opacity.toFixed(2)) : "",
      text: original?.text || legacyDefaults.text, size: original?.size || legacyDefaults.size,
      ...active.base, ...saved
    };
    for (const name of fields) {
      const input = field(name);
      input.value = values[name] || (values[name] === 0 ? 0 : input.type === "color" ? "#808080" : "");
    }
    active.initial = Object.fromEntries(fields.map((name) => [name, field(name).value]));
    classDetails.hidden = !active.current;
    field("class-visible").checked = saved.visible !== false;
    field("class-name").value = typeof saved.alias === "string" ? saved.alias : active.aliases.get(active.current) || "";
    field("class-name").placeholder = active.current;
    const note = document.getElementById("official-style-note");
    const hatch = original?.hatch;
    const dash = original?.lineDash;
    note.textContent = active.pending ? "브이월드 기본 스타일을 확인하는 중…" : original
      ? (hatch ? "기본 무늬 · " + hatch.color + " · 선 " + hatch.weight + "px" : "브이월드 기본 스타일")
        + (dash ? " · 선 간격 " + dash.replaceAll(" ", " / ") : "")
      : !active.current && active.symbols.size ? "세부 분류마다 기본 스타일이 다릅니다. 분류를 선택해 확인하세요."
        : "기본 스타일을 확인할 수 없는 자료는 원본 지도로 표시합니다.";
  }

  function storeDraft() {
    if (!active || field("display").value !== "custom") return;
    const item = active.current ? { ...active.classes.get(active.current) } : active.base;
    for (const name of fields) {
      const value = field(name).value;
      if (value === active.initial[name]) continue;
      const change = validated(name, value);
      if (change !== undefined) item[name] = change;
      else delete item[name];
    }
    if (!active.current) return;
    if (!field("class-visible").checked) item.visible = false;
    else delete item.visible;
    const alias = field("class-name").value.trim();
    if (alias && alias !== active.current) item.alias = alias;
    else delete item.alias;
    active.aliases.delete(active.current);
    if (Object.keys(item).length) active.classes.set(active.current, item);
    else active.classes.delete(active.current);
  }

  function updateClassList() {
    const names = new Set([
      ...(active.id === "zoning" ? zoningNames : []), ...active.names,
      ...active.aliases.keys(), ...active.classes.keys(), ...active.symbols.keys()
    ].filter(Boolean));
    classSelect.replaceChildren(new Option("레이어 기본", ""));
    [...names].sort((a, b) => a.localeCompare(b, "ko")).forEach((name) => classSelect.add(new Option(name, name)));
    classSelect.value = active.current;
    document.getElementById("style-empty").hidden = names.size > 0;
  }

  function open(group, names, symbols, load, save) {
    const previous = get(group.id);
    active = {
      id: group.id, group, previous, base: { ...previous.overrides }, names, symbols,
      classes: new Map(previous.classes), aliases: new Map(previous.names), current: "", save, load
    };
    document.getElementById("style-title").textContent = group.label + " 설정";
    document.getElementById("style-message").hidden = true;
    const custom = form.querySelector('input[value="custom"]');
    custom.disabled = group.wfs === false;
    document.getElementById("style-unavailable").hidden = !custom.disabled;
    field("display").value = custom.disabled ? "original" : previous.display;
    updateClassList();
    showClass();
    updateMode();
    dialog.showModal();
    if (field("display").value === "custom") loadOfficial();
  }

  function loadOfficial() {
    if (!active || active.pending || !active.load) return;
    const draft = active;
    draft.pending = true;
    showClass();
    const load = draft.load;
    draft.load = null;
    load().then((symbols) => {
      if (active !== draft || !dialog.open) return;
      storeDraft();
      draft.pending = false;
      draft.symbols = symbols;
      updateClassList();
      showClass();
    });
  }
  classSelect.addEventListener("change", () => {
    storeDraft();
    active.current = classSelect.value;
    showClass();
  });
  form.addEventListener("change", (event) => {
    updateMode();
    if (event.target.name === "display" && field("display").value === "custom") {
      storeDraft();
      loadOfficial();
    }
  });
  document.getElementById("style-default").addEventListener("click", () => {
    if (!active) return;
    if (active.current) {
      active.classes.delete(active.current);
      active.aliases.delete(active.current);
    } else {
      active.base = {};
      active.classes.clear();
      active.aliases.clear();
    }
    updateClassList();
    showClass();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!active) return;
    storeDraft();
    state.styles.set(active.id, {
      overrides: active.base, display: field("display").value, names: [...active.aliases], classes: [...active.classes]
    });
    const saved = persist();
    active.save(active.group, active.previous, get(active.id));
    if (saved) dialog.close();
    else document.getElementById("style-message").hidden = false;
  });
  dialog.addEventListener("close", () => { if (!dialog.open) active = undefined; });

  return {
    state, get, resolve, persist, open,
    refreshNames(groups) {
      if (!active || !dialog.open) return;
      active.names = groups.get(active.id) || [];
      if (active.current && !active.names.includes(active.current)) active.names = [...active.names, active.current];
      updateClassList();
    }
  };
})();
