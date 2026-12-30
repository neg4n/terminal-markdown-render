const post = (m) => window.webkit.messageHandlers.tmdr.postMessage(m);
post({ t: "ready", url: location.href });
addEventListener("pageshow", (e) => { if (e.persisted) post({ t: "restored", url: location.href }); });
document.addEventListener("scroll", () => post({ t: "dirt", sx: scrollX, sy: scrollY, watch: [] }), { capture: true, passive: true });