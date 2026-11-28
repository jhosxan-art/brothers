/* FRESCO · mantiene la web siempre actualizada: al abrir, al volver a la app y cada 3 min compara la página publicada
   (sin caché) con la que se guardó la última vez; si cambió, recarga sola. No actúa en la APK (usa su propio aviso) ni mientras escribes. */
(() => {
  try {
    if (!/^https?:$/.test(location.protocol)) return;
    if (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) return;
    const u0 = new URL(location.href);
    if (u0.searchParams.has("_f")) { u0.searchParams.delete("_f"); history.replaceState(null, "", u0.pathname + u0.search + u0.hash); }   // limpia el parámetro de recarga
    const CLAVE = "bd_fresco:" + location.pathname, CLAVE_R = "bd_fresco_r";
    const ls = { get: (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (_) { } } };
    const hash = (t) => { let h = 5381; for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0; return String(h) + ":" + t.length; };
    const inicio = Date.now();
    const escribiendo = () => { const a = document.activeElement; return !!a && (a.isContentEditable || (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type !== "button" && a.type !== "checkbox" && a.type !== "radio" && a.type !== "submit")); };
    async function revisar() {
      if (document.visibilityState !== "visible" || navigator.onLine === false) return;
      try {
        const r = await fetch(location.pathname + "?_f=" + Date.now(), { cache: "no-store" });
        if (!r.ok) return;
        const h = hash(await r.text()), antes = ls.get(CLAVE);
        if (antes === null) { ls.set(CLAVE, h); return; }
        if (antes === h) return;
        if (escribiendo() || Date.now() - inicio < 15000) return;   // se reintenta en la próxima revisión
        const ult = Number(ls.get(CLAVE_R) || 0);
        if (Date.now() - ult < 60000) return;   // nunca más de una recarga por minuto
        ls.set(CLAVE, h); ls.set(CLAVE_R, String(Date.now()));
        const u = new URL(location.href); u.searchParams.set("_f", String(Date.now()));
        location.replace(u.href);
      } catch (_) { }
    }
    setTimeout(revisar, 2500);
    setInterval(revisar, 180000);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") revisar(); });
    window.addEventListener("pageshow", (e) => { if (e.persisted) revisar(); });
  } catch (_) { }
})();
