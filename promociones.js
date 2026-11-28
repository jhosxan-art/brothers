/* ============================================================
   PROMOCIONES · el administrador manda un push (título grande + descripción pequeña + foto) a restaurantes y/o clientes.
   Prioridad máxima (igual que los pedidos). Se envía por el Worker de Cloudflare (acción "difusion"), por lotes.
   Se carga DESPUÉS de admin.js (usa db, auth, toast y $).
   ============================================================ */
(() => {
  const URL_PUSH = "https://brothers-push.jhosxan.workers.dev";
  let foto = "", destino = "todos", enviando = false, cuando = "ahora", restNom = {}, histMap = {}, restMenu = {}, platoSel = null, fotoPlato = false;
  const q = (id) => document.getElementById(id);
  const msg = (t, tipo) => { const e = q("prMsg"); if (!e) return; e.textContent = t || ""; e.className = "pr-msg" + (tipo ? " " + tipo : ""); };

  function pintarVista() {
    q("prVTit").textContent = q("prTit").value.trim() || "Título de la promoción";
    q("prVDesc").textContent = q("prDesc").value.trim() || "Aquí va la descripción, en letra pequeña.";
    const im = q("prVFoto"); im.style.display = foto ? "" : "none"; if (foto) im.src = foto;
    const rs = q("prRest").value; q("prVBtn").classList.toggle("oculto", !rs); q("prVRest").textContent = restNom[rs] || "";
    q("prCuenta").textContent = q("prTit").value.length + "/60 · " + q("prDesc").value.length + "/180";
  }

  /* Foto ancha (máx. 1024 px) en JPEG; la notificación la muestra grande */
  function reducir(file) {
    return new Promise((ok, fail) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        let lado = 1024;
        for (let i = 0; i < 6; i++) {
          const k = Math.min(1, lado / Math.max(img.width, img.height));
          const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
          c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
          const s = c.toDataURL("image/jpeg", 0.82);
          if (s.length <= 600000) return ok(s);
          lado = Math.round(lado * 0.78);
        }
        fail(new Error("La foto es demasiado pesada."));
      };
      img.onerror = () => { URL.revokeObjectURL(url); fail(new Error("No se pudo leer la imagen.")); };
      img.src = url;
    });
  }

  const fechaTxt = (t) => new Date(t).toLocaleString("es", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  async function enviar() {
    if (enviando) return;
    const titulo = q("prTit").value.trim().slice(0, 60), desc = q("prDesc").value.trim().slice(0, 180);
    if (titulo.length < 3) { msg("Escribe el título (mínimo 3 letras).", "error"); return; }
    const user = auth.currentUser; if (!user) { msg("Sin sesión.", "error"); return; }
    const rid = q("prRest").value, prog = cuando === "prog";
    let programada = 0;
    if (prog) {
      programada = new Date(q("prFecha").value).getTime();
      if (!Number.isFinite(programada)) { msg("Elige la fecha y la hora.", "error"); return; }
      if (programada < Date.now() + 60000) { msg("La hora debe ser al menos un minuto en el futuro.", "error"); return; }
    }
    const quien = destino === "restaurantes" ? "los RESTAURANTES" : destino === "clientes" ? "los CLIENTES" : "RESTAURANTES y CLIENTES";
    if (!confirm(prog ? "¿Programar «" + titulo + "» para " + fechaTxt(programada) + " a " + quien + "?" : "¿Enviar «" + titulo + "» a " + quien + " ahora?")) return;
    enviando = true; q("prEnviar").disabled = true; msg("Guardando…");
    try {
      const id = "pr" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      if (foto) await db.ref("difusionesFoto/" + id).set(foto);
      const base = { titulo, desc, destino, ts: firebase.database.ServerValue.TIMESTAMP, tieneFoto: !!foto };
      if (rid) { base.restauranteUid = rid; base.restauranteNombre = (restNom[rid] || "").slice(0, 80); if (platoSel) { base.platoId = String(platoSel.k).slice(0, 80); base.platoNombre = String(platoSel.nombre).slice(0, 80); } }
      if (prog) {
        await db.ref("difusiones/" + id).set(Object.assign(base, { estado: "programada", programada }));
        msg("🗓️ Programada para " + fechaTxt(programada) + ". Se enviará sola (revisa cada minuto).", "ok");
        try { toast("🗓️ Promoción programada"); } catch (_) {}
        limpiarForm(); return;
      }
      await db.ref("difusiones/" + id).set(Object.assign(base, { estado: "enviada" }));
      let desde = 0, enviados = 0, fallidos = 0, total = 0;
      while (desde !== null) {
        const idToken = await user.getIdToken();
        const r = await fetch(URL_PUSH, { method: "POST", headers: { "Content-Type": "application/json", "Authorization": "Bearer " + idToken }, body: JSON.stringify({ accion: "difusion", id, desde }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.ok) throw new Error(j.error || ("Error " + r.status));
        total = j.total; enviados += j.enviados; fallidos += j.fallidos; desde = j.siguiente;
        msg("Enviando… " + Math.min(enviados + fallidos, total) + " de " + total);
      }
      await db.ref("difusiones/" + id).update({ total, enviados });
      msg(total ? "✅ Enviado a " + enviados + " de " + total + " dispositivos" + (fallidos ? " (" + fallidos + " fallaron o ya no existen)" : "") + "." : "No hay dispositivos con avisos activados todavía.", total ? "ok" : "error");
      try { toast("📣 Promoción enviada"); } catch (_) {}
      limpiarForm();
    } catch (e) { msg("No se pudo enviar: " + (e && e.message ? e.message : e), "error"); }
    finally { enviando = false; q("prEnviar").disabled = false; }
  }
  /* Menú del restaurante elegido: tocar un platillo lo pone como foto/título del anuncio */
  function quitarPlato() { platoSel = null; if (fotoPlato) { foto = ""; fotoPlato = false; q("prFotoQuitar").classList.add("oculto"); } }
  function cargarMenu(preK) {
    const rid = q("prRest").value, caja = q("prMenuCaja"), g = q("prMenu");
    quitarPlato(); g.textContent = ""; caja.classList.toggle("oculto", !rid); pintarVista();
    if (!rid) return;
    g.textContent = "Cargando menú…";
    db.ref("menus/" + (restMenu[rid] || rid)).once("value").then((s) => {
      if (q("prRest").value !== rid) return;
      g.textContent = "";
      const l = Object.entries(s.val() || {}).map(([k, v]) => Object.assign({ k }, v)).filter((x) => x && x.activo !== false && typeof x.nombre === "string").slice(0, 60);
      if (!l.length) { g.textContent = "Este restaurante aún no tiene menú. Puedes subir tu propia foto."; return; }
      l.forEach((x) => {
        const b = document.createElement("button"); b.type = "button";
        if (typeof preK === "string" && preK === x.k) { b.classList.add("on"); platoSel = { k: x.k, nombre: x.nombre }; }
        if (typeof x.foto === "string" && x.foto.indexOf("data:image/") === 0) { const im = document.createElement("img"); im.alt = ""; im.src = x.foto; b.appendChild(im); } else { const d = document.createElement("div"); d.className = "pm-i"; d.textContent = "🍽️"; b.appendChild(d); }
        const n = document.createElement("span"); n.textContent = x.nombre + (Number(x.precio) >= 0 ? " · C$ " + Number(x.precio).toFixed(0) : ""); b.appendChild(n);
        b.onclick = () => {
          const ya = platoSel && platoSel.k === x.k;
          g.querySelectorAll("button").forEach((y) => y.classList.remove("on"));
          quitarPlato();
          if (!ya) {
            b.classList.add("on"); platoSel = { k: x.k, nombre: x.nombre };
            if (!foto && typeof x.foto === "string" && x.foto.indexOf("data:image/") === 0 && x.foto.length <= 600000) { foto = x.foto; fotoPlato = true; q("prFotoQuitar").classList.remove("oculto"); }
            if (!q("prTit").value.trim()) q("prTit").value = x.nombre.slice(0, 60);
          }
          pintarVista();
        };
        g.appendChild(b);
      });
    }).catch(() => { g.textContent = "No se pudo cargar el menú."; });
  }
  function limpiarForm() {
    quitarPlato(); q("prMenuCaja").classList.add("oculto"); q("prMenu").textContent = "";
    q("prTit").value = ""; q("prDesc").value = ""; foto = ""; q("prFotoQuitar").classList.add("oculto"); q("prRest").value = ""; q("prFecha").value = "";
    pintarVista();
  }
  function ponerCuando(c) {
    cuando = c;
    q("prCuando").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x.dataset.c === c));
    q("prFecha").classList.toggle("oculto", c !== "prog");
    q("prEnviar").textContent = c === "prog" ? "🗓️ PROGRAMAR ENVÍO" : "📣 ENVIAR AHORA";
    if (c === "prog" && !q("prFecha").value) { const t = new Date(Date.now() + 3600000); t.setMinutes(0, 0, 0); const z = (n) => String(n).padStart(2, "0"); q("prFecha").value = t.getFullYear() + "-" + z(t.getMonth() + 1) + "-" + z(t.getDate()) + "T" + z(t.getHours()) + ":" + z(t.getMinutes()); }
  }
  function cargarRestaurantes() {
    db.ref("restaurantes").once("value").then((s) => {
      const sel = q("prRest"), l = [];
      s.forEach((c) => { const v = c.val(); if (v && typeof v.nombre === "string") { l.push([c.key, v.nombre]); restMenu[c.key] = typeof v.menuDe === "string" && v.menuDe ? v.menuDe : c.key; } });
      l.sort((a, b) => a[1].localeCompare(b[1]));
      l.forEach(([k, n]) => { restNom[k] = n; const o = document.createElement("option"); o.value = k; o.textContent = n; sel.appendChild(o); });
    }).catch(() => {});
  }
  /* Tocar un anuncio de "Últimas enviadas" lo carga en el formulario para editarlo o reenviarlo */
  async function cargarAnuncio(x) {
    q("prTit").value = x.titulo || ""; q("prDesc").value = x.desc || "";
    destino = ["restaurantes", "clientes", "todos"].includes(x.destino) ? x.destino : "todos";
    q("prDest").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.d === destino));
    quitarPlato(); foto = ""; fotoPlato = false; q("prFotoQuitar").classList.add("oculto");
    const rid = x.restauranteUid && restNom[x.restauranteUid] ? x.restauranteUid : "";
    q("prRest").value = rid; cargarMenu(rid && x.platoId ? x.platoId : "");
    ponerCuando("ahora");
    if (x.tieneFoto) { try { const s = await db.ref("difusionesFoto/" + x.id).once("value"), f = s.val(); if (typeof f === "string" && f.indexOf("data:image/") === 0) { foto = f; q("prFotoQuitar").classList.remove("oculto"); } } catch (_) {} }
    pintarVista(); msg("✏️ Anuncio cargado: edítalo y presiona enviar (o programa otra hora).", "ok");
    try { q("prTit").scrollIntoView({ block: "center", behavior: "smooth" }); } catch (_) {}
  }
  function programadas() {
    const ul = q("prProg"); if (!ul) return;
    db.ref("difusiones").orderByChild("estado").equalTo("programada").on("value", (s) => {
      const l = []; s.forEach((c) => { l.push(Object.assign({ id: c.key }, c.val())); });
      l.sort((a, b) => (a.programada || 0) - (b.programada || 0));
      ul.innerHTML = l.length ? "" : "<li><small>No hay promociones programadas.</small></li>";
      l.forEach((x) => {
        const li = document.createElement("li"), d = document.createElement("div"), t = document.createElement("strong"), s2 = document.createElement("small"), b = document.createElement("button");
        t.textContent = x.titulo || ""; s2.textContent = "🗓️ " + fechaTxt(x.programada || 0) + " · " + (x.destino === "restaurantes" ? "Restaurantes" : x.destino === "clientes" ? "Clientes" : "Todos") + (x.restauranteNombre ? " · 🍔 " + x.restauranteNombre : "");
        b.type = "button"; b.textContent = "Cancelar";
        b.onclick = async () => { if (!confirm("¿Cancelar «" + (x.titulo || "") + "»?")) return; try { await db.ref("difusiones/" + x.id).remove(); await db.ref("difusionesFoto/" + x.id).remove(); } catch (e) { msg("No se pudo cancelar: " + (e.message || e), "error"); } };
        d.append(t, s2); li.append(d, b); ul.appendChild(li);
      });
    }, () => {});
  }

  function historial() {
    const ul = q("prHist"); if (!ul) return;
    db.ref("difusiones").orderByChild("ts").limitToLast(8).on("value", (s) => {
      const l = []; s.forEach((c) => { l.push(Object.assign({ id: c.key }, c.val())); });
      l.reverse(); histMap = {}; l.forEach((x) => { histMap[x.id] = x; });
      ul.innerHTML = l.length ? l.map((x) => `<li data-id="${x.id}" style="cursor:pointer"><strong>${String(x.titulo || "").replace(/</g, "&lt;")}</strong><small>${new Date(x.ts || 0).toLocaleString("es")}${x.estado === "programada" ? " · 🗓️ programada" : x.estado === "enviando" ? " · ⏳ enviándose" : ""} · ${x.restauranteNombre ? "🍔 " + String(x.restauranteNombre).replace(/</g, "&lt;") + " · " : ""}${x.destino === "restaurantes" ? "Restaurantes" : x.destino === "clientes" ? "Clientes" : "Todos"}${x.total != null ? " · " + (x.enviados || 0) + "/" + x.total : ""}</small></li>`).join("") : "<li><small>Aún no has enviado promociones.</small></li>";
    }, () => {});
  }

  function iniciar() {
    if (!q("prTit")) return;
    ["prTit", "prDesc"].forEach((i) => q(i).addEventListener("input", pintarVista));
    q("prDest").addEventListener("click", (e) => { const b = e.target.closest("[data-d]"); if (!b) return; destino = b.dataset.d; q("prDest").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); });
    q("prFotoBtn").onclick = () => q("prFoto").click();
    q("prFoto").onchange = async () => { const f = q("prFoto").files[0]; q("prFoto").value = ""; if (!f) return; try { foto = await reducir(f); fotoPlato = false; q("prFotoQuitar").classList.remove("oculto"); pintarVista(); } catch (e) { msg(e.message, "error"); } };
    q("prFotoQuitar").onclick = () => { foto = ""; fotoPlato = false; q("prFotoQuitar").classList.add("oculto"); pintarVista(); };
    q("prEnviar").onclick = enviar;
    q("prHist").addEventListener("click", (e) => { const li = e.target.closest("li[data-id]"); if (li && histMap[li.dataset.id]) cargarAnuncio(histMap[li.dataset.id]); });
    q("prRest").addEventListener("change", () => cargarMenu());
    q("prCuando").addEventListener("click", (e) => { const b = e.target.closest("[data-c]"); if (b) ponerCuando(b.dataset.c); });
    pintarVista();
    auth.onAuthStateChanged((u) => { if (u) { historial(); programadas(); cargarRestaurantes(); } });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar); else iniciar();
})();
