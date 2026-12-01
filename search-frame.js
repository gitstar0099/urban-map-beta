(() => {
  window.addEventListener("message",(event) => {
    const value = event.data;
    if (event.source !== parent || event.origin !== location.origin || value?.kind !== "search") return;
    const result = (kind, payload) => parent.postMessage({kind,result:payload},event.origin);
    window.receiveUrbanSearch = (data) => result("search-result",data);
    const script = document.createElement("script");
    const url = new URL("https://api.vworld.kr/req/search");
    url.search = new URLSearchParams({service:"search",request:"search",version:"2.0",format:"json",
      type:value.type,query:value.query,crs:"EPSG:4326",size:"15",page:"1",key:value.key,domain:value.domain,
      callback:"receiveUrbanSearch"});
    if (value.category) url.searchParams.set("category",value.category);
    script.src = url.href;
    script.addEventListener("error",() => result("search-error"),{once:true});
    document.head.append(script);
  });
  parent.postMessage({kind:"search-frame-ready"},location.origin);
})();

