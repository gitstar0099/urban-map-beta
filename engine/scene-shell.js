(() => {
  const appOrigin = document.querySelector("meta[name=app-origin]")?.content || location.origin;
  const engineOrigin = location.origin;
  const frame = document.getElementById("scene-frame");
  let connected = false;
  const toEngine = new Set(["scene-start", "scene-aim", "scene-zoom", "scene-buildings", "scene-tiles", "scene-graphics"]);
  const toApp = new Set([
    "scene-loaded", "scene-stage", "scene-ready", "scene-error", "scene-note",
    "scene-view", "scene-pick", "scene-moving", "scene-still", "scene-buildings"
  ]);

  // VWorld accesses its immediate parent when creating the viewer.
  // Keep that parent at the 3D origin and relay only the map messages.
  window.addEventListener("message", (event) => {
    const message = event.data;
    if (event.source === frame.contentWindow && event.origin === engineOrigin) {
      if (toApp.has(message?.kind)) parent.postMessage(message, appOrigin);
      return;
    }
    if (event.source !== parent || event.origin !== appOrigin) return;
    if (message?.kind === "scene-connect" && !connected) {
      connected = true;
      const values = new URLSearchParams(message.payload);
      const scene = new URL("scene.html", location.href);
      scene.hash = values;
      frame.src = scene.href;
      return;
    }
    if (!toEngine.has(message?.kind)) return;
    const buffers = message.kind === "scene-tiles" && Array.isArray(message.payload?.images)
      ? message.payload.images.filter((image) => image instanceof ArrayBuffer) : [];
    frame.contentWindow.postMessage(message, engineOrigin, buffers);
  });
  parent.postMessage({kind:"scene-shell-ready"}, appOrigin);
})();
