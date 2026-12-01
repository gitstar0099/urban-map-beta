const mobileMapScene = (() => {
  const shellUrl = webMap.relay
    ? new URL("/scene-shell.html", webMap.relay)
    : new URL("engine/scene-shell.html", location.href);
  const origin = shellUrl.origin;
  const frame = document.getElementById("map-3d");
  const phases = {
    sdk: ["3D 구성요소를 불러오는 중…", "3D 구성요소 로딩 시간이 초과됐습니다. 인터넷 연결을 확인하세요."],
    webgl: ["기기의 3D 그래픽을 확인하는 중…", "WebGL 준비 시간이 초과됐습니다. 브라우저의 3D 그래픽 지원을 확인하세요."],
    engine: ["브이월드 3D 지도를 만드는 중…", "브이월드 3D 지도 생성 시간이 초과됐습니다. 다시 시도하세요."],
    data: ["브이월드 3D 지형을 불러오는 중…", "브이월드 3D 지형 응답이 늦습니다. 연결과 3D 이용 권한을 확인하세요."],
    frame: ["3D 첫 화면을 그리는 중…", "3D 첫 화면 표시 시간이 초과됐습니다. 다시 시도하세요."]
  };

  function init(callbacks) {
    let active = false, loaded = false, ready = false, moving = false, startTimeout, desired, range, ticket, timer;
    let signature = "";
    let phase = "sdk";
    let buildingMode = "detailed";
    function send(kind,payload,transfer = []) {
      frame.contentWindow?.postMessage({kind,payload},origin,transfer);
    }
    function stop() {
      clearTimeout(startTimeout);
      clearTimeout(timer);
      ticket?.abort();
      ticket = undefined;
      active = loaded = ready = moving = false;
      range = undefined;
      signature = "";
      frame.hidden = true;
      frame.classList.remove("scene-pending");
      frame.removeAttribute("src");
    }
    function start(value, buildings) {
      stop();
      active = true;
      desired = value;
      buildingMode = buildings;
      frame.classList.add("scene-pending");
      frame.hidden = false;
      phase = "sdk";
      frame.src = shellUrl.href;
      startTimeout = setTimeout(() => callbacks.failure(phases[phase][1]), 30000);
      callbacks.notice(phases[phase][0]);
    }
    function refresh(invalidate = false) {
      if (invalidate) signature = "";
      clearTimeout(timer);
      ticket?.abort();
      if (!active || !ready || moving || !range) return;
      timer = setTimeout(load,280);
    }
    async function load() {
      const state = range;
      const [w,s,e,n] = state.bounds;
      const bounds = [Math.max(w,120),Math.max(s,30),Math.min(e,136),Math.min(n,44)];
      const local = bounds[2] > bounds[0] && bounds[3] > bounds[1] && bounds[2]-bounds[0] < .44 && bounds[3]-bounds[1] < .44;
      const codes = local ? callbacks.codes(state.height) : [];
      if (!codes.length) {
        signature = "";
        send("scene-tiles",{bounds,images:[]});
        callbacks.notice("");
        return;
      }
      const key = bounds.map(x=>x.toFixed(4)).join(",") + ":" + codes.join(",");
      if (key === signature) return;
      const ctrl = new AbortController();
      ticket = ctrl;
      const groups = [];
      for (let i=0;i<codes.length;i+=4) groups.push(codes.slice(i,i+4));
      const result = await callbacks.run(groups,ctrl.signal,async (group) => {
        const width = 640;
        const k = Math.cos((bounds[1]+bounds[3])*.5*Math.PI/180);
        const height = Math.round(Math.max(72,Math.min(896,width*(bounds[3]-bounds[1])/((bounds[2]-bounds[0])*k))));
        const params = new URLSearchParams({layers:group.join(","),bbox:bounds.map(x=>x.toFixed(7)).join(","),
          width,height,projection:"4326"});
        const reply = await webMap.request("map", params, ctrl.signal);
        if (!reply.ok || !reply.headers.get("content-type")?.startsWith("image/png")) throw Error("WMS");
        return reply.arrayBuffer();
      });
      if (ticket !== ctrl || ctrl.signal.aborted) return;
      const images = result.filter(Boolean);
      if (images.length || !signature) send("scene-tiles",{bounds,images},images);
      callbacks.notice(images.length === groups.length ? "" : "일부 3D 주제도를 표시하지 못했습니다.",images.length !== groups.length);
      signature = images.length === groups.length ? key : "";
    }
    window.addEventListener("message",(event)=>{
      if (!active || event.origin !== origin || event.source !== frame.contentWindow) return;
      const {kind,payload} = event.data || {};
      if (kind === "scene-shell-ready" && !loaded) {
        send("scene-connect", webMap.sceneCredentials());
      } else if (kind === "scene-loaded" && !loaded) {
        loaded = true;
        send("scene-start",{...desired, buildings:buildingMode});
      } else if (kind === "scene-stage" && loaded && !ready &&
          typeof payload === "string" && Object.prototype.hasOwnProperty.call(phases, payload)) {
        phase = payload;
        callbacks.notice(phases[phase][0]);
      } else if (kind === "scene-ready" && loaded && !ready) {
        ready = true;
        clearTimeout(startTimeout);
        frame.classList.remove("scene-pending");
        callbacks.ready();
        callbacks.notice("");
        send("scene-aim", desired);
        send("scene-graphics",callbacks.graphics());
      } else if (kind === "scene-buildings" && loaded &&
          (payload === "basic" || payload === "detailed" || payload === null)) {
        callbacks.buildings(payload);
      } else if (kind === "scene-moving" && ready) {
        moving = true;
        clearTimeout(timer);
        ticket?.abort();
      } else if (kind === "scene-still" && ready) {
        moving = false;
        refresh();
      } else if (kind === "scene-error" && typeof payload === "string") {
        callbacks.failure(payload);
      } else if (kind === "scene-note") {
        callbacks.notice(payload);
      } else if (kind === "scene-view" && Array.isArray(payload?.bounds) && payload.bounds.length === 4 &&
          payload.bounds.every(Number.isFinite) && Number.isFinite(payload.center?.lat) && Number.isFinite(payload.center?.lng) &&
          Number.isFinite(payload.height)) {
        range = payload;
        refresh();
      } else if (kind === "scene-pick" && Number.isFinite(payload?.lat) && Number.isFinite(payload?.lng)) {
        callbacks.picked(L.latLng(payload.lat,payload.lng));
      }
    });
    return {
      start,stop,refresh,
      get active(){return active;},
      get center(){return range?.center;},
      aim(value) { desired = value; if (ready) send("scene-aim",value); },
      zoom(difference) { if (ready) send("scene-zoom",difference); },
      buildings(mode) { if (ready) send("scene-buildings",mode); },
      draw() { if (ready) send("scene-graphics",callbacks.graphics()); }
    };
  }
  return {init};
})();
