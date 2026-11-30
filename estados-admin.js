/* ============================================================
   ESTADOS · ADMIN. Aprueba/rechaza los estados («VENTAS EXPRÉS») antes de publicarlos, tacha información no relevante
   (fotos: el recuadro negro se «quema» en la imagen; videos: recuadro encima) y ve cuántas y QUÉ personas vieron cada estado.
   Se carga DESPUÉS de admin.js y estados.js (usa db, auth, toast).
   ============================================================ */
(() => {
  "use strict";
  if (!window.Estados) return;
  const E = window.Estados, esc = E.esc; E.estilos();
  let pend = [], primera = true, btn = null, panelEl = null;

  const avisar = (t) => { try { toast(t); } catch (_) { } };

  /* ---------- Botón en Solicitudes + contador ---------- */
  function boton() {
    const cab = document.querySelector(".sa-cab-sol");
    if (!cab || document.getElementById("btnEstadosAdmin")) return;
    btn = document.createElement("button");
    btn.id = "btnEstadosAdmin"; btn.type = "button";
    btn.style.cssText = "margin-left:8px;border:0;border-radius:999px;padding:8px 12px;font-weight:800;font-size:13px;background:#25d366;color:#06301a;cursor:pointer;position:relative";
    btn.innerHTML = '💰 Estados <span id="esAdmN" style="display:none;margin-left:4px;background:#e53935;color:#fff;border-radius:999px;padding:1px 7px;font-size:12px">0</span>';
    btn.onclick = abrir;
    cab.appendChild(btn);
  }
  function contador() {
    const n = document.getElementById("esAdmN"); if (!n) return;
    n.textContent = pend.length; n.style.display = pend.length ? "" : "none";
  }
  function escuchar() {
    db.ref("estadosPend").on("value", (s) => {
      const a = []; s.forEach((c) => { const v = c.val(); if (v && typeof v === "object") a.push(Object.assign({ id: c.key }, v)); });
      a.sort((x, y) => (x.ts || 0) - (y.ts || 0));
      const subio = !primera && a.length > pend.length; primera = false; pend = a;
      contador(); if (subio) avisar("💰 Nuevo estado por aprobar"); if (panelEl) pintarLista();
    }, () => { });
  }

  /* ---------- Borrado completo (cada hijo por separado: las reglas lo exigen) ---------- */
  async function borrarTodo(id, aut, slot, soloMedia) {
    const u = {};
    let n = 0; try { n = Number((await db.ref("estadosMedia/" + id + "/n").once("value")).val()) || 0; } catch (_) { }
    for (let i = 0; i < Math.max(n, 0); i++) u["estadosChunks/" + id + "/" + i] = null;
    u["estadosMedia/" + id] = null; u["estadosPend/" + id] = null;
    if (!soloMedia) {
      u["estadosPub/" + id] = null;
      try { const v = (await db.ref("estadosVistas/" + id).once("value")).val() || {}; Object.keys(v).forEach((k) => { u["estadosVistas/" + id + "/" + k] = null; }); } catch (_) { }
    }
    if (slot != null && aut) u["estadosSlots/" + aut + "/" + slot] = null;
    await db.ref().update(u);
  }
  async function limpiarVencidos() {
    try {
      const s = await db.ref("estadosPub").orderByChild("exp").endAt(Date.now()).once("value"), a = [];
      s.forEach((c) => a.push(c.key));
      for (const id of a.slice(0, 15)) { try { await borrarTodo(id); } catch (_) { } }
    } catch (_) { }
  }

  /* ---------- Panel ---------- */
  let pestana = "pend", pubs = [], unsub = null;
  function abrir() {
    if (panelEl) return;
    panelEl = document.createElement("div"); panelEl.className = "es-p"; panelEl.style.zIndex = 99980;
    panelEl.innerHTML = `<div class="es-ph"><button class="es-x" type="button" aria-label="Atrás">‹</button><span class="es-tt">💰 Estados · Ventas Exprés</span></div>
      <div class="es-pc"><div style="padding:10px 12px 0"><button class="es-btn" data-a="nuevo" type="button" style="width:100%">➕ Subir mi estado (ilimitado, sin revisión)</button></div><div style="display:flex;gap:8px;padding:10px 12px 0"><button class="es-btn" data-t="pend" type="button">Por aprobar</button><button class="es-btn sec" data-t="pub" type="button">Publicados</button></div><div class="es-lista"></div></div>`;
    document.body.appendChild(panelEl);
    panelEl.querySelector(".es-x").onclick = cerrar;
    panelEl.querySelector('[data-a="nuevo"]').onclick = nuevo;
    panelEl.querySelectorAll("[data-t]").forEach((b) => b.onclick = () => { pestana = b.dataset.t; pintarLista(); });
    unsub = E.suscribirPub(db, (l) => { pubs = l.slice().reverse(); if (panelEl) pintarLista(); });
    limpiarVencidos(); pintarLista();
  }
  function cerrar() { if (unsub) unsub(); unsub = null; if (panelEl) panelEl.remove(); panelEl = null; }

  function pintarLista() {
    if (!panelEl) return;
    panelEl.querySelectorAll("[data-t]").forEach((b) => b.className = "es-btn" + (b.dataset.t === pestana ? "" : " sec"));
    panelEl.querySelector('[data-t="pend"]').textContent = "Por aprobar (" + pend.length + ")";
    panelEl.querySelector('[data-t="pub"]').textContent = "Publicados (" + pubs.length + ")";
    const cont = panelEl.querySelector(".es-lista");
    if (pestana === "pend") {
      cont.innerHTML = pend.length ? '<div class="es-card">' + pend.map((p, n) => `<div class="es-fila" data-n="${n}"><span class="es-mini">${p.k === "video" ? "🎬" : "🖼️"}</span><div class="es-ft"><b>${esc(p.nombre)} · ${p.tipo === "rest" ? "Negocio" : "Cliente"}</b><small>${esc(p.texto || "(sin texto)")} · ${p.k === "video" ? (p.dur || 0) + " s" : "foto"} · ${E.hace(p.ts || Date.now())}</small></div><span class="es-ch">›</span></div>`).join("") + "</div>" : '<div class="es-card"><p>No hay estados por aprobar.</p></div>';
      cont.querySelectorAll(".es-fila").forEach((f) => f.onclick = () => editor(pend[Number(f.dataset.n)]));
    } else {
      cont.innerHTML = pubs.length ? '<div class="es-card">' + pubs.map((p, n) => `<div class="es-fila" data-n="${n}"><span class="es-mini">${p.k === "video" ? "🎬" : "🖼️"}</span><div class="es-ft"><b>${esc(p.nombre)} · ${etiq(p)}</b><small>${esc(p.texto || "")} · 👁 ${Number(p.vistas) || 0} · quedan ${E.falta(p.exp - E.ahora())}</small></div><span class="es-ch">›</span></div>`).join("") + "</div>" : '<div class="es-card"><p>No hay estados publicados.</p></div>';
      cont.querySelectorAll(".es-fila").forEach((f) => f.onclick = () => detalle(pubs[Number(f.dataset.n)]));
    }
  }

  const etiq = (p) => (p.aut === (auth.currentUser && auth.currentUser.uid) ? "Admin" : p.tipo === "rest" ? "Negocio" : "Cliente");

  /* ---------- Estado propio del admin: sin límite y sin revisión ---------- */
  function nuevo() {
    const uid = auth.currentUser && auth.currentUser.uid; if (!uid) { avisar("Sin sesión."); return; }
    const ov = document.createElement("div"); ov.className = "es-p"; ov.style.zIndex = 99985;
    ov.innerHTML = `<div class="es-ph"><button class="es-x" type="button" aria-label="Atrás">${E.FLECHA}</button><span class="es-tt">Nuevo estado · Admin</span></div>
      <div class="es-pc"><div class="es-sec"><label class="es-fila"><span class="es-mini add">+</span><div class="es-ft"><b>Elegir foto o video</b><small>Hasta 45 s · sin límite de estados · se publica al instante</small></div><input class="es-file" type="file" accept="image/*,video/*" hidden></label><div class="es-prev"></div></div></div>`;
    document.body.appendChild(ov);
    ov.querySelector(".es-x").onclick = () => ov.remove();
    const prev = ov.querySelector(".es-prev"); let ocupado = false, elegido = null;
    ov.querySelector(".es-file").onchange = (ev) => {
      const f = ev.target.files && ev.target.files[0]; ev.target.value = ""; if (!f) return;
      const v = /^video\//.test(f.type); if (!v && !/^image\//.test(f.type)) { avisar("Elige una foto o un video."); return; }
      elegido = { f, v }; const u = URL.createObjectURL(f);
      prev.innerHTML = `${v ? `<video src="${u}" controls muted playsinline></video>` : `<img src="${u}" alt="">`}
        <input type="text" class="es-txt" maxlength="120" placeholder="Texto o precio (opcional)">
        <div class="es-prog" style="display:none"><b></b></div><div class="es-msg"></div>
        <div class="es-acc"><button class="es-btn es-env" type="button">📤 Publicar ahora</button><button class="es-btn sec es-can" type="button">Quitar</button></div>`;
      prev.querySelector(".es-can").onclick = () => { prev.innerHTML = ""; elegido = null; };
      prev.querySelector(".es-env").onclick = publicar;
    };
    async function publicar() {
      if (ocupado || !elegido) return; ocupado = true;
      const msg = prev.querySelector(".es-msg"), bar = prev.querySelector(".es-prog"), fill = bar.querySelector("b"), btn = prev.querySelector(".es-env");
      btn.disabled = true; bar.style.display = ""; msg.style.color = "#555"; msg.textContent = elegido.v ? "Preparando video… no cambies de app." : "Preparando foto…";
      try {
        const id = "a" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), texto = (prev.querySelector(".es-txt").value || "").trim().slice(0, 120), up = {};
        const pub = { aut: uid, tipo: "rest", nombre: "Brother’s Deliverys", k: elegido.v ? "video" : "foto", dur: 0, ts: Date.now(), exp: Date.now() + 864e5 };
        if (texto) pub.texto = texto;
        if (!elegido.v) { fill.style.width = "50%"; up["estadosMedia/" + id] = { k: "foto", d: await E.prepararFoto(elegido.f) }; }
        else {
          const r = await E.prepararVideo(elegido.f, (p) => { fill.style.width = Math.round(p * 70) + "%"; });
          pub.dur = Math.min(46, Math.max(1, r.dur));
          const full = await E.aDataUrl(r.blob), n = Math.ceil(full.length / E.PEDAZO);
          if (n > 40) throw new Error("El video quedó muy pesado. Usa uno más corto.");
          up["estadosMedia/" + id] = { k: "video", mime: r.mime, n };
          for (let k = 0; k < n; k++) up["estadosChunks/" + id + "/" + k] = full.slice(k * E.PEDAZO, (k + 1) * E.PEDAZO);
        }
        up["estadosPub/" + id] = pub;
        msg.textContent = "Publicando…"; fill.style.width = "90%";
        await db.ref().update(up);
        avisar("Estado publicado ✓ (24 h)"); ov.remove(); pestana = "pub"; pintarLista();
      } catch (e) { msg.style.color = "#b00020"; msg.textContent = (e && e.message) || "No se pudo publicar."; bar.style.display = "none"; btn.disabled = false; }
      ocupado = false;
    }
  }

  /* ---------- Detalle de un estado publicado: quién lo vio ---------- */
  async function detalle(p) {
    const ov = document.createElement("div"); ov.className = "es-p"; ov.style.zIndex = 99985;
    ov.innerHTML = `<div class="es-ph"><button class="es-x" type="button" aria-label="Atrás">‹</button><span class="es-tt">${esc(p.nombre)}</span></div><div class="es-pc">
      <div class="es-card"><p>${esc(p.texto || "(sin texto)")}<br>👁 <b>${Number(p.vistas) || 0}</b> vistas · quedan ${E.falta(p.exp - E.ahora())}</p></div>
      <div style="display:flex;gap:8px"><button class="es-btn" data-a="ver" type="button">▶ Ver estado</button><button class="es-btn mal" data-a="del" type="button">🗑 Quitar</button></div>
      <div class="es-card"><h4>Quién lo vio</h4><div class="es-vv"><small>Cargando…</small></div></div></div>`;
    document.body.appendChild(ov);
    ov.querySelector(".es-x").onclick = () => ov.remove();
    ov.querySelector('[data-a="ver"]').onclick = () => E.ver({ db, auth }, [p], 0);
    ov.querySelector('[data-a="del"]').onclick = async () => {
      if (!confirm("¿Quitar este estado ahora?")) return;
      try { await borrarTodo(p.id); avisar("Estado quitado"); ov.remove(); } catch (e) { avisar("No se pudo quitar: " + (e.code || e.message)); }
    };
    try {
      const v = (await db.ref("estadosVistas/" + p.id).once("value")).val() || {}, a = Object.values(v).sort((x, y) => (y.ts || 0) - (x.ts || 0));
      ov.querySelector(".es-vv").innerHTML = a.length ? a.map((x) => `<div class="es-fila"><span class="es-mini">👤</span><div class="es-ft"><b>${esc(x.n || "Cliente")}</b><small>${E.hace(x.ts || Date.now())}</small></div></div>`).join("") : "<small>Nadie lo ha visto todavía.</small>";
    } catch (e) { ov.querySelector(".es-vv").innerHTML = "<small>No se pudo leer (" + esc(e.code || e.message) + ").</small>"; }
  }

  /* ---------- Editor: aprobar / rechazar / tachar ---------- */
  async function editor(p) {
    if (!p) return;
    const ov = document.createElement("div"); ov.className = "es-p"; ov.style.zIndex = 99985; ov.style.background = "#111"; ov.style.color = "#fff";
    ov.innerHTML = `<div class="es-ph"><button class="es-x" type="button" aria-label="Atrás">‹</button><span class="es-tt">${esc(p.nombre)} · ${p.tipo === "rest" ? "Negocio" : "Cliente"}</span></div>
      <div class="es-pc" style="background:#111;justify-items:center">
        <div style="font-size:13px;opacity:.85;text-align:center">${esc(p.texto || "(sin texto)")}<br>Arrastra sobre la imagen para <b>tachar</b> información no relevante. Toca un recuadro para quitarlo.</div>
        <div class="ed-st" style="position:relative;display:inline-flex;max-width:100%"><span style="color:#fff">Cargando…</span></div>
        <div class="es-msg" style="color:#ff8a80"></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center"><button class="es-btn" data-a="ok" type="button">✅ Aprobar y publicar</button><button class="es-btn sec" data-a="un" type="button">↩ Deshacer tachado</button><button class="es-btn mal" data-a="no" type="button">❌ Rechazar</button></div>
      </div>`;
    document.body.appendChild(ov);
    const st = ov.querySelector(".ed-st"), msg = ov.querySelector(".es-msg");
    ov.querySelector(".es-x").onclick = () => ov.remove();
    let m; try { m = await E.media(db, p.id); } catch (e) { st.innerHTML = '<span style="color:#ff8a80">' + esc(e.message || "No se pudo cargar") + "</span>"; }
    let rs = [], elMedia = null, capa = null;
    if (m) {
      st.innerHTML = "";
      if (m.k === "foto") { elMedia = new Image(); elMedia.src = m.url; }
      else { elMedia = document.createElement("video"); elMedia.src = m.url; elMedia.controls = true; elMedia.playsInline = true; elMedia.muted = true; }
      elMedia.style.cssText = "max-width:100%;max-height:60vh;display:block;background:#000";
      st.appendChild(elMedia);
      capa = document.createElement("div"); capa.style.cssText = "position:absolute;inset:0;touch-action:none;cursor:crosshair" + (m.k === "video" ? ";bottom:48px" : "");
      st.appendChild(capa);
    }
    const dibujar = (tmp) => { if (!capa) return; capa.innerHTML = rs.concat(tmp ? [tmp] : []).map((r) => `<i style="position:absolute;background:#000;outline:2px solid #ff1744;left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%"></i>`).join(""); };
    if (capa) {
      let ini = null;
      const pos = (e) => { const b = capa.getBoundingClientRect(); return { x: Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)), y: Math.min(1, Math.max(0, (e.clientY - b.top) / b.height)) }; };
      const rect = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });
      capa.onpointerdown = (e) => { ini = pos(e); try { capa.setPointerCapture(e.pointerId); } catch (_) { } };
      capa.onpointermove = (e) => { if (ini) dibujar(rect(ini, pos(e))); };
      capa.onpointerup = (e) => {
        if (!ini) return; const f = pos(e), r = rect(ini, f); ini = null;
        if (r.w < 0.02 && r.h < 0.02) { const k = rs.findIndex((q) => f.x >= q.x && f.x <= q.x + q.w && f.y >= q.y && f.y <= q.y + q.h); if (k >= 0) rs.splice(k, 1); }
        else rs.push({ x: +r.x.toFixed(4), y: +r.y.toFixed(4), w: +r.w.toFixed(4), h: +r.h.toFixed(4) });
        dibujar();
      };
    }
    ov.querySelector('[data-a="un"]').onclick = () => { rs.pop(); dibujar(); };

    ov.querySelector('[data-a="no"]').onclick = async () => {
      if (!confirm("¿Rechazar este estado? Se libera el espacio del vendedor.")) return;
      try { await borrarTodo(p.id, p.aut, p.slot, true); avisar("Estado rechazado"); ov.remove(); } catch (e) { msg.textContent = "No se pudo: " + (e.code || e.message); }
    };
    ov.querySelector('[data-a="ok"]').onclick = async () => {
      if (!m) { msg.textContent = "No se cargó el contenido."; return; }
      const b = ov.querySelector('[data-a="ok"]'); b.disabled = true; msg.textContent = "Publicando…";
      try {
        const u = {}, pub = { aut: p.aut, tipo: p.tipo, nombre: p.nombre, k: p.k, dur: p.dur || 0, ts: p.ts || Date.now(), exp: Date.now() + 864e5 };
        if (p.texto) pub.texto = p.texto;
        if (m.k === "foto" && rs.length) {
          const c = document.createElement("canvas"); c.width = elMedia.naturalWidth; c.height = elMedia.naturalHeight;
          const cx = c.getContext("2d"); cx.drawImage(elMedia, 0, 0); cx.fillStyle = "#000";
          rs.forEach((r) => cx.fillRect(r.x * c.width, r.y * c.height, r.w * c.width, r.h * c.height));
          let d = ""; for (const q of [0.85, 0.7, 0.55]) { d = c.toDataURL("image/jpeg", q); if (d.length <= 690000) break; }
          if (d.length > 690000) throw new Error("La foto editada es muy pesada.");
          u["estadosMedia/" + p.id + "/d"] = d;
        } else if (m.k === "video" && rs.length) { pub.tach = {}; rs.slice(0, 20).forEach((r, i) => { pub.tach["t" + i] = r; }); }
        u["estadosPub/" + p.id] = pub; u["estadosPend/" + p.id] = null;
        await db.ref().update(u);
        avisar("Estado publicado ✓ (24 h)"); ov.remove();
      } catch (e) { b.disabled = false; msg.textContent = "No se pudo publicar: " + (e.code || e.message); }
    };
  }

  /* ---------- Arranque ---------- */
  function iniciar() { boton(); if (typeof auth !== "undefined" && auth.onAuthStateChanged) { let hecho = false; auth.onAuthStateChanged((u) => { if (u && !hecho) { hecho = true; E.reloj(db); escuchar(); } }); } else escuchar(); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar); else iniciar();
})();
