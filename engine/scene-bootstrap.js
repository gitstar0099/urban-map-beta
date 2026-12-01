
(() => {
  const input = new URLSearchParams(location.hash.slice(1));
  const key = input.get("key");
  const domain = input.get("domain");
  if (location.hash) history.replaceState(null,"",location.pathname);
  if (!/^[a-zA-Z0-9_-]{6,100}$/.test(key || "") || !domain) {
    window.mobileMapSdkError = "missing-key";
    return;
  }
  const url = new URL("https://map.vworld.kr/js/webglMapInit.js.do");
  url.search = new URLSearchParams({version:"3.0",apiKey:key,domain});
  const source = url.href.replaceAll("&","&amp;").replaceAll('"',"&quot;");
  document.write('<script src="' + source + '"><' + '/script>');
})();

