(() => {
  const parentOrigin = location.origin;
  const report = (kind, payload) => parent.postMessage({ kind, payload }, parentOrigin);
  let viewer, initial, loaded = false, activeTiles = [], tileUrls = [], graphics, tileRevision = 0;
  let waiting, sdkReady = false, failed = false, rendered = false;
  let touching = () => false;
  let vworldMap, buildingMode, buildingLayers;

  function position(value) {
    return Cesium.Cartesian3.fromDegrees(value.lng, value.lat, Math.max(100, value.height));
  }

  function aim(value) {
    const pitch = Cesium.Math.toRadians(-76);
    viewer.camera.setView({destination:position(value), orientation:{ heading:0, pitch, roll:0 }});
  }

  function updateView() {
    if (!viewer || !rendered || failed || touching()) return;
    const camera = viewer.camera;
    const rect = camera.computeViewRectangle();
    if (!rect) return;
    const center = viewer.camera.pickEllipsoid(new Cesium.Cartesian2(
      viewer.scene.canvas.clientWidth / 2, viewer.scene.canvas.clientHeight / 2), viewer.scene.globe.ellipsoid);
    const ll = center ? Cesium.Cartographic.fromCartesian(center) : camera.positionCartographic;
    report("scene-view", {
      bounds:[rect.west,rect.south,rect.east,rect.north].map(Cesium.Math.toDegrees),
      center:{lat:Cesium.Math.toDegrees(ll.latitude),lng:Cesium.Math.toDegrees(ll.longitude)},
      height:camera.positionCartographic.height 
    });
  }

  function fail(message) {
    if (failed) return;
    failed = true;
    clearInterval(waiting);
    report("scene-error", message);
  }

  function fitRenderResolution() {
    const canvas = viewer.scene.canvas;
    const pixels = Math.max(1, canvas.clientWidth * canvas.clientHeight);
    const dpr = window.devicePixelRatio || 1;
    viewer.useBrowserRecommendedResolution = false;
    const scale = Math.min(2.5, dpr, Math.max(1, Math.sqrt(2600000 / pixels))) / dpr;
    if (viewer.resolutionScale !== scale) {
      viewer.resolutionScale = scale;
      viewer.scene.requestRender();
    }
  }

  function setBuildings(mode) {
    if (!buildingLayers || (mode !== "basic" && mode !== "detailed")) return;
    const { basic, detailed } = buildingLayers;
    const next = buildingLayers[mode];
    const previous = buildingLayers[buildingMode];

    try {
      if (mode === "basic") {
        basic.setStyle({ color: "color('#c5c7ca')" }, Cesium.Cesium3DTileColorBlendMode?.REPLACE);
      } else {
        detailed.maximumMemoryUsage = Math.max(48, detailed.maximumMemoryUsage || 0);
      }
      next.show();
      buildingLayers[mode === "basic" ? "detailed" : "basic"].hide();
      buildingMode = mode;

      // The provider stores the Cesium tileset on its layer object.
      // When that object is unavailable, the provider's normal quality settings apply.
      if (mode === "detailed" && detailed._tileset) {
        const tileset = detailed._tileset;
        const refine = () => {
          if (!Number.isFinite(tileset.maximumScreenSpaceError) || buildingMode !== "detailed" ||
              (typeof tileset.isDestroyed === "function" && tileset.isDestroyed())) return;
          tileset.maximumScreenSpaceError = Math.min(12, tileset.maximumScreenSpaceError);
          viewer.scene.requestRender();
        };
        refine();
        tileset.readyPromise?.then(refine).catch(() => {});
      }
      viewer.scene.requestRender();
    } catch {
      if (next !== previous) {
        try { next.hide(); previous?.show(); } catch {}
      }
      report("scene-note", "건물 모형을 전환하지 못했습니다.");
    }
    report("scene-buildings", buildingMode || null);
  }

  function viewCenter() {
    const { scene, camera } = viewer;
    const center = new Cesium.Cartesian2(scene.canvas.clientWidth / 2, scene.canvas.clientHeight / 2);
    const ray = camera.getPickRay(center);
    return (ray && scene.globe.pick(ray, scene)) || camera.pickEllipsoid(center, scene.globe.ellipsoid);
  }

  function touchCamera() {
    const { canvas, globe, screenSpaceCameraController: controls } = viewer.scene;
    const { camera } = viewer;
    const fingers = new Map();
    let last, mode, pivot, range, frame = 0, locked = false, inputsWereEnabled;

    function average() {
      const [a, b] = fingers.values();
      const dx = b.x-a.x, dy = b.y-a.y;
      return { x:(a.x+b.x)/2, y:(a.y+b.y)/2, distance:Math.hypot(dx,dy), angle:Math.atan2(dy,dx) };
    }

    function apply() {
      frame = 0;
      if (fingers.size !== 2 || !last || failed) return;
      const next = average();
      if (next.distance < 10 || last.distance < 10) {
        last = next;
        return;
      }
      const dx = next.x-last.x, dy = next.y-last.y;
      const angle = Cesium.Math.negativePiToPi(next.angle-last.angle);
      if (!mode) {
        const drag = Math.hypot(dx,dy);
        const spread = Math.abs(next.distance-last.distance) * .65;
        const twist = Math.abs(angle) * (next.distance+last.distance) / 4;
        const dominant = Math.max(drag,spread,twist);
        if (dominant < 7) return;
        mode = dominant === twist ? "rotate" : dominant === spread ? "zoom" : Math.abs(dy) > Math.abs(dx) ? "tilt" : "move";
        if (mode === "tilt" || mode === "rotate") {
          pivot = viewCenter();
          if (pivot) range = Cesium.Cartesian3.distance(camera.positionWC,pivot);
        }
      }
      if (mode === "tilt" || mode === "rotate") {
        const heading = camera.heading - (mode === "rotate" ? angle : 0);
        const pitch = mode === "tilt" ? Cesium.Math.clamp(
          camera.pitch + dy * .003, Cesium.Math.toRadians(-89), Cesium.Math.toRadians(-22)) : camera.pitch;
        if (pivot && Number.isFinite(range) && range > 0) {
          camera.lookAt(pivot, new Cesium.HeadingPitchRange(heading,pitch,range));
          camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
        } else {
          camera.setView({orientation:{heading,pitch,roll:0}});
        }
        last = next;
        viewer.scene.requestRender();
        return;
      }
      const position = camera.positionCartographic;
      let { longitude, latitude, height } = position;
      const { heading, pitch, roll } = camera;
      const canvasRect = canvas.getBoundingClientRect();
      if (mode === "zoom") {
        height = Math.min(30e6,height * Math.max(.8,Math.min(1.25,last.distance/next.distance)));
      } else {
        const at = (point) => camera.pickEllipsoid(
          new Cesium.Cartesian2(point.x-canvasRect.left,point.y-canvasRect.top),globe.ellipsoid);
        const start = at(last), end = at(next);
        if (start && end) {
          const before = Cesium.Cartographic.fromCartesian(start,globe.ellipsoid);
          const after = Cesium.Cartographic.fromCartesian(end,globe.ellipsoid);
          longitude += Cesium.Math.negativePiToPi(before.longitude-after.longitude);
          latitude += before.latitude-after.latitude;
        } else {
          const east = -dx, north = dy;
          const radiansPerPixel = Math.max(height,60) * 2 * Math.tan((camera.frustum.fovy || 1)/2) /
            (6378137 * Math.max(1,canvas.clientHeight));
          longitude += (east*Math.cos(heading)+north*Math.sin(heading)) * radiansPerPixel /
            Math.max(.08,Math.cos(latitude));
          latitude += (-east*Math.sin(heading)+north*Math.cos(heading)) * radiansPerPixel;
        }
      }
      latitude = Cesium.Math.clamp(latitude,-Math.PI/2+.001,Math.PI/2-.001);
      const terrain = globe.getHeight(new Cesium.Cartographic(longitude,latitude)) || 0;
      camera.setView({destination:Cesium.Cartesian3.fromRadians(longitude,latitude,Math.max(terrain+60,height)),
        orientation:{heading,pitch,roll}});
      last = next;
      viewer.scene.requestRender();
    }

    canvas.addEventListener("pointerdown",(event) => {
      if (event.pointerType !== "touch") return;
      fingers.set(event.pointerId,{x:event.clientX,y:event.clientY});
      canvas.setPointerCapture(event.pointerId);
      if (fingers.size === 2) {
        last = average();
        mode = undefined;
        if (!locked) {
          locked = true;
          camera.cancelFlight?.();
          inputsWereEnabled = controls.enableInputs;
          controls.enableInputs = false;
          report("scene-moving");
        }
      }
    },true);
    canvas.addEventListener("pointermove",(event) => {
      if (!fingers.has(event.pointerId)) return;
      fingers.set(event.pointerId,{x:event.clientX,y:event.clientY});
      if (fingers.size === 2 && !frame) frame = requestAnimationFrame(apply);
    },true);
    function finish(event) {
      if (!fingers.has(event.pointerId)) return;
      if (frame) {
        cancelAnimationFrame(frame);
        if (event.type === "pointerup") apply();
        else frame = 0;
      }
      fingers.delete(event.pointerId);
      if (fingers.size === 2) {
        last = average();
        mode = undefined;
      }
      if (!fingers.size && locked) {
        requestAnimationFrame(() => {
          if (fingers.size || !locked) return;
          controls.enableInputs = inputsWereEnabled;
          locked = false;
          last = pivot = undefined;
          mode = undefined;
          if (failed) return;
          updateView();
          report("scene-still");
        });
      }
    }
    for (const name of ["pointerup","pointercancel","lostpointercapture"]) {
      canvas.addEventListener(name,finish,true);
    }
    window.addEventListener("pagehide",() => cancelAnimationFrame(frame));
    return () => locked;
  }

  function activate() {
    const api = window.ws3d || (typeof ws3d !== "undefined" ? ws3d : undefined);
    const candidate = api?.viewer;
    if (failed || loaded || !sdkReady || !candidate?.scene?.canvas) return;
    loaded = true;
    clearInterval(waiting);
    viewer = candidate;
    report("scene-stage", "frame");
    try {
      fitRenderResolution();
      const resize = new ResizeObserver(fitRenderResolution);
      resize.observe(viewer.scene.canvas);
      window.addEventListener("pagehide", () => resize.disconnect(), { once:true });
      viewer.scene.requestRenderMode = true;
      viewer.scene.maximumRenderTimeChange = Infinity;
      if (viewer.scene.globe) viewer.scene.globe.maximumScreenSpaceError = 2.5;
      viewer.scene.renderError.addEventListener(() => fail("3D 화면을 그리는 중 오류가 발생했습니다. 다시 시도하세요."));
      viewer.scene.canvas.addEventListener("webglcontextlost",() =>
        fail("3D 그래픽 연결이 끊겼습니다. 다시 시도하세요."));
      touching = touchCamera();
      viewer.camera.moveEnd.addEventListener(updateView);
      const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
      handler.setInputAction((event) => {
        if (touching()) return;
        const terrain = viewer.camera.getPickRay(event.position);
        const cartesian = terrain ? viewer.scene.globe.pick(terrain,viewer.scene) : null;
        const point = cartesian || viewer.camera.pickEllipsoid(event.position,viewer.scene.globe.ellipsoid);
        if (!point) return;
        const value = Cesium.Cartographic.fromCartesian(point);
        report("scene-pick",{lat:Cesium.Math.toDegrees(value.latitude),lng:Cesium.Math.toDegrees(value.longitude)});
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
      if (initial) aim(initial);
      const off = viewer.scene.postRender.addEventListener(() => {
        if (failed) {
          off();
          return;
        }
        const { clientWidth, clientHeight } = viewer.scene.canvas;
        if (!clientWidth || !clientHeight) return;
        off();
        rendered = true;
        const basic = vworldMap.getLayerElement?.("facility_build_lod1");
        const detailed = vworldMap.getLayerElement?.("facility_build");
        if (basic?.show && basic?.hide && basic?.setStyle && detailed?.show && detailed?.hide) {
          buildingLayers = { basic, detailed };
          buildingMode = "detailed";
          setBuildings(initial.buildings === "basic" ? "basic" : "detailed");
        } else {
          report("scene-buildings", null);
        }
        report("scene-ready");
        updateView();
      });
      viewer.scene.requestRender();
    } catch {
      fail("브이월드 3D 첫 화면을 준비하지 못했습니다. 다시 시도하세요.");
    }
  }

  function start(value) {
    if (waiting || loaded || failed) return;
    initial = value;
    const reason = window.vworldIsValid === "false" ? "auth" : window.mobileMapSdkError;
    if (reason === "auth") {
      return fail("브이월드에서 3D 인증을 거절했습니다. API 설정에서 키와 3D 이용 권한을 확인하세요.");
    }
    if (reason === "missing-key") return fail("API 설정에서 브이월드 키를 입력하세요.");
    if (reason === "rate-limit") return fail("브이월드 3D 요청 한도에 도달했습니다. 잠시 후 다시 시도하세요.");
    if (reason || !window.vw || typeof Cesium === "undefined") {
      return fail("브이월드 3D 구성요소를 불러오지 못했습니다. 인터넷 연결을 확인하세요.");
    }
    report("scene-stage", "webgl");
    try {
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("webgl2") || canvas.getContext("webgl");
      if (!context) return fail("이 기기의 Android 시스템 WebView에서 WebGL을 사용할 수 없습니다.");
      const release = context.getExtension("WEBGL_lose_context");
      if (release) release.loseContext();
    } catch {
      return fail("WebGL 그래픽 준비에 실패했습니다. Android 시스템 WebView를 확인하세요.");
    }
    report("scene-stage", "engine");
    try {
      vw.ws3dInitCallBack = () => {
        sdkReady = true;
        setTimeout(activate, 0);
      };
      vworldMap = new vw.Map();
      const viewpoint = new vw.CameraPosition(new vw.CoordZ(value.lng,value.lat,value.height),new vw.Direction(0,-76,0));
      vworldMap.setOption({ mapId:"vmap", initPosition:viewpoint, logo:true, navigation:false });
      waiting = setInterval(activate,250);
      vworldMap.start();
      if (!sdkReady) report("scene-stage", "data");
    } catch (error) {
      fail(error?.name === "SecurityError"
        ? "3D 지도 생성 중 화면 접근이 차단됐습니다. 다시 시도하세요."
        : "브이월드 3D 지도 생성 단계에서 오류가 발생했습니다. 다시 시도하세요.");
    }
  }

  async function applyTiles(payload) {
    if (!viewer) return;
    const revision = ++tileRevision;
    const urls = [];
    const rectangle = Cesium.Rectangle.fromDegrees(...payload.bounds);
    const sources = await Promise.all(payload.images.map(async (image) => {
      const url = URL.createObjectURL(new Blob([image],{type:"image/png"}));
      urls.push(url);
      try {
        return typeof Cesium.SingleTileImageryProvider.fromUrl === "function"
          ? await Cesium.SingleTileImageryProvider.fromUrl(url,{rectangle})
          : new Cesium.SingleTileImageryProvider({url,rectangle});
      } catch {
        return null;
      }
    }));
    if (revision !== tileRevision) {
      urls.forEach(URL.revokeObjectURL);
      return;
    }
    activeTiles.forEach((item)=>viewer.imageryLayers.remove(item,true));
    tileUrls.forEach(URL.revokeObjectURL);
    tileUrls = urls;
    activeTiles = sources.filter(Boolean).map((provider) => {
      const layer = viewer.imageryLayers.addImageryProvider(provider);
      layer.alpha = .83;
      return layer;
    });
    viewer.scene.requestRender();
  }

  async function drawGraphics(value) {
    if (!viewer) return;
    const epoch = ++graphicRevision;
    const data = new Cesium.CustomDataSource("지도 도구");
    if (Array.isArray(value.target)) {
      data.entities.add({ position:Cesium.Cartesian3.fromDegrees(value.target[1],value.target[0]),
        point:{color:Cesium.Color.ORANGERED,pixelSize:11,outlineColor:Cesium.Color.WHITE,outlineWidth:2,
          heightReference:Cesium.HeightReference.CLAMP_TO_GROUND,disableDepthTestDistance:1200} });
    }
    const boundary = value.boundary;
    if (boundary) {
      try {
        const layer = await Cesium.GeoJsonDataSource.load(boundary, {
          stroke:Cesium.Color.fromCssColorString("#ce4c2d"),strokeWidth:3,
          fill:Cesium.Color.fromCssColorString("#ffb95c").withAlpha(.2),clampToGround:true
        });
        for (const entity of layer.entities.values) {
          const copy = data.entities.add({id:entity.id,polygon:entity.polygon,polyline:entity.polyline});
          if (copy.polygon) copy.polygon.classificationType = Cesium.ClassificationType.TERRAIN;
        }
      } catch {
        report("scene-note","3D에서 구역계를 표시하지 못했습니다.");
      }
    }
    for (const item of value.shapes || []) {
      if (item.kind === "circle") {
        data.entities.add({
          position:Cesium.Cartesian3.fromDegrees(...item.center),
          ellipse:{semiMajorAxis:item.meters,semiMinorAxis:item.meters,material:Cesium.Color.TEAL.withAlpha(.22),
            classificationType:Cesium.ClassificationType.TERRAIN}
        });
      } else {
        const coordinates = Cesium.Cartesian3.fromDegreesArray(item.points.flat());
        if (item.kind === "polygon") {
          data.entities.add({polygon:{hierarchy:coordinates,material:Cesium.Color.TEAL.withAlpha(.22),
            classificationType:Cesium.ClassificationType.TERRAIN}});
        }
        data.entities.add({polyline:{positions:item.kind === "polygon" ? [...coordinates,coordinates[0]] : coordinates,
          clampToGround:true,width:3,material:Cesium.Color.TEAL}});
      }
    }
    if (epoch !== graphicRevision) return;
    if (graphics) viewer.dataSources.remove(graphics,true);
    graphics = data;
    viewer.dataSources.add(data);
    viewer.scene.requestRender();
  }
  let graphicRevision = 0;

  window.addEventListener("message",(event) => {
    if (event.origin !== parentOrigin || event.source !== parent) return;
    const { kind,payload } = event.data || {};
    if (kind === "scene-start") start(payload);
    else if (kind === "scene-aim" && viewer) {
      aim(payload);
      viewer.scene.requestRender();
      updateView();
    }
    else if (kind === "scene-zoom" && viewer) {
      const camera = viewer.camera;
      const meters = Math.max(60, camera.positionCartographic.height * .38);
      if (payload > 0) camera.zoomIn(meters);
      else camera.zoomOut(meters);
      viewer.scene.requestRender();
      updateView();
    } else if (kind === "scene-buildings") setBuildings(payload);
    else if (kind === "scene-tiles") applyTiles(payload);
    else if (kind === "scene-graphics") drawGraphics(payload);
  });
  window.addEventListener("pagehide",()=>{ clearInterval(waiting);tileUrls.forEach(URL.revokeObjectURL); });
  report("scene-loaded");
})();
