
const webMap = (() => {
  const provider = "https://api.vworld.kr";
  const pageBase = new URL(".", location.href);
  const byId = (id) => document.getElementById(id);
  let key = "";
  let relay = null;
  try {
    const candidate = new URL(window.urbanMapConfig.relay);
    if (!candidate.username && !candidate.password && candidate.pathname === "/" && !candidate.search && !candidate.hash &&
        ((candidate.protocol === "https:" && candidate.hostname.endsWith(".workers.dev")) ||
         (candidate.origin === "http://127.0.0.1:8787" && location.hostname === "127.0.0.1"))) relay = candidate;
  } catch {}
  const appDomain = pageBase.href;
  const dialog = byId("web-settings");
  const input = byId("web-key");

  function endpoint(service, params) {
    const url = new URL("/req/" + service, provider);
    url.search = new URLSearchParams(params);
    return url;
  }

  function addCredentials(url) {
    url.searchParams.set("key", key);
    url.searchParams.set("domain", appDomain);
    return url;
  }

  function tileUrl(base) {
    return provider + "/req/wmts/1.0.0/" + encodeURIComponent(key) + "/" + base + "/{z}/{y}/{x}" +
      (base === "Satellite" ? ".jpeg" : ".png");
  }

  function mapParams(params) {
    const { layers, bbox, width, height, projection } = Object.fromEntries(params);
    const geo = projection === "4326";
    const coordinates = bbox.split(",");
    return { service:"WMS", request:"GetMap", version:"1.3.0", layers, styles:layers,
      bbox:geo ? [coordinates[1],coordinates[0],coordinates[3],coordinates[2]].join(",") : bbox,
      crs:geo ? "EPSG:4326" : "EPSG:3857", width, height, format:"image/png", transparent:"true" };
  }

  function imageUrl(params) {
    return addCredentials(endpoint("wms", mapParams(params))).href;
  }

  function searchThroughFrame(query, type, category, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new DOMException("검색 취소", "AbortError"));
      const iframe = document.createElement("iframe");
      iframe.sandbox.add("allow-scripts");
      iframe.hidden = true;
      iframe.title = "브이월드 검색";
      function cleanup() {
        clearTimeout(deadline);
        window.removeEventListener("message", onMessage);
        signal?.removeEventListener("abort", onAbort);
        iframe.remove();
      }
      function onAbort() {
        cleanup();
        reject(new DOMException("검색 취소", "AbortError"));
      }
      function onMessage(event) {
        if (event.source !== iframe.contentWindow || event.origin !== "null") return;
        if (event.data?.kind === "search-frame-ready") {
          iframe.contentWindow.postMessage({kind:"search",query,type,category,key,domain:appDomain}, "*");
        } else if (event.data?.kind === "search-result") {
          cleanup();
          resolve(event.data.result);
        } else if (event.data?.kind === "search-error") {
          cleanup();
          reject(new Error("search"));
        }
      }
      const deadline = setTimeout(() => {
        cleanup();
        reject(new Error("search timeout"));
      }, 10000);
      window.addEventListener("message", onMessage);
      signal?.addEventListener("abort", onAbort, {once:true});
      iframe.src = new URL("search-frame.html", pageBase);
      document.body.append(iframe);
    });
  }

  function districtLevel(query) {
    if (/(특별시|광역시|자치시|도)$/.test(query)) return "L1";
    if (/[시군구]$/.test(query)) return "L2";
    if (/[읍면동]$/.test(query)) return "L3";
    return /리$/.test(query) ? "L4" : null;
  }

  async function search(params, signal) {
    const {query, mode} = Object.fromEntries(params);
    const call = (type, category = null) => searchThroughFrame(query,type,category,signal);
    let body;
    if (mode === "parcel") body = await call("ADDRESS","PARCEL");
    else if (mode === "road") {
      body = await call("ADDRESS","ROAD");
      if (body?.response?.status === "NOT_FOUND") {
        body = await call("ROAD");
        if (body?.response) body.response.mobileZoom = 15;
      }
    } else {
      const level = districtLevel(query);
      body = level ? await call("DISTRICT",level) : await call("PLACE");
      if (level && body?.response?.status === "NOT_FOUND") body = await call("PLACE");
      else if (level && body?.response) body.response.mobileZoom = level === "L1" ? 10 : Number(level[1])+10;
    }
    return new Response(JSON.stringify(body), { headers:{"Content-Type":"application/json"} });
  }

  function directRequest(route, params, signal) {
    const values = Object.fromEntries(new URLSearchParams(params));
    let url;
    if (route === "map") url = endpoint("wms", mapParams(new URLSearchParams(params)));
    else if (route === "symbols") url = endpoint("image", {service:"image",request:"GetLegendStyle",
      layer:values.layer,style:values.layer,type:"ALL"});
    else if (route === "features") url = endpoint("wfs", {service:"WFS",request:"GetFeature",version:"1.1.0",
      typename:values.layer,bbox:values.bbox,srsname:"EPSG:3857",output:"application/json",maxfeatures:"501"});
    else if (route === "wms-catalog") url = endpoint("wms",{service:"WMS",request:"GetCapabilities",version:"1.3.0"});
    else if (route === "wfs-catalog") url = endpoint("wfs",{service:"WFS",request:"GetCapabilities",version:"1.1.0"});
    else throw Error("unknown data source");
    return fetch(addCredentials(url),{signal,cache:"no-store",credentials:"omit",redirect:"error"});
  }

  function providerRequest(route, params, signal) {
    if (!relay) return directRequest(route,params,signal);
    const url = new URL("/api/" + route,relay);
    url.search = new URLSearchParams(params);
    return fetch(url,{signal,cache:"no-store",credentials:"omit",redirect:"error",
      headers:{Authorization:"Bearer "+key}});
  }

  async function catalog(signal) {
    const results = await Promise.allSettled(["wms-catalog","wfs-catalog"].map(async (name) => {
      const reply = await providerRequest(name,{},signal);
      if (!reply.ok) throw Error("catalog");
      const doc = new DOMParser().parseFromString(await reply.text(),"text/xml");
      const isWfs = name === "wfs-catalog";
      const elements = doc.getElementsByTagNameNS("*",isWfs ? "FeatureType" : "Layer");
      if (!elements.length) throw Error("catalog");
      return [...elements].map(element => {
        const read = label => [...element.children].find(child => child.localName === label)?.textContent?.trim();
        return {id:read("Name")?.split(":").at(-1),name:read("Title")};
      }).filter(item => /^[a-z][a-z0-9_]{1,79}$/.test(item.id));
    }));
    if (results[0].status !== "fulfilled") return new Response("",{status:502});
    const writable = new Set((results[1].value || []).map(item => item.id));
    return new Response(JSON.stringify({items:results[0].value.map(item => ({id:item.id,
      name:item.name || item.id,wfs:writable.has(item.id)}))}),{headers:{"Content-Type":"application/json"}});
  }

  async function request(route, params = {}, signal) {
    if (!key) return new Response("",{status:401});
    if (route === "search") return search(params,signal);
    if (route === "catalog") return catalog(signal);
    const response = await providerRequest(route,params,signal);
    if (route !== "features" || !response.ok) return response;
    const result = await response.json();
    if (result.type !== "FeatureCollection" || !Array.isArray(result.features)) return new Response("",{status:502});
    if (result.features.length > 500 || Number(result.numberMatched) > result.features.length)
      return new Response("",{status:413});
    return new Response(JSON.stringify(result),{headers:{"Content-Type":"application/json"}});
  }

  function openSettings() {
    byId("web-relay-note").hidden = Boolean(relay);
    byId("web-key-delete").hidden = !key;
    byId("web-key-error").hidden = true;
    input.value = "";
    if (!dialog.open) dialog.showModal();
  }

  byId("settings-button").addEventListener("click",openSettings);
  byId("connect-button").addEventListener("click",openSettings);
  byId("web-key-form").addEventListener("submit",(event) => {
    event.preventDefault();
    const value = input.value.trim();
    if (!/^[a-zA-Z0-9_-]{6,100}$/.test(value)) {
      const error = byId("web-key-error");
      error.textContent = "브이월드 웹용 인증키 형식을 확인하세요.";
      error.hidden = false;
      return;
    }
    key = value;
    input.value = "";
    dialog.close();
    window.mobileMapKeyChanged(true);
  });
  byId("web-key-delete").addEventListener("click",() => {
    key = "";
    dialog.close();
    window.mobileMapKeyChanged(false);
  });
  dialog.addEventListener("close", () => { if (!dialog.open) input.value = ""; });

  function locationView() {
    const values = new URLSearchParams(location.hash.slice(1));
    if (!values.has("lat") || !values.has("lng") || !values.has("z")) return null;
    const [lat,lng,zoom] = ["lat","lng","z"].map(name => Number(values.get(name)));
    return lat>=31 && lat<=41.5 && lng>=121 && lng<=135 && zoom>=6 && zoom<=19 ? {lat,lng,zoom} : null;
  }

  async function shareLocation(center, zoom) {
    const url = new URL(pageBase);
    url.hash = new URLSearchParams({lat:center.lat.toFixed(6),lng:center.lng.toFixed(6),z:zoom.toFixed(2)});
    history.replaceState(null,"",url.href);
    if (navigator.share) await navigator.share({title:"도시분석 AI 지도",url:url.href});
    else if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(url.href);

  }

  return {relay,request,tileUrl,imageUrl,openSettings,shareLocation,locationView,
    hasKey:() => Boolean(key), sceneCredentials:() => ({key,domain:appDomain})};
})();

