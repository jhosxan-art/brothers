/* ============================================================
   REPORTES EN LA VÍA (antes «Reporte policial»). Compartido por Repartidor y Admin.
   Tipos: 🚧 Calle cerrada (punto o tramo «de aquí hasta allá») · 💥 Accidente en la vía · 🚓 Retén policial.
   Otros repartidores / admin pueden ✅ confirmar o ❌ reportar que ya no está; quien lo creó (o el admin) lo quita.
   Al crear se manda push al máximo a los demás (Worker: accion "reporte_ruta").
   Datos: alertasPolicia/{id} {tipo, lat, lng, lat2?, lng2?, ts, creado, uid, nombre, rol, conf{uid:ts}, noEsta{uid:ts}}
   API (igual que antes): Policia.iniciar({db, mapa, uid, nombre, rol, pos, alVer, token}) · pintar() · clickMapa(latlng) · detener()
   ============================================================ */
(() => {
  "use strict";
  const RUTA = "alertasPolicia";
  const WORKER = "https://brothers-push.jhosxan.workers.dev";
  const TIPOS = {
    calle: { ico: "🚧", nom: "Calle cerrada", color: "#E5484D", horas: 12 },
    accidente: { ico: "💥", nom: "Accidente en la vía", color: "#F59E0B", horas: 3 },
    reten: { ico: "🚓", nom: "Retén policial", color: "#2563EB", horas: 4 }
  };
  const VOTOS_QUITAR = 2;            // «ya no está» de otros repartidores para borrarlo (el admin cuenta por 2)
  const CERCA_M = 450;               // aviso cuando te acercas
  let o = null, ref = null, datos = {}, capas = {}, modo = null, hoja = null, banner = null, tm = null, primera = true;
  let btn = null, onBtn = null, vistos = new Set(), cercaAvisadas = new Set(), previa = null;

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const miUid = () => { try { return (o && o.uid && o.uid()) || null; } catch (_) { return null; } };
  const soyAdmin = () => !!(o && o.rol === "admin");
  const mapa = () => { try { return o && o.mapa && o.mapa(); } catch (_) { return null; } };
  const TS = () => firebase.database.ServerValue.TIMESTAMP;
  const tipoDe = (d) => TIPOS[d && d.tipo] || TIPOS.reten;     // los reportes viejos (solo policía) son retenes
  const vigente = (d) => !!d && Date.now() - (Number(d.ts) || 0) < tipoDe(d).horas * 3600000;
  const cuenta = (m) => (m && typeof m === "object" ? Object.keys(m).length : 0);
  const hace = (t) => { const m = Math.max(0, Math.round((Date.now() - Number(t || 0)) / 60000)); return m < 1 ? "ahora" : m < 60 ? "hace " + m + " min" : "hace " + Math.floor(m / 60) + " h" + (m % 60 ? " " + (m % 60) + " min" : ""); };
  const dist = (a, b) => { const R = 6371000, r = Math.PI / 180, dl = (b.lat - a.lat) * r, dn = (b.lng - a.lng) * r; const x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dn / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };
  const aviso = (t) => { try { if (window.toast && typeof window.toast === "function") return window.toast(t); } catch (_) {} const d = document.createElement("div"); d.className = "rrp-toast"; d.textContent = t; document.body.appendChild(d); setTimeout(() => d.remove(), 3500); };
  const decir = (t) => { try { if (window.Voz && Voz.hablar) Voz.hablar(t, { forzar: true }); } catch (_) {} };

  /* ---------- estilos (clases propias rrp-/policia-rr para no chocar con la hoja de estilos de la página) ---------- */
  function estilos() {
    if ($("rrpEstilos")) return;
    const s = document.createElement("style"); s.id = "rrpEstilos";
    s.textContent = `
.policia-rr{display:grid;place-items:center;width:40px;height:40px;border-radius:50%;background:#fff;border:3px solid var(--rr,#E5484D);box-shadow:0 2px 8px rgba(0,0,0,.35);font-size:20px;line-height:1;box-sizing:border-box}
.policia-rr.calle{--rr:#E5484D}.policia-rr.accidente{--rr:#F59E0B}.policia-rr.reten{--rr:#2563EB}
.policia-rr.nueva{animation:rrpLat 1.2s ease-in-out 4}
.policia-rr-fin{display:grid;place-items:center;width:30px;height:30px;border-radius:50%;background:#E5484D;color:#fff;border:3px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.35);font-size:15px;box-sizing:border-box}
@keyframes rrpLat{50%{transform:scale(1.25)}}
.rrp-fondo{position:fixed;inset:0;z-index:4000;background:rgba(14,20,27,.45);display:flex;align-items:flex-end;justify-content:center}
.rrp-hoja{width:100%;max-width:520px;background:#fff;color:#0E141B;border-radius:22px 22px 0 0;padding:10px 16px calc(16px + env(safe-area-inset-bottom));box-shadow:0 -6px 24px rgba(0,0,0,.25);display:grid;gap:10px;font-family:inherit;max-height:86dvh;overflow-y:auto}
.rrp-asa{width:40px;height:5px;border-radius:3px;background:#D5DCE3;margin:2px auto 4px}
.rrp-tit{font-size:18px;font-weight:800;text-align:center;margin:0}
.rrp-sub{font-size:13px;color:#5B6775;text-align:center;margin:-4px 0 0;line-height:1.35}
.rrp-op{all:unset;box-sizing:border-box;display:grid;grid-template-columns:52px minmax(0,1fr);align-items:center;gap:12px;min-height:68px;padding:10px 14px;border:2px solid #E3E8EE;border-radius:18px;background:#fff;cursor:pointer;-webkit-tap-highlight-color:transparent}
.rrp-op:active{background:#F3F5F8}
.rrp-op i{font-style:normal;display:grid;place-items:center;width:52px;height:52px;border-radius:16px;font-size:28px;background:#F3F5F8}
.rrp-op b{display:block;font-size:16px;font-weight:800}.rrp-op small{display:block;font-size:12.5px;color:#5B6775;font-weight:500;margin-top:2px}
.rrp-b{all:unset;box-sizing:border-box;display:flex;align-items:center;justify-content:center;gap:6px;min-height:50px;padding:0 14px;border-radius:25px;font-size:15px;font-weight:800;text-align:center;cursor:pointer;background:#F3F5F8;color:#0E141B;-webkit-tap-highlight-color:transparent}
.rrp-b.ok{background:#12803F;color:#fff}.rrp-b.mal{background:#FDECEC;color:#B42318}.rrp-b.neg{background:#0E141B;color:#fff}
.rrp-fila{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.rrp-chip{display:inline-flex;align-items:center;gap:6px;padding:4px 12px;border-radius:999px;font-size:13px;font-weight:800;background:#F3F5F8}
.rrp-cab{display:flex;align-items:center;gap:12px}
.rrp-cab .policia-rr{flex:none}
.rrp-cab b{display:block;font-size:17px;font-weight:800}.rrp-cab small{display:block;font-size:13px;color:#5B6775}
.rrp-chips{display:flex;flex-wrap:wrap;gap:8px}
.rrp-banner{position:fixed;left:10px;right:10px;top:calc(10px + env(safe-area-inset-top));z-index:3900;background:#0E141B;color:#fff;border-radius:16px;padding:10px 12px;display:flex;align-items:center;gap:10px;box-shadow:0 6px 20px rgba(0,0,0,.35);font-size:14px;font-weight:700}
.rrp-banner span{flex:1;min-width:0;line-height:1.3}
.rrp-banner button{all:unset;flex:none;padding:8px 14px;border-radius:18px;background:#fff;color:#0E141B;font-size:13px;font-weight:800;cursor:pointer}
.rrp-toast{position:fixed;left:50%;bottom:90px;transform:translateX(-50%);z-index:4100;background:#0E141B;color:#fff;border-radius:14px;padding:10px 16px;font-size:14px;font-weight:700;max-width:90vw;text-align:center}
.rrp-alerta{position:fixed;left:10px;right:10px;top:calc(10px + env(safe-area-inset-top));z-index:4050;background:#fff;color:#0E141B;border:3px solid var(--rr,#E5484D);border-radius:18px;padding:12px 14px;display:flex;align-items:center;gap:12px;box-shadow:0 8px 24px rgba(0,0,0,.35);font-size:14px;font-weight:700}
.rrp-alerta i{font-style:normal;font-size:30px}.rrp-alerta span{flex:1;min-width:0;line-height:1.3}
.rrp-alerta button{all:unset;flex:none;padding:9px 14px;border-radius:18px;background:#0E141B;color:#fff;font-size:13px;font-weight:800;cursor:pointer}`;
    document.head.appendChild(s);
  }

  /* ---------- hoja inferior ---------- */
  function cerrarHoja() { if (hoja) { hoja.remove(); hoja = null; } }
  function abrirHoja(html) {
    cerrarHoja();
    hoja = document.createElement("div"); hoja.className = "rrp-fondo";
    hoja.innerHTML = '<div class="rrp-hoja" role="dialog" aria-modal="true"><div class="rrp-asa"></div>' + html + "</div>";
    hoja.addEventListener("click", (e) => { if (e.target === hoja) cerrarHoja(); });
    document.body.appendChild(hoja);
    return hoja.firstChild;
  }
  function quitarBanner() { if (banner) { banner.remove(); banner = null; } if (previa) { try { previa.remove(); } catch (_) {} previa = null; } }
  function ponerBanner(texto, cancelar) {
    quitarBanner();
    banner = document.createElement("div"); banner.className = "rrp-banner";
    banner.innerHTML = "<span>" + texto + '</span><button type="button">Cancelar</button>';
    banner.querySelector("button").addEventListener("click", () => { modo = null; quitarBanner(); if (cancelar) cancelar(); });
    document.body.appendChild(banner);
  }

  /* ---------- menú principal: elegir tipo ---------- */
  function menu() {
    if (!o) return;
    const h = abrirHoja('<h3 class="rrp-tit">Reportar en la vía</h3><p class="rrp-sub">Avisa a los demás repartidores y a Brothers</p>'
      + Object.keys(TIPOS).map((k) => '<button type="button" class="rrp-op" data-t="' + k + '"><i>' + TIPOS[k].ico + "</i><span><b>" + TIPOS[k].nom + "</b><small>" + ({ calle: "Marca dónde empieza y hasta dónde llega", accidente: "Choque o vía bloqueada por un accidente", reten: "Control o retén de la policía" }[k]) + "</small></span></button>").join("")
      + '<button type="button" class="rrp-b" id="rrpX">Cancelar</button>');
    h.querySelectorAll(".rrp-op").forEach((b) => b.addEventListener("click", () => elegir(b.dataset.t)));
    h.querySelector("#rrpX").addEventListener("click", cerrarHoja);
  }
  function miPunto() { try { const p = o.pos && o.pos(); return p && isFinite(p.lat) && isFinite(p.lng) ? { lat: p.lat, lng: p.lng } : null; } catch (_) { return null; } }

  function elegir(tipo) {
    cerrarHoja();
    const p = miPunto();
    if (!p) {   // sin GPS (o admin): se marca el punto en el mapa
      modo = { tipo, paso: "ini" };
      return ponerBanner("📍 Toca en el mapa el punto del reporte: " + TIPOS[tipo].nom);
    }
    if (tipo !== "calle") return crear({ tipo, lat: p.lat, lng: p.lng });
    const h = abrirHoja('<h3 class="rrp-tit">🚧 Calle cerrada</h3><p class="rrp-sub">Empieza donde estás ahora. ¿Hasta dónde está cerrada?</p>'
      + '<button type="button" class="rrp-op" id="rrpFin"><i>📏</i><span><b>Marcar hasta dónde llega</b><small>Toca en el mapa donde termina el cierre</small></span></button>'
      + '<button type="button" class="rrp-op" id="rrpAqui"><i>📍</i><span><b>Solo reportar dónde estoy</b><small>Un solo punto, sin tramo</small></span></button>'
      + '<button type="button" class="rrp-b" id="rrpX">Cancelar</button>');
    h.querySelector("#rrpAqui").addEventListener("click", () => crear({ tipo: "calle", lat: p.lat, lng: p.lng }));
    h.querySelector("#rrpFin").addEventListener("click", () => { cerrarHoja(); empezarFin({ lat: p.lat, lng: p.lng }); });
    h.querySelector("#rrpX").addEventListener("click", cerrarHoja);
  }
  function empezarFin(ini) {
    modo = { tipo: "calle", paso: "fin", ini };
    try { if (o.alVer) o.alVer(); } catch (_) {}
    const m = mapa(); if (m && window.L) { try { m.setView([ini.lat, ini.lng], Math.max(m.getZoom(), 16)); } catch (_) {} }
    ponerBanner("📏 Toca en el mapa <b>dónde termina</b> la calle cerrada");
  }

  /* ---------- crear ---------- */
  async function crear(x) {
    cerrarHoja(); quitarBanner(); modo = null;
    const u = miUid(); if (!u) return aviso("Inicia sesión para reportar");
    const k = db_().ref(RUTA).push().key;
    const d = { tipo: x.tipo, lat: +x.lat.toFixed(6), lng: +x.lng.toFixed(6), ts: TS(), creado: TS(), uid: u, nombre: String((o.nombre && o.nombre()) || "Repartidor").slice(0, 40), rol: o.rol === "admin" ? "admin" : "repartidor" };
    if (x.lat2 != null && x.lng2 != null) { d.lat2 = +x.lat2.toFixed(6); d.lng2 = +x.lng2.toFixed(6); }
    try {
      await db_().ref(RUTA + "/" + k).set(d);
      vistos.add(k);
      aviso(TIPOS[x.tipo].ico + " Reporte enviado: " + TIPOS[x.tipo].nom);
      push(k);
    } catch (e) { aviso("No se pudo reportar: " + (e.code || e.message)); }
  }
  const db_ = () => o.db;
  async function push(id) {
    try {
      if (!o.token) return;
      const idToken = await o.token(); if (!idToken) return;
      fetch(WORKER, { method: "POST", keepalive: true, headers: { "Content-Type": "application/json", "Authorization": "Bearer " + idToken }, body: JSON.stringify({ accion: "reporte_ruta", reporte: id }) }).catch(() => {});
    } catch (_) {}
  }

  /* ---------- clic en el mapa ---------- */
  function clickMapa(ll) {
    if (!o || !ll) return false;
    if (modo && modo.paso === "ini") {
      const t = modo.tipo; modo = null; quitarBanner();
      if (t !== "calle") { crear({ tipo: t, lat: ll.lat, lng: ll.lng }); return true; }
      empezarFin({ lat: ll.lat, lng: ll.lng }); return true;
    }
    if (modo && modo.paso === "fin") {
      const ini = modo.ini; modo = null; quitarBanner();
      crear({ tipo: "calle", lat: ini.lat, lng: ini.lng, lat2: ll.lat, lng2: ll.lng }); return true;
    }
    const m = mapa(); if (!m || !m.latLngToContainerPoint) return false;
    let mejor = null, mejorD = 34;
    const pc = m.latLngToContainerPoint(ll);
    Object.keys(datos).forEach((id) => {
      const d = datos[id]; if (!vigente(d)) return;
      [[d.lat, d.lng], [d.lat2, d.lng2]].forEach((q) => {
        if (q[0] == null || q[1] == null) return;
        const dp = m.latLngToContainerPoint([q[0], q[1]]).distanceTo(pc);
        if (dp < mejorD) { mejorD = dp; mejor = id; }
      });
    });
    if (mejor) { tarjeta(mejor); return true; }
    return false;
  }

  /* ---------- tarjeta de un reporte: confirmar / ya no está / quitar ---------- */
  function tarjeta(id) {
    const d = datos[id]; if (!d) return;
    const T = tipoDe(d), u = miUid(), mio = d.uid === u, adm = soyAdmin();
    const conf = d.conf || {}, no = d.noEsta || {};
    const yaConf = !!conf[u], yaNo = !!no[u];
    const tramo = d.lat2 != null ? " · tramo cerrado" : "";
    const h = abrirHoja('<div class="rrp-cab"><div class="policia-rr ' + (d.tipo || "reten") + '">' + T.ico + "</div><div><b>" + T.nom + esc(tramo) + "</b><small>" + esc(d.nombre || "Repartidor") + " · " + hace(d.creado || d.ts) + "</small></div></div>"
      + '<div class="rrp-chips"><span class="rrp-chip">✅ ' + cuenta(conf) + " confirman</span><span class=\"rrp-chip\">❌ " + cuenta(no) + " dicen que ya no está</span></div>"
      + (mio ? '<p class="rrp-sub">Tú lo reportaste. Si ya no está, quítalo.</p>' : "")
      + '<div class="rrp-fila">' + (mio ? "" : '<button type="button" class="rrp-b ok" id="rrpC"' + (yaConf ? " disabled" : "") + ">" + (yaConf ? "✅ Ya confirmaste" : "✅ Sigue ahí") + '</button><button type="button" class="rrp-b mal" id="rrpN"' + (yaNo ? " disabled" : "") + ">" + (yaNo ? "❌ Ya avisaste" : "❌ Ya no está") + "</button>") + "</div>"
      + (mio || adm ? '<button type="button" class="rrp-b neg" id="rrpQ">🗑 Quitar reporte</button>' : "")
      + '<button type="button" class="rrp-b" id="rrpX">Cerrar</button>');
    const A = (sel, fn) => { const b = h.querySelector(sel); if (b) b.addEventListener("click", fn); };
    A("#rrpX", cerrarHoja);
    A("#rrpC", async () => { cerrarHoja(); try { await db_().ref(RUTA + "/" + id).update({ ["conf/" + u]: TS(), ts: TS() }); aviso("✅ Gracias por confirmar"); } catch (e) { aviso("No se pudo: " + (e.code || e.message)); } });
    A("#rrpN", async () => {
      cerrarHoja();
      try {
        await db_().ref(RUTA + "/" + id + "/noEsta/" + u).set(TS());
        const votos = cuenta(no) + 1 + (adm ? VOTOS_QUITAR : 0) - (no[u] ? 1 : 0);
        if (adm || votos >= VOTOS_QUITAR) { await db_().ref(RUTA + "/" + id).remove(); aviso("Reporte retirado"); } else aviso("Gracias, avisamos que ya no está");
      } catch (e) { aviso("No se pudo: " + (e.code || e.message)); }
    });
    A("#rrpQ", async () => { if (!confirm("¿Quitar este reporte?")) return; cerrarHoja(); try { await db_().ref(RUTA + "/" + id).remove(); aviso("Reporte quitado"); } catch (e) { aviso("No se pudo quitar: " + (e.code || e.message)); } });
  }

  /* ---------- dibujo en el mapa ---------- */
  function pintar() {
    const m = mapa(); if (!m || !window.L) return;
    const vivos = {};
    Object.keys(datos).forEach((id) => {
      const d = datos[id]; if (!vigente(d)) return;
      vivos[id] = 1;
      const T = tipoDe(d), clase = "policia-rr " + (d.tipo || "reten") + (vistos.has("n_" + id) ? " nueva" : "");
      let c = capas[id];
      const clave = [d.lat, d.lng, d.lat2, d.lng2, d.tipo].join("|");
      if (c && c.clave !== clave) { c.grupo.forEach((x) => { try { m.removeLayer(x); } catch (_) {} }); c = capas[id] = null; }
      if (!c) {
        const grupo = [];
        if (d.lat2 != null && d.lng2 != null) {
          grupo.push(L.polyline([[d.lat, d.lng], [d.lat2, d.lng2]], { color: T.color, weight: 7, opacity: .85, dashArray: "2 12", lineCap: "round" }).addTo(m));
          grupo.push(L.marker([d.lat2, d.lng2], { icon: L.divIcon({ className: "policia-rr-fin", html: "⛔", iconSize: [30, 30], iconAnchor: [15, 15] }), zIndexOffset: 500 }).addTo(m).on("click", () => tarjeta(id)));
        }
        grupo.push(L.marker([d.lat, d.lng], { icon: L.divIcon({ className: clase, html: T.ico, iconSize: [40, 40], iconAnchor: [20, 20] }), zIndexOffset: 600 }).addTo(m).on("click", () => tarjeta(id)));
        c = capas[id] = { grupo, clave };
      }
    });
    Object.keys(capas).forEach((id) => { if (!vivos[id]) { capas[id].grupo.forEach((x) => { try { m.removeLayer(x); } catch (_) {} }); delete capas[id]; } });
  }

  /* ---------- avisos: reporte nuevo de otro / reporte cerca de ti ---------- */
  function alertaNueva(id, d) {
    const T = tipoDe(d);
    try { navigator.vibrate && navigator.vibrate([250, 120, 250]); } catch (_) {}
    decir(T.nom + " reportado");
    const a = document.createElement("div"); a.className = "rrp-alerta"; a.style.setProperty("--rr", T.color);
    a.innerHTML = "<i>" + T.ico + "</i><span><b>" + T.nom + "</b><br>" + esc(d.nombre || "Un repartidor") + " lo reportó</span><button type=\"button\">Ver</button>";
    a.querySelector("button").addEventListener("click", () => { a.remove(); try { if (o.alVer) o.alVer(); const mm = mapa(); if (mm) mm.setView([d.lat, d.lng], Math.max(mm.getZoom(), 16)); } catch (_) {} tarjeta(id); });
    document.body.appendChild(a); setTimeout(() => a.remove(), 9000);
  }
  function revisarCerca() {
    const p = miPunto(); if (!p) return;
    Object.keys(datos).forEach((id) => {
      const d = datos[id]; if (!vigente(d) || d.uid === miUid() || cercaAvisadas.has(id)) return;
      if (dist(p, { lat: d.lat, lng: d.lng }) <= CERCA_M) { cercaAvisadas.add(id); decir("Cuidado, " + tipoDe(d).nom + " adelante"); try { navigator.vibrate && navigator.vibrate(300); } catch (_) {} aviso(tipoDe(d).ico + " " + tipoDe(d).nom + " cerca de ti"); }
    });
  }

  /* ---------- ciclo de vida ---------- */
  function iniciar(opts) {
    detener();
    o = opts || {}; if (!o.db) return;
    estilos();
    primera = true; vistos = new Set(); cercaAvisadas = new Set();
    btn = $("btnPolicia");
    if (btn) {
      btn.title = "Reportar en la vía";
      const sm = btn.querySelector("small"); if (sm) sm.textContent = "Reportes";
      btn.setAttribute("aria-label", "Reportar en la vía");
      onBtn = (e) => { e.preventDefault(); menu(); };
      btn.addEventListener("click", onBtn);
    }
    ref = o.db.ref(RUTA).orderByChild("ts").startAt(Date.now() - 12 * 3600000);
    ref.on("value", (s) => {
      const v = s.val() || {}, ant = datos; datos = v;
      Object.keys(v).forEach((id) => {
        if (!ant[id] && !primera && !vistos.has(id) && vigente(v[id]) && v[id].uid !== miUid()) { vistos.add(id); vistos.add("n_" + id); alertaNueva(id, v[id]); }
        else vistos.add(id);
      });
      primera = false; pintar(); revisarCerca();
      if (soyAdmin()) Object.keys(v).forEach((id) => { if (!vigente(v[id])) o.db.ref(RUTA + "/" + id).remove().catch(() => {}); });   // el admin limpia lo vencido
    }, () => {});
    tm = setInterval(() => { pintar(); revisarCerca(); }, 30000);
  }
  function detener() {
    try { if (ref) ref.off(); } catch (_) {}
    ref = null; if (tm) { clearInterval(tm); tm = null; }
    if (btn && onBtn) btn.removeEventListener("click", onBtn);
    btn = null; onBtn = null; modo = null;
    cerrarHoja(); quitarBanner();
    const m = mapa(); Object.keys(capas).forEach((id) => capas[id].grupo.forEach((x) => { try { m && m.removeLayer(x); } catch (_) {} }));
    capas = {}; datos = {};
  }

  window.Policia = { iniciar, detener, pintar, clickMapa, menu };
})();
