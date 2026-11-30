/* ============================================================
   ESTADOS · «VENTAS EXPRÉS» (tipo estados de WhatsApp). Módulo COMPARTIDO (cliente, restaurante y admin).
   - panel(cfg):  subir foto/video (máx. 45 s · 3 estados cada 24 h) → quedan «en revisión» hasta que el admin los aprueba.
   - anillo(cfg): círculo verde alrededor del logo + visor a pantalla completa (toca derecha/izquierda, X para cerrar).
   - ver(cfg, lista, i): visor. media(db, id): descarga la foto/video (video en pedazos).
   cfg = { db, auth, tipo:"cli"|"rest", nombre:()=>string, toast, onAccion:(tipo:"comprar"|"info", estado) }
   ============================================================ */
(() => {
  "use strict";
  const DIA = 864e5, FOTO_MS = 7000, MAX_V = 45, PEDAZO = 190000, MAX_VIDEO_BYTES = 4.2 * 1024 * 1024;
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const SRV = () => firebase.database.ServerValue.TIMESTAMP;
  const $q = (r, s) => r.querySelector(s);
  let offset = 0, offOk = false;
  const ahora = () => Date.now() + offset;
  function reloj(db) { if (offOk) return; offOk = true; try { db.ref(".info/serverTimeOffset").on("value", (s) => { offset = Number(s.val()) || 0; }); } catch (_) { } }

  /* ---------- Estilos ---------- */
  function estilos() {
    if (document.getElementById("esCss")) return;
    const s = document.createElement("style"); s.id = "esCss";
    s.textContent = `
.es-ring{position:absolute;inset:-5px;width:calc(100% + 10px);height:calc(100% + 10px);pointer-events:none;z-index:2}
.es-ring circle{fill:none;stroke-width:3;stroke-linecap:round;transform:rotate(-90deg);transform-origin:50% 50%}
.es-hay{cursor:pointer;overflow:visible!important}
.es-v,.es-p{position:fixed;inset:0;z-index:99990;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.es-v{background:#000;color:#fff;display:flex;flex-direction:column;user-select:none;-webkit-user-select:none;touch-action:manipulation}
.es-bars{display:flex;gap:4px;padding:calc(env(safe-area-inset-top,0px) + 8px) 8px 0;z-index:3}
.es-bars i{flex:1;height:3px;border-radius:2px;background:rgba(255,255,255,.35);overflow:hidden}
.es-bars i b{display:block;height:100%;width:0;background:#fff}
.es-vh{display:flex;align-items:center;gap:10px;padding:10px 12px;z-index:3}
.es-vh .es-av{width:38px;height:38px;border-radius:50%;background:#128c7e;display:grid;place-items:center;font-weight:800}
.es-vh div{flex:1;min-width:0;line-height:1.2}.es-vh b{display:block;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.es-vh small{opacity:.75;font-size:12px}
.es-x{background:none;border:0;color:inherit;font-size:24px;line-height:1;padding:6px 10px;cursor:pointer}
.es-vm{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;position:relative;overflow:hidden}
.es-box{position:relative;display:flex;max-width:100%;max-height:100%}
.es-box img,.es-box video{max-width:100vw;max-height:calc(100vh - 190px);max-height:calc(100dvh - 190px);display:block;background:#000}
.es-tach{position:absolute;inset:0;pointer-events:none}.es-tach i{position:absolute;background:#000}
.es-izq,.es-der{position:absolute;top:0;bottom:0;width:38%;z-index:2}.es-izq{left:0}.es-der{right:0;width:62%}
.es-cap{padding:6px 16px;text-align:center;font-size:15px;min-height:22px;z-index:3;text-shadow:0 1px 3px #000}
.es-vf{padding:8px 14px calc(env(safe-area-inset-bottom,0px) + 14px);display:flex;justify-content:center;z-index:3}
.es-btn{border:0;border-radius:999px;background:#25d366;color:#06301a;font-weight:800;font-size:15px;padding:12px 22px;cursor:pointer}
.es-btn.sec{background:#e9edef;color:#222}.es-btn.mal{background:#e53935;color:#fff}.es-btn[disabled]{opacity:.5}
.es-cargando{position:absolute;color:#fff;font-size:14px;opacity:.85}
.es-hoja{position:absolute;inset:0;background:rgba(0,0,0,.55);z-index:5;display:flex;align-items:flex-end}
.es-hoja>div{width:100%;background:#fff;color:#111;border-radius:18px 18px 0 0;padding:16px 16px calc(env(safe-area-inset-bottom,0px) + 16px);display:grid;gap:10px}
.es-hoja p{margin:0 0 4px;font-size:14px;color:#444;text-align:center}
.es-p{background:#f0f2f5;color:#111;display:flex;flex-direction:column}
.es-ph{display:flex;align-items:center;gap:6px;background:#075e54;color:#fff;padding:calc(env(safe-area-inset-top,0px) + 8px) 8px 10px}.es-ph b{font-size:17px}
.es-pc{flex:1;overflow:auto;padding:14px;display:grid;gap:12px;align-content:start}
.es-card{background:#fff;border-radius:14px;padding:12px;box-shadow:0 1px 3px rgba(0,0,0,.12)}
.es-card p{margin:0;font-size:13.5px;color:#444;line-height:1.4}.es-card h4{margin:0 0 8px;font-size:15px}
.es-slots{display:flex;gap:8px}.es-slots span{flex:1;text-align:center;border-radius:12px;padding:8px 4px;font-size:12px;background:#e7f9ee;color:#0a5a2a;font-weight:700}
.es-slots span.u{background:#eceff1;color:#555}
.es-fila{display:flex;align-items:center;gap:10px;padding:8px 0;border-top:1px solid #eee;font-size:13.5px}.es-fila:first-of-type{border-top:0}
.es-fila img,.es-fila .es-mini{width:46px;height:46px;border-radius:10px;object-fit:cover;background:#ddd;display:grid;place-items:center;font-size:20px;flex:none}
.es-fila div{flex:1;min-width:0}.es-fila small{color:#666;display:block}
.es-prev img,.es-prev video{width:100%;max-height:300px;object-fit:contain;background:#000;border-radius:10px}
.es-prev input[type=text]{width:100%;box-sizing:border-box;margin:8px 0;padding:11px;border:1px solid #ccd;border-radius:10px;font-size:15px}
.es-prog{height:8px;background:#dde;border-radius:6px;overflow:hidden;margin:8px 0}.es-prog b{display:block;height:100%;width:0;background:#25d366;transition:width .2s}
.es-msg{font-size:13px;color:#b00020;min-height:16px}
`;
    document.head.appendChild(s);
  }

  /* ---------- Estados publicados en vivo (compartido) ---------- */
  const viv = { db: null, lista: [], subs: new Set(), on: false };
  function notificar() { const t = ahora(); viv.lista = viv.lista.filter((e) => e.exp > t); viv.subs.forEach((f) => { try { f(viv.lista); } catch (_) { } }); }
  function suscribirPub(db, fn) {
    reloj(db); viv.db = db; viv.subs.add(fn);
    if (!viv.on) {
      viv.on = true;
      db.ref("estadosPub").orderByChild("exp").startAt(Date.now() - 60000).on("value", (s) => {
        const a = []; s.forEach((c) => { const v = c.val(); if (v && typeof v === "object") a.push(Object.assign({ id: c.key }, v)); });
        viv.lista = a.sort((x, y) => (x.ts || 0) - (y.ts || 0)); notificar();
      }, () => { });
      setInterval(notificar, 60000);
    } else fn(viv.lista);
    return () => viv.subs.delete(fn);
  }

  /* ---------- Fotos / videos ---------- */
  const cache = new Map();
  async function media(db, id) {
    if (cache.has(id)) return cache.get(id);
    const m = (await db.ref("estadosMedia/" + id).once("value")).val();
    if (!m) throw new Error("Este estado ya no está disponible.");
    let r;
    if (m.k === "foto") r = { k: "foto", url: m.d };
    else {
      const ps = []; for (let i = 0; i < m.n; i++) ps.push(db.ref("estadosChunks/" + id + "/" + i).once("value"));
      const full = (await Promise.all(ps)).map((c) => c.val() || "").join("");
      const bin = atob(full.slice(full.indexOf(",") + 1)), u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      r = { k: "video", url: URL.createObjectURL(new Blob([u8], { type: m.mime || "video/webm" })), mime: m.mime };
    }
    cache.set(id, r);
    if (cache.size > 10) { const k = cache.keys().next().value; const o = cache.get(k); if (o && o.k === "video") try { URL.revokeObjectURL(o.url); } catch (_) { } cache.delete(k); }
    return r;
  }
  const tachHtml = (t) => t && typeof t === "object" ? Object.values(t).map((r) => `<i style="left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%"></i>`).join("") : "";
  const hace = (ts) => { const m = Math.max(0, Math.round((ahora() - ts) / 60000)); return m < 1 ? "ahora" : m < 60 ? "hace " + m + " min" : "hace " + Math.round(m / 60) + " h"; };
  const falta = (ms) => { const m = Math.max(1, Math.ceil(ms / 60000)); return m >= 60 ? Math.floor(m / 60) + " h " + (m % 60) + " min" : m + " min"; };

  /* ---------- Vistos (en este dispositivo) ---------- */
  const leerVistos = () => { try { return new Set(JSON.parse(localStorage.getItem("es_vistos") || "[]")); } catch (_) { return new Set(); } };
  const guardarVisto = (id) => { try { const s = leerVistos(); s.add(id); localStorage.setItem("es_vistos", JSON.stringify([...s].slice(-300))); } catch (_) { } };

  /* ---------- Visor ---------- */
  function ver(cfg, lista, ini) {
    if (!lista || !lista.length) return;
    estilos();
    const db = cfg.db, uid = cfg.auth.currentUser && cfg.auth.currentUser.uid;
    let i = Math.max(0, ini || 0), raf = 0, t0 = 0, dur = FOTO_MS, pausa = false, tPausa = 0, tok = 0, vid = null, fin = false;
    const ov = document.createElement("div"); ov.className = "es-v";
    ov.innerHTML = `<div class="es-bars"></div><div class="es-vh"><span class="es-av"></span><div><b></b><small></small></div><button class="es-x" type="button" aria-label="Cerrar">✕</button></div>
      <div class="es-vm"><span class="es-cargando">Cargando…</span><div class="es-izq"></div><div class="es-der"></div></div><div class="es-cap"></div><div class="es-vf"></div>`;
    document.body.appendChild(ov);
    const bars = $q(ov, ".es-bars"), stage = $q(ov, ".es-vm"), cap = $q(ov, ".es-cap"), pie = $q(ov, ".es-vf");

    function cerrar() { fin = true; cancelAnimationFrame(raf); try { if (vid) vid.pause(); } catch (_) { } ov.remove(); document.removeEventListener("keydown", tecla); notificar(); }
    function tecla(e) { if (e.key === "Escape") cerrar(); else if (e.key === "ArrowRight") sig(); else if (e.key === "ArrowLeft") ant(); }
    document.addEventListener("keydown", tecla);
    function sig() { if (i < lista.length - 1) { i++; mostrar(); } else cerrar(); }
    function ant() { if (i > 0) { i--; mostrar(); } else mostrar(); }
    $q(ov, ".es-x").onclick = cerrar; $q(ov, ".es-der").onclick = sig; $q(ov, ".es-izq").onclick = ant;

    async function marcar(e) {
      if (!uid || e.aut === uid) return;
      const vistos = leerVistos(); if (vistos.has(e.id)) return;
      guardarVisto(e.id);
      const intento = async (n) => {
        const up = {}; up["estadosVistas/" + e.id + "/" + uid] = { n: String((cfg.nombre && cfg.nombre()) || "Cliente").slice(0, 40), ts: SRV() }; up["estadosPub/" + e.id + "/vistas"] = n + 1;
        await db.ref().update(up);
      };
      try { await intento(Number(e.vistas) || 0); }
      catch (_) { try { const v = (await db.ref("estadosPub/" + e.id + "/vistas").once("value")).val(); await intento(Number(v) || 0); } catch (__) { } }
    }

    function barras() {
      const aut = lista[i].aut, g = lista.map((e, k) => ({ e, k })).filter((x) => x.e.aut === aut);
      bars.innerHTML = g.map((x) => `<i><b data-k="${x.k}" style="width:${x.k < i ? 100 : 0}%"></b></i>`).join("");
    }
    function relleno(p) { const b = bars.querySelector('b[data-k="' + i + '"]'); if (b) b.style.width = Math.min(100, p * 100) + "%"; }
    function bucle() {
      if (fin) return;
      if (!pausa) {
        if (vid) { const d = vid.duration > 0 && isFinite(vid.duration) ? vid.duration : (lista[i].dur || MAX_V); relleno(vid.currentTime / d); }
        else { relleno((performance.now() - t0) / dur); if (performance.now() - t0 >= dur) return sig(); }
      }
      raf = requestAnimationFrame(bucle);
    }

    async function mostrar() {
      const e = lista[i], mi = ++tok; cancelAnimationFrame(raf); vid = null; pausa = false;
      stage.querySelectorAll(".es-box").forEach((n) => { const v = n.querySelector("video"); if (v) try { v.pause(); } catch (_) { } n.remove(); });
      $q(ov, ".es-cargando").style.display = "";
      $q(ov, ".es-av").textContent = (e.nombre || "?").trim().charAt(0).toUpperCase();
      $q(ov, ".es-vh b").textContent = e.aut === uid ? "Mi estado" : e.nombre || "Brother’s";
      $q(ov, ".es-vh small").textContent = hace(e.ts || ahora());
      cap.textContent = e.texto || "";
      barras();
      if (e.aut === uid) pie.innerHTML = `<span style="font-size:14px">👁 ${Number(e.vistas) || 0} ${Number(e.vistas) === 1 ? "persona lo vio" : "personas lo vieron"}</span>`;
      else if (cfg.onAccion) { pie.innerHTML = `<button class="es-btn" type="button">🛒 Comprar o Más Información</button>`; $q(pie, "button").onclick = () => hoja(e); }
      else pie.innerHTML = "";
      let m;
      try { m = await media(db, e.id); } catch (err) { if (mi !== tok || fin) return; $q(ov, ".es-cargando").textContent = (err && err.message) || "No se pudo cargar."; return; }
      if (mi !== tok || fin) return;
      $q(ov, ".es-cargando").style.display = "none";
      const box = document.createElement("div"); box.className = "es-box";
      if (m.k === "foto") {
        const im = new Image(); im.alt = "Estado"; im.onload = () => { if (mi !== tok) return; t0 = performance.now(); dur = FOTO_MS; raf = requestAnimationFrame(bucle); };
        im.src = m.url; box.appendChild(im);
      } else {
        const v = document.createElement("video"); v.playsInline = true; v.setAttribute("playsinline", ""); v.src = m.url; vid = v;
        v.onended = sig; v.onerror = () => { if (mi === tok) sig(); };
        box.appendChild(v);
        v.play().catch(() => { v.muted = true; v.play().catch(() => { }); });
        raf = requestAnimationFrame(bucle);
      }
      const tc = document.createElement("div"); tc.className = "es-tach"; tc.innerHTML = tachHtml(e.tach); box.appendChild(tc);
      stage.insertBefore(box, stage.firstChild);
      marcar(e);
    }

    function hoja(e) {
      pausa = true; if (vid) try { vid.pause(); } catch (_) { } const p0 = performance.now();
      const h = document.createElement("div"); h.className = "es-hoja";
      h.innerHTML = `<div><p>${esc(e.nombre || "Vendedor")}${e.texto ? " · " + esc(e.texto) : ""}</p><button class="es-btn" data-a="comprar" type="button">🛒 Comprar</button><button class="es-btn sec" data-a="info" type="button">💬 Más información</button><button class="es-btn sec" data-a="x" type="button">Cancelar</button></div>`;
      ov.appendChild(h);
      h.onclick = (ev) => {
        const a = ev.target.getAttribute && ev.target.getAttribute("data-a");
        if (!a && ev.target !== h) return;
        h.remove();
        if (a === "comprar" || a === "info") { cerrar(); cfg.onAccion(a, e); return; }
        t0 += performance.now() - p0; pausa = false; if (vid) vid.play().catch(() => { });
      };
    }
    mostrar();
  }

  /* ---------- Anillo + visor (cliente) ---------- */
  function anillo(cfg) {
    estilos();
    const el = cfg.el; if (!el) return;
    el.removeAttribute("aria-hidden"); el.setAttribute("role", "button"); el.setAttribute("aria-label", "Ver estados");
    let lista = [];
    function orden() {
      const uid = cfg.auth.currentUser && cfg.auth.currentUser.uid, vistos = leerVistos();
      const por = {}; lista.forEach((e) => { (por[e.aut] = por[e.aut] || []).push(e); });
      const grupos = Object.keys(por).map((k) => ({ k, a: por[k], nuevo: por[k].some((e) => e.aut !== uid && !vistos.has(e.id)) }));
      grupos.sort((x, y) => (x.k === uid ? -1 : 0) - (y.k === uid ? -1 : 0) || (y.nuevo - x.nuevo) || (x.a[0].ts - y.a[0].ts));
      return grupos.flatMap((g) => g.a);
    }
    function pintar() {
      let svg = el.querySelector(".es-ring");
      if (!lista.length) { if (svg) svg.remove(); el.classList.remove("es-hay"); return; }
      el.classList.add("es-hay");
      const uid = cfg.auth.currentUser && cfg.auth.currentUser.uid, vistos = leerVistos(), a = orden(), n = Math.min(a.length, 14);
      if (!svg) { svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"); svg.setAttribute("class", "es-ring"); svg.setAttribute("viewBox", "0 0 100 100"); el.appendChild(svg); }
      const R = 47, C = 2 * Math.PI * R, gap = n > 1 ? 5 : 0, seg = C / n - gap; let h = "";
      for (let k = 0; k < n; k++) {
        const e = a[k], visto = e.aut === uid || vistos.has(e.id);
        h += `<circle cx="50" cy="50" r="${R}" stroke="${visto ? "#9aa5ab" : "#25d366"}" stroke-width="${visto ? 4 : 5}" stroke-dasharray="${n === 1 ? C : seg + " " + (C - seg)}" stroke-dashoffset="${-(k * C / n)}"/>`;
      }
      svg.innerHTML = h;
    }
    suscribirPub(cfg.db, (l) => { lista = l; pintar(); });
    el.addEventListener("click", () => {
      if (!lista.length) return;
      const a = orden(), vistos = leerVistos(), uid = cfg.auth.currentUser && cfg.auth.currentUser.uid;
      let ini = a.findIndex((e) => e.aut !== uid && !vistos.has(e.id)); if (ini < 0) ini = 0;
      ver(cfg, a, ini);
    });
  }

  /* ---------- Preparar foto / video ---------- */
  function prepararFoto(file) {
    return new Promise((ok, fail) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        let lado = 1080;
        for (let t = 0; t < 8; t++) {
          const k = Math.min(1, lado / Math.max(img.width, img.height)), c = document.createElement("canvas");
          c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
          c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
          for (const q of [0.82, 0.7, 0.58, 0.45]) { const d = c.toDataURL("image/jpeg", q); if (d.length <= 650000) return ok(d); }
          lado = Math.round(lado * 0.8);
        }
        fail(new Error("La foto es demasiado pesada."));
      };
      img.onerror = () => { URL.revokeObjectURL(url); fail(new Error("No se pudo leer la foto.")); };
      img.src = url;
    });
  }
  const aDataUrl = (blob) => new Promise((ok, fail) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => fail(new Error("No se pudo leer el video.")); r.readAsDataURL(blob); });

  async function prepararVideo(file, prog) {
    const url = URL.createObjectURL(file), v = document.createElement("video");
    v.preload = "auto"; v.playsInline = true; v.src = url;
    try {
      await new Promise((ok, fail) => { v.onloadedmetadata = ok; v.onerror = () => fail(new Error("Este video no se puede leer en tu dispositivo.")); });
      const dur = v.duration;
      if (!isFinite(dur) || dur <= 0) throw new Error("No pude medir la duración del video.");
      if (dur > MAX_V + 0.5) throw new Error("El video dura " + Math.round(dur) + " s. El máximo es " + MAX_V + " s.");
      const tipo = (file.type || "").split(";")[0];
      if ((tipo === "video/mp4" || tipo === "video/webm") && file.size <= 2.6 * 1024 * 1024) return { blob: file, mime: tipo, dur: Math.round(dur) };
      if (typeof MediaRecorder === "undefined" || !HTMLCanvasElement.prototype.captureStream) {
        if (file.size <= MAX_VIDEO_BYTES && (tipo === "video/mp4" || tipo === "video/webm")) return { blob: file, mime: tipo, dur: Math.round(dur) };
        throw new Error("Tu navegador no puede reducir el video. Usa uno más corto o más liviano.");
      }
      const k = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight)), W = Math.max(2, Math.round(v.videoWidth * k / 2) * 2), H = Math.max(2, Math.round(v.videoHeight * k / 2) * 2);
      const cv = document.createElement("canvas"); cv.width = W; cv.height = H; const cx = cv.getContext("2d");
      const stream = cv.captureStream(24); let ac = null;
      try {
        const AC = window.AudioContext || window.webkitAudioContext; ac = new AC(); if (ac.state === "suspended") ac.resume();
        const src = ac.createMediaElementSource(v), dest = ac.createMediaStreamDestination(); src.connect(dest);
        dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
      } catch (_) { ac = null; }
      const mimes = ["video/webm;codecs=vp8,opus", "video/webm;codecs=vp8", "video/webm", "video/mp4"];
      const mime = mimes.find((m) => { try { return MediaRecorder.isTypeSupported(m); } catch (_) { return false; } }) || "";
      const rec = new MediaRecorder(stream, Object.assign(mime ? { mimeType: mime } : {}, { videoBitsPerSecond: 380000, audioBitsPerSecond: 48000 }));
      const trozos = []; rec.ondataavailable = (e) => { if (e.data && e.data.size) trozos.push(e.data); };
      const listo = new Promise((ok) => { rec.onstop = ok; });
      let vivo = true;
      const pintar = () => { if (!vivo) return; try { cx.drawImage(v, 0, 0, W, H); } catch (_) { } if (prog && dur) prog(Math.min(1, v.currentTime / dur)); requestAnimationFrame(pintar); };
      rec.start(1000);
      try { await v.play(); } catch (_) { v.muted = true; await v.play(); }
      pintar();
      await new Promise((ok) => { v.onended = ok; setTimeout(ok, (dur + 10) * 1000); });
      vivo = false; try { rec.stop(); } catch (_) { } await listo; try { if (ac) ac.close(); } catch (_) { }
      const base = (rec.mimeType || mime || "video/webm").split(";")[0], blob = new Blob(trozos, { type: base });
      if (blob.size < 2000) throw new Error("No se pudo preparar el video. Prueba con otro.");
      if (blob.size > MAX_VIDEO_BYTES) throw new Error("El video quedó muy pesado (" + (blob.size / 1048576).toFixed(1) + " MB). Usa uno más corto.");
      return { blob, mime: base, dur: Math.round(dur) };
    } finally { URL.revokeObjectURL(url); }
  }

  /* ---------- Panel para subir estados ---------- */
  function panel(cfg) {
    estilos();
    const db = cfg.db, uid = cfg.auth.currentUser && cfg.auth.currentUser.uid, toast = cfg.toast || (() => { });
    if (!uid) { toast("Aún no hay sesión. Intenta en unos segundos."); return; }
    reloj(db);
    const rest = cfg.tipo === "rest";
    const ov = document.createElement("div"); ov.className = "es-p";
    ov.innerHTML = `<div class="es-ph"><button class="es-x" type="button" aria-label="Volver">‹</button><b>${rest ? "⚡ VENTAS EXPRÉS" : "💰 QUIERO VENDER"}</b></div>
      <div class="es-pc">
        <div class="es-card"><p>Sube <b>fotos o videos (máx. ${MAX_V} s)</b> para vender rápido. Puedes subir <b>3 estados cada 24 horas</b>. Antes de publicarse los revisa el administrador. Los clientes los ven tocando el logo de Brother’s y pueden pedirte más información o comprar.</p></div>
        <div class="es-card"><h4>Tus 3 espacios</h4><div class="es-slots"></div></div>
        <div class="es-card es-nuevo">
          <label class="es-btn" style="display:block;text-align:center">➕ Subir foto o video<input class="es-file" type="file" accept="image/*,video/*" hidden></label>
          <div class="es-prev"></div>
        </div>
        <div class="es-card"><h4>Mis estados</h4><div class="es-mis"><small>Cargando…</small></div></div>
      </div>`;
    document.body.appendChild(ov);
    let slots = {}, pubs = [], pendEstado = {}, cerrado = false, ocupado = false, elegido = null;
    const slotsRef = db.ref("estadosSlots/" + uid);
    const onSlots = (s) => { slots = s.val() || {}; dibujar(); };
    slotsRef.on("value", onSlots, () => { });
    const unsub = suscribirPub(db, (l) => { pubs = l.filter((e) => e.aut === uid); dibujar(); });
    const tic = setInterval(() => dibujar(), 60000);
    function cerrar() { if (ocupado && !confirm("Se está preparando tu estado. ¿Salir y cancelar?")) return; cerrado = true; clearInterval(tic); slotsRef.off("value", onSlots); unsub(); ov.remove(); }
    $q(ov, ".es-x").onclick = cerrar;

    const usados = () => ["0", "1", "2"].filter((k) => slots[k] && slots[k].ts > ahora() - DIA);
    async function dibujar() {
      if (cerrado) return;
      const t = ahora(), us = usados();
      $q(ov, ".es-slots").innerHTML = ["0", "1", "2"].map((k) => {
        const s = slots[k]; return s && s.ts > t - DIA ? `<span class="u">Usado<br>libre en ${falta(s.ts + DIA - t)}</span>` : `<span>Libre ✓</span>`;
      }).join("");
      const ids = new Set(pubs.map((e) => e.id)); const items = pubs.map((e) => ({ id: e.id, pub: e, ts: e.ts }));
      for (const k of us) { const s = slots[k]; if (!ids.has(s.id)) items.push({ id: s.id, ts: s.ts, slot: k }); }
      await Promise.all(items.filter((x) => !x.pub).map(async (x) => {
        try { const v = (await db.ref("estadosPend/" + x.id).once("value")).val(); pendEstado[x.id] = v ? "pend" : "no"; if (v) x.pend = v; } catch (_) { pendEstado[x.id] = "pend"; }
      }));
      if (cerrado) return;
      items.sort((a, b) => b.ts - a.ts);
      $q(ov, ".es-mis").innerHTML = items.length ? items.map((x, n) => {
        let est, sub = "";
        if (x.pub) { est = "✅ Publicado"; sub = `👁 ${Number(x.pub.vistas) || 0} · se borra en ${falta(x.pub.exp - t)}`; }
        else if (pendEstado[x.id] === "pend") { est = "⏳ En revisión del administrador"; sub = "Aún no es visible para los clientes."; }
        else { est = "❌ No aprobado"; sub = "El administrador no lo aprobó."; }
        return `<div class="es-fila" data-i="${n}"><span class="es-mini">${x.pub ? (x.pub.k === "video" ? "🎬" : "🖼️") : "⏳"}</span><div><b>${est}</b><small>${esc(sub)}</small></div>${x.pub ? '<span>▶</span>' : ""}</div>`;
      }).join("") : "<small>Aún no has subido estados.</small>";
      $q(ov, ".es-mis").querySelectorAll(".es-fila").forEach((f) => {
        const x = items[Number(f.dataset.i)]; if (x && x.pub) f.onclick = () => ver(cfg, pubs.slice(), Math.max(0, pubs.findIndex((e) => e.id === x.id)));
      });
      const libres = 3 - us.length, b = $q(ov, ".es-nuevo label");
      b.style.opacity = libres > 0 ? "" : ".45"; b.style.pointerEvents = libres > 0 ? "" : "none";
    }

    const prev = $q(ov, ".es-prev"), fi = $q(ov, ".es-file");
    fi.onchange = () => {
      const f = fi.files && fi.files[0]; fi.value = ""; if (!f) return;
      const esVideo = /^video\//.test(f.type), esFoto = /^image\//.test(f.type);
      if (!esVideo && !esFoto) { toast("Elige una foto o un video."); return; }
      elegido = { f, esVideo };
      const u = URL.createObjectURL(f);
      prev.innerHTML = `${esVideo ? `<video src="${u}" controls muted playsinline></video>` : `<img src="${u}" alt="">`}
        <input type="text" class="es-txt" maxlength="120" placeholder="Texto o precio (opcional) · Ej. Pizza C$ 150">
        <div class="es-prog oculto" style="display:none"><b></b></div><div class="es-msg"></div>
        <button class="es-btn es-env" type="button">📤 Enviar a revisión</button> <button class="es-btn sec es-can" type="button">Quitar</button>`;
      $q(prev, ".es-can").onclick = () => { prev.innerHTML = ""; elegido = null; };
      $q(prev, ".es-env").onclick = () => enviar();
    };

    async function enviar() {
      if (ocupado || !elegido) return;
      const msg = $q(prev, ".es-msg"), bar = $q(prev, ".es-prog"), fill = $q(bar, "b"), btn = $q(prev, ".es-env");
      msg.textContent = "";
      let snap; try { snap = (await slotsRef.once("value")).val() || {}; } catch (e) { msg.textContent = "Sin conexión. Intenta de nuevo."; return; }
      const t = ahora(), libre = ["0", "1", "2"].find((k) => !snap[k] || snap[k].ts < t - DIA - 1500);
      if (!libre) { const prox = Math.min(...["0", "1", "2"].map((k) => snap[k].ts + DIA)); msg.textContent = "Ya usaste tus 3 estados. Podrás subir otro en " + falta(prox - t) + "."; return; }
      ocupado = true; btn.disabled = true; bar.style.display = "";
      try {
        const id = "e" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), texto = ($q(prev, ".es-txt").value || "").trim().slice(0, 120);
        const pend = { aut: uid, tipo: rest ? "rest" : "cli", nombre: String((cfg.nombre && cfg.nombre()) || (rest ? "Negocio" : "Cliente")).slice(0, 60), k: elegido.esVideo ? "video" : "foto", dur: 0, ts: SRV(), slot: libre };
        if (texto) pend.texto = texto;
        const up = {}; up["estadosSlots/" + uid + "/" + libre] = { id, ts: SRV() };
        if (!elegido.esVideo) {
          msg.textContent = "Preparando foto…"; fill.style.width = "40%";
          up["estadosMedia/" + id] = { k: "foto", d: await prepararFoto(elegido.f) };
        } else {
          msg.style.color = "#555"; msg.textContent = "Preparando video… no cambies de app hasta terminar.";
          const r = await prepararVideo(elegido.f, (p) => { fill.style.width = Math.round(p * 70) + "%"; });
          pend.dur = Math.min(46, Math.max(1, r.dur));
          const full = await aDataUrl(r.blob), n = Math.ceil(full.length / PEDAZO);
          if (n > 40) throw new Error("El video quedó muy pesado. Usa uno más corto.");
          up["estadosMedia/" + id] = { k: "video", mime: r.mime, n };
          for (let k = 0; k < n; k++) up["estadosChunks/" + id + "/" + k] = full.slice(k * PEDAZO, (k + 1) * PEDAZO);
        }
        up["estadosPend/" + id] = pend;
        msg.textContent = "Enviando…"; fill.style.width = "85%";
        await db.ref().update(up);
        fill.style.width = "100%"; toast("Estado enviado a revisión ✓");
        prev.innerHTML = ""; elegido = null;
      } catch (e) {
        msg.style.color = "#b00020";
        msg.textContent = e && e.code === "PERMISSION_DENIED" ? "No se pudo enviar (permiso). Puede que ya uses tus 3 espacios o falten publicar las reglas." : (e && e.message) || "No se pudo enviar.";
        bar.style.display = "none"; btn.disabled = false;
      }
      ocupado = false; dibujar();
    }
    dibujar();
  }

  window.Estados = { panel, anillo, ver, media, tachHtml, esc, falta, hace, ahora, suscribirPub, reloj };
})();
