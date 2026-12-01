
const api = "https://api.vworld.kr";
const layerName = /^[a-z][a-z0-9_]{1,79}$/;
const token = /^[A-Za-z0-9_-]{6,100}$/;
const scenePaths = new Set(["/scene-shell.html","/scene-shell.js","/scene.html","/scene.js","/scene.css","/scene-bootstrap.js"]);
const noCache = { "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff" };

function routeUrl(route, input, key, pageUrl) {
  const layer = input.get("layer") || "";
  const text = input.get("bbox") || "";
  const points = text.split(",").map(Number);
  const bboxValid = /^[0-9]+(?:\.[0-9]+)?(?:,[0-9]+(?:\.[0-9]+)?){3}$/.test(text) &&
    points[2] > points[0] && points[3] > points[1];
  const [west,south,east,north] = points;
  let service, options;
  if (route === "map") {
    const geo = input.get("projection") === "4326";
    const layers = (input.get("layers") || "").split(",");
    const width = Number(input.get("width"));
    const height = Number(input.get("height"));
    if (!bboxValid || layers.length>4 || !layers.every(id => layerName.test(id)) ||
        ![width,height].every(n => Number.isInteger(n) && n>=64 && n<=896)) return null;
    if (geo && (west<120 || east>136 || south<30 || north>44 || east-west>.45 || north-south>.45)) return null;
    if (!geo && (west<13e6 || east>16e6 || south<3e6 || north>6e6)) return null;
    service = "wms";
    options = { service:"WMS", request:"GetMap", version:"1.3.0", layers:layers.join(","),
      styles:layers.join(","), crs:geo?"EPSG:4326":"EPSG:3857",
      bbox:geo?[south,west,north,east].join(","):text,width,height,format:"image/png",transparent:"true" };
  } else if (route === "features") {
    if (!layerName.test(layer) || !bboxValid || west<13e6 || east>16e6 || south<3e6 || north>6e6 ||
        east-west>3200 || north-south>3200) return null;
    service = "wfs";
    options = {service:"WFS",request:"GetFeature",version:"1.1.0",typename:layer,bbox:text,
      srsname:"EPSG:3857",output:"application/json",maxfeatures:"501"};
  } else if (route === "symbols") {
    if (!layerName.test(layer)) return null;
    service = "image";
    options = {service:"image",request:"GetLegendStyle",layer,style:layer,type:"ALL"};
  } else if (route === "wms-catalog" || route === "wfs-catalog") {
    service = route.slice(0,3);
    options = {service:service.toUpperCase(),request:"GetCapabilities",version:service==="wms"?"1.3.0":"1.1.0"};
  } else return null;
  const url = new URL("/req/"+service,api);
  url.search = new URLSearchParams({...options,key,domain:pageUrl});
  return url;
}

function reply(status, headers = {}) {
  return new Response(null,{status,headers:{...noCache,...headers}});
}

async function readScene(request, url, env, page) {
  if (!scenePaths.has(url.pathname) || request.method !== "GET") return reply(404);
  const asset = await env.ENGINE.fetch(new Request(url.href, { method:"GET" }));
  const headers = new Headers(asset.headers);
  Object.entries(noCache).forEach(([name,value]) => headers.set(name,value));
  if (!url.pathname.endsWith(".html")) return new Response(asset.body,{status:asset.status,headers});
  headers.set("Content-Security-Policy","frame-ancestors 'self' " + page.origin);
  if (url.pathname !== "/scene-shell.html") return new Response(asset.body,{status:asset.status,headers});
  const source = await asset.text();
  const tag = '<meta name="app-origin" content="' + page.origin + '">';
  headers.delete("content-length");
  return new Response(source.replace("</head>",tag + "</head>"),{status:asset.status,headers});
}

export default {
  async fetch(request, env) {
    let page;
    try {
      page = new URL(env.PAGE_URL);
      if (page.protocol !== "https:" && page.origin !== "http://127.0.0.1:4173") return reply(503);
      if (page.username || page.password || page.search || page.hash || !page.pathname.endsWith("/")) return reply(503);
    } catch { return reply(503); }
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return readScene(request,url,env,page);
    if (request.headers.get("Origin") !== page.origin) return reply(403);
    const cors = { "Access-Control-Allow-Origin":page.origin, "Vary":"Origin" };
    if (request.method === "OPTIONS") return reply(204,{...cors,
      "Access-Control-Allow-Methods":"GET, OPTIONS","Access-Control-Allow-Headers":"Authorization","Access-Control-Max-Age":"600"});
    if (request.method !== "GET") return reply(405,cors);
    const key = request.headers.get("Authorization")?.match(/^Bearer (\S+)$/)?.[1];
    if (!token.test(key || "")) return reply(401,cors);
    if (url.search.length>700) return reply(400,cors);
    const route = url.pathname.slice(5);
    const upstream = routeUrl(route,url.searchParams,key,page.href);
    if (!upstream) return reply(400,cors);
    try {
      const response = await fetch(upstream,{redirect:"error",signal:AbortSignal.timeout(13000),
        headers:{"Referer":page.origin+"/"}});
      const mime = response.headers.get("Content-Type") || "";
      const limit = route.endsWith("-catalog") ? 8e6 : route === "symbols" ? 1.6e6 : 4e6;
      if (!response.ok) {
        await response.body?.cancel();
        return reply(response.status===429?429:response.status===401||response.status===403?403:502,cors);
      }
      if (Number(response.headers.get("Content-Length"))>limit ||
          !(route==="map"?mime.startsWith("image/png"):route==="features"?mime.includes("json"):mime.includes("xml"))) {
        await response.body?.cancel();
        return reply(502,cors);
      }
      let size=0;
      const stream = new TransformStream({transform(bytes, controller) {
        size += bytes.byteLength;
        if (size>limit) controller.error(new Error("response too large"));
        else controller.enqueue(bytes);
      }});
      return new Response(response.body.pipeThrough(stream),{headers:{...noCache,...cors,"Content-Type":mime}});
    } catch { return reply(502,cors); }
  }
};

