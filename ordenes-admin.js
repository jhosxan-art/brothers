/* ============================================================
   CAPAS DEL MAPA · los panes personalizados (negocios, clientes, zonas…) deben vivir en el MISMO contenedor que los
   panes estándar (markerPane, popupPane). Con el plugin de rotación ese contenedor es el panel que gira; si un pane
   se crea fuera de él, su z-index se compara contra TODO el conjunto y los negocios quedaban encima de los
   repartidores y de los globos de información. Aquí se reubican y se fuerza el contenedor correcto para los futuros.
   ============================================================ */
function anclarPanesMapa() {
  try {
    if (typeof mapa === "undefined" || !mapa || typeof mapa.getPane !== "function") return;
    const mk = mapa.getPane("markerPane");
    if (!mk || !mk.parentNode) return;
    const cont = mk.parentNode;
    if (!mapa._anclaPanes) {
      mapa._anclaPanes = true;
      const crear = mapa.createPane;
      mapa.createPane = function (nombre, contenedor) { return crear.call(this, nombre, contenedor || cont); };
    }
    Object.keys(mapa._panes || {}).forEach((k) => {
      if (k.indexOf("pane") !== 0) return;
      const p = mapa._panes[k];
      if (p && p.parentNode !== cont) cont.appendChild(p);
    });
  } catch (_) {}
}
setInterval(anclarPanesMapa, 2000);

/* ============================================================
   FASE 1 · NAVEGACIÓN SPA CONTEXTUAL (pila de historial para "Atrás")
   admin.html envuelve Atras.iniciar para que esta capa corra justo después de la cámara/chat.
   Jerarquía aplicada a toda la app de administración:
     · Chat con repartidor (equipo o invitado)   → bandeja de Chats
     · Detalle de factura abierto desde una lista → esa lista (Facturas en ruta / Entregadas del día) → pantalla de origen
     · Factura / panel de cliente sobre el Mapa   → Mapa
     · Visor de solicitud (chat o factura)        → mapa espectador plegado → bandeja de Solicitudes (o Mapa si se abrió desde él)
     · Dibujo de zonas                            → cancela el dibujo
     · Cualquier otra pestaña                     → Mapa (capa original de admin.js)
   La pila guarda las vistas contextuales abiertas (de abajo hacia arriba); "Atrás" cierra siempre la de arriba.
   ============================================================ */
const NavAdmin = (() => {
  const g = (id) => document.getElementById(id);
  const pila = [];            // vistas abiertas: { id, cerrar() → true si cerró algo }
  let volverModal = null;     // regreso del modal compartido (p. ej. detalle de factura → su lista)
  const tabActiva = () => { const b = document.querySelector(".tabs button.activa"); return b ? b.dataset.tab : "panelMapa"; };
  function irA(tab) { if (tab && tabActiva() !== tab) { try { irAPestana(tab); } catch (_) {} } }

  function quitar(id) { const i = pila.findIndex((v) => v.id === id); if (i >= 0) pila.splice(i, 1); }
  function empujar(id, cerrar) { quitar(id); pila.push({ id, cerrar }); }
  function fijarVolverModal(fn) { volverModal = typeof fn === "function" ? fn : null; }

  /* El modal compartido (#modalAdmin) lo reutilizan todas las ventanas: al abrir otra, el "volver" anterior deja de aplicar. */
  if (typeof window.modal === "function" && !window.modal.__navAdmin) {
    const original = window.modal;
    window.modal = function () { volverModal = null; return original.apply(this, arguments); };
    window.modal.__navAdmin = true;
  }
  const mm = g("modalAdmin");
  if (mm && typeof MutationObserver !== "undefined") {
    new MutationObserver(() => { if (mm.classList.contains("oculto")) volverModal = null; }).observe(mm, { attributes: true, attributeFilter: ["class"] });
  }

  /* Todo chat administrador ↔ repartidor (equipo o invitado) regresa a la bandeja de Chats al cerrarse. */
  if (typeof Chat !== "undefined" && Chat && Chat.iniciar && !Chat.__navAdmin) {
    const original = Chat.iniciar;
    Chat.iniciar = function (o) {
      o = o || {};
      if (o.yo === "admin") {
        const previo = o.alCerrar;
        o.alCerrar = function () {
          try { if (previo) previo.apply(this, arguments); }
          finally { setTimeout(() => irA("panelChats"), 0); }
        };
      }
      return original.call(this, o);
    };
    Chat.__navAdmin = true;
  }

  function atras() {
    try { if (ZonasMapa.atras()) return true; } catch (_) {}
    const modal = g("modalAdmin");
    if (modal && !modal.classList.contains("oculto")) {
      if (volverModal) {
        const f = volverModal; volverModal = null;
        try { f(); } catch (e) { console.warn("atrás (modal):", e); }
        return true;
      }
      return false;   // cualquier otro modal: lo cierra la lista original (y se regresa a la pantalla de abajo)
    }
    for (let i = pila.length - 1; i >= 0; i--) {
      let hecho = false;
      try { hecho = !!pila[i].cerrar(); } catch (_) {}
      if (hecho) return true;
      pila.splice(i, 1);   // esa vista ya no estaba abierta: se descarta y se prueba la siguiente
    }
    return false;
  }
  return { atras, irA, tabActiva, empujar, quitar, fijarVolverModal };
})();

/* ============================================================
   ORDENES-ADMIN · Panel del administrador (Fases 2, 3 y 4 unificadas)
   FASE ÚNICA: se añade el módulo EQUIPO que reemplaza a pintarEquipo()
   con un renderizado robusto, redundante y auto-recuperable.
   ============================================================ */

/* ============================================================
   1) PEDIDOS ADMIN (Asignación, creación, forzar estados)
   ============================================================ */
const PedidosAdmin = (() => {
  const O = Ordenes, esc = O.esc, el = (id) => document.getElementById(id);
  let ordenes = {}, ref = null, primera = true, listo = false;
  let tempMarca = null, timerClick = null, popupCerrado = 0, busqAbierta = false, ovl = null;
  let avisoToken = null;
  let regSel = "", creando = false, firmaSel = ""; 
  let refChatInv = null, resInv = {}, primeraInv = true, sinLeerInv = {}, chatInvAbierto = null;
  const RUTA_INV = { chats: "chatsInvitado", resumen: "chatsInvitadoResumen", fotos: "fotosInvitado", leido: "leidosInvitado" };
  const nuevoRetiro = () => ({ texto: "", ll: null, producto: "" }), nuevaEntrega = () => ({ texto: "", ll: null, tipo: "entrega", nota: "" });
  let retirosForm = [nuevoRetiro()]; 
  let entregasForm = [nuevaEntrega()]; 
  let modoAsig = "registrado";

  const cod = (c) => { const d = String(c == null ? "" : c).replace(/\D/g, ""); return d ? "APP" + d.padStart(5, "0") : String(c == null ? "" : c); };
  const activa = (o) => ["pendiente", "asignado", "retirado"].includes(o.estado);
  const nombreOrden = (o) => (o.asignacion && (o.asignacion.nombre || (o.asignacion.tipo === "invitado" ? "Invitado (sin aceptar)" : ""))) || "Sin asignar";
  
  function copiar(texto) {
    const ok = () => toast("Enlace copiado ✓");
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(texto).then(ok).catch(() => prompt("Copia el enlace:", texto));
    prompt("Copia el enlace:", texto);
  }
  const wa = (msg) => window.open("https://wa.me/?text=" + encodeURIComponent(msg), "_system");
  
  /* FASE 3 · Selector universal: TODOS los repartidores del equipo (activos o inactivos) + invitados con pedido abierto. */
  function repsTodos() {
    const rango = { libre: 0, enRuta: 1, sinSenal: 2, desconectado: 3, sinDatos: 4 };
    const ids = [...new Set([...Object.keys(registrados), ...Object.keys(ubic).filter((u) => O.esInvitadoUid(u) && !invCerrado(u))])];
    return ids.sort((a, b) => ((rango[estadoDe(a)] != null ? rango[estadoDe(a)] : 9) - (rango[estadoDe(b)] != null ? rango[estadoDe(b)] : 9)) || nombreUid(a).localeCompare(nombreUid(b)));
  }

  /* Lista completa del Equipo (la misma de la ventana "Equipo"): activos, inactivos, sin señal o desconectados. */
  window.repsEquipoAdmin = () => repsTodos().map((u) => {
    const e = estadoDe(u), et = ETIQUETA[e];
    return { uid: u, nombre: nombreUid(u), estado: e, etiqueta: et ? et[0] : "", conPedido: !!viajeDe(u), invitado: !!O.esInvitadoUid(u) };
  });

  // FASE 1 · Capas del mapa: los negocios (.neg-ico) siempre quedan POR DEBAJO de repartidores y demás marcadores.
  // Leaflet asigna z-index inline según la latitud; aquí se fuerza un valor bajo fijo para los negocios y se mantiene
  // aunque Leaflet reposicione los íconos (zoom, movimiento, actualización en vivo).
  let obsCapas = null;
  function ordenarCapasMapa() {
    anclarPanesMapa();
    const pane = document.querySelector(".leaflet-marker-pane");
    if (!pane) return;
    pane.querySelectorAll(".leaflet-marker-icon.neg-ico").forEach((m) => {
      if (m.style.zIndex !== "-100000") m.style.zIndex = "-100000";
    });
  }
  function vigilarCapasMapa() {
    if (obsCapas) return;
    const pane = document.querySelector(".leaflet-marker-pane");
    if (!pane) { setTimeout(vigilarCapasMapa, 800); return; }
    let t = null;
    obsCapas = new MutationObserver(() => { if (t) return; t = setTimeout(() => { t = null; ordenarCapasMapa(); }, 30); });
    obsCapas.observe(pane, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class"] });
    ordenarCapasMapa();
  }

  function cancelarClick() { if (timerClick) { clearTimeout(timerClick); timerClick = null; } }
  function quitarTemp() { if (tempMarca && mapa) { mapa.removeLayer(tempMarca); } tempMarca = null; }

  /* FASE 3 · El toque rápido / clic simple YA NO abre "Asignar punto" (solo la pulsación larga de más de 2 s, ver abajo).
     Aquí solo queda el modo de dibujo de zonas, donde cada toque es un vértice. */
  function clickMapa(ll) {
    cancelarClick();
    if (typeof ZonasMapa !== "undefined" && ZonasMapa.capturar(ll)) return;
  }

  function abrirAsignacion(ll) {
    quitarTemp();
    tempMarca = L.marker(ll, { icon: O.pinIcono("temp", "📍"), interactive: false, zIndexOffset: 1200 }).addTo(mapa);
    const reps = repsTodos();
    let punto = "retiro", uid = null;
    modal(`<h2>📍 Asignar punto</h2>
      <div class="pd-coord">${ll.lat.toFixed(6)}, ${ll.lng.toFixed(6)}</div>
      <div class="pd-seg" id="pdPunto"><button type="button" data-p="retiro" class="on">📦 Retiro</button><button type="button" data-p="entrega">🏠 Entrega</button></div>
      <small>Repartidor (activo o inactivo)</small>
      <div class="pd-lista-rep" id="pdReps">${reps.length ? reps.map((u) => {
        const inv = O.esInvitadoUid(u), [tx] = ETIQUETA[estadoDe(u)];
        const off = ["desconectado", "sinDatos", "sinSenal"].includes(estadoDe(u));
        return `<button type="button" class="pd-rep${off ? " inactivo" : ""}" data-uid="${esc(u)}"><span><strong>${esc(nombreUid(u))}</strong><small>${tx}${viajeDe(u) ? " · con pedido" : ""}</small></span>${inv ? '<i class="pd-tag">Invitado</i>' : ""}</button>`;
      }).join("") : '<p class="ayuda">Aún no hay repartidores en el equipo.</p>'}</div>
      <button id="pdAsignar" class="primario" type="button" disabled>Asignar punto</button>
      <button id="pdCancelar" class="oscuro" type="button">Cancelar</button>`);
    el("pdPunto").onclick = (e) => {
      const b = e.target.closest("button[data-p]"); if (!b) return; punto = b.dataset.p;
      el("pdPunto").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    };
    el("pdReps").onclick = (e) => {
      const b = e.target.closest("button[data-uid]"); if (!b) return; uid = b.dataset.uid;
      el("pdReps").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
      el("pdAsignar").disabled = false;
    };
    el("pdCancelar").onclick = cerrarModal;
    el("pdAsignar").onclick = async () => {
      if (!uid) return;
      el("pdAsignar").disabled = true;
      try {
        await O.puntoRapido(db, uid, punto, ll);
        if (typeof PushAdmin !== "undefined") PushAdmin.punto(uid, punto);
        cerrarModal();
        toast(`${O.PUNTOS[punto].icono} ${O.PUNTOS[punto].nombre} enviado a ${nombreUid(uid)} ✓ Su ruta se traza sola.`);
      } catch (err) { toast("No se pudo asignar: " + err.message); el("pdAsignar").disabled = false; }
    };
  }

  /* ============================================================
     FASE 3 · PULSACIÓN LARGA (> 2 segundos) PARA "ASIGNAR PUNTO"
     Mantener presionado un punto libre del mapa por más de 2 s abre el menú; un anillo de progreso lo indica.
     Se cancela si el dedo/ratón se mueve, si hay un segundo dedo (zoom/giro) o si el mapa empieza a moverse.
     No actúa sobre marcadores, globos, controles, ni mientras se dibuja una zona, se agrega un negocio o se guía a un repartidor.
     ============================================================ */
  const HOLD_MS = 2000, HOLD_TOL = 12, HOLD_ANILLO_MS = 350;
  let hold = null, anillo = null, sinClickHasta = 0, holdListo = false;

  function holdBloqueado() {
    try {
      if (typeof ZonasMapa !== "undefined" && ZonasMapa.activo && ZonasMapa.activo()) return true;
      if (typeof modoNegocio !== "undefined" && modoNegocio) return true;
      if (typeof selUid !== "undefined" && selUid) return true;
    } catch (_) {}
    const bp = el("btnPolicia");
    if (bp && (bp.classList.contains("on") || bp.classList.contains("activo"))) return true;
    if (!el("modalAdmin").classList.contains("oculto") || !el("resBusq").classList.contains("oculto")) return true;
    return !!ovl;
  }
  function holdAnillo() {
    if (anillo) return anillo;
    const caja = mapa.getContainer().parentNode;
    anillo = document.createElement("div");
    anillo.className = "lp-anillo";
    anillo.setAttribute("aria-hidden", "true");
    anillo.innerHTML = '<svg viewBox="0 0 48 48"><circle class="lp-fondo" cx="24" cy="24" r="20"/><circle class="lp-prog" cx="24" cy="24" r="20"/></svg>';
    caja.appendChild(anillo);
    return anillo;
  }
  function mostrarAnillo(x, y) {
    const a = holdAnillo(), r = a.parentNode.getBoundingClientRect();
    a.style.left = (x - r.left) + "px"; a.style.top = (y - r.top) + "px";
    a.classList.remove("on"); void a.offsetWidth; a.classList.add("on");
  }
  function cancelarHold() {
    if (hold) { clearTimeout(hold.tAnillo); clearTimeout(hold.tFuego); hold = null; }
    if (anillo) anillo.classList.remove("on");
  }
  function dispararHold(x, y) {
    cancelarHold();
    if (holdBloqueado()) return;
    let ll = null;
    try { ll = mapa.mouseEventToLatLng({ clientX: x, clientY: y }); } catch (_) {}
    if (!ll) return;
    sinClickHasta = Date.now() + 600;   // el clic que genera soltar el dedo no debe disparar otras acciones del mapa
    try { if (navigator.vibrate) navigator.vibrate(45); } catch (_) {}
    abrirAsignacion(ll);
  }
  function iniciarPulsacionLarga() {
    if (holdListo || typeof mapa === "undefined" || !mapa) return;
    holdListo = true;
    const cont = mapa.getContainer();
    cont.addEventListener("pointerdown", (e) => {
      cancelarHold();                                                        // un segundo dedo (zoom/giro) también cancela
      if (!e.isPrimary || (e.pointerType === "mouse" && e.button !== 0)) return;
      if (holdBloqueado()) return;
      if (e.target && e.target.closest && e.target.closest(".leaflet-marker-icon, .leaflet-popup, .leaflet-control, .leaflet-interactive, button, a, input, select, textarea")) return;
      const x = e.clientX, y = e.clientY;
      hold = { x, y, id: e.pointerId, tAnillo: setTimeout(() => mostrarAnillo(x, y), HOLD_ANILLO_MS), tFuego: setTimeout(() => dispararHold(x, y), HOLD_MS) };
    }, { passive: true });
    cont.addEventListener("pointermove", (e) => {
      if (hold && e.pointerId === hold.id && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > HOLD_TOL) cancelarHold();
    }, { passive: true });
    ["pointerup", "pointercancel", "pointerleave"].forEach((t) => cont.addEventListener(t, (e) => {
      if (hold && (e.pointerId == null || e.pointerId === hold.id)) cancelarHold();
    }, { passive: true }));
    cont.addEventListener("contextmenu", (e) => { if (!(e.target && e.target.closest && e.target.closest(".leaflet-popup, input, textarea"))) e.preventDefault(); });
    mapa.on("movestart zoomstart", cancelarHold);
    document.addEventListener("click", (e) => { if (Date.now() < sinClickHasta) { e.stopPropagation(); e.preventDefault(); } }, true);
    try {
      if (!localStorage.getItem("admin_hint_hold")) {
        localStorage.setItem("admin_hint_hold", "1");
        setTimeout(() => { try { toast("💡 Para asignar un punto, mantén presionado el mapa 2 segundos."); } catch (_) {} }, 1500);
      }
    } catch (_) {}
  }

  const okLL = (ll) => !!ll && typeof ll.lat === "number" && typeof ll.lng === "number";
  const hitLugar = (v) => { const n = (x) => String(x || "").toLowerCase().trim(); return Object.values(lugares).find((l) => n(l.nombre) === n(v) && typeof l.lat === "number"); };
  const lista = (cual) => (cual === "retiro" ? retirosForm : entregasForm);
  const esCobro = (cual, p) => cual === "entrega" && !!p && p.tipo === "cobro";
  const icono = (cual, p) => (cual === "retiro" ? "📦" : esCobro(cual, p) ? "💵" : "🏠");
  const etiqueta = (cual, i) => { const n = lista(cual).length; return (cual === "retiro" ? "Retiro" : esCobro(cual, lista(cual)[i]) ? "Cobro" : "Entrega") + (n > 1 ? " " + (i + 1) : ""); };
  const textoPunto = (p) => p.texto.trim() || (okLL(p.ll) ? `Punto del mapa (${p.ll.lat.toFixed(5)}, ${p.ll.lng.toFixed(5)})` : "");
  const tieneLugar = (p) => !!p.texto.trim() || okLL(p.ll);

  function pintarLugares() {
    const fila = (cual, i, p) => {
      const t = textoPunto(p), det = cual === "entrega" && (p.nota || "").trim() ? " · " + p.nota.trim() : "";
      const est = okLL(p.ll) ? ["ok", "✓ En el mapa"] : p.texto.trim() ? ["med", "Solo dirección"] : ["no", "Pendiente"];
      return `<div class="pdl-fila ${cual}" data-k="${cual}" data-i="${i}">
        <button type="button" class="pdl-pt" data-a="mapa" aria-label="Fijar ${esc(etiqueta(cual, i))} en el mapa">
          <span class="pdl-ico" aria-hidden="true">${icono(cual, p)}</span>
          <span class="pdl-txt"><b>${esc(etiqueta(cual, i))}</b>${t || det ? `<small>${esc(t + det)}</small>` : ""}</span>
          <span class="pdl-est ${est[0]}">${est[1]}</span>
        </button>
        ${cual === "retiro" ? `<input data-f="producto" maxlength="120" autocomplete="off" placeholder="Producto a retirar aquí (ej. 2 pizzas medianas)" aria-label="Producto a retirar en ${esc(etiqueta(cual, i))}" value="${esc(p.producto)}">` : ""}
      </div>`;
    };
    el("pdLista").innerHTML = retirosForm.map((p, i) => fila("retiro", i, p)).join("") + entregasForm.map((p, i) => fila("entrega", i, p)).join("");
  }
  function añadir(cual) { lista(cual).push(cual === "retiro" ? nuevoRetiro() : nuevaEntrega()); pintarLugares(); return lista(cual).length - 1; }

  const norm = (x) => String(x || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
  function coincidencias(v) {
    const q = norm(v); if (!q) return [];
    const ts = q.split(/\s+/), validos = Object.entries(lugares).filter(([, l]) => l && l.nombre && typeof l.lat === "number");
    const porNombre = (a, b) => a[1].nombre.localeCompare(b[1].nombre, "es", { sensitivity: "base" });
    const empieza = validos.filter(([, l]) => norm(l.nombre).startsWith(q)).sort(porNombre);
    const resto = validos.filter(([id, l]) => !empieza.some((e) => e[0] === id) && (() => { const pal = norm(l.nombre).split(/\s+/); return ts.every((t) => pal.some((w) => w.startsWith(t))); })()).sort(porNombre);
    return empieza.concat(resto).slice(0, 12);
  }
  function mostrarSug(box, v) {
    if (!box) return;
    const q = norm(v), l = coincidencias(v);
    if (!l.length) { box.classList.add("oculto"); box.innerHTML = ""; return; }
    const nombreHtml = (n) => {
      const k = String(v || "").trim().length;
      return k && norm(n.slice(0, k)) === q ? `<b>${esc(n.slice(0, k))}</b>${esc(n.slice(k))}` : esc(n);
    };
    box.innerHTML = l.map(([id, x]) => `<button type="button" class="pdm-burb" data-lid="${esc(id)}"><span>${esc(x.icono || "🏪")}</span><span class="pdm-bn">${nombreHtml(x.nombre)}</span>${x.dir ? `<small>${esc(x.dir)}</small>` : ""}</button>`).join("");
    box.classList.remove("oculto");
    box.scrollTop = 0;
  }

  const fmtKm = (m) => (m / 1000).toFixed(1) + " km";
  const fmtEta = (s) => { const mi = Math.max(1, Math.round(s / 60)); return mi >= 60 ? Math.floor(mi / 60) + " h " + (mi % 60) + " min" : mi + " min"; };
  function puntosForm() {
    const l = [];
    retirosForm.forEach((p, i) => l.push({ cual: "retiro", i, p }));
    entregasForm.forEach((p, i) => l.push({ cual: "entrega", i, p }));
    return l;
  }
  function cerrarMapaForm() {
    if (!ovl) return false;
    try { ovl.m.remove(); } catch (_) {}
    ovl.div.remove(); ovl = null;
    pintarLugares();
    return true;
  }
  function abrirMapaForm(cual, i) {
    cerrarMapaForm();
    const div = document.createElement("div");
    div.className = "pdm";
    div.innerHTML = `<div id="pdOvlMapa" class="pdm-mapa"></div>
      <div class="pdm-top">
        <div class="pdm-top-fila"><button type="button" class="pdm-x" aria-label="Cerrar mapa">✕</button><div class="pdm-tabs" id="pdmTabs"></div></div>
        <div class="pdm-chips oculto" id="pdmSub"></div>
      </div>
      <div class="pdm-panel">
        <div class="pdm-info" id="pdOvlInfo"></div>
        <div class="pdm-ed-t" id="pdmEdT"></div>
        <input id="pdmDir" maxlength="160" autocomplete="off" aria-label="Dirección (opcional)">
        <div id="pdmSug" class="pdm-sug oculto"></div>
        <div id="pdmDet" class="pdm-det oculto">
          <div class="pdm-seg" id="pdmTipo"><button type="button" data-t="entrega">🏠 Otra entrega</button><button type="button" data-t="cobro">💵 Lugar de cobro</button></div>
          <input id="pdmNota" maxlength="140" autocomplete="off" placeholder="Detalle para el repartidor (ej. cobrar C$350 en efectivo)" aria-label="Detalle para el repartidor">
        </div>
        <button type="button" id="pdmAdd" class="pdm-add"></button>
        <div class="pdm-fila2"><button type="button" id="pdmQuitar" class="pdm-quitar"></button><button type="button" class="pdm-ok">Listo</button></div>
      </div>`;
    document.body.appendChild(div);
    const g = (id) => div.querySelector("#" + id);
    const m = L.map(g("pdOvlMapa"), { zoomControl: false }).setView(mapa ? mapa.getCenter() : [12.5700, -87.1311], mapa ? Math.max(mapa.getZoom(), 13) : 14);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(m);
    const idx = Math.min(Math.max(+i || 0, 0), lista(cual).length - 1);
    ovl = { div, m, capa: L.layerGroup().addTo(m), rutaCapa: L.layerGroup().addTo(m), activo: { cual, i: idx }, ult: { retiro: 0, entrega: 0 }, seq: 0 };
    ovl.ult[cual] = idx;
    const info = (t) => { const e = g("pdOvlInfo"); if (e) e.innerHTML = t; };
    const act = () => lista(ovl.activo.cual)[ovl.activo.i];
    const ir = (c, k) => { ovl.activo = { cual: c, i: k }; ovl.ult[c] = k; };

    function titulo() { 
      const a = ovl.activo, p = act(), extra = a.cual === "entrega" && a.i > 0;
      g("pdmEdT").textContent = `${icono(a.cual, p)} ${etiqueta(a.cual, a.i)} · ` + (okLL(p.ll) ? "ubicación fijada (toca el mapa para moverla)" : "toca el mapa para fijar la ubicación");
      g("pdmDir").placeholder = a.cual === "retiro" ? "Dirección o negocio de retiro (opcional)" : esCobro(a.cual, p) ? "Dirección del lugar de cobro (opcional)" : "Dirección de entrega (opcional)";
      g("pdmAdd").textContent = a.cual === "retiro" ? "➕ Otro retiro" : "➕ Otra entrega o cobro";
      g("pdmQuitar").textContent = a.i > 0 ? `🗑 Quitar ${etiqueta(a.cual, a.i)}` : "🗑 Cancelar ubicación y dirección";
      g("pdmDet").classList.toggle("oculto", !extra);
      g("pdmTipo").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.t === (p.tipo === "cobro" ? "cobro" : "entrega")));
    }
    function cargarEditor() {
      titulo(); const p = act();
      g("pdmDir").value = p.texto; g("pdmNota").value = p.nota || "";
      g("pdmSug").classList.add("oculto"); g("pdmSug").innerHTML = "";
    }
    async function trazar(encuadrar) {
      const mio = ovl, seq = ++mio.seq;
      mio.rutaCapa.clearLayers();
      const pts = puntosForm().filter((q) => okLL(q.p.ll)).map((q) => q.p.ll);
      if (pts.length < 2) {
        if (pts.length === 1 && encuadrar) m.setView([pts[0].lat, pts[0].lng], 16);
        return info("Fija al menos un retiro y una entrega para ver la ruta, la distancia y el tiempo.");
      }
      info("Calculando ruta por calles…");
      let dist = 0, dur = 0;
      for (let k = 0; k < pts.length - 1; k++) {
        let r = null;
        try { r = await O.rutaCalles({ lat: pts[k].lat, lng: pts[k].lng }, { lat: pts[k + 1].lat, lng: pts[k + 1].lng }); } catch (_) {}
        if (ovl !== mio || seq !== mio.seq) return;
        if (!r) return info("No se pudo calcular la ruta por calles. Cambia un punto o intenta de nuevo.");
        dist += r.dist; dur += r.dur;
        L.polyline([[pts[k].lat, pts[k].lng], ...r.pts, [pts[k + 1].lat, pts[k + 1].lng]], { color: "#0A86C9", weight: 6, opacity: .9 }).addTo(mio.rutaCapa);
      }
      info(`🛣 <b>${fmtKm(dist)}</b> · ⏱ ETA <b>≈ ${fmtEta(dur)}</b>`);
      if (encuadrar) m.fitBounds(L.latLngBounds(pts.map((p) => [p.lat, p.lng])), { padding: [110, 90], maxZoom: 17 });
    }
    function dibujar(encuadrar) {
      ovl.capa.clearLayers();
      const ps = puntosForm(), a = ovl.activo, l = lista(a.cual);
      g("pdmTabs").innerHTML = ["retiro", "entrega"].map((c) => {
        const arr = lista(c);
        return `<button type="button" data-g="${c}" class="${a.cual === c ? "on" : ""}">${c === "retiro" ? "📦 Retiro" : "🏠 Entrega"}${arr.length > 1 ? " (" + arr.length + ")" : ""}${arr.every((p) => okLL(p.ll)) ? " ✓" : ""}</button>`;
      }).join("");
      g("pdmSub").classList.toggle("oculto", l.length < 2);
      g("pdmSub").innerHTML = l.map((p, k) => `<button type="button" data-i="${k}" class="${k === a.i ? "on" : ""}">${icono(a.cual, p)} ${esc(etiqueta(a.cual, k))}${okLL(p.ll) ? " ✓" : ""}</button>`).join("");
      ps.forEach((q) => { 
        if (okLL(q.p.ll)) L.marker([q.p.ll.lat, q.p.ll.lng], { icon: O.pinIcono(q.cual, icono(q.cual, q.p)), opacity: q.cual === a.cual ? 1 : .4, zIndexOffset: q.cual === a.cual && q.i === a.i ? 800 : 0 }).addTo(ovl.capa);
      });
      titulo();
      trazar(encuadrar);
    }
    const mas = (c) => { const n = añadir(c); ir(c, n); cargarEditor(); dibujar(false); };

    g("pdmTabs").onclick = (e) => { 
      const b = e.target.closest("button[data-g]"); if (!b) return;
      const c = b.dataset.g; ir(c, Math.min(ovl.ult[c], lista(c).length - 1));
      cargarEditor(); dibujar(false);
      const p = act(); if (okLL(p.ll)) m.panTo([p.ll.lat, p.ll.lng]);
    };
    g("pdmSub").onclick = (e) => { 
      const b = e.target.closest("button[data-i]"); if (!b) return;
      ir(ovl.activo.cual, +b.dataset.i);
      cargarEditor(); dibujar(false);
      const p = act(); if (okLL(p.ll)) m.panTo([p.ll.lat, p.ll.lng]);
    };
    m.on("click", (e) => { 
      const p = act(); p.ll = { lat: +e.latlng.lat.toFixed(6), lng: +e.latlng.lng.toFixed(6) }; p.auto = false;
      dibujar(false);
    });
    g("pdmDir").addEventListener("input", (e) => { 
      const p = act(), v = e.target.value; p.texto = v;
      const hit = hitLugar(v);
      if (hit) { p.ll = { lat: hit.lat, lng: hit.lng }; p.auto = true; mostrarSug(g("pdmSug"), ""); dibujar(false); m.setView([hit.lat, hit.lng], Math.max(m.getZoom(), 16)); return; }
      if (p.auto) { p.ll = null; p.auto = false; dibujar(false); } 
      mostrarSug(g("pdmSug"), v);
    });
    g("pdmDir").addEventListener("focus", () => { const p = act(); if (!okLL(p.ll) && p.texto.trim()) mostrarSug(g("pdmSug"), p.texto); });
    g("pdmSug").onclick = (e) => {
      const b = e.target.closest("button[data-lid]"), l = b && lugares[b.dataset.lid]; if (!l) return;
      const p = act(); p.texto = l.nombre; p.ll = { lat: l.lat, lng: l.lng }; p.auto = true;
      g("pdmDir").value = l.nombre; mostrarSug(g("pdmSug"), "");
      dibujar(false); m.setView([l.lat, l.lng], Math.max(m.getZoom(), 16));
    };
    g("pdmTipo").onclick = (e) => { 
      const b = e.target.closest("button[data-t]"); if (!b) return;
      act().tipo = b.dataset.t === "cobro" ? "cobro" : "entrega";
      dibujar(false);
    };
    g("pdmNota").addEventListener("input", (e) => { act().nota = e.target.value; });
    g("pdmQuitar").onclick = () => { 
      const a = ovl.activo, arr = lista(a.cual);
      if (a.i > 0) { arr.splice(a.i, 1); ir(a.cual, a.i - 1); }
      else { const p = arr[0]; p.ll = null; p.texto = ""; p.auto = false; if (a.cual === "entrega") { p.tipo = "entrega"; p.nota = ""; } }
      cargarEditor(); dibujar(false);
    };
    g("pdmAdd").onclick = () => mas(ovl.activo.cual);
    div.querySelector(".pdm-x").onclick = cerrarMapaForm;
    div.querySelector(".pdm-ok").onclick = cerrarMapaForm;
    cargarEditor();
    setTimeout(() => { if (ovl && ovl.m === m) { m.invalidateSize(); dibujar(true); } }, 80);
  }

  /* FASE 2 · el selector directo y los botones de modo ya no existen: la asignación se elige en un modal al crear el pedido */
  function pintarSelectorReg() {}
  function modoAsignacion(m) { modoAsig = m; pintarTotalDelivery(); }

  const n2 = (v) => { const x = parseFloat(v); return isFinite(x) && x > 0 ? Math.round(x * 100) / 100 : 0; };
  function ivaBaseAuto(d) { if (d >= 35 && d < 200) return 7; if (d >= 200 && d <= 300) return 14; return 0; }
  function totalForm() {
    const reg = modoAsig === "registrado", d = n2(el("pdDelivery").value);
    const base = reg ? n2(el("pdIvaBase").value) : 0, extra = reg ? n2(el("pdIvaExtra").value) : 0, iva = n2(base + extra);
    return { d, base, extra, iva, total: n2(d + iva) };
  }
  function pintarTotalDelivery() {
    const t = totalForm(), partes = [t.d.toFixed(2)];
    if (t.base) partes.push(`${t.base.toFixed(2)} IVA`);
    if (t.extra) partes.push(`${t.extra.toFixed(2)} extra`);
    el("pdTotalDel").innerHTML = `<span>Total general<small>${t.d || t.iva ? partes.join(" + ") : "Escribe el delivery: el IVA base se calcula solo"}</small></span><b>${O.money(t.total)}</b>`;
  }
  function alEscribirDelivery() { 
    const raw = el("pdDelivery").value;
    el("pdIvaBase").value = raw === "" ? "" : String(ivaBaseAuto(n2(raw)));
    pintarTotalDelivery();
  }

  function aviso(txt, tipo = "") {
    const m = el("pdMsg"); if (!m) return;
    avisoToken = null;
    m.textContent = txt || ""; m.className = "estado " + tipo + (txt ? "" : " oculto");
    if (txt && m.scrollIntoView) m.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  async function crearPedido(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    if (creando) return;
    const falla = (t) => { aviso(t, "error"); toast(t); };
    aviso("");
    const cliente = el("pdCliente").value.trim();
    const ll2 = (p) => (okLL(p.ll) ? { lat: p.ll.lat, lng: p.ll.lng } : {});
    const retiros = retirosForm.filter(tieneLugar).map((r) => Object.assign({ texto: textoPunto(r), producto: (r.producto || "").trim() }, ll2(r)));
    const entregas = entregasForm.filter(tieneLugar).map((p) => Object.assign({ texto: textoPunto(p), tipo: p.tipo === "cobro" ? "cobro" : "entrega", nota: (p.nota || "").trim() }, ll2(p)));
    if (!cliente) return falla("Escribe el nombre del cliente.");
    if (!retiros.length || !entregas.length) return falla("Fija al menos un lugar de retiro y uno de entrega (toca 📍 y elígelos en el mapa).");
    const principal = { texto: entregas[0].texto }; if (typeof entregas[0].lat === "number") { principal.lat = entregas[0].lat; principal.lng = entregas[0].lng; }
    const extras = entregas.slice(1);
    const linea = (x, n) => `${x.tipo === "cobro" ? "💵 Lugar de cobro" : "🏠 Entrega"} ${n}: ${x.texto}${x.nota ? " — " + x.nota : ""}${typeof x.lat === "number" ? " https://www.google.com/maps?q=" + x.lat + "," + x.lng : ""}`;
    const lineas = extras.map((x, k) => linea(x, k + 2));
    if (entregas[0].tipo === "cobro" || entregas[0].nota) lineas.unshift(linea(entregas[0], 1));
    const paquete = [el("pdPaquete").value.trim()].concat(lineas).filter(Boolean).join("\n");
    modoAsig = "registrado"; pintarTotalDelivery();
    pedirAsignacion({ cliente, paquete, retiros, extras, principal });
  }

  /* FASE 2 · Modal de asignación: repartidor registrado (con foto) o enlace de invitado */
  function avatarRep(uid) {
    const f = typeof fotosCache !== "undefined" ? fotosCache[uid] : null;
    return f && typeof f === "string" && f.indexOf("data:image/") === 0
      ? `<span class="as-av con-foto" style="background-image:url('${f}')"></span>`
      : `<span class="as-av">${typeof RIDER_SVG !== "undefined" ? RIDER_SVG : "🛵"}</span>`;
  }
  /* ===== ASISTENTE «Crear pedido paso a paso»: una ventana por pregunta (retiro normal o mandado de compras) ===== */
  function nuevoAswDatos() { return { modo: null, lugar: "mercado", items: [], neg: 0 }; }   // items: [{ t, n }] · n = índice del negocio donde se compra
  let aswDatos = nuevoAswDatos();
  let asw = null;   // { div, paso, idx:{retiro,entrega}, m, capa, seq, rutaKey, rutaTxt, rutaM }
  const ASW_TIT = { cliente: "Cliente", tipo: "Tipo de pedido", lista: "Lista de compras", donde: "Dónde comprar", retiro: "Dónde retiro", asignar: "Artículos por negocio", producto: "Qué retiro", entrega: "Dónde entrego", extras: "Notas y paradas", precio: "Precio del delivery", resumen: "Revisar y crear" };
  const ASW_EXTRAS = ["💵 Cobrar en efectivo al entregar", "🧊 Frágil, llevar con cuidado", "📞 Llamar al cliente al llegar", "⚡ Urgente"];
  const ASW_PRECIOS = [35, 45, 55, 65, 75, 85, 95, 100];   // el IVA base se suma solo al poner el precio (ver ivaBaseAuto: 35 → 7 de IVA)
  const aswMsg = { cliente: "Escribe el nombre del cliente.", tipo: "Elige el tipo de pedido.", lista: "Escribe o pega al menos un artículo.", retiro: "Elige dónde se retira: busca el negocio o toca el mapa.", entrega: "Elige dónde se entrega: busca la dirección o toca el mapa." };

  function aswPasos() {
    const ini = ["cliente", "tipo"];
    if (aswDatos.modo === "mandado") return ini.concat(["lista", "donde", "retiro"], aswDatos.lugar === "varios" ? ["asignar"] : [], ["entrega", "extras", "precio", "resumen"]);
    return ini.concat(["retiro", "producto", "entrega", "extras", "precio", "resumen"]);
  }
  const aswPaso = () => aswPasos()[asw.paso] || "cliente";
  const aswMandado = () => aswDatos.modo === "mandado";
  const aswEt = (cual, i) => (cual === "retiro" && aswMandado() ? (aswDatos.lugar === "varios" ? "Negocio " + (i + 1) : "Mercado") : etiqueta(cual, i));
  const aswQ = (id) => (asw ? asw.div.querySelector("#" + id) : null);

  function aswParseLista(txt) {
    return String(txt || "").split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-•*·▪●]|\d{1,2}[.)])\s*/, "").trim()).filter(Boolean).slice(0, 80);
  }
  function aswSetItems(txt) {
    const prev = {}; aswDatos.items.forEach((x) => { prev[x.t] = x.n; });
    aswDatos.items = aswParseLista(txt).map((t) => { const k = t.slice(0, 100); return { t: k, n: prev[k] != null ? prev[k] : null }; });
  }
  const aswListaTexto = () => aswDatos.items.map((x) => "• " + x.t).join("\n");
  /* Mandado: el producto de cada retiro = los artículos asignados a ese negocio (en «mercado» va todo al único lugar) */
  function aswSyncProductos() {
    if (!aswMandado()) return;
    const varios = aswDatos.lugar === "varios";
    retirosForm.forEach((r, i) => { if (varios || i === 0) r.producto = aswDatos.items.filter((x) => (varios ? x.n === i : true)).map((x) => x.t).join(", ").slice(0, 600); });
  }

  function limpiarMapaAsw() { if (asw && asw.m) { try { asw.m.remove(); } catch (_) {} asw.m = null; asw.capa = null; } }
  function cerrarAsistente() { if (!asw) return; limpiarMapaAsw(); asw.div.remove(); asw = null; }
  function aswValido(paso) {
    if (paso === "cliente") return !!el("pdCliente").value.trim();
    if (paso === "tipo") return !!aswDatos.modo;
    if (paso === "lista") return aswDatos.items.length > 0;
    if (paso === "retiro") return retirosForm.some(tieneLugar);
    if (paso === "entrega") return entregasForm.some(tieneLugar);
    return true;
  }

  function abrirAsistente(paso) {
    cerrarAsistente(); cerrarMapaForm();
    const div = document.createElement("div");
    div.className = "asw";
    div.innerHTML = `<div class="asw-caja" role="dialog" aria-modal="true" aria-label="Crear pedido paso a paso">
      <div class="asw-top"><button type="button" class="asw-x" data-w="cerrar" aria-label="Cerrar (se guarda el borrador)">✕</button>
        <div class="asw-prog"><div class="asw-tit" id="aswTit"></div><div class="asw-barra"><i id="aswBarra"></i></div></div></div>
      <div class="asw-cuerpo" id="aswCuerpo"></div>
      <div class="asw-pie"><button type="button" class="asw-atras" data-w="atras">‹ Atrás</button><button type="button" class="asw-sig" id="aswSig" data-w="sig">Siguiente ›</button></div>
    </div>`;
    document.body.appendChild(div);
    asw = { div, paso: 0, idx: { retiro: 0, entrega: 0 }, m: null, capa: null, seq: 0, rutaKey: "", rutaTxt: "", rutaM: 0 };
    div.addEventListener("click", aswClick);
    div.addEventListener("input", aswInput);
    div.addEventListener("keydown", aswKey);
    aswIr(typeof paso === "number" ? paso : 0);
  }
  function aswIr(n) {
    if (!asw) return;
    limpiarMapaAsw(); aswSyncProductos();
    asw.paso = Math.max(0, Math.min(aswPasos().length - 1, n));
    aswPintar();
    const c = aswQ("aswCuerpo"); if (c) c.scrollTop = 0;
  }

  function aswRepintar() { const c = aswQ("aswCuerpo"), sc = c ? c.scrollTop : 0; aswPintar(); if (c) c.scrollTop = sc; }   // repinta sin saltar al inicio de la lista
  function aswTotalHtml() {
    const t = totalForm(), partes = [t.d.toFixed(2)];
    if (t.base) partes.push(`${t.base.toFixed(2)} IVA`);
    if (t.extra) partes.push(`${t.extra.toFixed(2)} extra`);
    return `<span>Total general<small>${t.d || t.iva ? partes.join(" + ") : "Escribe el delivery: el IVA base se suma solo"}</small></span><b>${esc(O.money(t.total))}</b>`;
  }
  const aswCard = (w, v, ico, tit, sub, on) => `<button type="button" class="asw-card${on ? " on" : ""}" data-w="${w}" data-v="${v}"><span class="asw-card-ico">${ico}</span><span class="asw-card-tx"><b>${tit}</b><small>${sub}</small></span><span class="asw-card-ch">›</span></button>`;

  function aswPintar() {
    const pasos = aswPasos(), p = aswPaso(), c = aswQ("aswCuerpo");
    aswQ("aswTit").textContent = `Paso ${asw.paso + 1} de ${pasos.length} · ${ASW_TIT[p]}`;
    aswQ("aswBarra").style.width = ((asw.paso + 1) / pasos.length * 100) + "%";
    asw.div.querySelector(".asw-atras").style.visibility = asw.paso === 0 ? "hidden" : "visible";
    aswQ("aswSig").textContent = p === "resumen" ? "✅ Crear pedido" : "Siguiente ›";
    if (p === "cliente") {
      c.innerHTML = `<h3>¿Para quién es el pedido?</h3><p class="asw-ayuda">Nombre del cliente que recibe. Presiona Intro para continuar.</p>
        <div class="asw-buscar"><span>👤</span><input id="aswCliente" maxlength="60" autocomplete="off" enterkeyhint="next" placeholder="Nombre del cliente" value="${esc(el("pdCliente").value)}"></div>`;
      setTimeout(() => { const i = aswQ("aswCliente"); if (i) i.focus(); }, 60);
    } else if (p === "tipo") {
      c.innerHTML = `<h3>¿Qué tipo de pedido es?</h3><p class="asw-ayuda">Pedido para <b>${esc(el("pdCliente").value.trim() || "el cliente")}</b>.</p>
        <div class="asw-cards">${aswCard("modo", "retiro", "📦", "Retiro y entrega", "Recoger algo en un lugar y llevarlo al cliente", aswDatos.modo === "retiro")}${aswCard("modo", "mandado", "🛒", "Mandado / compras", "Comprar varios artículos en el mercado o en varios negocios", aswDatos.modo === "mandado")}</div>`;
    } else if (p === "lista") {
      c.innerHTML = `<h3>Lista de compras</h3><p class="asw-ayuda">Escribe un artículo por línea o pega la lista que mandó el cliente. Aquí Intro hace una línea nueva.</p>
        <textarea id="aswLista" rows="10" placeholder="Ej.:\n2 libras de arroz\n1 aceite\nHuevos x12">${esc(aswDatos.items.map((x) => x.t).join("\n"))}</textarea>
        <div class="asw-fila2"><button type="button" class="asw-lin" data-w="pegar">📋 Pegar lista</button><span class="asw-cont" id="aswCont">${aswDatos.items.length} artículo(s)</span></div>`;
      setTimeout(() => { const i = aswQ("aswLista"); if (i && !i.value) i.focus(); }, 60);
    } else if (p === "donde") {
      c.innerHTML = `<h3>¿Dónde se hacen las compras?</h3><p class="asw-ayuda">Elige una opción para continuar.</p>
        <div class="asw-cards">${aswCard("lugar", "mercado", "🏬", "Mercado o un solo lugar", "Todos los artículos se compran en el mismo sitio", aswDatos.lugar === "mercado")}${aswCard("lugar", "varios", "🏪", "Varios negocios", "Cada artículo se compra en el negocio que le toque", aswDatos.lugar === "varios")}</div>`;
    } else if (p === "retiro" || p === "entrega") aswPintarMapa(p);
    else if (p === "asignar") {
      const negs = retirosForm.map((r, i) => ({ r, i })).filter((x) => tieneLugar(x.r));
      if (!negs.some((x) => x.i === aswDatos.neg)) aswDatos.neg = negs.length ? negs[0].i : 0;
      const sin = aswDatos.items.filter((x) => x.n == null).length;
      c.innerHTML = `<h3>¿Qué se compra en cada negocio?</h3><p class="asw-ayuda">Elige un negocio y toca los artículos que se compran allí.</p>
        <div class="asw-chips">${negs.map((x) => `<button type="button" data-w="neg" data-i="${x.i}" class="${x.i === aswDatos.neg ? "on" : ""}">🏪 ${esc(aswEt("retiro", x.i))} · ${esc(cortar(textoPunto(x.r), 18))}</button>`).join("")}</div>
        <div class="asw-items">${aswDatos.items.map((x, k) => `<button type="button" data-w="item" data-k="${k}" class="asw-item${x.n === aswDatos.neg ? " on" : x.n != null ? " otro" : ""}"><span>${esc(x.t)}</span><em>${x.n == null ? "Sin asignar" : esc(aswEt("retiro", x.n))}</em></button>`).join("")}</div>
        ${sin ? `<button type="button" class="asw-lin" data-w="todos">Asignar los ${sin} pendientes a ${esc(aswEt("retiro", aswDatos.neg))}</button>` : `<p class="asw-ok">✓ Todos los artículos tienen negocio.</p>`}`;
    } else if (p === "producto") {
      const lis = retirosForm.map((r, i) => ({ r, i })).filter((x) => tieneLugar(x.r));
      c.innerHTML = `<h3>¿Qué se retira?</h3><p class="asw-ayuda">Describe el producto de cada retiro (ej. 2 pizzas medianas). Es opcional.</p>` +
        (lis.length ? lis.map((x) => `<label class="asw-campo"><b>${icono("retiro", x.r)} ${esc(etiqueta("retiro", x.i))}</b><small>${esc(textoPunto(x.r))}</small><input data-prod="${x.i}" maxlength="120" autocomplete="off" enterkeyhint="next" placeholder="Producto a retirar aquí" value="${esc(x.r.producto)}"></label>`).join("")
          : `<p class="asw-vacio">Aún no hay lugar de retiro. Vuelve atrás y elígelo.</p>`);
    } else if (p === "extras") {
      c.innerHTML = `<h3>Notas y paradas extra</h3><p class="asw-ayuda">Indicaciones para el repartidor y paradas adicionales. Todo es opcional.</p>
        <textarea id="aswPaq" rows="3" maxlength="400" placeholder="Qué lleva, tamaño, indicaciones…">${esc(el("pdPaquete").value)}</textarea>
        <div class="asw-chips asw-chips-txt">${ASW_EXTRAS.map((t) => `<button type="button" data-w="txt" data-t="${esc(t)}">${esc(t)}</button>`).join("")}</div>
        <div class="asw-sec">Paradas adicionales</div>
        <div class="asw-trio"><button type="button" data-w="mas" data-k="retiro"><span>📦</span>Otro retiro</button><button type="button" data-w="mas" data-k="entrega"><span>🏠</span>Otra entrega</button><button type="button" data-w="mas" data-k="cobro"><span>💵</span>Lugar de cobro</button></div>
        <p class="asw-ayuda">${retirosForm.filter(tieneLugar).length} retiro(s) · ${entregasForm.filter(tieneLugar).length} entrega(s) hasta ahora.</p>`;
    } else if (p === "precio") {
      c.innerHTML = `<h3>¿Cuánto cobra el delivery?</h3><p class="asw-ayuda">Al poner el precio se suma el IVA automáticamente (C$ 35 → 7 de IVA); puedes editarlo.</p>
        <div class="asw-ruta" id="aswRuta">${esc(asw.rutaTxt || "Calculando ruta…")}</div>
        <div id="aswSugP"></div>
        <label class="asw-campo"><b>Delivery (C$)</b><input id="aswDel" type="number" inputmode="decimal" min="0" step="0.01" enterkeyhint="next" placeholder="C$ 0.00" value="${esc(el("pdDelivery").value)}"></label>
        <div class="asw-pchips" id="aswPChips">${ASW_PRECIOS.map((v) => `<button type="button" data-w="precio" data-v="${v}">${v}</button>`).join("")}</div>
        <div class="asw-dos"><label class="asw-campo"><b>IVA base</b><input id="aswIvaB" type="number" inputmode="decimal" min="0" step="0.01" placeholder="Auto" value="${esc(el("pdIvaBase").value)}"></label>
          <label class="asw-campo"><b>IVA extra</b><input id="aswIvaX" type="number" inputmode="decimal" min="0" step="0.01" placeholder="0" value="${esc(el("pdIvaExtra").value)}"></label></div>
        <div class="asw-total" id="aswTotal">${aswTotalHtml()}</div>`;
      if (el("pdDelivery").value !== "" && el("pdIvaBase").value === "") alEscribirDelivery();   // IVA automático según el precio
      aswMarcarPrecio(); aswPintarSug(); aswCalcularRuta();
    } else {
      const t = totalForm();
      const fila = (ico, titulo, sub, ir, aviso) => `<div class="asw-fila"><span class="asw-ico">${ico}</span><div class="asw-fd"><b>${esc(titulo)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}${aviso ? `<small class="asw-aviso">${esc(aviso)}</small>` : ""}</div><button type="button" data-w="go" data-p="${Math.max(0, aswPasos().indexOf(ir))}">Editar</button></div>`;
      const rs = retirosForm.filter(tieneLugar), es = entregasForm.filter(tieneLugar), paq = el("pdPaquete").value.trim();
      c.innerHTML = `<h3>Revisa y crea el pedido</h3><div class="asw-res">`
        + fila("👤", el("pdCliente").value.trim() || "Sin nombre", aswMandado() ? "Cliente · 🛒 Mandado de compras" : "Cliente · Retiro y entrega", "cliente", el("pdCliente").value.trim() ? "" : "Falta el nombre")
        + (aswMandado() ? fila("🛒", aswDatos.items.length + " artículo(s) en la lista", aswDatos.items.slice(0, 4).map((x) => x.t).join(", ") + (aswDatos.items.length > 4 ? "…" : ""), "lista", "") : "")
        + rs.map((r, i) => fila(aswMandado() ? "🛒" : "📦", (rs.length > 1 ? aswEt("retiro", i) + ": " : (aswMandado() ? "Compra: " : "Retiro: ")) + textoPunto(r), (r.producto || "").trim() || (aswMandado() ? "" : "Sin producto indicado"), aswMandado() && aswDatos.lugar === "varios" ? "asignar" : (aswMandado() ? "retiro" : "producto"), okLL(r.ll) ? "" : "Solo dirección: sin ubicación en el mapa")).join("")
        + es.map((r, i) => fila(r.tipo === "cobro" ? "💵" : "🏠", (r.tipo === "cobro" ? "Cobro " : es.length > 1 ? "Entrega " + (i + 1) + ": " : "Entrega: ") + textoPunto(r), (r.nota || "").trim(), "entrega", okLL(r.ll) ? "" : "Solo dirección: sin ubicación en el mapa")).join("")
        + (paq ? fila("📝", paq, "Notas", "extras", "") : "")
        + fila("🛵", t.d ? "Delivery " + O.money(t.d) : "Delivery sin precio", t.iva ? "IVA " + O.money(t.iva) : "", "precio", t.d ? "" : "Falta el precio del delivery")
        + `</div><div class="asw-total">${aswTotalHtml()}</div><p class="asw-ayuda">Al crear, eliges: repartidor registrado, enlace de invitado o dejarlo en espera.</p>`;
    }
  }

  function aswPintarMapa(cual) {
    const c = aswQ("aswCuerpo"), arr = lista(cual);
    asw.idx[cual] = Math.min(Math.max(asw.idx[cual], 0), arr.length - 1);
    const i = asw.idx[cual], pt = arr[i], extra = cual === "entrega" && i > 0, mand = cual === "retiro" && aswMandado(), unico = mand && aswDatos.lugar !== "varios";
    const chips = arr.map((q, k) => `<button type="button" data-w="chip" data-i="${k}" class="${k === i ? "on" : ""}">${icono(cual, q)} ${esc(aswEt(cual, k))}${okLL(q.ll) ? " ✓" : ""}</button>`).join("");
    const mas = unico ? "" : cual === "retiro" ? `<button type="button" class="mas" data-w="mas" data-k="retiro">➕ ${mand ? "Otro negocio" : "Otro retiro"}</button>` : `<button type="button" class="mas" data-w="mas" data-k="entrega">➕ Otra entrega</button><button type="button" class="mas" data-w="mas" data-k="cobro">💵 Cobro</button>`;
    const titulo = cual === "retiro" ? (mand ? (unico ? "¿Dónde está el mercado?" : "¿En qué negocios compras?") : "¿Dónde se retira?") : "¿Dónde se entrega?";
    const ph = cual === "retiro" ? (mand ? (unico ? "Mercado o lugar de compra" : "Nombre del negocio o dirección") : "Negocio o dirección de retiro") : esCobro(cual, pt) ? "Dirección del lugar de cobro" : "Dirección de entrega";
    c.innerHTML = `<h3>${titulo}</h3>
      <div class="asw-buscar"><span>🔍</span><input id="aswDir" maxlength="160" autocomplete="off" enterkeyhint="next" placeholder="${ph}" value="${esc(pt.texto)}"></div>
      <div id="aswSug" class="pdm-sug oculto"></div>
      ${arr.length > 1 || mas ? `<div class="asw-chips">${chips}${mas}</div>` : ""}
      <div class="asw-mapa" id="aswMapa"></div>
      <div class="asw-info" id="aswInfo"></div>
      ${cual === "entrega" ? `${extra ? `<div class="asw-seg"><button type="button" data-w="tipo" data-t="entrega" class="${pt.tipo !== "cobro" ? "on" : ""}">🏠 Entrega</button><button type="button" data-w="tipo" data-t="cobro" class="${pt.tipo === "cobro" ? "on" : ""}">💵 Cobro</button></div>` : ""}<div class="asw-buscar"><span>📝</span><input id="aswNota" maxlength="140" autocomplete="off" enterkeyhint="next" placeholder="Detalle para el repartidor (opcional)" value="${esc(pt.nota || "")}"></div>` : ""}
      ${arr.length > 1 ? `<button type="button" class="asw-quitar" data-w="quitar">🗑 Quitar ${esc(aswEt(cual, i))}</button>` : ""}`;
    const otro = puntosForm().find((x) => okLL(x.p.ll));
    const centro = okLL(pt.ll) ? [pt.ll.lat, pt.ll.lng] : (otro ? [otro.p.ll.lat, otro.p.ll.lng] : (mapa ? [mapa.getCenter().lat, mapa.getCenter().lng] : [12.5700, -87.1311]));
    setTimeout(() => {
      if (!asw || !aswQ("aswMapa")) return;
      const m = L.map(aswQ("aswMapa"), { zoomControl: false }).setView(centro, okLL(pt.ll) ? 17 : (mapa ? Math.max(mapa.getZoom(), 13) : 14));
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(m);
      asw.m = m; asw.capa = L.layerGroup().addTo(m);
      m.on("click", (e) => { const q = lista(cual)[asw.idx[cual]]; q.ll = { lat: +e.latlng.lat.toFixed(6), lng: +e.latlng.lng.toFixed(6) }; q.auto = false; aswMarcar(cual); });
      aswMarcar(cual);
      m.invalidateSize();
    }, 60);
    aswInfoMapa(cual);
    if (!pt.texto && !okLL(pt.ll)) setTimeout(() => { const d = aswQ("aswDir"); if (d) d.focus(); }, 80);
  }
  function aswInfoMapa(cual) {
    const q = lista(cual)[asw.idx[cual]], inf = aswQ("aswInfo"); if (!inf || !q) return;
    inf.textContent = okLL(q.ll) ? "✓ Ubicación fijada. Toca otro punto del mapa para moverla." : "Busca el negocio arriba o toca el mapa para fijar la ubicación.";
    inf.classList.toggle("ok", okLL(q.ll));
  }
  function aswMarcar(cual) {
    if (!asw || !asw.capa) return;
    asw.capa.clearLayers();
    const act = asw.idx[cual];
    puntosForm().forEach((q) => { if (okLL(q.p.ll)) L.marker([q.p.ll.lat, q.p.ll.lng], { icon: O.pinIcono(q.cual, icono(q.cual, q.p)), opacity: q.cual === cual ? 1 : .45, zIndexOffset: q.cual === cual && q.i === act ? 800 : 0 }).addTo(asw.capa); });
    aswInfoMapa(cual);
    const chips = asw.div.querySelectorAll(".asw-chips button[data-w='chip']");
    lista(cual).forEach((q, k) => { if (chips[k]) chips[k].innerHTML = `${icono(cual, q)} ${esc(aswEt(cual, k))}${okLL(q.ll) ? " ✓" : ""}`; });
  }

  /* Sugerencia de precio según la distancia (solo orientativa: el admin decide) */
  function aswPrecioSugerido(m) {
    const km = m / 1000;
    for (const [tope, precio] of [[1.5, 35], [2.5, 45], [3.5, 65], [4.5, 75], [5.5, 85], [6.5, 95], [8, 100]]) if (km <= tope) return precio;
    return Math.min(500, Math.round((100 + (km - 8) * 12) / 5) * 5);
  }
  function aswPintarSug() {
    const box = aswQ("aswSugP"); if (!box) return;
    if (!asw.rutaM) { box.innerHTML = ""; return; }
    const v = aswPrecioSugerido(asw.rutaM);
    box.innerHTML = `<button type="button" class="asw-sugp" data-w="precio" data-v="${v}"><span>💡 Sugerido para ${(asw.rutaM / 1000).toFixed(1)} km</span><b>C$ ${v}</b><em>Aplicar</em></button>`;
  }
  function aswMarcarPrecio() {
    const v = n2((aswQ("aswDel") || {}).value);
    asw.div.querySelectorAll("#aswPChips button").forEach((b) => b.classList.toggle("on", v > 0 && +b.dataset.v === v));
  }
  async function aswCalcularRuta() {
    const pts = puntosForm().filter((q) => okLL(q.p.ll)).map((q) => q.p.ll), key = JSON.stringify(pts), est = aswQ("aswRuta");
    if (pts.length < 2) { asw.rutaM = 0; asw.rutaTxt = "Sin ubicaciones en el mapa para calcular distancia."; if (est) est.textContent = asw.rutaTxt; return aswPintarSug(); }
    if (asw.rutaKey === key && asw.rutaTxt) { if (est) est.textContent = asw.rutaTxt; return aswPintarSug(); }
    const mio = asw, seq = ++mio.seq; let dist = 0, dur = 0;
    for (let k = 0; k < pts.length - 1; k++) {
      let r = null; try { r = await O.rutaCalles({ lat: pts[k].lat, lng: pts[k].lng }, { lat: pts[k + 1].lat, lng: pts[k + 1].lng }); } catch (_) {}
      if (asw !== mio || seq !== mio.seq) return;
      if (!r) { mio.rutaM = 0; mio.rutaTxt = "No se pudo calcular la ruta por calles."; const e2 = aswQ("aswRuta"); if (e2) e2.textContent = mio.rutaTxt; return; }
      dist += r.dist; dur += r.dur;
    }
    mio.rutaKey = key; mio.rutaM = dist; mio.rutaTxt = `🛣 Ruta ${fmtKm(dist)} · ⏱ ≈ ${fmtEta(dur)}`;
    const e3 = aswQ("aswRuta"); if (e3) e3.textContent = mio.rutaTxt;
    aswPintarSug();
  }

  function aswInput(e) {
    const t = e.target, id = t.id;
    if (id === "aswCliente") el("pdCliente").value = t.value;
    else if (id === "aswPaq") el("pdPaquete").value = t.value;
    else if (id === "aswLista") { aswSetItems(t.value); const k = aswQ("aswCont"); if (k) k.textContent = aswDatos.items.length + " artículo(s)"; }
    else if (t.dataset && t.dataset.prod != null) { const r = retirosForm[+t.dataset.prod]; if (r) r.producto = t.value; }
    else if (id === "aswDir" || id === "aswNota") {
      const cual = aswPaso(), q = lista(cual)[asw.idx[cual]]; if (!q) return;
      if (id === "aswNota") { q.nota = t.value; return; }
      q.texto = t.value;
      const hit = hitLugar(t.value);
      if (hit) { q.ll = { lat: hit.lat, lng: hit.lng }; q.auto = true; mostrarSug(aswQ("aswSug"), ""); if (asw.m) asw.m.setView([hit.lat, hit.lng], Math.max(asw.m.getZoom(), 16)); aswMarcar(cual); return; }
      if (q.auto) { q.ll = null; q.auto = false; aswMarcar(cual); }
      mostrarSug(aswQ("aswSug"), t.value);
    } else if (id === "aswDel") { el("pdDelivery").value = t.value; alEscribirDelivery(); const b = aswQ("aswIvaB"); if (b) b.value = el("pdIvaBase").value; aswQ("aswTotal").innerHTML = aswTotalHtml(); aswMarcarPrecio(); }
    else if (id === "aswIvaB") { el("pdIvaBase").value = t.value; pintarTotalDelivery(); aswQ("aswTotal").innerHTML = aswTotalHtml(); }
    else if (id === "aswIvaX") { el("pdIvaExtra").value = t.value; pintarTotalDelivery(); aswQ("aswTotal").innerHTML = aswTotalHtml(); }
  }

  /* Intro = siguiente formulario (menos en la lista de compras, donde es salto de línea) */
  function aswKey(e) {
    if (e.key !== "Enter" || e.isComposing) return;
    const t = e.target, tag = t.tagName;
    if (tag === "BUTTON") return;
    if (tag === "TEXTAREA" && (t.id === "aswLista" || e.shiftKey)) return;
    e.preventDefault();
    if (t.dataset && t.dataset.prod != null) {   // varios productos: pasa al siguiente campo y, en el último, al siguiente paso
      const todos = Array.from(asw.div.querySelectorAll("[data-prod]")), k = todos.indexOf(t);
      if (k >= 0 && k < todos.length - 1) return todos[k + 1].focus();
    }
    if (t.id === "aswDir") {   // si hay sugerencias y aún no hay punto, Intro elige la primera
      const cual = aswPaso(), q = lista(cual)[asw.idx[cual]], sug = aswQ("aswSug");
      if (q && !okLL(q.ll) && sug && !sug.classList.contains("oculto")) { const b = sug.querySelector("button[data-lid]"); if (b) return b.click(); }
    }
    aswSiguiente();
  }

  function aswSiguiente() {
    const paso = aswPaso();
    if (!aswValido(paso)) return toast(aswMsg[paso] || "Completa este paso.");
    if (paso !== "resumen") return aswIr(asw.paso + 1);
    const pasos = aswPasos();
    if (!el("pdCliente").value.trim()) { toast(aswMsg.cliente); return aswIr(0); }
    if (!retirosForm.some(tieneLugar)) { toast(aswMsg.retiro); return aswIr(pasos.indexOf("retiro")); }
    if (!entregasForm.some(tieneLugar)) { toast(aswMsg.entrega); return aswIr(pasos.indexOf("entrega")); }
    aswSyncProductos();
    const pq = el("pdPaquete"), notas = pq.value;
    if (aswMandado() && aswDatos.items.length) pq.value = (notas.trim() ? notas.trim() + "\n" : "") + `🛒 Lista de compras (${aswDatos.items.length}):\n` + aswListaTexto();
    cerrarAsistente();
    crearPedido();   // lee el formulario de forma síncrona; luego se restauran las notas
    pq.value = notas;
  }

  function aswClick(e) {
    const sug = e.target.closest("button[data-lid]");
    if (sug) {
      const cual = aswPaso(), q = lista(cual)[asw.idx[cual]], l = lugares[sug.dataset.lid]; if (!q || !l) return;
      q.texto = l.nombre; q.ll = { lat: l.lat, lng: l.lng }; q.auto = true;
      aswQ("aswDir").value = l.nombre; mostrarSug(aswQ("aswSug"), "");
      if (asw.m) asw.m.setView([l.lat, l.lng], Math.max(asw.m.getZoom(), 16)); aswMarcar(cual); return;
    }
    const b = e.target.closest("button[data-w]"); if (!b) return;
    const w = b.dataset.w, paso = aswPaso();
    if (w === "cerrar") { cerrarAsistente(); toast("Borrador guardado. Toca “Crear pedido paso a paso” para continuar."); }
    else if (w === "atras") aswIr(asw.paso - 1);
    else if (w === "sig") aswSiguiente();
    else if (w === "modo") { aswDatos.modo = b.dataset.v === "mandado" ? "mandado" : "retiro"; aswIr(asw.paso + 1); }
    else if (w === "lugar") { aswDatos.lugar = b.dataset.v === "varios" ? "varios" : "mercado"; if (aswDatos.lugar === "mercado") { retirosForm.splice(1); asw.idx.retiro = 0; aswDatos.items.forEach((x) => { x.n = null; }); } aswIr(asw.paso + 1); }
    else if (w === "pegar") {
      const ta = aswQ("aswLista"); if (!ta) return;
      const poner = (t) => { ta.value = (ta.value.trim() ? ta.value.replace(/\s+$/, "") + "\n" : "") + String(t || "").trim(); aswInput({ target: ta }); };
      if (navigator.clipboard && navigator.clipboard.readText) navigator.clipboard.readText().then(poner).catch(() => { ta.focus(); toast("Mantén presionado en el cuadro y elige “Pegar”."); });
      else { ta.focus(); toast("Mantén presionado en el cuadro y elige “Pegar”."); }
    }
    else if (w === "neg") { aswDatos.neg = +b.dataset.i; aswRepintar(); }
    else if (w === "item") { const x = aswDatos.items[+b.dataset.k]; if (x) { x.n = x.n === aswDatos.neg ? null : aswDatos.neg; aswRepintar(); } }
    else if (w === "todos") { aswDatos.items.forEach((x) => { if (x.n == null) x.n = aswDatos.neg; }); aswRepintar(); }
    else if (w === "go") aswIr(+b.dataset.p);
    else if (w === "chip") { asw.idx[paso] = +b.dataset.i; aswIr(asw.paso); }
    else if (w === "mas") {
      const k = b.dataset.k, cual = k === "retiro" ? "retiro" : "entrega";
      const n = añadir(cual); if (k === "cobro") lista(cual)[n].tipo = "cobro";
      if (cual === "retiro" && aswMandado()) aswDatos.lugar = "varios";
      asw.idx[cual] = n; aswIr(aswPasos().indexOf(cual));
    }
    else if (w === "tipo") { const q = lista(paso)[asw.idx[paso]]; if (q) { q.tipo = b.dataset.t === "cobro" ? "cobro" : "entrega"; aswIr(asw.paso); } }
    else if (w === "quitar") { const arr = lista(paso), i = asw.idx[paso]; if (arr.length > 1) { arr.splice(i, 1); asw.idx[paso] = Math.max(0, i - 1); aswDatos.items.forEach((x) => { if (x.n === i) x.n = null; else if (x.n > i) x.n--; }); aswIr(asw.paso); } }
    else if (w === "txt") { const ta = aswQ("aswPaq"); if (ta) { ta.value = (ta.value.trim() ? ta.value.trim() + "\n" : "") + b.dataset.t; el("pdPaquete").value = ta.value; ta.focus(); } }
    else if (w === "precio") { const d = aswQ("aswDel"); if (d) { d.value = b.dataset.v; aswInput({ target: d }); } }
  }

  function pedirAsignacion(base) {
    const rango = { libre: 0, enRuta: 1, sinSenal: 2, desconectado: 3, sinDatos: 4 };
    const ids = Object.keys(registrados).sort((a, b) => (rango[estadoDe(a)] - rango[estadoDe(b)]) || nombreUid(a).localeCompare(nombreUid(b)));
    const tot = totalForm();
    modal(`<div class="as-caja"><h2>Asignar pedido</h2>
      <p class="ayuda">Cliente <b>${esc(base.cliente)}</b> · Total <b>${esc(O.money(tot.total))}</b></p>
      <div class="as-sec">🛵 Asignar a un repartidor registrado</div>
      <div class="as-lista" id="asLista">${ids.length ? ids.map((u) => {
        const r = registrados[u] && typeof registrados[u] === "object" ? registrados[u] : {}, [tx, cl] = ETIQUETA[estadoDe(u)];
        return `<button type="button" class="as-rep" data-uid="${esc(u)}">${avatarRep(u)}<span class="as-dat"><strong>${esc(nombreUid(u))}</strong><small>${esc(r.telefono ? "📱 +" + r.telefono : (r.email || "Sin datos de contacto"))}${viajeDe(u) ? " · con pedido" : ""}</small></span><span class="chip ${esc(cl)}">${esc(tx)}</span></button>`;
      }).join("") : '<p class="ayuda">Aún no hay repartidores registrados.</p>'}</div>
      <div class="as-o"><span>o</span></div>
      <button id="asInv" class="as-inv" type="button"><b>🔗 Crear enlace de invitado</b><small>Para un repartidor externo. Lo envías por WhatsApp o lo copias. El pedido va sin IVA.</small></button>
      <button id="asEspera" class="as-inv" type="button"><b>⏳ Dejar en espera</b><small>Crea el pedido sin repartidor. Después lo envías a un repartidor registrado o generas el enlace de invitado.</small></button>
      <button id="asNo" class="oscuro" type="button">Cancelar</button></div>`);
    el("asNo").onclick = cerrarModal;
    el("asEspera").onclick = () => confirmarCreacion(base, { tipo: "espera" });
    el("asLista").onclick = (e) => {
      const b = e.target.closest("button[data-uid]"); if (!b) return;
      confirmarCreacion(base, { tipo: "registrado", uid: b.dataset.uid, nombre: nombreUid(b.dataset.uid) });
    };
    el("asInv").onclick = () => confirmarCreacion(base, { tipo: "invitado" });
  }

  async function confirmarCreacion(base, asignacion) {
    if (creando) return;
    const falla = (t) => { aviso(t, "error"); toast(t); };
    cerrarModal();
    modoAsig = asignacion.tipo; creando = true; el("pdCrear").disabled = true; aviso("Creando pedido…", "ok");
    const tot = totalForm(), { cliente, paquete, retiros, extras, principal } = base;
    try {
      const datos = JSON.parse(JSON.stringify({
        cliente, paquete, retiros, delivery: tot.d,
        iva: asignacion.tipo === "invitado" ? 0 : tot.iva,   // en espera lleva IVA; si luego va a un invitado se quita
        entrega: principal, entregasExtra: extras, asignacion
      }));
      const { token, orden } = await O.crear(db, datos);
      if (extras.length) db.ref("ordenes/" + token + "/entregasExtra").set(extras).catch(() => {});
      ["pdCliente", "pdPaquete", "pdDelivery", "pdIvaBase"].forEach((id) => { el(id).value = ""; }); el("pdIvaExtra").value = "0";
      retirosForm = [nuevoRetiro()]; entregasForm = [nuevaEntrega()]; pintarLugares();
      aswDatos = nuevoAswDatos();
      if (asignacion.tipo === "espera") {
        const t = `Pedido ${cod(orden.codigo)} creado y EN ESPERA ⏳ Toca “Asignar” en su tarjeta para enviarlo a un repartidor registrado o invitado.`;
        aviso(t, "ok"); avisoToken = token; toast(t);
      } else if (asignacion.tipo === "invitado") { aviso(""); mostrarEnlaces(token, orden); }
      else {
        const t = `Pedido ${cod(orden.codigo)} enviado a ${asignacion.nombre} ✓ (${O.textoDelivery(orden)})` + (O.valido(orden.retiros[0]) ? " y su ruta al primer retiro." : ".");
        aviso(t, "ok"); avisoToken = token; toast(t);
        if (typeof PushAdmin !== "undefined") PushAdmin.pedidoAsignado(asignacion.uid, Object.assign({ token }, orden));
      }
    } catch (err) {
      console.error("crearPedido", err);
      falla("No se pudo crear el pedido: " + ((err && (err.code ? err.code + " · " : "") + err.message) || err) + (err && err.code === "PERMISSION_DENIED" ? " (revisa las reglas de Firebase)" : ""));
    } finally { creando = false; el("pdCrear").disabled = false; modoAsig = "registrado"; pintarTotalDelivery(); }
  }

  function mostrarEnlaces(t, o) {
    const li = O.urlInvitado(t), lc = O.urlCliente(t);
    const msgWa = `🛵 Brother’s Deliverys · Pedido ${cod(o.codigo)}\nAbre este enlace, escribe tu nombre y sigue la ruta:\n${li}`;
    modal(`<h2>🔗 Enlace de invitado</h2>
      <p class="ayuda">Pedido <b>${esc(cod(o.codigo))}</b> · ${esc(o.cliente)}. Envía este enlace a quien hará la entrega: solo tendrá que escribir su nombre.</p>
      <div class="pd-enlace">${esc(li)}</div>
      <button id="pdWaInv" class="whatsapp" type="button">💬 Enviar por WhatsApp</button>
      <button id="pdCopiarInv" class="primario" type="button">📋 Copiar enlace y código ${esc(cod(o.codigo))}</button>
      <p class="ayuda">Enlace del cliente (seguimiento + chat con el invitado):</p>
      <div class="pd-enlace">${esc(lc)}</div>
      <button id="pdCopiarCli" type="button">📋 Copiar enlace del cliente</button>
      <button id="pdCerrarEnl" class="oscuro" type="button">Listo</button>`);
    el("pdCopiarInv").onclick = () => copiar(`Pedido ${cod(o.codigo)}\n${li}`);
    el("pdCopiarCli").onclick = () => copiar(lc);
    el("pdWaInv").onclick = () => wa(msgWa);
    el("pdCerrarEnl").onclick = cerrarModal;
  }

  function asignarExistente(t) {
    const o = ordenes[t]; if (!o) return;
    const ids = Object.keys(registrados).sort((a, b) => nombreUid(a).localeCompare(nombreUid(b)));
    modal(`<h2>Asignar pedido ${esc(cod(o.codigo))}</h2>
      <label>Repartidor registrado<select id="pdAsSel"><option value="">— Elige —</option>${ids.map((u) => `<option value="${esc(u)}">${esc(nombreUid(u))}</option>`).join("")}</select></label>
      <button id="pdAsOk" class="primario" type="button">Asignar</button>
      <button id="pdAsInv" type="button">🔗 Generar enlace de invitado</button>
      <button id="pdAsNo" class="oscuro" type="button">Cancelar</button>`);
    el("pdAsNo").onclick = cerrarModal;
    el("pdAsOk").onclick = async () => {
      const uid = el("pdAsSel").value; if (!uid) return toast("Elige un repartidor.");
      try {
        await O.asignar(db, t, o, { tipo: "registrado", uid, nombre: nombreUid(uid) });
        await db.ref("ordenes/" + t).update({ estado_asignacion: "pendiente" }); 
        cerrarModal(); toast(`Asignado a ${nombreUid(uid)} ✓`);
        if (typeof PushAdmin !== "undefined") PushAdmin.pedidoAsignado(uid, Object.assign({ token: t }, o)); 
      }
      catch (err) { toast("No se pudo asignar: " + err.message); }
    };
    el("pdAsInv").onclick = async () => {
      try {
        const sinIva = Object.assign({}, o); delete sinIva.iva;   // el pedido de un invitado va sin IVA
        await db.ref("ordenes/" + t + "/iva").remove();
        await O.asignar(db, t, sinIva, { tipo: "invitado" }); mostrarEnlaces(t, sinIva);
      }
      catch (err) { toast("No se pudo generar el enlace: " + err.message); }
    };
  }
  async function cancelarOrden(t) {
    const o = ordenes[t]; if (!o || !confirm(`¿Cancelar el pedido ${cod(o.codigo)}?`)) return;
    const upd = { [`ordenes/${t}/estado`]: "cancelado", [`ordenes/${t}/actualizado`]: O.TS };
    const a = o.asignacion || {};
    if (a.tipo === "registrado" && guias[a.uid] && guias[a.uid].ordenId === t) upd["guias/" + a.uid] = null;
    if (a.tipo === "invitado" && a.unido) upd[`pedidos/${t}/estado`] = "cancelado";
    try { await db.ref().update(upd); toast("Pedido cancelado."); } catch (err) { toast("No se pudo cancelar: " + err.message); }
  }

  /* Cancela al repartidor (registrado o invitado) que tiene el pedido y lo deja EN ESPERA para enviarlo a otro */
  async function quitarRepartidor(t) {
    const o = ordenes[t]; if (!o || !activa(o)) return;
    const a = o.asignacion || {}; if (!a.tipo) return toast("Ese pedido no tiene repartidor.");
    const quien = a.tipo === "invitado" ? (a.nombre ? a.nombre + " (invitado)" : "el invitado") : (a.nombre || nombreUid(a.uid) || "el repartidor");
    if (!confirm(`¿Quitar el pedido ${cod(o.codigo)} a ${quien}?\nDesaparece de su app${a.tipo === "invitado" ? " y su enlace deja de funcionar" : ""}. Quedará EN ESPERA para enviarlo a otro repartidor registrado o invitado.${o.estado === "retirado" ? "\n\nOjo: ya estaba retirado; el nuevo repartidor deberá retirarlo otra vez." : ""}`)) return;
    const uid = a.tipo === "invitado" ? O.uidInvitado(t) : (a.uid || "");
    const upd = {
      [`ordenes/${t}/asignacion`]: null, [`ordenes/${t}/estado`]: "pendiente", [`ordenes/${t}/estado_asignacion`]: null,
      [`ordenes/${t}/asignadoPorAdmin`]: null, [`ordenes/${t}/asignadoTs`]: null, [`ordenes/${t}/retiradoTs`]: null,
      [`ordenes/${t}/guiaAdmin`]: null, [`ordenes/${t}/actualizado`]: O.TS
    };
    if (Array.isArray(o.retiros)) o.retiros.forEach((r, i) => { if (r && (r.retirado || r.pagado != null)) { upd[`ordenes/${t}/retiros/${i}/retirado`] = null; upd[`ordenes/${t}/retiros/${i}/pagado`] = null; } });
    if (a.tipo === "registrado" && uid && guias[uid] && (guias[uid].ordenId === t)) upd["guias/" + uid] = null;
    if (a.tipo === "invitado") { upd["ubicaciones/" + uid] = null; upd["guias/" + uid] = null; }
    upd["pedidos/" + t] = null;   // el seguimiento del cliente se vuelve a crear al asignarlo de nuevo
    if (a.tipo === "invitado" && o.iva != null) upd[`ordenes/${t}/iva`] = null;
    try { await db.ref().update(upd); toast(`Pedido ${cod(o.codigo)} en espera ⏳ Toca “Asignar” para enviarlo a otro.`); }
    catch (err) { toast("No se pudo quitar el repartidor: " + err.message); }
  }

  async function forzarEstadoOrden(token, nuevoEstado) {
    const o = ordenes[token];
    if (!o) return toast("No encuentro ese pedido.");
    if (!["entregado", "cancelado"].includes(nuevoEstado)) return toast("Estado no válido.");
    if (!activa(o)) return toast(`El pedido ${cod(o.codigo)} ya está ${o.estado === "entregado" ? "entregado" : "cancelado"}: no admite más cambios.`);
    const esEnt = nuevoEstado === "entregado";
    if (!confirm((esEnt ? "¿Forzar como ENTREGADO" : "¿Forzar como CANCELADO") + " el pedido " + cod(o.codigo) + "?\n\nEsto sobrescribe el estado sin importar lo que diga el repartidor o el cliente.")) return;
    const motivo = (prompt("Motivo del forzado (opcional):", "") || "").trim().slice(0, 300);
    if (!motivo && !confirm("Sin motivo. ¿Continuar igual?")) return;
    
    const upd = {
      [`ordenes/${token}/estado`]: nuevoEstado,
      [`ordenes/${token}/actualizado`]: O.TS,
      [`ordenes/${token}/forzadoPorAdmin`]: true,
      [`ordenes/${token}/forzadoTs`]: O.TS
    };
    if (esEnt) upd[`ordenes/${token}/entregadoTs`] = O.TS;
    else upd[`ordenes/${token}/canceladoTs`] = O.TS;
    if (motivo) upd[`ordenes/${token}/motivoForzado`] = motivo;
    
    const a = o.asignacion || {};
    if (a.tipo === "registrado" && a.uid && guias[a.uid] && guias[a.uid].ordenId === token) upd["guias/" + a.uid] = null;
    if (a.tipo === "invitado") upd["ubicaciones/" + O.uidInvitado(token)] = null;
    try {
      if ((await db.ref("pedidos/" + token).once("value")).exists()) {
        upd[`pedidos/${token}/estado`] = nuevoEstado;
        if (esEnt) upd[`pedidos/${token}/fin`] = O.TS;
      }
    } catch (_) {}
    try {
      await db.ref().update(upd);
      toast(esEnt ? "✅ Pedido forzado a ENTREGADO" : "🚫 Pedido forzado a CANCELADO");
    } catch (err) { toast("No se pudo forzar: " + err.message); }
  }

  async function asignarManual(uid, token) {
    const o = ordenes[token];
    if (!o) return toast("No encuentro ese pedido.");
    const nom = nombreUid(uid);
    if (!confirm(`¿Asignar FORZOSAMENTE el pedido ${cod(o.codigo)} a ${nom}?\nEl repartidor recibirá un aviso y deberá aceptar de nuevo.`)) return;
    try {
      await db.ref("ordenes/" + token + "/estado_asignacion").transaction((cur) => {
        if (cur === "pendiente") return;
        return "pendiente";
      });
      const upd = {
        [`ordenes/${token}/asignacion`]: { tipo: "registrado", uid, nombre: nom },
        [`ordenes/${token}/estado`]: "asignado",
        [`ordenes/${token}/actualizado`]: O.TS,
        [`ordenes/${token}/asignadoPorAdmin`]: true,
        [`ordenes/${token}/asignadoTs`]: O.TS
      };
      const nCli = (typeof O.nodoCliente === "function") ? O.nodoCliente(token, o, uid, nom)
        : { estado: "en_ruta", pedido: o.codigo, inicio: O.TS, repartidorUid: uid, repartidorNombre: nom, clienteNombre: o.cliente, adminOrden: true, delivery: O.totalDelivery(o) };
      upd["pedidos/" + token] = nCli;
      const sig = O.siguienteRetiro(o);
      if (sig && O.valido(sig.p)) upd["guias/" + uid] = O.datosGuia ? O.datosGuia("retiro", sig.p, { ordenId: token, nombre: O.textoRetiro(sig.p, O.paradas(o).length, sig.i), negocio: sig.p.texto || "Retiro", producto: sig.p.producto || "" }) : null;
      await db.ref().update(upd);
      toast(`Pedido asignado a ${nom} ✓`);
      if (typeof PushAdmin !== "undefined") PushAdmin.pedidoAsignado(uid, Object.assign({ token }, o));
    } catch (err) { toast("No se pudo asignar: " + err.message); }
  }

  function tarjeta(t) {
    const o = ordenes[t], [txt, cls] = O.ESTADOS[o.estado] || O.ESTADOS.pendiente, a = o.asignacion || {};
    const inv = a.tipo === "invitado", btn = (acc, label, extra) => `<button class="mini ${extra || ""}" data-pa="${acc}" data-t="${esc(t)}" type="button">${label}</button>`;
    return `<div class="tarjeta-rep pd-orden">
      <div class="fila"><div class="datos"><strong>${esc(cod(o.codigo))} · ${esc(o.cliente || "Sin nombre")}</strong>
        <small>👤 ${esc(nombreOrden(o))}${inv ? ' <i class="pd-tag">Invitado</i>' : ""}${o.estado === "pendiente" && !a.tipo ? ' <i class="pd-tag">⏳ En espera</i>' : ""}</small></div><span class="chip ${cls}">${txt}</span></div>
      <div class="ruta">${O.paradas(o).map((p, k) => `${p.retirado ? "✅" : "📦"} ${O.paradas(o).length > 1 ? "Retiro " + (k + 1) + ": " : ""}${esc(p.texto || "—")}${p.producto ? " — <b>" + esc(p.producto) + "</b>" : ""}`).join("<br>")}<br>🏠 ${esc((o.entrega && o.entrega.texto) || "—")}${o.delivery || o.iva ? "<br>🛵 Delivery: <b>" + O.textoDelivery(o) + "</b>" : ""}${o.paquete ? "<br>📝 " + esc(o.paquete) : ""}${a.tipo === "registrado" && activa(o) ? (o.estado_asignacion === "aceptado" ? "<br>✅ Aceptado por el repartidor" : o.estado_asignacion === "rechazado" ? "<br>❌ Rechazado por el repartidor" : o.estado === "asignado" ? "<br>⏳ Esperando respuesta del repartidor" : "") : ""}${o.forzadoPorAdmin ? "<br>🛡️ <b>Forzado por el administrador</b>" + (o.motivoForzado ? ": " + esc(o.motivoForzado) : "") : ""}</div>
      <div class="acciones-fila" style="flex-wrap:wrap">
        ${inv && activa(o) ? btn("linkinv", "🔗 Enlace invitado") : ""}${inv && a.nombre && activa(o) ? btn("chatinv", "🗨 Chat invitado" + (sinLeerInv[t] ? " (" + sinLeerInv[t] + ")" : "")) : ""}${a.tipo && activa(o) ? btn("linkcli", "💬 Enlace cliente") : ""}${a.tipo && activa(o) ? btn("factura", "🧾 Factura", "pri") : ""}${inv && activa(o) ? btn("recorrido", "🗺 Recorrido") : ""}
        ${a.tipo && activa(o) ? btn("quitarrep", "↩ Quitar repartidor") : ""}
        ${(o.estado === "pendiente" && !a.tipo) || (o.estado_asignacion === "rechazado" && activa(o)) ? btn("asignar", o.estado_asignacion === "rechazado" ? "Reasignar" : "Asignar", "pri") : ""}
        ${activa(o) ? btn("forzar-ent", "✅ Forzar entregado") + btn("forzar-canc", "🚫 Forzar cancelado") : ""}
        ${activa(o) ? btn("cancelar", "Cancelar", "peligro") : btn("borrar", "Eliminar", "peligro")}
      </div></div>`;
  }
  function pintarOrdenes() {
    const ids = Object.keys(ordenes).sort((a, b) => (ordenes[b].creado || 0) - (ordenes[a].creado || 0));
    el("listaPedidos").innerHTML = ids.length ? ids.map(tarjeta).join("") : '<p class="ayuda">Aún no hay pedidos. Crea el primero arriba.</p>';
    const c = el("pdCuenta"); if (c) c.textContent = ids.length;
  }

  function abrirChatInv(t) {
    const o = ordenes[t]; if (!o) return;
    const nom = (o.asignacion && o.asignacion.nombre) || "Invitado";
    chatInvAbierto = t; sinLeerInv[t] = 0; pintarOrdenes();
    Chat.iniciar({
      token: t, yo: "admin", ruta: RUTA_INV, pedido: o.codigo, nombreRepartidor: nom, puedeBorrar: true, avisos: false,
      titulo: () => "Chat con " + nom, subtitulo: () => "Pedido " + cod(o.codigo) + " · invitado",
      alCerrar: () => { chatInvAbierto = null; ChatMessenger.limpiar(); }
    });
    ChatMessenger.set({ uid: O.uidInvitado(t), nombre: nom });
    Chat.abrir();
  }
  function escucharChatInv() {
    if (refChatInv) refChatInv.off();
    primeraInv = true;
    refChatInv = db.ref("chatsInvitadoResumen");
    refChatInv.on("value", (s) => {
      const n = s.val() || {};
      if (!primeraInv) Object.entries(n).forEach(([t, r]) => {
        const antes = (resInv[t] && resInv[t].ts) || 0;
        if (r.ultimoDe === "repartidor" && (r.ts || 0) > antes) {
          if (chatInvAbierto !== t) sinLeerInv[t] = (sinLeerInv[t] || 0) + 1;
          try { ChatBandeja.aviso({ clave: "inv:" + t, uid: O.uidInvitado(t), nombre: (r.repartidor || "Invitado") + " · pedido " + (r.pedido || ""), texto: r.ultimo || "", abrir: () => chatInvitado(O.uidInvitado(t)) }); } catch (_) {}
          O.hablar("Mensaje del repartidor invitado " + (r.repartidor || ""));
        }
      });
      primeraInv = false; resInv = n; pintarOrdenes();
    }, () => {});
  }

  function avisarCambios(nuevo) {
    const decir = (txt) => { toast(txt); O.hablar(txt.replace(/[📦✅❌🔗🛵]/gu, "")); };
    /* Pedido entregado (o cancelado): ya no sirve el push «👀 El cliente abrió su enlace» de la bandeja */
    const cerrados = Object.entries(nuevo).filter(([, o]) => o && (o.estado === "entregado" || o.estado === "cancelado")).map(([t]) => t);
    if (cerrados.length) limpiarPushCliente(cerrados);
    Object.entries(nuevo).forEach(([t, o]) => {
      const a = ordenes[t]; if (!a) return;
      const resp = o.estado_asignacion;
      if (resp !== a.estado_asignacion && (resp === "aceptado" || resp === "rechazado") && o.asignacion && o.asignacion.tipo === "registrado") {
        const quien = o.asignacion.nombre || "repartidor";
        if (resp === "aceptado") decir(`✅ El repartidor ${quien} aceptó el pedido ${cod(o.codigo)}`);
        else decir(`❌ El repartidor ${quien} rechazó el pedido ${cod(o.codigo)}`);
      }
      const nom = (o.asignacion && o.asignacion.nombre) || "El repartidor", pa = O.paradas(a), po = O.paradas(o);
      if (o.asignacion && o.asignacion.tipo === "invitado" && o.asignacion.nombre && !(a.asignacion && a.asignacion.nombre)) decir(`🔗 ${nom} aceptó el pedido ${cod(o.codigo)}`);
      po.forEach((p, k) => {
        if (!p.retirado || (pa[k] && pa[k].retirado)) return;
        const falta = po.filter((x) => !x.retirado).length;
        decir(`📦 ${nom} ya retiró ${p.producto ? p.producto : "un producto"}${p.texto ? " en " + p.texto : ""}. ${falta ? "Faltan " + falta + " retiro" + (falta > 1 ? "s" : "") : "Pedido completo, va hacia el cliente"}`);
      });
      if (o.estado !== a.estado && o.estado === "entregado") decir(`✅ ${nom} entregó el pedido ${cod(o.codigo)}`);
      if (o.estado !== a.estado && (o.estado === "entregado" || o.estado === "cancelado") && t === avisoToken) aviso("");
    });
  }

  function htmlInvitados() {
    return Object.entries(ordenes).filter(([, o]) => o.asignacion && o.asignacion.tipo === "invitado" && o.asignacion.nombre && ["asignado", "retirado"].includes(o.estado)).map(([t, o]) => {
      const [tx] = ETIQUETA[estadoDe(O.uidInvitado(t))], [et, ec] = O.ESTADOS[o.estado];
      return `<div class="tarjeta-rep"><div class="fila"><span class="avatar" data-av="${esc(O.uidInvitado(t))}">${RIDER_SVG}</span>
        <div class="datos"><strong>${esc(o.asignacion.nombre)} <i class="pd-tag">Invitado</i></strong><small>Pedido ${esc(cod(o.codigo))} · ${esc(o.cliente)} · ${tx}</small></div>
        <span class="chip ${ec}">${et}</span></div>
        <div class="acciones-fila">
          <button class="mini pri" data-fv-uid="${esc(O.uidInvitado(t))}" type="button">🧾 Ver factura</button>
          <button class="mini" data-foto-uid="${esc(O.uidInvitado(t))}" data-foto-nom="${esc(o.asignacion.nombre)}" type="button">📷 Foto</button>
        </div></div>`;
    }).join("");
  }
  function notaRep(uid) {
    const e = Object.entries(ordenes).find(([t, o]) => ["asignado", "retirado"].includes(o.estado) && o.asignacion &&
      ((o.asignacion.tipo === "invitado" && O.uidInvitado(t) === uid) || (o.asignacion.tipo === "registrado" && o.asignacion.uid === uid)));
    return e ? ` · 📦 ${cod(e[1].codigo)}: ${O.ESTADOS[e[1].estado][0]}` : "";
  }
  const tokenInv = (uid) => String(uid).replace(/^inv_/, "");
  const invCerrado = (uid) => { const o = ordenes[tokenInv(uid)]; return !!o && O.esInvitadoUid(uid) && !activa(o); }; 
  function chatInvitado(uid) { abrirChatInv(tokenInv(uid)); }
  async function accionInvitado(uid, accion) {
    const t = tokenInv(uid), o = ordenes[t]; if (!o) return toast("No encuentro el pedido de este invitado.");
    const ent = accion === "entregado", est = ent ? "entregado" : "cancelado";
    if (!confirm(ent ? `¿Marcar como ENTREGADO el pedido ${cod(o.codigo)}? El repartidor saldrá del mapa.` : `¿Cancelar el pedido ${cod(o.codigo)}? El repartidor saldrá del mapa.`)) return;
    const upd = { [`ordenes/${t}/estado`]: est, [`ordenes/${t}/actualizado`]: O.TS, ["ubicaciones/" + uid]: null, ["guias/" + uid]: null };
    if (ent) upd[`ordenes/${t}/entregadoTs`] = O.TS;
    try {
      if ((await db.ref("pedidos/" + t).once("value")).exists()) {
        upd[`pedidos/${t}/estado`] = est;
        if (ent) upd[`pedidos/${t}/fin`] = O.TS;
      }
      await db.ref().update(upd);
      toast(ent ? "Pedido entregado ✓ El repartidor salió del mapa." : "Pedido cancelado. El repartidor salió del mapa.");
    } catch (err) { toast("No se pudo actualizar: " + err.message); }
  }
  async function expulsarInvitado(uid) {
    const t = tokenInv(uid), o = ordenes[t], nom = nombreUid(uid);
    if (!confirm(`⛔ ¿EXPULSAR a ${nom}?\nSe cancela su pedido${o ? " " + cod(o.codigo) : ""}, pierde el acceso y sale del mapa. No se puede deshacer.`)) return;
    const upd = { ["ubicaciones/" + uid]: null, ["guias/" + uid]: null };
    if (o) { upd[`ordenes/${t}/estado`] = "cancelado"; upd[`ordenes/${t}/expulsado`] = true; upd[`ordenes/${t}/actualizado`] = O.TS; }
    try {
      if ((await db.ref("pedidos/" + t).once("value")).exists()) upd[`pedidos/${t}/estado`] = "cancelado";
      await db.ref().update(upd);
      toast(`${nom} fue expulsado ⛔`);
    } catch (err) { toast("No se pudo expulsar: " + err.message); }
  }
  function cerrarInvitado(token, uid) {
    if (!O.esInvitadoUid(uid)) return;
    db.ref().update({ [`ordenes/${token}/estado`]: "entregado", [`ordenes/${token}/actualizado`]: O.TS, ["ubicaciones/" + uid]: null }).catch(() => {});
  }

  /* ============================================================
     FASE 1 · FACTURAS EN RUTA (botón 🧾 del mapa)
     Lista TODO lo que anda en ruta con el nombre del repartidor y
     abre el detalle completo al tocar una. Fuentes:
       o: pedidos creados por el admin (ordenes)  · p: pedidos en curso (pedidos)
       s: solicitudes de clientes atendidas (solicitudes_entrantes)
     ============================================================ */
  const dinero = (n) => "C$ " + (Math.round((Number(n) || 0) * 100) / 100).toFixed(2);
  const hayNum = (n) => typeof n === "number" && isFinite(n);

  function facturasEnRuta() {
    const lista = [], conOrden = new Set(), conSol = new Set();
    Object.entries(ordenes).forEach(([t, o]) => {
      if (!o || !activa(o) || !(o.asignacion && o.asignacion.nombre)) return;
      conOrden.add(t);
      lista.push({ k: "o:" + t, cliente: o.cliente || "Sin nombre", rep: o.asignacion.nombre, codigo: cod(o.codigo), tag: o.asignacion.tipo === "invitado" ? "Invitado" : "Pedido admin", total: O.money(O.totalDelivery ? O.totalDelivery(o) : (Number(o.delivery) || 0) + (Number(o.iva) || 0)), est: (O.ESTADOS[o.estado] || [""])[0], ts: o.creado || 0 });
    });
    let sols = [];
    try { sols = typeof SolicitudesAdmin !== "undefined" && SolicitudesAdmin.activas ? SolicitudesAdmin.activas() : []; } catch (_) {}
    sols.forEach(([id, d]) => {
      conSol.add(id);
      const ff = d.facturaFinal;
      lista.push({ k: "s:" + id, cliente: d.nombre || "Cliente", rep: d.repartidorNombre || nombreUid(d.repartidorUid), codigo: ff && ff.pedido ? String(ff.pedido) : "Solicitud", tag: "Chat cliente", total: ff ? dinero(ff.totalFinal != null ? ff.totalFinal : ff.total) : "Sin factura final", est: "Con pedido", ts: d.ts || d.creado || 0 });
    });
    Object.entries(activos).forEach(([t, d]) => {
      if (!d || d.estado !== "en_ruta" || conOrden.has(t) || (d.solicitudId && conSol.has(d.solicitudId))) return;
      const f = d.factura || {}, det = d.detalle || {};
      const tot = hayNum(det.total) ? det.total : hayNum(f.total) ? f.total : null;
      lista.push({ k: "p:" + t, cliente: d.clienteNombre || f.cliente || "Cliente", rep: d.repartidorNombre || nombreUid(d.repartidorUid), codigo: d.pedido ? String(d.pedido) : "—", tag: d.sinFactura ? "Sin factura" : "En curso", total: tot == null ? "Sin factura" : dinero(tot), est: "En ruta", ts: d.inicio || 0 });
    });
    return lista.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  }

  let facturaDesdeLista = false;   // true cuando el detalle se abrió desde la lista "Facturas en ruta" (atrás → lista)
  function volverALista() {
    if (!facturaDesdeLista) return false;
    const m = el("modalAdmin");
    if (!m || m.classList.contains("oculto") || !el("fvVolver")) return false;
    abrirFacturasEnRuta();
    return true;
  }
  function abrirFacturasEnRuta() {
    facturaDesdeLista = false;
    const l = facturasEnRuta();
    modal(`<div class="fv-caja"><h2>🧾 Facturas en ruta</h2>
      <p class="ayuda"><span class="fv-vivo">${l.length} activa${l.length === 1 ? "" : "s"}</span> · Toca una para ver el detalle completo.</p>
      <div class="fv-lista-pedidos">${l.length ? l.map((x) => `<button type="button" class="pd-rep" data-fk="${esc(x.k)}"><span><strong>${esc(x.codigo)} · ${esc(x.cliente)}</strong><small>🛵 ${esc(x.rep)} · ${esc(x.est)} · ${esc(x.total)}</small></span><i class="pd-tag">${esc(x.tag)}</i></button>`).join("") : '<p class="ayuda">No hay facturas en ruta ahora mismo.</p>'}</div>
      <button id="fvCerrar" class="oscuro" type="button">Cerrar</button></div>`);
    el("fvCerrar").onclick = cerrarModal;
    el("modalCaja").querySelector(".fv-lista-pedidos").onclick = (e) => {
      const b = e.target.closest("button[data-fk]"); if (b) abrirDetalleFactura(b.dataset.fk, true);
    };
  }

  const filaFv = (txt, val, clase) => `<div class="fv-fila${clase ? " " + clase : ""}"><span>${txt}</span><b>${val}</b></div>`;
  function itemsFv(items) {
    return (Array.isArray(items) ? items : Object.values(items || {})).filter((p) => p && typeof p === "object")
      .map((p) => filaFv(esc(String(p.nombre || "Producto").replace(/^➕\s*/, "")), dinero(p.precio), String(p.nombre || "").indexOf("➕") === 0 ? "fv-ex" : "")).join("");
  }
  function totalesFv(f) {
    if (!f || typeof f !== "object") return "";
    let h = "";
    if (hayNum(f.subtotal)) h += filaFv("Subtotal", dinero(f.subtotal), "fv-sub");
    if (hayNum(f.delivery)) h += filaFv("🛵 Delivery", dinero(f.delivery));
    if (Number(f.mandadoExtra) > 0) h += filaFv("➕ Mandado extra", dinero(f.mandadoExtra), "fv-ex");
    if (Number(f.prioridad) > 0) h += filaFv("⚡ Prioridad", dinero(f.prioridad), "fv-pri");
    if (Number(f.deposito) > 0) h += filaFv("Depósito", dinero(f.deposito));
    const t = f.totalFinal != null ? f.totalFinal : f.total;
    if (hayNum(t)) h += `<div class="fv-total"><span>Total</span><b>${dinero(t)}</b></div>`;
    return h;
  }
  function subFv(s) {
    if (!s || typeof s !== "object" || !hayNum(s.subtotal)) return "";
    return `<div class="fv-sec">${esc(s.etiqueta || "Subfactura")}</div><div class="fv-bloque">${itemsFv(s.items)}${filaFv("Subtotal", dinero(s.subtotal), "fv-sub")}${Number(s.envioExtra) > 0 ? filaFv("Envío extra", dinero(s.envioExtra)) : ""}</div>`;
  }
  function extrasFv(ex) {
    const l = Object.values(ex || {}).filter((x) => x && hayNum(x.monto));
    return l.length ? `<div class="fv-sec">➕ Extras</div><div class="fv-bloque">${l.map((x) => filaFv(esc((x.nota || "Extra") + (x.por ? " · " + x.por : "")), dinero(x.monto), "fv-ex")).join("")}</div>` : "";
  }
  const bannerFv = (tit, sub) => `<div class="fv-banner"><b>${esc(tit)}</b><small>${esc(sub)}</small></div>`;

  function abrirDetalleFactura(k, desdeLista) {
    const tipo = String(k).slice(0, 1), id = String(k).slice(2);
    let cuerpo = "";
    if (tipo === "o") {
      const o = ordenes[id]; if (!o) return toast("Ese pedido ya no está disponible.");
      const a = o.asignacion || {}, ps = O.paradas(o), d = activos[id] || {};
      cuerpo = bannerFv(`${cod(o.codigo)} · ${o.cliente || "Sin nombre"}`, `🛵 ${nombreOrden(o)}${a.tipo === "invitado" ? " (invitado)" : ""} · ${(O.ESTADOS[o.estado] || [""])[0]}`) +
        `<div class="fv-sec">Ruta</div><div class="fv-bloque">${ps.map((p, i) => `<div class="fv-fila"><span>${p.retirado ? "✅" : "📦"} ${ps.length > 1 ? "Retiro " + (i + 1) + ": " : "Retiro: "}${esc(p.texto || "—")}${p.producto ? " — <b>" + esc(p.producto) + "</b>" : ""}</span></div>`).join("")}<div class="fv-fila"><span>🏠 Entrega: ${esc((o.entrega && o.entrega.texto) || "—")}</span></div></div>` +
        `<div class="fv-sec">Cobro</div><div class="fv-bloque">${filaFv("🛵 Delivery", dinero(o.delivery))}${Number(o.iva) > 0 ? filaFv("IVA", dinero(o.iva)) : ""}<div class="fv-total"><span>Total</span><b>${esc(O.money(O.totalDelivery ? O.totalDelivery(o) : (Number(o.delivery) || 0) + (Number(o.iva) || 0)))}</b></div></div>` +
        (o.paquete ? `<div class="fv-sec">📝 Paquete</div><div class="fv-bloque"><div class="fv-fila"><span>${esc(o.paquete).replace(/\n/g, "<br>")}</span></div></div>` : "") +
        (d.detalle || d.factura ? `<div class="fv-sec">Factura del repartidor</div><div class="fv-bloque">${totalesFv(d.detalle || d.factura)}</div>` : "") + subFv(d.subfactura) + extrasFv(d.extras);
    } else if (tipo === "s") {
      const s = typeof SolicitudesAdmin !== "undefined" && SolicitudesAdmin.activas ? SolicitudesAdmin.activas().find((x) => x[0] === id) : null;
      if (!s) return toast("Esa solicitud ya no está en ruta.");
      const d = s[1], p = d.pedido || {}, ff = d.facturaFinal;
      const ped = Object.entries(activos).find(([, x]) => x && x.solicitudId === id);
      cuerpo = bannerFv(`${d.nombre || "Cliente"}${ff && ff.pedido ? " · " + ff.pedido : ""}`, `🛵 ${d.repartidorNombre || nombreUid(d.repartidorUid)} · Chat de cliente`) +
        (p.quiere ? `<div class="fv-sec">🛍️ Pedido</div><div class="fv-bloque"><div class="fv-fila"><span>${esc(p.quiere)}${p.origen ? " · de " + esc(p.origen) : ""}</span></div></div>` : "") +
        (ff ? `<div class="fv-sec">Factura</div><div class="fv-bloque">${itemsFv(ff.productos)}${totalesFv(ff)}</div>` : '<div class="fv-sec">Factura</div><div class="fv-bloque"><div class="fv-fila"><span>Todavía no hay factura final: el repartidor aún no la envía.</span></div></div>') +
        subFv(d.subfactura) + (ped ? subFv(ped[1].subfactura) + extrasFv(ped[1].extras) : "");
    } else {
      const d = activos[id]; if (!d) return toast("Ese pedido ya no está en ruta.");
      cuerpo = bannerFv(`${d.pedido || "Pedido"} · ${d.clienteNombre || (d.factura && d.factura.cliente) || "Cliente"}`, `🛵 ${d.repartidorNombre || nombreUid(d.repartidorUid)} · En ruta`) +
        (d.sinFactura ? '<div class="fv-bloque"><div class="fv-fila"><span>🧾 Todavía sin factura (solo enlace de contacto).</span></div></div>' : `<div class="fv-sec">Factura</div><div class="fv-bloque">${totalesFv(d.detalle || d.factura) || '<div class="fv-fila"><span>Sin montos todavía.</span></div>'}</div>`) +
        subFv(d.subfactura) + extrasFv(d.extras);
    }
    modal(`<div class="fv-caja"><h2>🧾 Detalle de factura</h2><div class="fv-resumen">${cuerpo}</div>
      <button id="fvEntregar" class="primario" type="button">✅ Marcar como entregada</button>
      <button id="fvCancelar" class="peligro" type="button">🚫 Cancelar factura por completo</button>
      ${desdeLista ? '<button id="fvVolver" type="button">← Volver a la lista</button>' : ""}<button id="fvCerrar2" class="oscuro" type="button">Cerrar</button></div>`);
    facturaDesdeLista = !!desdeLista;
    NavAdmin.fijarVolverModal(desdeLista ? abrirFacturasEnRuta : null);   // Atrás: detalle → lista → pantalla de origen
    el("fvEntregar").onclick = () => marcarEntregadaFactura(k);
    el("fvCancelar").onclick = () => cancelarFactura(k);
    if (el("fvVolver")) el("fvVolver").onclick = abrirFacturasEnRuta;
    el("fvCerrar2").onclick = cerrarModal;
  }

  /* Marcar como ENTREGADA desde el detalle de una factura (por si al repartidor se le olvidó). */
  async function marcarEntregadaFactura(k) {
    const tipo = String(k).slice(0, 1), id = String(k).slice(2);
    if (tipo === "s") { cerrarModal(); return SolicitudesAdmin.forzarEstadoSolicitud(id, "entregado"); }
    const upd = {};
    let nombre = "";
    if (tipo === "o") {
      const o = ordenes[id]; if (!o) return toast("Ese pedido ya no está disponible.");
      nombre = cod(o.codigo) + " · " + (o.cliente || "Sin nombre");
      if (!confirm(`¿Marcar como ENTREGADO el pedido ${nombre}?\nEl repartidor saldrá de la ruta y la factura dejará de estar en ruta.`)) return;
      const a = o.asignacion || {};
      Object.assign(upd, {
        [`ordenes/${id}/estado`]: "entregado", [`ordenes/${id}/actualizado`]: O.TS, [`ordenes/${id}/entregadoTs`]: O.TS,
        [`ordenes/${id}/forzadoPorAdmin`]: true, [`ordenes/${id}/forzadoTs`]: O.TS
      });
      if (a.tipo === "registrado" && a.uid && guias[a.uid] && guias[a.uid].ordenId === id) upd["guias/" + a.uid] = null;
      if (a.tipo === "invitado") { upd["ubicaciones/" + O.uidInvitado(id)] = null; upd["guias/" + O.uidInvitado(id)] = null; }
    } else {
      const d = activos[id]; if (!d) return toast("Ese pedido ya no está en ruta.");
      nombre = (d.pedido || "Pedido") + " · " + (d.clienteNombre || (d.factura && d.factura.cliente) || "Cliente");
      if (!confirm(`¿Marcar como ENTREGADO el pedido ${nombre}?\nLa factura dejará de estar en ruta.`)) return;
    }
    try {
      if (tipo === "o") { if ((await db.ref("pedidos/" + id).once("value")).exists()) { upd[`pedidos/${id}/estado`] = "entregado"; upd[`pedidos/${id}/fin`] = O.TS; } }
      else { upd[`pedidos/${id}/estado`] = "entregado"; upd[`pedidos/${id}/fin`] = O.TS; }
      await db.ref().update(upd);
      cerrarModal(); toast("✅ Pedido marcado como entregado");
    } catch (err) { toast("No se pudo marcar como entregado: " + (err.message || err)); }
  }

  /* FASE 2 · Cancela POR COMPLETO una factura en curso (pedido admin, solicitud de cliente o pedido en ruta):
     cambia su estado, libera al repartidor (guía / ubicación de invitado) y deja de contar como factura en ruta. */
  async function cancelarFactura(k) {
    const tipo = String(k).slice(0, 1), id = String(k).slice(2), upd = {};
    const marca = (ruta) => {
      upd[ruta + "/estado"] = "cancelado"; upd[ruta + "/forzadoPorAdmin"] = true; upd[ruta + "/forzadoTs"] = O.TS;
      upd[ruta + "/canceladoTs"] = O.TS; upd[ruta + "/motivoForzado"] = "Factura cancelada por el administrador";
    };
    const soltarGuia = (uid, ...ids) => { if (uid && guias[uid] && ids.some((x) => x && (guias[uid].ordenId === x || guias[uid].solicitudId === x))) upd["guias/" + uid] = null; };
    let nombre = "", pedidos = [];
    if (tipo === "o") {
      const o = ordenes[id]; if (!o) return toast("Ese pedido ya no está disponible.");
      if (!activa(o)) return toast(`El pedido ${cod(o.codigo)} ya está ${o.estado === "entregado" ? "entregado" : "cancelado"}: no se puede cancelar.`);
      const a = o.asignacion || {}, uid = a.tipo === "invitado" ? O.uidInvitado(id) : (a.uid || "");
      nombre = cod(o.codigo) + " · " + (o.cliente || "Sin nombre");
      marca("ordenes/" + id); upd["ordenes/" + id + "/actualizado"] = O.TS;
      if (a.tipo === "invitado") { upd["ubicaciones/" + uid] = null; upd["guias/" + uid] = null; } else soltarGuia(uid, id);
      pedidos = [id];
    } else if (tipo === "s") {
      const d = typeof SolicitudesAdmin !== "undefined" && SolicitudesAdmin.obtener ? SolicitudesAdmin.obtener(id) : null;
      if (!d) return toast("Esa solicitud ya no está disponible.");
      if (d.estado === "entregado" || d.estado === "cancelado") return toast("Esa solicitud ya está " + (d.estado === "entregado" ? "entregada" : "cancelada") + ".");
      nombre = (d.nombre || "Cliente") + (d.facturaFinal && d.facturaFinal.pedido ? " · " + d.facturaFinal.pedido : "");
      marca("solicitudes_entrantes/" + id); upd["solicitudes_entrantes/" + id + "/canceladoPor"] = "admin";
      pedidos = Object.entries(activos).filter(([, x]) => x && x.solicitudId === id).map(([t]) => t);
      soltarGuia(d.repartidorUid, id, ...pedidos);
    } else {
      const d = activos[id]; if (!d) return toast("Ese pedido ya no está en ruta.");
      nombre = (d.pedido || "Pedido") + " · " + (d.clienteNombre || (d.factura && d.factura.cliente) || "Cliente");
      pedidos = [id]; soltarGuia(d.repartidorUid, id);
    }
    if (!confirm(`¿CANCELAR POR COMPLETO la factura ${nombre}?\n\nEl pedido se cancela, el repartidor queda libre y la factura deja de estar en ruta. No se puede deshacer.`)) return;
    try {
      for (const t of pedidos) { if ((await db.ref("pedidos/" + t).once("value")).exists()) upd["pedidos/" + t + "/estado"] = "cancelado"; }
      await db.ref().update(upd);
      cerrarModal();
      try { ClientesMapa.cerrar(); } catch (_) {}
      toast("🚫 Factura cancelada por completo");
    } catch (err) { toast("No se pudo cancelar: " + (err.message || err)); }
  }

  function abrirFacturaUid(uid) {
    if (O.esInvitadoUid(uid) && ordenes[tokenInv(uid)]) return abrirDetalleFactura("o:" + tokenInv(uid));
    const f = facturasEnRuta().find((x) => {
      if (x.k.startsWith("o:")) { const o = ordenes[x.k.slice(2)]; return o && o.asignacion && o.asignacion.uid === uid; }
      if (x.k.startsWith("s:")) { const s = SolicitudesAdmin.activas().find((y) => y[0] === x.k.slice(2)); return s && s[1].repartidorUid === uid; }
      const d = activos[x.k.slice(2)]; return d && d.repartidorUid === uid;
    });
    if (f) abrirDetalleFactura(f.k); else toast("Este repartidor no tiene facturas en ruta.");
  }
  function verRecorrido(uid) {
    const u = ubic[uid];
    if (!mapa || !u || typeof u.lat !== "number") return toast("Este repartidor aún no comparte ubicación.");
    mapa.flyTo([u.lat, u.lng], 17);
    setTimeout(() => { try { if (marcadores[uid]) marcadores[uid].openPopup(); } catch (_) {} }, 700);
  }
  /* ============================================================
     RUTA DE LOS PEDIDOS QUE ENVIÉ (repartidor registrado o invitado)
     Cuando el repartidor toma el pedido se ve en el mapa: dónde retira (📦), dónde entrega (🏠/💵) y la línea
     por las calles desde su posición hasta cada parada. admin.js llama a recorridoInv en cada refresco del marcador.
     ============================================================ */
  const rutasO = {};         // token → { capa, firma, pos, ts, seq }
  const cachePatas = {};     // tramo (origen>destino) → { pts, dist, dur }
  let tRutas = null;
  const r5 = (n) => Math.round(n * 1e5) / 1e5;
  const llOk = (p) => !!p && typeof p.lat === "number" && typeof p.lng === "number" && isFinite(p.lat) && isFinite(p.lng);
  const kPata = (a, b) => r5(a.lat) + "," + r5(a.lng) + ">" + r5(b.lat) + "," + r5(b.lng);
  function distM(a, b) {
    const rad = Math.PI / 180, dLa = (b.lat - a.lat) * rad, dLo = (b.lng - a.lng) * rad;
    const h = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLo / 2) ** 2;
    return 2 * 6371000 * Math.asin(Math.sqrt(h));
  }
  function pedidoTomado(o) {
    const a = o && o.asignacion;
    if (!a || !a.tipo || !activa(o)) return false;
    if (a.tipo === "invitado") return !!a.nombre;                                   // el invitado ya abrió el enlace y puso su nombre
    return o.estado_asignacion !== "pendiente" && o.estado_asignacion !== "rechazado"; // el registrado ya lo aceptó
  }
  function paradasRuta(o) {
    const out = [];
    O.paradas(o).forEach((p, i) => { if (llOk(p)) out.push({ lat: p.lat, lng: p.lng, cual: "retiro", emoji: "📦", p, i, hecho: !!p.retirado }); });
    const extra = Array.isArray(o.entregasExtra) ? o.entregasExtra : Object.values(o.entregasExtra || {});
    [o.entrega].concat(extra).forEach((e, i) => { if (e && llOk(e)) out.push({ lat: e.lat, lng: e.lng, cual: "entrega", emoji: e.tipo === "cobro" ? "💵" : "🏠", p: e, i, hecho: false }); });
    return out;
  }
  function quitarRuta(t) {
    const r = rutasO[t]; if (!r) return;
    r.seq++; try { if (mapa) mapa.removeLayer(r.capa); } catch (_) {}
    delete rutasO[t];
  }
  async function refrescarRuta(t) {
    const o = ordenes[t];
    if (!o || !pedidoTomado(o) || typeof mapa === "undefined" || !mapa) return quitarRuta(t);
    const stops = paradasRuta(o), pend = stops.filter((x) => !x.hecho);
    if (!pend.length) return quitarRuta(t);
    const a = o.asignacion, uid = a.tipo === "invitado" ? O.uidInvitado(t) : a.uid;
    const u = uid && ubic[uid], pos = u && llOk(u) ? { lat: u.lat, lng: u.lng } : null;
    let r = rutasO[t];
    if (!r) r = rutasO[t] = { capa: L.layerGroup().addTo(mapa), firma: "", pos: null, ts: 0, seq: 0 };
    const firma = stops.map((x) => r5(x.lat) + "," + r5(x.lng) + (x.hecho ? "x" : "")).join("|");
    const cambio = firma !== r.firma;
    const movio = !!pos && (!r.pos || distM(pos, r.pos) > 60) && Date.now() - r.ts > 15000;
    if (!cambio && !movio) return;
    r.firma = firma; r.ts = Date.now(); if (pos) r.pos = pos;
    const seq = ++r.seq, color = colorUid(uid || t);
    const seqPts = (pos ? [pos] : []).concat(pend);
    if (Object.keys(cachePatas).length > 250) Object.keys(cachePatas).forEach((k) => delete cachePatas[k]);
    const patas = await Promise.all(seqPts.slice(0, -1).map(async (p0, k) => {
      const p1 = seqPts[k + 1], key = kPata(p0, p1);
      if (cachePatas[key]) return cachePatas[key];
      try {
        const res = await O.rutaCalles({ lat: p0.lat, lng: p0.lng }, { lat: p1.lat, lng: p1.lng });
        if (res && res.pts) { cachePatas[key] = res; return res; }
      } catch (_) {}
      return null;
    }));
    if (r.seq !== seq || rutasO[t] !== r) return;               // llegó un cambio más nuevo mientras se calculaba
    r.capa.clearLayers();
    patas.forEach((res, k) => {
      const p0 = seqPts[k], p1 = seqPts[k + 1];
      const linea = res && res.pts ? [[p0.lat, p0.lng], ...res.pts, [p1.lat, p1.lng]] : [[p0.lat, p0.lng], [p1.lat, p1.lng]];
      const actual = !!pos && k === 0, w = actual ? 6 : 4;
      L.polyline(linea, { color: "#fff", weight: w + 4, opacity: .9, interactive: false }).addTo(r.capa);
      L.polyline(linea, { color, weight: w, opacity: res ? (actual ? .95 : .75) : .6, dashArray: res ? (actual ? null : "2 9") : "6 8", lineCap: "round", interactive: false }).addTo(r.capa);
    });
    const nRet = O.paradas(o).length, rep = a.nombre || nombreUid(uid);
    stops.forEach((x) => {
      const titulo = x.cual === "retiro" ? (nRet > 1 ? "Retiro " + (x.i + 1) : "Retiro") + (x.hecho ? " ✅" : "") : (x.emoji === "💵" ? "Lugar de cobro" : "Entrega") + (x.i > 0 ? " " + (x.i + 1) : "");
      L.marker([x.lat, x.lng], { icon: O.pinIcono(x.cual, x.emoji), opacity: x.hecho ? .45 : 1, zIndexOffset: 300, keyboard: false })
        .bindPopup(`<div class="pop-rep"><strong>${x.emoji} ${esc(titulo)}</strong><small>${esc(x.p.texto || "—")}${x.p.producto ? " — " + esc(x.p.producto) : ""}</small><small>Pedido ${esc(cod(o.codigo))} · 🛵 ${esc(rep)}</small></div>`, { autoPanPaddingTopLeft: [16, 110], autoPanPaddingBottomRight: [90, 110] })
        .addTo(r.capa);
    });
  }
  function refrescarRutas() {
    Object.keys(rutasO).forEach((t) => { if (!ordenes[t]) quitarRuta(t); });
    Object.keys(ordenes).forEach((t) => { refrescarRuta(t).catch((e) => console.warn("[ruta pedido]", e)); });
  }
  function pedirRutas() {
    if (tRutas) return;
    tRutas = setTimeout(() => { tRutas = null; try { refrescarRutas(); } catch (e) { console.warn("[rutas pedidos]", e); } }, 1200);
  }
  const recorridoInv = () => pedirRutas();

  function iniciar() {
    detener(); primera = true;
    // FASE ÚNICA · Arrancar el módulo EQUIPO lo antes posible (aunque el mapa falle)
    try { EQUIPO.iniciar(); } catch (e) { console.error("[EQUIPO] iniciar:", e); }
    if (!listo) {
      listo = true;
      try { vigilarCapasMapa(); } catch (e) { console.warn("[capas mapa]", e); }
      mapa.on("preclick", () => { busqAbierta = !el("resBusq").classList.contains("oculto"); });
      mapa.on("popupclose", () => { popupCerrado = Date.now(); });
      mapa.on("dblclick zoomstart movestart", cancelarClick);
      try { iniciarPulsacionLarga(); } catch (e) { console.warn("[pulsación larga]", e); }
      new MutationObserver(() => { if (el("modalAdmin").classList.contains("oculto")) quitarTemp(); }).observe(el("modalAdmin"), { attributes: true, attributeFilter: ["class"] });
      
      document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => { cerrarMapaForm(); cerrarAsistente(); if (b.dataset.tab === "panelPedidos") pintarSelectorReg(); }));
      try { Brujula.iniciar(); ChatMessenger.iniciar(); } catch (e) { console.warn("[FASE2] brújula/chat:", e); }
      const btnFv = el("btnFacturasVivo"); if (btnFv) btnFv.onclick = abrirFacturasEnRuta;
      el("pdCrear").onclick = crearPedido;
      el("pdAsistente").onclick = () => abrirAsistente(0);
      el("pdClasico").onclick = () => { const f = el("pdAsistente").closest(".pd-form"), c = f.classList.toggle("pd-modo-asist"); el("pdClasico").textContent = c ? "Usar formulario clásico" : "Volver al paso a paso"; };
      el("pdDelivery").addEventListener("input", alEscribirDelivery);
      el("pdIvaBase").addEventListener("input", pintarTotalDelivery);
      el("pdIvaExtra").addEventListener("input", pintarTotalDelivery);
      el("pdIvaExtra").addEventListener("change", () => { if (el("pdIvaExtra").value === "") el("pdIvaExtra").value = "0"; pintarTotalDelivery(); });
      pintarTotalDelivery();
      pintarLugares();
      el("pdAbrirMapa").onclick = () => abrirMapaForm("retiro", 0);
      el("pdAddRetiro").onclick = () => abrirMapaForm("retiro", añadir("retiro"));
      el("pdAddEntrega").onclick = () => abrirMapaForm("entrega", añadir("entrega"));
      el("pdLista").addEventListener("input", (e) => {
        const f = e.target.closest("[data-i]"); if (f && f.dataset.k === "retiro" && e.target.dataset.f === "producto") retirosForm[+f.dataset.i].producto = e.target.value;
      });
      el("pdLista").addEventListener("click", (e) => {
        const b = e.target.closest("button[data-a]"), f = e.target.closest("[data-i]"); if (b && f) abrirMapaForm(f.dataset.k, +f.dataset.i);
      });
      el("listaPedidos").onclick = (e) => {
        const b = e.target.closest("button[data-pa]"); if (!b) return;
        const t = b.dataset.t, o = ordenes[t], a = b.dataset.pa; if (!o) return;
        if (a === "chatinv") abrirChatInv(t);
        else if (a === "linkinv") mostrarEnlaces(t, o);
        else if (a === "linkcli") copiar(O.urlCliente(t));
        else if (a === "factura") abrirDetalleFactura("o:" + t);
        else if (a === "recorrido") verRecorrido(O.uidInvitado(t));
        else if (a === "asignar") asignarExistente(t);
        else if (a === "cancelar") cancelarOrden(t);
        else if (a === "quitarrep") quitarRepartidor(t);
        else if (a === "forzar-ent") forzarEstadoOrden(t, "entregado");
        else if (a === "forzar-canc") forzarEstadoOrden(t, "cancelado");
        else if (a === "borrar") { if (confirm("¿Eliminar este pedido del historial?")) db.ref("ordenes/" + t).remove().catch((err) => toast(err.message)); }
      };
      modoAsignacion("registrado");
    }
    escucharChatInv();
    ref = db.ref("ordenes").orderByChild("creado").limitToLast(60);
    ref.on("value", (s) => {
      const nuevo = s.val() || {};
      if (!primera) avisarCambios(nuevo);
      else limpiarPushCliente(Object.entries(nuevo).filter(([, o]) => o && (o.estado === "entregado" || o.estado === "cancelado")).map(([t]) => t));   // al abrir la app: quita los push de pedidos ya cerrados
      primera = false; ordenes = nuevo;
      pintarOrdenes(); pintarSelectorReg(); pintarEquipo(); pintarLista(); pedirRutas();
      try { ClientesMapa.pedirPintar(); } catch (_) {}
    }, () => { el("listaPedidos").innerHTML = '<p class="ayuda">Sin permiso para leer "ordenes". Revisa las reglas de Firebase.</p>'; });
  }
  function detener() {
    if (ref) { ref.off(); ref = null; }
    if (refChatInv) { refChatInv.off(); refChatInv = null; }
    clearTimeout(tRutas); tRutas = null; Object.keys(rutasO).forEach(quitarRuta);
    ordenes = {}; resInv = {}; sinLeerInv = {};
    try { EQUIPO.detener(); } catch (e) {}
    cerrarMapaForm(); quitarTemp(); cancelarClick(); cancelarHold();
  }

  return {
    iniciar, detener, clickMapa, htmlInvitados, notaRep, cerrarInvitado, accionInvitado, expulsarInvitado, chatInvitado,
    invCerrado, tokenInv, cerrarMapaForm, clienteDe: (t) => (ordenes[t] && ordenes[t].cliente) || "",
    forzarEstadoOrden, asignarManual,
    abrirFacturasEnRuta, abrirFacturaUid, verRecorrido, recorridoInv, volverALista, cancelarFactura,
    fv: { fila: filaFv, items: itemsFv, totales: totalesFv, sub: subFv, extras: extrasFv, banner: bannerFv, dinero },
    cambiosNombre: (uid, v) => { const u = {}; Object.entries(ordenes).forEach(([t, o]) => { const a = o && typeof o === "object" ? o.asignacion : null; if (a && a.tipo === "registrado" && a.uid === uid && activa(o)) u["ordenes/" + t + "/asignacion/nombre"] = v; }); return u; },
    ordenesActivas: () => Object.entries(ordenes).filter(([, o]) => o && typeof o === "object" && activa(o)),
    codigo: cod
  };
})();


/* ============================================================
   FASE ÚNICA · EQUIPO (renderizado robusto y auto-recuperable)
   ------------------------------------------------------------
   - Registra su PROPIO listener de repartidores + repartidorFotos.
   - Reemplaza window.pintarEquipo() para que TODAS las llamadas
     (de admin.js y de ordenes-admin.js) usen esta versión defensiva.
   - try/catch por fila: si una fila falla, las demás se pintan igual.
   - Detecta errores de permisos / red y ofrece botón "Reintentar".
   - Reintenta automáticamente 3 veces (15 s entre cada intento).
   - Botón "🔄 Recargar" en admin.html llama a refrescarManual().
   ============================================================ */
const EQUIPO = (() => {
  const g = (id) => document.getElementById(id);
  const cache = { registrados: {}, fotos: {}, error: null, cargando: true };
  let refRep = null, refFotos = null, tRetry = null, intentos = 0, lastHash = "";


  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function render(force) {
    const cont = g("listaEquipo");
    if (!cont) { console.warn("[EQUIPO] No existe #listaEquipo"); return; }

    const hash = (() => {
      try { return JSON.stringify([Object.keys(cache.registrados).sort().map((k) => [k, cache.registrados[k] && (cache.registrados[k].usuario || cache.registrados[k].nombre || "")]), cache.fotos, (typeof fotosCache !== "undefined" ? Object.keys(fotosCache).map((k) => k + ":" + String(fotosCache[k]).length) : []), cache.error && (cache.error.message || cache.error.code), cache.cargando]); }
      catch (_) { return ""; }
    })();
    if (!force && hash && hash === lastHash) return;
    lastHash = hash;

    // A. Error de Firebase
    if (cache.error) {
      const mensaje = cache.error.message || cache.error.code || "error desconocido";
      cont.innerHTML =
        '<div class="estado error" style="margin:0 0 10px" role="alert">' +
        '<div style="flex:1;min-width:0">⚠️ No se pudo leer la lista de repartidores: ' + esc(mensaje) + '. Verifica tu conexión y las reglas de Firebase (admins).</div>' +
        '</div>' +
        '<button id="eqRetry" class="mini primario" type="button" style="width:auto;height:40px;padding:0 16px;border-radius:12px">🔄 Reintentar</button>';
      const btn = g("eqRetry");
      if (btn) btn.onclick = () => { intentos = 0; iniciar(); };
      return;
    }

    // B. Estado de carga
    if (cache.cargando) {
      cont.innerHTML = '<p class="ayuda">Cargando repartidores…</p>';
      return;
    }

    // C. Lista de IDs válidos (objetos)
    const data = cache.registrados || {};
    const ids = Object.keys(data).filter((uid) => {
      const r = data[uid];
      return r && typeof r === "object";
    });

    // D. Invitados activos (desde PedidosAdmin)
    let invitados = "";
    try {
      if (typeof PedidosAdmin !== "undefined" && typeof PedidosAdmin.htmlInvitados === "function") {
        invitados = PedidosAdmin.htmlInvitados() || "";
      }
    } catch (e) { console.warn("[EQUIPO] invitados:", e); }

    // E. Vacío real
    if (!ids.length && !invitados) {
      cont.innerHTML = '<p class="ayuda">Aún no hay repartidores registrados. Usa el formulario de arriba para crear el primero.</p>';
      return;
    }

    // F. Renderizar cada tarjeta (con try/catch por fila)
    const filas = ids.map((uid) => {
      try {
        const r = data[uid] || {};
        const nombre = r.usuario || r.nombre || (r.email ? String(r.email).split("@")[0] : "") || "Repartidor";
        const email = r.email || "";
        const tel = r.telefono || "";

        let estado = "sinDatos", estadoLabel = "Sin datos", estadoClase = "";
        try {
          if (typeof estadoDe === "function") {
            estado = estadoDe(uid);
            if (typeof ETIQUETA !== "undefined" && Array.isArray(ETIQUETA[estado])) {
              estadoLabel = ETIQUETA[estado][0];
              estadoClase = ETIQUETA[estado][1] || "";
            }
          }
        } catch (_) {}

        const avatar = (typeof RIDER_SVG !== "undefined" && RIDER_SVG) ? RIDER_SVG : '<span style="font-size:24px;display:grid;place-items:center;width:100%;height:100%">🛵</span>';
        const foto = (typeof fotosCache !== "undefined" && fotosCache[uid]) || cache.fotos[uid];
        const tieneFoto = foto && typeof foto === "string" && foto.indexOf("data:image/") === 0;
        const avatarStyle = tieneFoto ? ' style="background-image:url(\'' + foto + '\');background-size:cover;background-position:center;background-color:transparent"' : "";
        const avatarInner = tieneFoto ? "" : avatar;

        return '<div class="tarjeta-rep" data-uid="' + esc(uid) + '">' +
          '<div class="fila">' +
          '<span class="avatar' + (tieneFoto ? ' con-foto' : '') + '" data-av="' + esc(uid) + '"' + avatarStyle + '>' + avatarInner + '</span>' +
          '<div class="datos">' +
          '<strong>' + esc(nombre) + '</strong>' +
          '<small>' + (email ? esc(email) : "Sin correo registrado · " + esc(String(uid).slice(0, 8)) + "…") + '</small>' +
          '<small>📱 ' + (tel ? "WhatsApp +" + esc(tel) : "Sin WhatsApp guardado") + '</small>' +
          '</div>' +
          '<span class="chip ' + esc(estadoClase) + '">' + esc(estadoLabel) + '</span>' +
          '</div>' +
          '<div class="acciones-fila">' +
          '<button class="mini" data-foto-uid="' + esc(uid) + '" data-foto-nom="' + esc(nombre) + '" type="button">📷 Foto</button>' +
          '<button class="mini" data-accion="nombre" data-uid="' + esc(uid) + '" type="button">✏️ Nombre</button>' +
          '<button class="mini" data-accion="telefono" data-uid="' + esc(uid) + '" type="button">' + (tel ? "Editar WhatsApp" : "Agregar WhatsApp") + '</button>' +
          (email ? '<button class="mini" data-accion="reset" data-uid="' + esc(uid) + '" type="button">Restablecer clave</button>' : '') +
          '<button class="mini peligro" data-accion="quitar" data-uid="' + esc(uid) + '" type="button">Quitar</button>' +
          '</div>' +
          '</div>';
      } catch (e) {
        console.error("[EQUIPO] error renderizando uid=" + uid, e);
        return '<div class="tarjeta-rep" style="border-color:#E5322D"><small>⚠️ Error al mostrar el repartidor ' + esc(String(uid).slice(0, 8)) + '…</small></div>';
      }
    }).join("");

    // G. Insertar HTML final
    let html = filas;
    if (invitados) html += '<h3 class="sec">Invitados activos</h3>' + invitados;
    cont.innerHTML = html;

    // H. Aplicar fotos vía función de admin.js (por si el listener de allí trae más)
    try {
      if (typeof aplicarFotosAvatares === "function") aplicarFotosAvatares();
    } catch (_) {}
  }

  function iniciar() {
    detener();
    cache.cargando = true;
    cache.error = null;
    render(true);

    // Botón "Recargar" en admin.html
    const btnRecargar = g("btnRecargarEquipo");
    if (btnRecargar && !btnRecargar._eqBound) {
      btnRecargar._eqBound = true;
      btnRecargar.onclick = () => { intentos = 0; iniciar(); };
    }

    if (typeof db === "undefined") {
      cache.error = { message: "Firebase no está inicializado" };
      cache.cargando = false;
      render(true);
      return;
    }

    // Listener de repartidores
    try {
      refRep = db.ref("repartidores");
      refRep.on("value", (s) => {
        const data = s.val();
        cache.cargando = false;
        if (data === null) {
          cache.registrados = {};
          cache.error = null;
        } else if (typeof data === "object") {
          cache.registrados = data;
          cache.error = null;
        } else {
          cache.registrados = {};
          cache.error = { message: "Estructura inesperada en repartidores/ (se esperaba objeto)" };
        }
        render(true);
      }, (err) => {
        console.error("[EQUIPO] repartidores:", err);
        cache.cargando = false;
        cache.error = err || { message: "Error al leer Firebase" };
        render(true);
        if (intentos < 3) {
          intentos++;
          clearTimeout(tRetry);
          tRetry = setTimeout(() => iniciar(), 15000);
        }
      });
    } catch (e) {
      console.error("[EQUIPO] refRep:", e);
      cache.cargando = false;
      cache.error = e;
      render(true);
    }

    // Las fotos las trae admin.js (un listener por repartidor: las reglas no permiten leer la lista completa) y llaman a render(true)
  }

  function detener() {
    if (refRep) { try { refRep.off(); } catch (_) {} refRep = null; }
    if (refFotos) { try { refFotos.off(); } catch (_) {} refFotos = null; }
    clearTimeout(tRetry); tRetry = null;
    intentos = 0;
    lastHash = "";
  }

  return { iniciar, detener, render, refrescarManual: iniciar };
})();

// Sobrescribir pintarEquipo() para que todas las llamadas (de admin.js y de
// ordenes-admin.js) usen el renderizado robusto de EQUIPO.
try { window.pintarEquipo = () => EQUIPO.render(); } catch (_) {}


/* ============================================================
   FASE 3 · Cortinas (minimizar / maximizar) de los módulos de "Equipo":
   Tu equipo · Facturas del día · Calificaciones de clientes.
   El estado de cada cortina se recuerda en este aparato.
   ============================================================ */
const CortinasEquipo = (() => {
  const CLAVE = "admin_equipo_cortinas";
  const panel = document.getElementById("panelEquipo");
  let estado = {};
  try { estado = JSON.parse(localStorage.getItem(CLAVE) || "{}") || {}; } catch (_) { estado = {}; }

  function aplicar(mod, abierta) {
    mod.classList.toggle("cerrada", !abierta);
    const t = mod.querySelector(".eq-toggle");
    if (t) t.setAttribute("aria-expanded", abierta ? "true" : "false");
    const c = mod.querySelector(".eq-cuerpo");
    if (c && "inert" in c) c.inert = !abierta;
  }
  function guardar() { try { localStorage.setItem(CLAVE, JSON.stringify(estado)); } catch (_) {} }
  function alternar(mod) {
    const abrir = mod.classList.contains("cerrada");
    aplicar(mod, abrir);
    estado[mod.id] = abrir;
    guardar();
  }
  if (panel) {
    panel.querySelectorAll(".eq-mod").forEach((mod) => aplicar(mod, estado[mod.id] !== false));
    panel.addEventListener("click", (e) => {
      const t = e.target.closest(".eq-toggle");
      if (!t || !panel.contains(t)) return;
      const mod = t.closest(".eq-mod");
      if (mod) alternar(mod);
    });
  }
  return { alternar, aplicar };
})();


/* ============================================================
   2) SOLICITUDES ADMIN (Chats, Modo Espectador, Palomitas)
   ============================================================ */
const SolicitudesAdmin = (() => {
  const RAIZ = "solicitudes_entrantes", RAIZ_FOTOS = "solicitudes_fotos", RAIZ_CLIENTES = "clientes", PANEL = "panelSolicitudes";
  const g = (id) => document.getElementById(id);
  let consulta = null, lista = {}, filtro = "todos", fecha = "", texto = "", visorId = null, consultaMsgs = null, ultDia = null, origenVisor = "";
  let refUbic = null, ubic = {};
  let refLeidos = null, refUltimaDir = null, lect = {}, ultimaDirCliente = null;
  let refContacto = null, contactoCliente = null;   // contactosClientes/{clienteId}: solo lo puede leer el admin

  /* Datos del cliente (nombre, apellido y celular) en cada solicitud: se piden bajo demanda y se guardan en memoria */
  const contactos = {}; let tReCont = null;
  const contactoValido = (c) => !!(c && typeof c === "object" && c.completo && c.telefono && c.codigo && c.nombre && c.apellido);
  const formatoTel = (c) => { const n = String(c.telefono); return c.codigo + " " + (n.length > 4 ? n.slice(0, n.length - 4) + " " + n.slice(-4) : n); };
  function contactoDe(d) {
    const id = d && d.clienteId; if (!id) return null;
    const e = contactos[id];
    if (e && (e.cargando || e.c || Date.now() - e.ts < 30000)) return e.c;
    contactos[id] = { c: e ? e.c : null, ts: Date.now(), cargando: true };
    db.ref("contactosClientes/" + id).once("value").then(
      (s) => { const c = s.val(); contactos[id] = { c: contactoValido(c) ? c : null, ts: Date.now(), cargando: false }; },
      () => { contactos[id] = { c: null, ts: Date.now(), cargando: false }; }
    ).then(() => {
      clearTimeout(tReCont);
      tReCont = setTimeout(() => { try { pintar(); } catch (_) {} if (visorId) { try { cabeceraVisor(); } catch (_) {} } }, 150);
    });
    return null;
  }
  /* Copia al portapapeles (con respaldo para webviews que no tienen navigator.clipboard) */
  async function copiarTexto(txt) {
    let ok = false;
    try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(txt); ok = true; } } catch (_) {}
    if (!ok) {
      try {
        const ta = document.createElement("textarea");
        ta.value = txt; ta.setAttribute("readonly", ""); ta.style.cssText = "position:fixed;top:0;left:0;opacity:0";
        document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, txt.length);
        ok = document.execCommand("copy"); ta.remove();
      } catch (_) {}
    }
    if (typeof toast === "function") toast(ok ? "📋 Número copiado: " + txt : "No se pudo copiar el número");
  }
  let mapa = null, marcaCli = null, marcaRep = null, linea = null, encuadrado = false;
  const vistos = new Set(), sel = new Set();
  let cargada = false;
  const avisadas = new Set();
  const COLOR_TICK_ENVIADO = "#8696A0", COLOR_TICK_LEIDO = "#25D366";

  const fin = (d) => !!d && (d.estado === "entregado" || d.estado === "cancelado");
  const estadoDe = (d) => (fin(d) ? d.estado : d.repartidorUid ? "atendido" : "nuevo");
  const dinero = (n) => "C$ " + (Number(n) || 0).toFixed(2);
  const hoyClave = () => { const t = new Date(); return t.getFullYear() + "-" + String(t.getMonth() + 1).padStart(2, "0") + "-" + String(t.getDate()).padStart(2, "0"); };
  const CLAVE_CORTINA = "admin_solicitudes_cortina";
  let cortinaAbierta = true; try { cortinaAbierta = localStorage.getItem(CLAVE_CORTINA) !== "0"; } catch (_) {}
  function aplicarCortina() {
    const p = g(PANEL), b = g("saCortina"); if (!p || !b) return;
    p.classList.toggle("sa-min", !cortinaAbierta);
    b.setAttribute("aria-expanded", String(cortinaAbierta));
    b.querySelector(".sa-cortina-txt").textContent = cortinaAbierta ? "Minimizar" : "Mostrar";
    const lista = g("saLista"); if (lista && "inert" in lista) lista.inert = !cortinaAbierta;
  }
  function contarCortina(n) { const c = g("saCortinaN"); if (c) c.textContent = String(n); }
  const horaDe = (ts) => new Date(ts).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
  const cortar = (s, n) => String(s == null ? "" : s).slice(0, n);
  const okLL = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180;
  
  function etiquetaDia(ts) {
    const d = new Date(ts), hoy = new Date();
    const ini = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const dif = Math.round((ini(hoy) - ini(d)) / 86400000);
    return dif === 0 ? "Hoy" : dif === 1 ? "Ayer" : d.toLocaleDateString("es", { day: "numeric", month: "long" });
  }
  function el(tag, clase, texto) {
    const e = document.createElement(tag);
    if (clase) e.className = clase;
    if (texto !== undefined) e.textContent = texto;
    return e;
  }
  function diaDe(d) {
    const t = new Date(Number(d && (d.creado || d.ts)) || 0);
    return t.getFullYear() + "-" + String(t.getMonth() + 1).padStart(2, "0") + "-" + String(t.getDate()).padStart(2, "0");
  }
  function iconoWA() {
    const ns = "http://www.w3.org/2000/svg", s = document.createElementNS(ns, "svg"), p = document.createElementNS(ns, "path");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("width", "14"); s.setAttribute("height", "14"); s.setAttribute("aria-hidden", "true");
    p.setAttribute("fill", "currentColor");
    p.setAttribute("d", "M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm5.2 14.2c-.2.6-1.2 1.2-1.7 1.2-.4.1-1 .1-1.6-.1-.4-.1-.9-.3-1.5-.6-2.6-1.1-4.3-3.8-4.4-4-.1-.2-1-1.3-1-2.5s.6-1.8.9-2c.2-.3.5-.3.7-.3h.5c.2 0 .4 0 .6.5l.8 2c.1.2.1.3 0 .5l-.3.4-.4.5c-.1.1-.3.3-.1.6.2.3.8 1.3 1.7 2.1 1.1 1 2.1 1.3 2.4 1.5.3.1.5.1.6-.1l.8-1c.2-.2.4-.2.6-.1l1.9.9c.3.1.5.2.5.3.1.2.1.8-.1 1.4z");
    s.appendChild(p);
    return s;
  }
  function chipEstado(d) {
    const est = estadoDe(d), nom = cortar(d.repartidorNombre || "un repartidor", 30);
    if (est === "nuevo") return el("span", "sa-estado", "Sin atender");
    if (est === "atendido") { const c = el("span", "sa-estado wa"); c.appendChild(iconoWA()); c.appendChild(document.createTextNode(" Con pedido · " + nom)); return c; }
    if (est === "entregado") return el("span", "sa-estado entregado", "✅ Entregado" + (d.repartidorNombre ? " · " + nom : "") + (d.forzadoPorAdmin ? " · forzado" : ""));
    return el("span", "sa-estado cancelado", "🚫 Cancelado" + (d.motivoCancelacion === "cliente" ? " · lo decidió el cliente" : "") + (d.forzadoPorAdmin ? " · forzado" : ""));
  }
  const nrm = (x) => String(x == null ? "" : x).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  function hace(ts) {
    const t = Number(ts); if (!t) return "";
    const m = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (m < 1) return "ahora";
    if (m < 60) return "hace " + m + " min";
    const h = Math.round(m / 60); if (h < 24) return "hace " + h + " h";
    const dd = Math.round(h / 24); return "hace " + dd + (dd === 1 ? " día" : " días");
  }
  const estrellas = (n) => "★".repeat(n) + "☆".repeat(5 - n);
  const valoracion = (d) => { const n = Number(d && d.valoracion && d.valoracion.estrellas); return n >= 1 && n <= 5 ? Math.round(n) : 0; };
  
  function msg(texto, error) {
    const m = g("saMsg");
    if (!m) return;
    m.textContent = texto || "";
    m.className = "sa-msg" + (error ? " error" : "") + (texto ? "" : " oculto");
  }

  /* ============================================================
     FASE 2 · AVISOS DEL CICLO DE VIDA DEL PEDIDO DEL CLIENTE
     nuevo → tomado → entrega (llegadaTs) → entregado / cancelado.
     Cada aviso: voz (Voz.solicitudEvento) + toast + notificación.
     Se avisa solo de cambios posteriores a la primera carga y una sola vez por evento.
     ============================================================ */
  const vistosEv = new Set();
  let notifOyente = false;
  function irASolicitud(id) {
    try { irAPestana("panelSolicitudes"); } catch (_) {}
    setTimeout(() => { if (lista[id]) abrirVisor(id, PANEL); }, 150);
  }
  window.__irASolicitud = irASolicitud;   // lo usa el Service Worker (sw.js) al tocar una notificación push
  /* FASE 2 (push) · el Service Worker avisa que llegó un push (app abierta, minimizada o en segundo plano): voz + refresco. */
  const TIPOS_VOZ_PUSH = ["sol_nuevo", "pedido_whatsapp", "whatsapp", "pedido"];
  const TIPOS_VOZ_CHAT = ["mensaje_repartidor", "chat_repartidor", "mensaje"];
  window.addEventListener("push-admin-recibido", (ev) => {
    const d = (ev && ev.detail) || {}, t = String(d.tipo || "sol_nuevo");
    if (TIPOS_VOZ_CHAT.indexOf(t) !== -1) { try { Voz.chatAviso("repartidor_admin"); } catch (_) {} }   // "El repartidor te ha escrito"
    else if (TIPOS_VOZ_PUSH.indexOf(t) !== -1) { try { Voz.alertaPedido(); } catch (_) {} }
  });
  async function notificarLocal(titulo, cuerpo, id, tipo) {
    try {
      const LN = typeof adminPlug === "function" ? adminPlug("LocalNotifications") : null;
      if (LN) {
        let p = await LN.checkPermissions();
        if (p.display !== "granted") p = await LN.requestPermissions();
        if (p.display === "granted") {
          if (!notifOyente) {
            notifOyente = true;
            LN.addListener("localNotificationActionPerformed", (e) => { const x = e && e.notification && e.notification.extra; if (x && x.solicitud) irASolicitud(x.solicitud); });
          }
          await LN.schedule({ notifications: [{ id: (Date.now() % 2147483000) + 1, title: titulo, body: cuerpo, channelId: "admin", extra: { solicitud: id, tipo } }] });
          return;
        }
      }
    } catch (_) {}
    try {
      if (typeof Notification !== "undefined" && Notification.permission === "granted") {
        const n = new Notification(titulo, { body: cuerpo, tag: "sol-" + id + "-" + tipo });
        n.onclick = () => { window.focus(); irASolicitud(id); n.close(); };
      }
    } catch (_) {}
  }
  const TITULO_EV = { nuevo: "📥 Nuevo pedido de cliente", tomado: "🛵 Pedido tomado", entrega: "📍 Va a entregar", entregado: "✅ Pedido entregado", cancelado: "🚫 Pedido cancelado" };
  function eventosDe(k, d) {
    const l = [{ c: k + ":nuevo", t: "nuevo" }];
    if (d.repartidorUid) l.push({ c: k + ":tomado:" + d.repartidorUid, t: "tomado" });
    if (d.llegadaTs) l.push({ c: k + ":entrega", t: "entrega" });
    if (d.estado === "entregado") l.push({ c: k + ":entregado", t: "entregado" });
    else if (d.estado === "cancelado") l.push({ c: k + ":cancelado", t: "cancelado" });
    return l;
  }
  function revisarEventos(avisar) {
    Object.keys(lista).forEach((k) => {
      const d = lista[k]; if (!d || typeof d !== "object") return;
      const nuevos = eventosDe(k, d).filter((e) => !vistosEv.has(e.c));
      nuevos.forEach((e) => vistosEv.add(e.c));
      if (!avisar || !nuevos.length) return;
      const e = nuevos[nuevos.length - 1], p = d.pedido || {};
      const por = d.canceladoPor || d.motivoCancelacion || "";
      if ((e.t === "entregado" || e.t === "cancelado") && (d.forzadoPorAdmin || por === "admin")) return;   // lo hizo el propio admin
      const args = { cliente: cortar(d.nombre || "Cliente", 30), repartidor: cortar(d.repartidorNombre || "", 30), quiere: cortar(p.quiere || "", 80), origen: cortar(p.origen || "", 50), por };
      const texto = e.t === "nuevo" ? (Voz.alertaPedido(), Voz.FRASES.solicitudNueva(args.cliente, args.quiere, args.origen)) : Voz.solicitudEvento(e.t, args);   // nuevo → "Hay una solicitud de pedido"
      if (typeof toast === "function") toast(TITULO_EV[e.t].slice(0, 2) + " " + texto);
      notificarLocal(TITULO_EV[e.t], texto, k, e.t);
      if (typeof PushAdmin !== "undefined" && PushAdmin.solicitud) PushAdmin.solicitud(e.t, texto, k);
    });
  }

  /* Aviso de voz por cada mensaje nuevo de los chats de solicitudes (cliente ↔ repartidor) */
  function revisarMensajes(antes) {
    Object.keys(lista).forEach((k) => {
      const d = lista[k], a = antes && antes[k];
      if (!d || !a || typeof d !== "object" || typeof a !== "object") return;
      if (!(Number(d.ts) > Number(a.ts || 0))) return;
      if (d.ultimoMensaje === a.ultimoMensaje && d.ultimoDe === a.ultimoDe) return;   // el cambio no fue un mensaje nuevo
      try {
        if (d.ultimoDe === "cliente") Voz.chatAviso(d.repartidorUid ? "cliente_repartidor" : "cliente");   // "El cliente ha escrito (al repartidor)"
        else if (d.ultimoDe === "repartidor") Voz.chatAviso("repartidor_cliente");                          // "El repartidor ha escrito al cliente"
      } catch (_) {}
    });
  }
  function iniciar() {
    detener();
    cargada = false; avisadas.clear(); vistosEv.clear();
    consulta = db.ref(RAIZ).limitToLast(100);
    consulta.on("value", (s) => {
      const antes = lista;
      lista = s.val() || {};
      revisarEventos(cargada);
      if (cargada) revisarMensajes(antes);
      cargada = true;
      [...sel].forEach((id) => { if (!lista[id] || !fin(lista[id])) sel.delete(id); });
      pintar();
      if (visorId) { cabeceraVisor(); actualizarMapa(false); }
    }, (e) => {
      lista = {};
      pintar(e && e.code === "PERMISSION_DENIED" ? "Sin permiso para leer “solicitudes_entrantes”." : "No se pudieron cargar las solicitudes.");
    });
    refUbic = db.ref("ubicaciones");
    refUbic.on("value", (s) => { ubic = s.val() || {}; pintarServicio(); }, () => { ubic = {}; pintarServicio(); });
  }
  function detener() {
    if (consulta) { consulta.off(); consulta = null; }
    if (refUbic) { refUbic.off(); refUbic = null; }
    if (refLeidos) { refLeidos.off(); refLeidos = null; }
    if (refUltimaDir) { refUltimaDir.off(); refUltimaDir = null; }
    lect = {}; ultimaDirCliente = null;
    limpiarVisor();
    lista = {}; ubic = {}; sel.clear();
    pintar();
  }
  function pintarServicio() {
    const c = g("saServicio"); if (!c) return;
    c.textContent = "";
    const ids = Object.keys(ubic).filter((u) => ubic[u] && ubic[u].conPedido === true && ubic[u].enLinea !== false);
    ids.forEach((u) => { const x = el("span", "sa-estado wa"); x.appendChild(iconoWA()); x.appendChild(document.createTextNode(" " + cortar(ubic[u].usuario || "Repartidor", 24) + " · con pedido")); c.appendChild(x); });
    c.classList.toggle("oculto", !ids.length);
  }
  function coincide(k) {
    const q = nrm(texto).trim(); if (!q) return true;
    const d = lista[k], p = d.pedido || {};
    const ce = (contactos[d.clienteId] || {}).c;   // también se busca por apellido y celular
    return nrm([d.nombre, ce ? ce.apellido + " " + ce.telefono + " " + ce.completo : "", p.quiere, p.origen, d.repartidorNombre, k, d.ultimoMensaje].join(" ")).includes(q);
  }
  function baseKeys() {
    return Object.keys(lista).filter((k) => lista[k] && typeof lista[k] === "object" && (!fecha || diaDe(lista[k]) === fecha) && coincide(k));
  }
  function visibles() {
    return baseKeys()
      .filter((k) => {
        const e = estadoDe(lista[k]);
        if (filtro === "nuevo" && e !== "nuevo") return false;
        if (filtro === "atendido" && e !== "atendido") return false;
        if (filtro === "finalizado" && !fin(lista[k])) return false;
        return true;
      })
      .sort((a, b) => (Number(lista[b].ts) || 0) - (Number(lista[a].ts) || 0));
  }

  function pintar(error) {
    const caja = g("saLista"); if (!caja) return;
    caja.textContent = "";
    const todas = Object.keys(lista).filter((k) => lista[k] && typeof lista[k] === "object");
    const sinAtender = todas.filter((k) => estadoDe(lista[k]) === "nuevo").length;
    const badge = g("saBadge");
    if (badge) { badge.textContent = String(sinAtender); badge.classList.toggle("oculto", !sinAtender); }
    const vals = todas.map((k) => valoracion(lista[k])).filter(Boolean);
    g("saResumen").textContent = vals.length ? "⭐ " + (vals.reduce((t, n) => t + n, 0) / vals.length).toFixed(1) + " de promedio · " + vals.length + " valoración" + (vals.length > 1 ? "es" : "") : "";
    const bk = baseKeys(), cnt = { todos: bk.length, nuevo: bk.filter((k) => estadoDe(lista[k]) === "nuevo").length, atendido: bk.filter((k) => estadoDe(lista[k]) === "atendido").length, finalizado: bk.filter((k) => fin(lista[k])).length };
    Object.keys(cnt).forEach((c) => { const n = g("saN_" + c); if (n) n.textContent = String(cnt[c]); });
    if (error) { caja.appendChild(el("div", "sa-vacio", error)); pintarHerramientas([]); return; }
    
    const vis = visibles();
    pintarHerramientas(vis);
    contarCortina(vis.length);
    if (!vis.length) {
      caja.appendChild(el("div", "sa-vacio", !todas.length ? "Todavía no hay solicitudes." : "No hay solicitudes con este filtro."));
      return;
    }
    
    vis.forEach((k) => {
      const d = lista[k], est = estadoDe(d), p = d.pedido || {};
      const finalizada = fin(d);
      const f = el("article", "sa-item " + est + (finalizada ? " fin" : ""));
      const fila = el("div", "sa-fila");
      if (finalizada) {
        const c = el("input", "sa-chk");
        c.type = "checkbox"; c.checked = sel.has(k);
        c.setAttribute("aria-label", "Seleccionar solicitud finalizada");
        c.addEventListener("change", () => { if (c.checked) sel.add(k); else sel.delete(k); pintarHerramientas(visibles()); });
        fila.appendChild(c);
      }
      const ico = el("span", "sa-st " + est);
      ico.title = est === "nuevo" ? "Sin atender" : est === "atendido" ? "Con pedido" : est === "entregado" ? "Entregado" : "Cancelado";
      ico.setAttribute("role", "img"); ico.setAttribute("aria-label", ico.title);
      fila.appendChild(ico);
      const cli = contactoDe(d);
      const nombre = cortar(cli ? cli.nombre + " " + cli.apellido : (d.nombre || "Cliente"), 40);
      const dat = el("div", "sa-dat");
      const nt = el("div", "sa-nomtel");   // nombre completo + celular al lado (si no cabe, baja debajo)
      nt.appendChild(el("strong", "", nombre));
      if (cli) {
        const bt = el("button", "sa-tel-btn", "📋 " + formatoTel(cli));
        bt.type = "button"; bt.title = "Toca para copiar el número"; bt.setAttribute("aria-label", "Copiar número " + cli.completo);
        bt.addEventListener("click", (ev) => { ev.stopPropagation(); copiarTexto(cli.completo); });
        nt.appendChild(bt);
      }
      dat.appendChild(nt);
      const meta = ["#" + String(k).slice(-5).toUpperCase(), (finalizada ? "cerrada " : "abierta ") + hace(d.creado || d.ts), d.repartidorNombre ? "🛵 " + cortar(d.repartidorNombre, 24) : ""].filter(Boolean).join(" · ");
      dat.appendChild(el("span", "sa-meta", meta));
      if (p.quiere) dat.appendChild(el("span", "sa-quiere", "🛍️ " + cortar(p.quiere, 90) + (p.origen ? " · de " + cortar(p.origen, 40) : "")));
      const etiquetas = el("div", "sa-labels");
      etiquetas.appendChild(chipEstado(d));
      const tf = typeof TarifaAdmin !== "undefined" ? TarifaAdmin.resumen(d) : "";
      if (tf) etiquetas.appendChild(el("span", "sa-lbl tarifa", tf));
      if (valoracion(d)) etiquetas.appendChild(el("span", "sa-lbl estrellas", estrellas(valoracion(d))));
      if (d.restauranteUid || p.restauranteUid) {   // pedido de restaurante: estado que fija restaurante.html (solicitudes_entrantes/{id}/rest)
        const re = d.rest && d.rest.estado || "pendiente";
        const et = { pendiente: "⏳ esperando", aceptado: "✅ aceptó", preparando: "👨‍🍳 preparando", listo: "🛍️ listo", rechazado: "⚠️ rechazó" }[re] || re;
        etiquetas.appendChild(el("span", "sa-lbl tarifa", "🍔 " + cortar(p.restauranteNombre || "Restaurante", 24) + " · " + et + (re === "rechazado" && d.rest.motivo ? " (" + cortar(d.rest.motivo, 40) + ")" : "")));
      }
      dat.appendChild(etiquetas);
      const ult = d.ultimoMensaje ? (d.ultimoDe === "cliente" ? "Cliente: " : d.ultimoDe === "repartidor" ? "Repartidor: " : d.ultimoDe === "admin" ? "Central: " : d.ultimoDe === "restaurante" ? "Restaurante: " : "") + String(d.ultimoMensaje) : "Sin mensajes todavía";
      dat.appendChild(el("span", "sa-ult", "💬 " + ult + (d.ts ? " · " + horaDe(d.ts) : "")));
      fila.appendChild(dat);
      f.appendChild(fila);

      const acc = el("div", "sa-acc");
      const b = el("button", "oscuro", "👁 Ver");
      b.type = "button"; b.addEventListener("click", () => abrirVisor(k, PANEL));
      acc.appendChild(b);
      if ((d.restauranteUid || p.restauranteUid) && !finalizada) {   // la central puede llevar la cocina por el negocio y avisarle por WhatsApp
        const bc = el("button", "oscuro", "🍔 Cocina");
        bc.type = "button"; bc.title = "Cocinar / marcar listo por el negocio · tarjeta por WhatsApp";
        bc.addEventListener("click", () => abrirCocinaCentral(k));
        acc.appendChild(bc);
      }
      if ((d.restauranteUid || p.restauranteUid) && !finalizada && window.ModoCentral && window.ModoCentral.retenida(d)) {   // modo central: el pedido aún no está en la app del negocio
        const bn = el("button", "primario", "📲 App negocio");
        bn.type = "button"; bn.title = "Enviar este pedido a la app del restaurante (con aviso)";
        bn.addEventListener("click", () => window.ModoCentral.liberar(k));
        acc.appendChild(bn);
      }
      if (d.negociacion && typeof TarifaAdmin !== "undefined") acc.appendChild(TarifaAdmin.boton(k, d));
      if (!d.repartidorUid && (d.estado === "nuevo" || d.estado == null) && typeof TarifaAdmin !== "undefined") acc.appendChild(TarifaAdmin.botonAsignar(k));
      if (typeof TarifaAdmin !== "undefined" && TarifaAdmin.libre(d)) acc.appendChild(TarifaAdmin.botonCancelar(k));

      // Estados finales (Entregado / Cancelado): NO se muestran botones de forzar ni cancelar.
      if (d.repartidorUid && !finalizada) {
        const fEnt = el("button", "primario", "✅ Entregado");
        fEnt.type = "button"; fEnt.title = "Forzar entregado";
        fEnt.addEventListener("click", () => forzarEstadoSolicitud(k, "entregado"));
        acc.appendChild(fEnt);
      }
      if (!finalizada) {   // el admin puede cancelar CUALQUIER pedido activo, sin importar horario ni si tiene repartidor
        const fCanc = el("button", "peligro", "🚫 Cancelar");
        fCanc.type = "button"; fCanc.title = "Forzar cancelado";
        fCanc.addEventListener("click", () => forzarEstadoSolicitud(k, "cancelado"));
        acc.appendChild(fCanc);
      }
      {   // y eliminar cualquier pedido (activo o terminado)
        const x = el("button", "peligro", "🗑 Eliminar");
        x.type = "button"; x.addEventListener("click", () => borrar([k]));
        acc.appendChild(x);
      }
      f.appendChild(acc);
      caja.appendChild(f);
    });
  }

  function pintarHerramientas(vis) {
    const finV = vis.filter((k) => fin(lista[k]));
    const selV = finV.filter((k) => sel.has(k));
    g("saSelTodas").checked = !!finV.length && selV.length === finV.length;
    g("saSelTodas").disabled = !finV.length;
    g("saBorrarSel").disabled = !sel.size;
    g("saBorrarSel").textContent = "🗑 Eliminar seleccionadas (" + sel.size + ")";
    g("saBorrarFecha").disabled = !fecha || !finV.length;
    g("saBorrarFecha").textContent = fecha ? "🗑 Eliminar finalizadas del " + fecha.split("-").reverse().join("/") + " (" + finV.length + ")" : "🗑 Elige una fecha para borrar por día";
  }

  async function borrar(ids) {
    ids = ids.filter((id) => lista[id]);
    if (!ids.length) return msg("No encuentro ese chat.", true);
    const activos = ids.filter((id) => !fin(lista[id])).length;
    if (!confirm((activos ? "⚠️ " + (activos === 1 ? "Este pedido sigue ACTIVO" : activos + " pedidos siguen ACTIVOS") + " (no está entregado ni cancelado).\n\n" : "") + "¿Eliminar " + (ids.length === 1 ? "este chat" : ids.length + " chats") + " para siempre?")) return;
    msg("Eliminando…");
    try {
      for (let i = 0; i < ids.length; i += 40) {
        const upd = {};
        ids.slice(i, i + 40).forEach((id) => { upd[RAIZ + "/" + id] = null; upd[RAIZ_FOTOS + "/" + id] = null; });
        await db.ref().update(upd);
      }
    } catch (e) { return msg("No se pudo eliminar: " + (e.code || e.message), true); }
    ids.forEach((id) => { sel.delete(id); delete lista[id]; if (id === visorId) cerrarVisor(); });
    msg(ids.length === 1 ? "Chat eliminado." : ids.length + " chats eliminados.");
    pintar();
    setTimeout(() => msg(""), 4000);
  }

  /* ---------- CENTRAL HACIÉNDOSE PASAR POR EL RESTAURANTE: cocinando · tiempo · listo · tarjeta por WhatsApp (sin datos del cliente) ---------- */
  const ESTADO_COCINA = { pendiente: "⏳ Esperando al negocio", aceptado: "✅ Aceptado", preparando: "👨‍🍳 Cocinando", listo: "🛍️ Listo para retirar", rechazado: "⚠️ Rechazado" };
  function tarjetaNegocio(k, d, prepMin) {
    const p = d.pedido || {}, items = Array.isArray(p.items) ? p.items : [], SEP = "━━━━━━━━━━";
    const total = Number(p.subtotal) || items.reduce((a, i) => a + (Number(i.p) || 0) * (Number(i.q) || 1), 0);
    let t = "🛵 *PEDIDO · BROTHER'S DELIVERYS*\n*Pedido #" + String(k).slice(-5).toUpperCase() + "*\n";
    if (p.restauranteNombre) t += "🍔 " + p.restauranteNombre + "\n";
    t += "\n" + SEP + "\n";
    if (items.length) items.forEach((i) => { t += "• " + (Number(i.q) || 1) + " × " + cortar(i.n, 80) + " – " + dinero((Number(i.p) || 0) * (Number(i.q) || 1)) + "\n"; });
    else t += "• " + cortar(p.quiere || "Pedido", 120) + "\n";
    if (p.nota) t += "\n📝 Nota: " + cortar(p.nota, 160) + "\n";
    t += SEP + "\n*Total productos: " + dinero(total) + "*\n\n";
    t += "⏱ Tiempo de preparación: " + (Number(prepMin) || 20) + " min\n🛵 Un repartidor de Brother's Deliverys pasará a retirarlo.\n\n_Por favor prepárelo y confirme por este chat. ¡Gracias!_";
    return t;
  }
  window.addEventListener("modocentral", () => { try { pintar(); } catch (_) {} });
  async function abrirCocinaCentral(k) {
    const d = lista[k]; if (!d) return msg("No encuentro ese pedido.", true);
    const p = d.pedido || {}, ruid = String(d.restauranteUid || p.restauranteUid || ""), base = ruid.split("~")[0];
    let tel = "", prep = 20;
    try { tel = (await db.ref("restaurantesPriv/" + base + "/tel").once("value")).val() || ""; } catch (_) {}
    try { const pm = (await db.ref("restaurantes/" + base + "/prepMin").once("value")).val(); if (Number(pm) >= 5) prep = Number(pm); } catch (_) {}
    const re = (d.rest && d.rest.estado) || "pendiente", pmAct = d.rest && Number(d.rest.prepMin) >= 5 ? Number(d.rest.prepMin) : prep;
    const txt = () => tarjetaNegocio(k, d, Number((g("ccPrep") || {}).value) || pmAct);
    modal(`<h2>🍔 Cocina · ${esc2(cortar(p.restauranteNombre || "Restaurante", 30))}</h2>
      <p class="ayuda">Pedido #${String(k).slice(-5).toUpperCase()} · ${ESTADO_COCINA[re] || re}${d.rest && d.rest.porAdmin ? " · llevado por la central" : ""}</p>
      <label>Tiempo de preparación (min)<input id="ccPrep" type="number" inputmode="numeric" min="5" max="120" step="5" value="${pmAct}"></label>
      <div id="ccMsg" class="estado oculto" role="alert"></div>
      ${re === "preparando" ? '<button id="ccListo" class="primario" type="button">🛍️ Marcar LISTO para retirar</button><button id="ccTiempo" class="oscuro" type="button">⏱ Cambiar tiempo</button>' : re === "listo" ? '<p class="ayuda">✅ Ya está listo para retirar.</p>' : '<button id="ccCocinar" class="primario" type="button">👨‍🍳 Cocinar (a nombre del negocio)</button>'}
      <label>Tarjeta para el negocio (sin datos del cliente)</label>
      <pre id="ccTarjeta" style="white-space:pre-wrap;background:#F3F6F9;border-radius:12px;padding:10px;font:12.5px/1.35 system-ui;max-height:190px;overflow:auto;margin:0"></pre>
      <button id="ccWa" class="primario" type="button" style="background:#25D366">📲 Enviar por WhatsApp${tel ? " al negocio" : " (elegir contacto)"}</button>
      <button id="ccCopiar" class="oscuro" type="button">📋 Copiar tarjeta</button>
      <button id="ccCerrar" class="oscuro" type="button">Cerrar</button>`);
    const pintar = () => { g("ccTarjeta").textContent = txt(); };
    const aviso = (t, err) => { const e = g("ccMsg"); e.textContent = t; e.className = "estado " + (err ? "error" : "ok"); };
    pintar(); g("ccPrep").addEventListener("input", pintar);
    g("ccCerrar").onclick = () => cerrarModal();
    g("ccCopiar").onclick = async () => { try { await navigator.clipboard.writeText(txt()); aviso("📋 Tarjeta copiada"); } catch (_) { aviso("No se pudo copiar", true); } };
    g("ccWa").onclick = () => { const u = "https://wa.me/" + (tel ? tel : "") + "?text=" + encodeURIComponent(txt()); try { window.open(u, "_system"); } catch (_) { location.href = u; } };
    const cambiar = async (campos, ok) => {
      const m = Math.max(5, Math.min(120, parseInt(g("ccPrep").value, 10) || prep));
      const T = firebase.database.ServerValue.TIMESTAMP, upd = {};
      Object.entries(campos(m, T)).forEach(([c, v]) => { upd[RAIZ + "/" + k + "/rest/" + c] = v; });
      upd[RAIZ + "/" + k + "/rest/porAdmin"] = true;
      try { await db.ref().update(upd); cerrarModal(); if (typeof toast === "function") toast(ok); } catch (e) { aviso("No se pudo: " + (e.code || e.message), true); }
    };
    if (g("ccCocinar")) g("ccCocinar").onclick = () => cambiar((m, T) => ({ estado: "preparando", prepMin: m, ts: T, aceptadoTs: T }), "👨‍🍳 Cocinando · avisamos al cliente y al repartidor");
    if (g("ccListo")) g("ccListo").onclick = () => cambiar((m, T) => ({ estado: "listo", ts: T, listoTs: T }), "🛍️ Marcado listo para retirar ✓");
    if (g("ccTiempo")) g("ccTiempo").onclick = () => cambiar((m, T) => ({ prepMin: m, ts: T }), "⏱ Tiempo actualizado");
  }
  const esc2 = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  async function forzarEstadoSolicitud(id, nuevoEstado) {
    const d = lista[id];
    if (!d) return msg("No encuentro esa solicitud.", true);
    if (!["entregado", "cancelado"].includes(nuevoEstado)) return msg("Estado no válido.", true);
    if (fin(d)) return msg("Esta solicitud ya está " + (d.estado === "entregado" ? "entregada" : "cancelada") + ": no admite más cambios de estado.", true);
    const esEnt = nuevoEstado === "entregado";
    if (!confirm((esEnt ? "¿Forzar como ENTREGADO" : "¿Forzar como CANCELADO") + " el chat de " + cortar(d.nombre || "Cliente", 30) + "?")) return;
    const motivo = (prompt("Motivo del forzado (opcional):", "") || "").trim().slice(0, 300);
    if (!motivo && !confirm("Sin motivo. ¿Continuar igual?")) return;
    const upd = {
      [RAIZ + "/" + id + "/estado"]: nuevoEstado,
      [RAIZ + "/" + id + "/forzadoPorAdmin"]: true,
      [RAIZ + "/" + id + "/forzadoTs"]: firebase.database.ServerValue.TIMESTAMP
    };
    if (esEnt) upd[RAIZ + "/" + id + "/entregadoTs"] = firebase.database.ServerValue.TIMESTAMP;
    else upd[RAIZ + "/" + id + "/canceladoTs"] = firebase.database.ServerValue.TIMESTAMP;
    if (motivo) upd[RAIZ + "/" + id + "/motivoForzado"] = motivo;
    try {
      await db.ref().update(upd);
      msg(esEnt ? "✅ Chat forzado a ENTREGADO" : "🚫 Chat forzado a CANCELADO");
      setTimeout(() => msg(""), 4000);
    } catch (e) { msg("No se pudo forzar: " + (e.code || e.message), true); }
  }

  // Espectador: deshabilitado cuando la solicitud está Entregada o Cancelada
  function bloquearEspectador(bloq) {
    const b = g("saMapaBtn"); if (!b) return;
    b.disabled = !!bloq;
    b.setAttribute("aria-disabled", String(!!bloq));
    b.title = bloq ? "No disponible: el pedido ya fue entregado o cancelado" : "";
    if (bloq) {
      const caja = g("saMapaCaja");
      if (caja && !caja.classList.contains("oculto")) { caja.classList.add("oculto"); b.setAttribute("aria-expanded", "false"); }
    }
  }
  function cabeceraVisor() {
    const d = lista[visorId];
    if (!d) { g("saSub").textContent = "Este chat fue eliminado."; g("saBorrarUno").classList.add("oculto"); g("saForzarEnt").classList.add("oculto"); g("saForzarCanc").classList.add("oculto"); bloquearEspectador(true); return; }
    g("saTitulo").textContent = cortar(contactoCliente ? contactoCliente.nombre + " " + contactoCliente.apellido : (d.nombre || "Cliente"), 40);
    let tel = g("saTelCliente");
    if (!tel) { tel = document.createElement("div"); tel.id = "saTelCliente"; tel.className = "sa-tel-cliente oculto"; g("saSub").insertAdjacentElement("afterend", tel); }
    if (contactoCliente) {
      const cc = contactoCliente;
      tel.innerHTML = '<button type="button" class="sa-tel-btn" title="Toca para copiar el número">📋 ' + esc(formatoTel(cc)) + '</button> · <a href="https://wa.me/' + esc(cc.completo.replace("+", "")) + '" target="_blank" rel="noopener">WhatsApp</a>';
      tel.querySelector("button").addEventListener("click", () => copiarTexto(cc.completo));
      tel.classList.remove("oculto");
    } else { tel.textContent = ""; tel.classList.add("oculto"); }
    const est = estadoDe(d), v = valoracion(d);
    g("saSub").textContent = est === "nuevo" ? "Sin atender todavía" : est === "atendido" ? "Con pedido · " + cortar(d.repartidorNombre || "un repartidor", 30) : est === "entregado" ? "Entregado" + (d.forzadoPorAdmin ? " · forzado" : "") : "Cancelado" + (d.forzadoPorAdmin ? " · forzado" : "");
    g("saBorrarUno").classList.remove("oculto");
    const activa = !!d.repartidorUid && !fin(d);
    g("saForzarEnt").classList.toggle("oculto", !activa);
    g("saForzarCanc").classList.toggle("oculto", fin(d));
    bloquearEspectador(fin(d));
    const p = d.pedido;
    const r = g("saPedido");
    
    const hayPedido = !!(p && (p.quiere || p.origen));
    r.classList.add("tk-wrap");
    if (hayPedido) r.innerHTML = TicketPedido.html(d, visorId, ultimaDirCliente ? ultimaDirCliente.texto : "");
    else r.innerHTML = ultimaDirCliente ? "📮 <b>Última dirección:</b> " + esc(ultimaDirCliente.texto) : "";
    r.classList.toggle("oculto", !hayPedido && !ultimaDirCliente);
  }
  
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

  const tabActivaSA = () => { const b = document.querySelector(".tabs button.activa"); return b ? b.dataset.tab : "panelMapa"; };
  function abrirVisor(id, origen) {
    limpiarVisor();
    origenVisor = origen || tabActivaSA();   // pestaña a la que se regresa al cerrar (Mapa o Solicitudes)
    visorId = id; ultDia = null; vistos.clear();
    NavAdmin.empujar("visor", atrasVisor);
    g("saMsgs").textContent = "";
    g("saMapaCaja").classList.add("oculto");
    g("saMapaBtn").setAttribute("aria-expanded", "false");
    cabeceraVisor();
    g("modalSolicitud").classList.remove("oculto");
    try { window.dispatchEvent(new CustomEvent("visor-abierto", { detail: { id: id } })); } catch (_) {}   // lo usa espectador-extras.js
    consultaMsgs = db.ref(RAIZ + "/" + id + "/mensajes").limitToLast(300);
    consultaMsgs.on("child_added", (s) => {
      if (vistos.has(s.key)) return;
      vistos.add(s.key);
      const m = s.val();
      if (m && typeof m === "object") pintarMensaje(m, s.key);
    });
    leerLeidos(id);
    leerUltimaDir(id);
    leerContacto(id);
  }

  /* Nombre completo y celular del cliente (solo visible para el admin) */
  function leerContacto(id) {
    if (refContacto) { refContacto.off(); refContacto = null; }
    contactoCliente = null;
    const d = lista[id];
    if (!d || !d.clienteId) return;
    refContacto = db.ref("contactosClientes/" + d.clienteId);
    refContacto.on("value", (s) => {
      const c = s.val();
      contactoCliente = contactoValido(c) ? c : null;
      contactos[d.clienteId] = { c: contactoCliente, ts: Date.now(), cargando: false };
      if (visorId === id) cabeceraVisor();
    }, () => { contactoCliente = null; });
  }

  function leerLeidos(id) {
    if (refLeidos) { refLeidos.off(); refLeidos = null; }
    refLeidos = db.ref(RAIZ + "/" + id + "/leidos");
    refLeidos.on("value", (s) => {
      const v = s.val() || {};
      lect = { cliente: Number(v.cliente) || 0, repartidor: Number(v.repartidor) || 0 };
      actualizarTicks();
    });
  }
  
  function actualizarTicks() {
    if (!visorId) return;
    g("saMsgs").querySelectorAll(".sa-tick").forEach((t) => {
      const ts = +t.dataset.ts || 0;
      const leido = ts > 0 && (Number(lect.cliente) || 0) >= ts;
      t.textContent = leido ? "✓✓" : "✓";
      t.classList.toggle("leido", leido);
      t.style.color = leido ? COLOR_TICK_LEIDO : COLOR_TICK_ENVIADO;
    });
  }

  function leerUltimaDir(id) {
    if (refUltimaDir) { refUltimaDir.off(); refUltimaDir = null; }
    ultimaDirCliente = null;
    const d = lista[id];
    if (!d || !d.clienteId) return;
    refUltimaDir = db.ref(RAIZ_CLIENTES + "/" + d.clienteId + "/ultimaDireccion");
    refUltimaDir.on("value", (s) => {
      const u = s.val();
      if (!u || typeof u !== "object") { ultimaDirCliente = null; cabeceraVisor(); return; }
      if (u.tipo !== "pin" && u.tipo !== "direccion") { ultimaDirCliente = null; cabeceraVisor(); return; }
      let donde = "";
      if (u.tipo === "direccion") donde = String(u.texto || "");
      else if (okLL(Number(u.lat), Number(u.lng))) donde = `Pin del mapa (${Number(u.lat).toFixed(5)}, ${Number(u.lng).toFixed(5)})`;
      if (!donde) { ultimaDirCliente = null; cabeceraVisor(); return; }
      ultimaDirCliente = { tipo: u.tipo, texto: donde };
      cabeceraVisor();
    });
  }

  /* Cierra el visor y regresa a la pantalla desde donde se abrió (bandeja de Solicitudes o Mapa). */
  function cerrarVisor() {
    const estaba = !!visorId, destino = origenVisor;
    limpiarVisor();
    if (estaba && destino && tabActivaSA() !== destino) setTimeout(() => { try { irAPestana(destino); } catch (_) {} }, 0);
  }
  /* Atrás dentro del visor: primero pliega el mapa espectador; después cierra el visor. */
  function atrasVisor() {
    if (!visorId) return false;
    const caja = g("saMapaCaja");
    if (caja && !caja.classList.contains("oculto")) { caja.classList.add("oculto"); g("saMapaBtn").setAttribute("aria-expanded", "false"); return true; }
    cerrarVisor();
    return true;
  }
  function limpiarVisor() {
    if (consultaMsgs) { consultaMsgs.off(); consultaMsgs = null; }
    if (refLeidos) { refLeidos.off(); refLeidos = null; }
    if (refUltimaDir) { refUltimaDir.off(); refUltimaDir = null; }
    if (refContacto) { refContacto.off(); refContacto = null; }
    contactoCliente = null;
    visorId = null;
    NavAdmin.quitar("visor");
    lect = {}; ultimaDirCliente = null;
    quitarMarcas();
    const m = g("modalSolicitud");
    if (m) m.classList.add("oculto");
    try { window.dispatchEvent(new CustomEvent("visor-cerrado")); } catch (_) {}
  }

  function cargarFoto(id, clave, img, listo) {
    db.ref(RAIZ_FOTOS + "/" + id + "/" + clave).once("value").then((s) => {
      const v = s.val();
      if (typeof v === "string" && v.indexOf("data:image/") === 0) { img.addEventListener("load", listo, { once: true }); img.src = v; }
      else img.alt = "Foto no disponible";
    }).catch(() => { img.alt = "No se pudo cargar la foto"; });
  }

  let RV = null;
  function respVisor() {
    if (RV || typeof Responder === "undefined" || !g("saMsgs")) return RV;
    RV = Responder.crear({
      lista: g("saMsgs"), form: () => document.getElementById("cenChat"), input: () => document.getElementById("cenTxt"), selector: ".sa-b",
      rotulo: (de) => (de === "admin" ? "Tú (Central)" : de === "restaurante" ? "🍔 Restaurante" : de === "repartidor" ? "Repartidor" : "Cliente"),
      infoDe: (n) => (n.dataset.id ? { id: n.dataset.id, de: n.dataset.de || "", texto: n.dataset.rt || "" } : null)
    });
    RV.enlazar();
    return RV;
  }
  window.RespVisor = respVisor;
  function pintarMensaje(m, clave) {
    const c = g("saMsgs"), ts = Number(m.ts) || Date.now(), adm = m.de === "admin", rst = m.de === "restaurante", rep = m.de === "repartidor" || adm || rst;
    const pegado = c.scrollHeight - c.scrollTop - c.clientHeight < 80;
    const dia = new Date(ts).toDateString();
    if (dia !== ultDia) { ultDia = dia; c.appendChild(el("div", "sa-dia", etiquetaDia(ts))); }
    const d = lista[visorId] || {};
    const b = el("div", "sa-b" + (rep ? " rep" : ""));
    if (clave) { b.dataset.id = clave; b.dataset.de = m.de || ""; try { b.dataset.rt = typeof Responder !== "undefined" ? Responder.resumen(m) : ""; } catch (_) {} }
    respVisor();
    b.appendChild(el("div", "sa-quien", adm ? "Central" : rst ? "🍔 " + cortar((d.pedido && d.pedido.restauranteNombre) || "Restaurante", 40) : rep ? cortar(d.repartidorNombre || "Repartidor", 40) : cortar(d.nombre || "Cliente", 40)));
    if (m.resp && RV) { const ci = RV.cita(m.resp); if (ci) b.appendChild(ci); }
    if (m.tipo === "factura" && m.factura && typeof m.factura === "object") {
      b.classList.add("fac");
      b.appendChild(tarjetaFactura(m.factura));
    } else if (m.tipo === "foto") {
      b.classList.add("foto");
      const img = document.createElement("img");
      img.alt = "Cargando foto…";
      b.appendChild(img);
      const id = visorId;
      cargarFoto(id, clave, img, () => { if (pegado) c.scrollTop = c.scrollHeight; });
    } else {
      b.appendChild(el("p", "", String(m.texto || "")));
    }
    const h = el("span", "sa-h", horaDe(ts));
    if (rep) {
      const tick = document.createElement("span");
      tick.className = "sa-tick"; tick.dataset.ts = ts; tick.textContent = "✓";
      tick.style.color = COLOR_TICK_ENVIADO;
      h.appendChild(document.createTextNode(" "));
      h.appendChild(tick);
    }
    b.appendChild(h);
    c.appendChild(b);
    actualizarTicks();
    if (pegado || c.children.length <= 2) c.scrollTop = c.scrollHeight;
  }

  function filaF(etiqueta, valor, clase) {
    const f = el("div", "sa-ffil" + (clase ? " " + clase : ""));
    f.appendChild(el("span", "", etiqueta));
    f.appendChild(el("b", "", valor));
    return f;
  }

  function tarjetaFactura(f) {
    const caja = document.createElement("div");
    const prods = (Array.isArray(f.productos) ? f.productos : []).filter((p) => p && typeof p === "object");
    const extras = prods.filter((p) => String(p.nombre || "").indexOf("➕") === 0), normales = prods.filter((p) => extras.indexOf(p) < 0);
    const cab = el("div", "sa-fcab");
    cab.appendChild(el("strong", "", "🏍️ Brother’s Delivery"));
    cab.appendChild(el("span", "", extras.length ? "Factura actualizada" : "Factura"));
    caja.appendChild(cab);
    const cue = el("div", "sa-fcue");
    if (f.cliente) cue.appendChild(el("div", "sa-fmeta", "Cliente: " + String(f.cliente)));
    const lis = el("div", "sa-flis");
    normales.forEach((p) => lis.appendChild(filaF(String(p.nombre || "Producto"), dinero(p.precio))));
    cue.appendChild(lis);
    if (extras.length) {
      const ex = el("div", "sa-extras");
      ex.appendChild(el("div", "sa-extras-tit", "➕ Mandados extra"));
      extras.forEach((p) => ex.appendChild(filaF(String(p.nombre).replace(/^➕\s*/, "") || "Extra", dinero(p.precio))));
      cue.appendChild(ex);
    }
    const tot = el("div", "sa-ftot");
    tot.appendChild(filaF("Subtotal", dinero(f.subtotal)));
    tot.appendChild(filaF("Delivery", dinero(f.delivery)));
    if (Number(f.prioridad) > 0) tot.appendChild(filaF("⚡ Prioridad", dinero(f.prioridad)));
    tot.appendChild(filaF("Total", dinero(f.totalFinal != null ? f.totalFinal : f.total), "total"));
    cue.appendChild(tot);
    if (f.pedido) {
      const cod = el("div", "sa-fcod");
      cod.appendChild(el("small", "", "Código de retiro"));
      cod.appendChild(el("span", "", String(f.pedido)));
      cue.appendChild(cod);
    }
    caja.appendChild(cue);
    return caja;
  }

  const iconoPin = (clase, emoji) => L.divIcon({ className: "", html: '<div class="sa-pin ' + clase + '">' + emoji + "</div>", iconSize: [36, 36], iconAnchor: [18, 18] });
  function distanciaM(a, b) {
    const R = 6371000, rad = Math.PI / 180, dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function hace(ts) {
    const s = Math.max(0, Math.round((Date.now() - Number(ts)) / 1000));
    return s < 60 ? "hace " + s + " s" : s < 3600 ? "hace " + Math.round(s / 60) + " min" : "hace " + Math.round(s / 3600) + " h";
  }
  function quitarMarcas() {
    if (mapa) { [marcaCli, marcaRep, linea].forEach((x) => { if (x) mapa.removeLayer(x); }); }
    marcaCli = marcaRep = linea = null; encuadrado = false;
  }
  function alternarMapa() {
    if (typeof L === "undefined") return msg("No se pudo cargar el mapa (Leaflet).", true);
    if (visorId && fin(lista[visorId])) return msg("Modo espectador no disponible: el pedido ya fue entregado o cancelado.", true);
    const caja = g("saMapaCaja"), abrir = caja.classList.contains("oculto");
    caja.classList.toggle("oculto", !abrir);
    g("saMapaBtn").setAttribute("aria-expanded", String(abrir));
    if (!abrir) return;
    if (!mapa) {
      mapa = L.map("saMapa", { zoomControl: false }).setView([12.5700, -87.1311], 13);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19 }).addTo(mapa);
    }
    setTimeout(() => { mapa.invalidateSize(); encuadrado = false; actualizarMapa(true); }, 80);
  }
  function actualizarMapa(forzar) {
    if (!mapa || !visorId || g("saMapaCaja").classList.contains("oculto") || fin(lista[visorId])) return;
    const d = lista[visorId] || {}, cg = d.clienteGps, rg = d.repartidorGps, dest = d.pedido && d.pedido.destino;
    let cli = null, vivoCli = false;
    if (cg && okLL(cg.lat, cg.lng)) { cli = { lat: cg.lat, lng: cg.lng }; vivoCli = true; }
    else if (dest && okLL(dest.lat, dest.lng)) cli = { lat: dest.lat, lng: dest.lng };
    const rep = rg && okLL(rg.lat, rg.lng) ? { lat: rg.lat, lng: rg.lng } : null;
    const poner = (marca, p, icono) => { if (!p) { if (marca) mapa.removeLayer(marca); return null; } if (!marca) return L.marker([p.lat, p.lng], { icon: icono, interactive: false }).addTo(mapa); marca.setLatLng([p.lat, p.lng]); return marca; };
    marcaCli = poner(marcaCli, cli, iconoPin("cli", d.pedido && d.pedido.modo === "envia" ? "🏠" : "👤"));
    marcaRep = poner(marcaRep, rep, iconoPin("rep", "🛵"));
    if (cli && rep) {
      if (!linea) linea = L.polyline([[cli.lat, cli.lng], [rep.lat, rep.lng]], { color: "#0A86C9", weight: 3, dashArray: "6 8" }).addTo(mapa);
      else linea.setLatLngs([[cli.lat, cli.lng], [rep.lat, rep.lng]]);
    } else if (linea) { mapa.removeLayer(linea); linea = null; }
    const partes = [];
    partes.push(cli ? "👤 Cliente " + (vivoCli ? "en vivo" : "· punto del pedido") : "👤 Cliente sin ubicación");
    partes.push(rep ? "🛵 Repartidor" : "🛵 Repartidor sin señal");
    g("saMapaInfo").textContent = partes.join(" · ");
    if (forzar || !encuadrado) {
      const pts = [cli, rep].filter(Boolean).map((p) => [p.lat, p.lng]);
      if (pts.length === 2) { mapa.fitBounds(pts, { padding: [40, 40], maxZoom: 17 }); encuadrado = true; }
      else if (pts.length === 1) mapa.setView(pts[0], 16);
    }
  }

  function enlazar() {
    const botones = document.querySelectorAll(".tabs button");
    botones.forEach((b) => b.addEventListener("click", () => {
      const panel = g(PANEL); if (!panel) return;
      if (b.dataset.tab === PANEL) {
        botones.forEach((x) => {
          x.classList.toggle("activa", x === b);
          const p = x === b ? null : g(x.dataset.tab);
          if (p) p.classList.add("oculto");
        });
        panel.classList.remove("oculto");
        pintar();
      } else panel.classList.add("oculto");
    }));
    g("saFiltros").addEventListener("click", (e) => {
      const b = e.target.closest("button[data-f]"); if (!b) return;
      filtro = b.dataset.f;
      g("saFiltros").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
      pintar();
    });
    fecha = hoyClave(); g("saFecha").value = fecha;   // por defecto: pedidos de hoy
    g("saFecha").addEventListener("change", () => { fecha = g("saFecha").value || ""; pintar(); });
    const bq = g("saBuscar"); if (bq) bq.addEventListener("input", () => { texto = bq.value; pintar(); });
    const cort = g("saCortina");
    if (cort) cort.addEventListener("click", () => { cortinaAbierta = !cortinaAbierta; try { localStorage.setItem(CLAVE_CORTINA, cortinaAbierta ? "1" : "0"); } catch (_) {} aplicarCortina(); });
    aplicarCortina();
    g("saFechaLimpiar").addEventListener("click", () => { fecha = ""; g("saFecha").value = ""; pintar(); });
    g("saFechaLimpiar").textContent = "Todas";
    g("saSelTodas").addEventListener("change", () => {
      const finV = visibles().filter((k) => fin(lista[k]));
      finV.forEach((k) => { if (g("saSelTodas").checked) sel.add(k); else sel.delete(k); });
      pintar();
    });
    g("saBorrarSel").addEventListener("click", () => borrar([...sel]));
    g("saBorrarFecha").addEventListener("click", () => { if (fecha) borrar(visibles().filter((k) => fin(lista[k]))); });
    g("saBorrarUno").addEventListener("click", () => { if (visorId) borrar([visorId]); });
    g("saForzarEnt").addEventListener("click", () => { if (visorId) forzarEstadoSolicitud(visorId, "entregado"); });
    g("saForzarCanc").addEventListener("click", () => { if (visorId) forzarEstadoSolicitud(visorId, "cancelado"); });
    g("saMapaBtn").addEventListener("click", alternarMapa);
    g("saCerrar").addEventListener("click", cerrarVisor);
    g("modalSolicitud").addEventListener("click", (e) => { if (e.target === g("modalSolicitud")) cerrarVisor(); });
    setInterval(() => { if (visorId) actualizarMapa(false); }, 10000);
  }

  if (g(PANEL)) {
    enlazar();
    if (typeof auth !== "undefined") auth.onAuthStateChanged((u) => { if (u) iniciar(); else detener(); });
  }
  const activas = () => Object.entries(lista).filter(([, d]) => d && typeof d === "object" && d.repartidorUid && !fin(d));
  return { iniciar, detener, forzarEstadoSolicitud, activas, abrirVisor, cerrarVisor, atras: atrasVisor, visorAbierto: () => !!visorId, obtener: (id) => lista[id], todas: () => lista };
})();


/* ============================================================
   BRÚJULA DEL MAPA
   - La aguja SIEMPRE señala el norte del mapa: se calcula a partir del propio mapa (hacia dónde cae el norte
     geográfico en la pantalla), así gira junto con él al rotarlo, moverlo o acercarlo, sin depender de sensores.
   - Al tocarla se DESBLOQUEA el mapa: moverlo, acercarlo y girarlo con los dedos (plugin leaflet-rotate;
     si no carga, el mapa sigue sin girar y la aguja queda fija al norte).
     Un segundo toque lo vuelve a bloquear y lo orienta al norte.
   ============================================================ */
const Brujula = (() => {
  let btn = null, aguja = null, estado = null, listo = false, libre = false, pendiente = false;
  const g = (id) => document.getElementById(id);
  const puedeGirar = () => !!(typeof mapa !== "undefined" && mapa && typeof mapa.setBearing === "function" && mapa.options && mapa.options.rotate);
  /* Ángulo (horario) con que se ve el norte geográfico respecto a "arriba" de la pantalla. */
  function anguloNorte() {
    try {
      const c = mapa.getCenter(), n = L.latLng(Math.min(c.lat + 0.002, 85), c.lng);
      const p0 = mapa.latLngToContainerPoint(c), p1 = mapa.latLngToContainerPoint(n);
      const dx = p1.x - p0.x, dy = p1.y - p0.y;
      if (!isFinite(dx) || !isFinite(dy) || (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6)) return 0;
      return Math.atan2(dx, -dy) * 180 / Math.PI;
    } catch (_) { return 0; }
  }
  function pintar() {
    pendiente = false;
    if (!aguja || !mapa) return;
    aguja.setAttribute("transform", "rotate(" + anguloNorte().toFixed(1) + " 24 24)");
  }
  function pedirPintar() { if (!pendiente) { pendiente = true; requestAnimationFrame(pintar); } }
  function aplicarModo() {
    if (!mapa) return;
    btn.classList.toggle("libre", libre);
    btn.setAttribute("aria-pressed", String(libre));
    estado.textContent = libre ? "Libre" : "Bloqueado";
    if (libre) {
      ["dragging", "touchZoom", "doubleClickZoom", "scrollWheelZoom", "boxZoom", "keyboard"].forEach((h) => { try { if (mapa[h]) mapa[h].enable(); } catch (_) {} });
      if (mapa.touchRotate) { try { mapa.touchRotate.enable(); } catch (_) {} }
      toast(puedeGirar() ? "🧭 Mapa libre: muévelo y gíralo con los dedos. Toca la brújula para bloquear." : "🧭 Mapa libre (este navegador no permite girar el mapa). Toca la brújula para bloquear.");
    } else {
      if (puedeGirar()) { try { mapa.setBearing(0); } catch (_) {} }
      if (mapa.touchRotate) { try { mapa.touchRotate.disable(); } catch (_) {} }
      try { if (typeof GestosMapa !== "undefined") GestosMapa.aplicar(mapa); } catch (_) {}
      toast("🧭 Mapa bloqueado y orientado al norte.");
    }
    pintar();
  }
  function iniciar() {
    if (listo) return;
    btn = g("btnBrujula"); aguja = g("brAguja"); estado = g("brEstado");
    if (!btn || !aguja || !mapa) return;
    listo = true;
    if (mapa.touchRotate) { try { mapa.touchRotate.disable(); } catch (_) {} }   // arranca bloqueado
    mapa.on("rotate move zoom moveend zoomend resize viewreset", pedirPintar);
    btn.addEventListener("click", () => { libre = !libre; aplicarModo(); });
    pintar();
  }
  return { iniciar, pintar: pedirPintar };
})();


/* ============================================================
   FASE 2 · CHAT ESTILO MESSENGER
   Los estilos viven en style.css (body.admin .chat …). Este módulo agrega
   la foto de perfil del repartidor en la cabecera y junto a sus burbujas.
   ============================================================ */
const ChatMessenger = (() => {
  let ctx = null, obs = null, prog = false;
  const foto = (uid) => { const f = typeof fotosCache !== "undefined" ? fotosCache[uid] : ""; return f && typeof f === "string" && f.indexOf("data:image/") === 0 ? f : ""; };
  /* Contexto del chat abierto: primero el chat con un repartidor del equipo (chatEqAbierto, de admin.js);
     si no hay, el del repartidor invitado que fijó abrirChatInv(). */
  function contexto() {
    try {
      if (typeof chatEqAbierto !== "undefined" && chatEqAbierto) {
        const n = typeof nombreUid === "function" ? nombreUid(chatEqAbierto) : "";
        return { uid: chatEqAbierto, nombre: n || "Repartidor" };
      }
    } catch (_) {}
    return ctx;
  }
  function avatar(clase, cx) {
    const s = document.createElement("span");
    s.className = clase;
    const f = cx && foto(cx.uid);
    if (f) { s.style.backgroundImage = "url('" + f + "')"; s.classList.add("con-foto"); }
    else s.textContent = String((cx && cx.nombre) || "R").trim().charAt(0).toUpperCase() || "R";
    return s;
  }
  function decorar() {
    prog = false;
    const c = document.querySelector("body.admin .chat");
    if (!c) return;
    c.classList.add("messenger", "wa");
    const cx = contexto();
    if (!cx) return;
    const subEl = c.querySelector("#chatSub");
    if (subEl && cx.uid && !subEl.classList.contains("escribiendo")) {
      const est = estadoTxt(cx.uid);
      if (est && subEl.textContent !== est && /^(Equipo|En ruta|en ruta|en línea|sin señal|desconectado|sin datos)/.test(subEl.textContent)) subEl.textContent = est;
      subEl.dataset.est = est;
    }
    const barra = c.querySelector(".chat-barra");
    if (barra) {
      const previo = barra.querySelector(".msg-av-cab");
      const f = foto(cx.uid);
      if (!previo || previo.dataset.uid !== cx.uid || (!!f) !== previo.classList.contains("con-foto")) {
        if (previo) previo.remove();
        const a = avatar("msg-av msg-av-cab", cx); a.dataset.uid = cx.uid;
        const atras = barra.querySelector(".chat-atras");
        if (atras && atras.nextSibling) barra.insertBefore(a, atras.nextSibling); else barra.insertBefore(a, barra.firstChild);
      }
    }
    /* Burbujas del repartidor: si cambió el chat abierto o llegó la foto, se rehace el avatar de cada burbuja. */
    c.querySelectorAll(".burbuja.ajena").forEach((b) => {
      const av = b.querySelector(":scope > .msg-av");
      if (av && b.dataset.avm === cx.uid && (!!foto(cx.uid)) === av.classList.contains("con-foto")) return;
      if (av) av.remove();
      b.dataset.avm = cx.uid; b.classList.add("con-av"); b.appendChild(avatar("msg-av", cx));
    });
  }
  const pedir = () => { if (!prog) { prog = true; requestAnimationFrame(decorar); } };
  /* Estado del repartidor en la cabecera (si no está escribiendo): En ruta · En línea · Sin señal · Desconectado */
  function estadoTxt(uid) {
    try { const e = typeof estadoDe === "function" ? estadoDe(uid) : "sinDatos"; return { enRuta: "en ruta", libre: "en línea", sinSenal: "sin señal", desconectado: "desconectado" }[e] || "sin datos"; } catch (_) { return ""; }
  }
  function iniciar() {
    if (obs) return;
    obs = new MutationObserver(pedir);
    obs.observe(document.body, { childList: true, subtree: true });
  }
  return { iniciar, set: (c) => { ctx = c; pedir(); }, limpiar: () => { ctx = null; } };
})();


/* ============================================================
   3) ACTUALIZACIONES OBLIGATORIAS
   ============================================================ */
const APP_VERSION_ADMIN = 1;
const ActualizacionAdmin = (() => {
  const BASE = "configuracion/actualizaciones/", g = (id) => document.getElementById(id);
  let ref = null;
  const bd = () => (typeof db !== "undefined" ? db : null);
  const urlSegura = (u) => { try { const x = new URL(String(u || "").trim()); return /^https?:$/.test(x.protocol) ? x.href : ""; } catch (_) { return ""; } };
  /* Convierte enlaces de "compartir" de Google Drive / Dropbox en enlaces de descarga directa del APK. */
  function enlaceDirecto(u) {
    const url = urlSegura(u); if (!url) return "";
    try {
      const x = new URL(url);
      if (/(^|\.)drive\.google\.com$/.test(x.hostname)) {
        const m = x.pathname.match(/\/file\/d\/([^/]+)/) || null, id = (m && m[1]) || x.searchParams.get("id");
        if (id) return "https://drive.google.com/uc?export=download&id=" + encodeURIComponent(id);
      }
      if (/(^|\.)dropbox\.com$/.test(x.hostname)) { x.searchParams.delete("dl"); x.searchParams.set("dl", "1"); return x.href; }
    } catch (_) {}
    return url;
  }
  const abrirNavegador = (url) => { try { window.open(url, "_system"); } catch (_) { window.location.href = url; } };
  const plug = (n) => (typeof adminPlug === "function" ? adminPlug(n) : null);

  /* Descarga el APK dentro de la app y abre el instalador del sistema (sin desinstalar la app).
     Requiere en la app Android: plugins Filesystem + FileOpener y el permiso REQUEST_INSTALL_PACKAGES.
     Si falta algo, abre el enlace en el navegador como antes. */
  let enCurso = false;
  async function actualizarApp(url, btn) {
    if (enCurso) return;
    const nativo = typeof adminEsNativo === "function" && adminEsNativo();
    const FS = nativo ? plug("Filesystem") : null, FO = nativo ? plug("FileOpener") : null;
    if (!FS || !FO || !FS.downloadFile) return abrirNavegador(url);
    const ARCHIVO = "brothers-admin-update.apk", DIR = "CACHE", txtBtn = btn.textContent;
    const prog = g("updProg"), barra = g("updProgBarra"), est = g("updEstado");
    const estado = (t) => { if (est) est.textContent = t || ""; };
    const avance = (pc) => { if (barra) barra.style.width = pc + "%"; if (prog) prog.setAttribute("aria-valuenow", String(pc)); };
    let escucha = null;
    enCurso = true; btn.setAttribute("aria-disabled", "true");
    try {
      prog.classList.remove("oculto"); avance(0); btn.textContent = "DESCARGANDO… 0 %"; estado("Descargando la actualización. No cierres la app.");
      try { await FS.deleteFile({ path: ARCHIVO, directory: DIR }); } catch (_) {}          // borra una descarga anterior
      try {
        escucha = await FS.addListener("progress", (p) => {
          if (!p || (p.url && p.url !== url) || !(p.contentLength > 0)) return;
          const pc = Math.min(100, Math.round((p.bytes / p.contentLength) * 100));
          avance(pc); btn.textContent = "DESCARGANDO… " + pc + " %";
        });
      } catch (_) {}
      await FS.downloadFile({ url, path: ARCHIVO, directory: DIR, progress: true });
      const st = await FS.stat({ path: ARCHIVO, directory: DIR });
      if (!st || Number(st.size) < 300000) throw new Error("El enlace no descargó un APK (revisa que sea un enlace directo).");
      avance(100); btn.textContent = "INSTALANDO…"; estado("Descarga lista. Acepta la ventana de instalación del sistema.");
      const { uri } = await FS.getUri({ path: ARCHIVO, directory: DIR });
      await FO.open({ filePath: uri, contentType: "application/vnd.android.package-archive", openWithDefault: true });
      estado("Si no aparece el instalador, toca el botón otra vez. Si el sistema lo pide, permite instalar apps desde Brother’s Deliverys.");
    } catch (err) {
      console.warn("actualizarApp:", err);
      estado("No se pudo instalar dentro de la app. Abriendo la descarga en el navegador…");
      setTimeout(() => abrirNavegador(url), 1200);
    } finally {
      try { if (escucha && escucha.remove) await escucha.remove(); } catch (_) {}
      enCurso = false; btn.removeAttribute("aria-disabled"); btn.textContent = txtBtn;
      setTimeout(() => { if (prog) prog.classList.add("oculto"); }, 1500);
    }
  }

  function mostrar(d) {
    const url = enlaceDirecto(d.url), btn = g("btnActualizarApp");
    g("updNovedades").textContent = String(d.novedades || "").trim() || "Mejoras de rendimiento y correcciones.";
    g("updVersionTxt").textContent = "Tu versión: " + APP_VERSION_ADMIN + " · Nueva versión: " + Number(d.version);
    if (url) {
      btn.href = url; btn.removeAttribute("aria-disabled");
      btn.onclick = (e) => { e.preventDefault(); actualizarApp(url, btn); };
    } else {
      btn.removeAttribute("href"); btn.setAttribute("aria-disabled", "true"); btn.onclick = (e) => e.preventDefault();
    }
    g("modalActualizacion").classList.remove("oculto");
    document.body.classList.add("upd-bloqueado");
  }
  function ocultar() {
    g("modalActualizacion").classList.add("oculto");
    document.body.classList.remove("upd-bloqueado");
  }
  /* Las actualizaciones son solo para el APK: en la versión web nunca se muestra ni se bloquea la pantalla. */
  const esApk = () => typeof adminEsNativo === "function" && adminEsNativo();
  function evaluar(d) { if (esApk() && d && Number(d.version) > APP_VERSION_ADMIN) mostrar(d); else ocultar(); }
  function vigilar() {
    const base = bd(); if (ref || !base) return;
    ref = base.ref(BASE + "admin");
    ref.on("value", (s) => evaluar(s.val()), () => { ref = null; });
  }
  /* Lee el enlace del APK y deduce SOLA la app y el número de compilación.
     Ej.: .../releases/download/restaurante-v12/brothers-restaurante-v12.apk → app «restaurante», versión 12.
          .../download/cliente-v3/Brothers-Deliverys-v3.apk → app «cliente», versión 3. */
  const NOMBRES_APP = { repartidor: "Repartidor", admin: "Admin / Controlador", restaurante: "Restaurante", cliente: "Cliente (Brothers Deliverys)" };
  function detectarEnlace(u) {
    const url = urlSegura(u); if (!url) return null;
    let txt = url; try { txt = decodeURIComponent(new URL(url).pathname); } catch (_) {}
    txt = txt.toLowerCase();
    const tipo = /restaurante/.test(txt) ? "restaurante" : /repartidor/.test(txt) ? "repartidor" : /(^|[^a-z])admin([^a-z]|$)/.test(txt) ? "admin" : /(brothers[-_ ]?deliverys|cliente)/.test(txt) ? "cliente" : "";
    const vs = txt.match(/(?:^|[^a-z0-9])v(?:ersion)?[-_ ]?(\d{1,6})(?=[^0-9]|$)/g) || [];
    let version = 0;
    if (vs.length) version = Number(vs[vs.length - 1].match(/(\d+)\s*$/)[1]);
    else { const m = txt.match(/(\d{1,6})\.apk(?:$|[?#])/); if (m) version = Number(m[1]); }
    return { tipo, version: version >= 1 ? version : 0, url };
  }
  function lanzar() {
    const base = bd(); if (!base) return;
    modal(`<h2>🚀 Lanzar actualización</h2>
      <div id="updDet" class="estado" style="font-size:16px;font-weight:800;padding:10px 12px;border-radius:12px;background:#F3F6F9">📱 Pega el enlace del APK y detecto la app y la versión sola.</div>
      <small id="updActual" class="ayuda"></small>
      <label>Enlace del nuevo APK <input id="updUrl" type="url" placeholder="https://github.com/…/releases/download/restaurante-v12/brothers-restaurante-v12.apk"></label>
      <small class="ayuda">Debe ser un enlace directo de descarga del .apk (GitHub Releases, tu servidor, o un enlace de Google Drive/Dropbox, que se convierte solo). El nombre del archivo o la etiqueta del Release debe traer el nombre de la app y «-vNúmero», como los que crea GitHub Actions. Solo el APK se bloquea; la web nunca.</small>
      <div id="updManual" class="oculto">
        <label>Tipo de app <select id="updTipo"><option value="">— elegir —</option><option value="repartidor">Repartidor</option><option value="admin">Admin / Controlador</option><option value="restaurante">Restaurante (APK)</option><option value="cliente">Cliente (APK)</option></select></label>
        <label>Número de versión <input id="updVersion" type="number" min="1" step="1" placeholder="12"></label>
      </div>
      <label>Novedades <textarea id="updNov" rows="3" maxlength="600" placeholder="Qué trae esta versión…"></textarea></label>
      <div id="updMsg" class="estado oculto" role="status"></div>
      <button id="updPublicar" class="primario" type="button" disabled>Publicar actualización</button>
      <button id="updCancelar" class="oscuro" type="button">Cancelar</button>`);
    const msg = (t, tipo) => { const m = g("updMsg"); m.textContent = t || ""; m.className = "estado " + (tipo || "") + (t ? "" : " oculto"); };
    let det = null, seq = 0;
    const efectivo = () => {
      const manual = !g("updManual").classList.contains("oculto");
      const tipo = manual ? g("updTipo").value : (det && det.tipo) || "", version = manual ? Number(g("updVersion").value) : (det && det.version) || 0;
      return { tipo, version, url: enlaceDirecto(g("updUrl").value) };
    };
    async function refrescar() {
      const mi = ++seq, e = efectivo();
      const d = g("updDet");
      if (!e.url) { d.textContent = "📱 Pega el enlace del APK y detecto la app y la versión sola."; d.style.background = "#F3F6F9"; g("updActual").textContent = ""; g("updPublicar").disabled = true; return; }
      if (e.tipo && e.version) {
        d.textContent = "📱 Actualizando: " + NOMBRES_APP[e.tipo] + " · versión " + e.version; d.style.background = "#E8F6EE";
        g("updPublicar").disabled = false;
        try {
          const v = (await base.ref(BASE + e.tipo).once("value")).val();
          if (mi === seq) g("updActual").textContent = "Versión actual en la nube: " + (v && v.version != null ? v.version : "ninguna") + (v && Number(v.version) >= e.version ? " ⚠️ la nueva no es mayor: nadie se actualizaría." : "");
        } catch (_) {}
      } else {
        d.textContent = "⚠️ No pude identificar " + (!e.tipo ? "la app" : "") + (!e.tipo && !e.version ? " ni " : "") + (!e.version ? "el número de versión" : "") + " en el enlace. Elígelos aquí abajo.";
        d.style.background = "#FFF3E0"; g("updActual").textContent = ""; g("updPublicar").disabled = !(e.tipo && e.version);
        g("updManual").classList.remove("oculto");
      }
    }
    g("updUrl").addEventListener("input", () => { det = detectarEnlace(g("updUrl").value); if (det && det.tipo && det.version) g("updManual").classList.add("oculto"); refrescar(); });
    g("updTipo").onchange = refrescar; g("updVersion").oninput = refrescar;
    g("updCancelar").onclick = cerrarModal;
    g("updPublicar").onclick = async () => {
      const e = efectivo(), novedades = g("updNov").value.trim();
      if (!e.tipo || !Number.isInteger(e.version) || e.version < 1) return msg("Falta la app o la versión.", "error");
      if (!novedades) return msg("Escribe las novedades.", "error");
      if (!e.url) return msg("El enlace debe empezar con http:// o https://", "error");
      g("updPublicar").disabled = true; msg("Publicando…", "ok");
      try {
        await base.ref(BASE + e.tipo).set({ version: e.version, novedades, url: e.url, publicado: firebase.database.ServerValue.TIMESTAMP });
        cerrarModal(); toast("Actualización de " + NOMBRES_APP[e.tipo] + " (v" + e.version + ") publicada ✓");
      } catch (err) {
        g("updPublicar").disabled = false;
        msg("No se pudo publicar: " + (err.message || err), "error");
      }
    };
  }
  const btnLanzar = g("btnLanzarUpd");
  if (btnLanzar) btnLanzar.onclick = lanzar;
  vigilar();
  if (typeof auth !== "undefined") auth.onAuthStateChanged((u) => { if (u) vigilar(); });
  return { vigilar, lanzar, evaluar };
})();


/* ============================================================
   FASE 1 · CLIENTES EN VIVO EN EL MAPA
   Un ícono con el nombre del cliente en su ubicación GPS por cada pedido activo
   (app cliente, WhatsApp / factura manual del repartidor, o pedido creado por el admin).
   Al tocarlo: panel flotante con repartidor asignado, Factura y Espectar Chat.
   Capas (de abajo hacia arriba): zonas 350 · rutas 400 · negocios 450 · clientes 560 · repartidores 600 · tarjetas 700.
   ============================================================ */
const ClientesMapa = (() => {
  const g = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const hayNum = (n) => typeof n === "number" && isFinite(n);
  const num = (n) => (hayNum(n) ? n : Number(n) || 0);
  const r2 = (n) => Math.round(num(n) * 100) / 100;
  const dinero = (n) => "C$ " + r2(n).toFixed(2);
  const llOk = (p) => !!p && hayNum(p.lat) && hayNum(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180;
  const arr = (x) => (Array.isArray(x) ? x : Object.values(x || {})).filter((p) => p && typeof p === "object");
  const nomRep = (uid) => { try { return uid ? nombreUid(uid) : ""; } catch (_) { return ""; } };
  let items = {}, marcas = {}, abierto = null, tPintar = null, listo = false;

  /* ---------- capas y limpieza de controles del mapa ---------- */
  function preparar() {
    const pane = (nombre, z, sinEventos) => {
      const p = mapa.getPane(nombre) || mapa.createPane(nombre);
      p.style.zIndex = String(z);
      if (sinEventos) p.style.pointerEvents = "none";
    };
    pane("paneZonas", 350, true);
    pane("paneNegocios", 450);     // los negocios siempre por debajo de clientes, repartidores y tarjetas
    pane("paneClientes", 560);
    anclarPanesMapa();
    quitarZoom();
  }
  function quitarZoom() {
    try { if (mapa.zoomControl) mapa.removeControl(mapa.zoomControl); } catch (_) {}
    document.querySelectorAll("#mapaAdmin .leaflet-control-zoom").forEach((e) => e.remove());
  }

  /* ---------- fuentes de datos ---------- */
  function reunir() {
    const out = {};
    const sols = typeof solicitudesMapa !== "undefined" && solicitudesMapa ? solicitudesMapa : {};
    Object.entries(sols).forEach(([id, s]) => {
      if (!s || typeof s !== "object" || s.estado === "entregado" || s.estado === "cancelado") return;
      const p = typeof puntoSolicitud === "function" ? puntoSolicitud(s) : null;
      if (!llOk(p)) return;
      const uid = s.repartidorUid || "";
      out["s:" + id] = { k: "s:" + id, tipo: "s", id, nombre: s.nombre || "Cliente", lat: p.lat, lng: p.lng, uid, rep: uid ? (s.repartidorNombre || nomRep(uid)) : "", est: uid ? "Con pedido" : "Sin atender", fuente: "App cliente", d: s };
    });
    const tokens = new Set();
    PedidosAdmin.ordenesActivas().forEach(([t, o]) => {
      tokens.add(t);
      if (!llOk(o.entrega)) return;
      const a = o.asignacion || {}, uid = a.tipo === "invitado" ? Ordenes.uidInvitado(t) : (a.uid || "");
      out["o:" + t] = { k: "o:" + t, tipo: "o", id: t, nombre: o.cliente || "Cliente", lat: o.entrega.lat, lng: o.entrega.lng, uid, rep: a.nombre || "", est: (Ordenes.ESTADOS[o.estado] || [""])[0] || "Pedido", fuente: "Pedido admin", d: o };
    });
    Object.entries(typeof activos !== "undefined" ? activos : {}).forEach(([t, d]) => {
      if (!d || d.estado !== "en_ruta" || tokens.has(t) || (d.solicitudId && out["s:" + d.solicitudId])) return;
      const p = hayNum(d.destLat) && hayNum(d.destLng) ? { lat: d.destLat, lng: d.destLng } : d.cliente;
      if (!llOk(p)) return;
      const f = d.factura || {}, uid = d.repartidorUid || "";
      out["p:" + t] = { k: "p:" + t, tipo: "p", id: t, nombre: d.clienteNombre || f.cliente || "Cliente", lat: p.lat, lng: p.lng, uid, rep: d.repartidorNombre || nomRep(uid), est: "En ruta", fuente: d.sinFactura ? "WhatsApp (sin factura)" : "WhatsApp / factura manual", d };
    });
    return out;
  }

  /* ---------- marcadores ---------- */
  function icono(it) {
    const em = it.fuente.indexOf("WhatsApp") === 0 ? "💬" : "👤";
    return L.divIcon({
      className: "cm-wrap",
      html: `<div class="cm-pin ${it.uid ? "tomado" : "nuevo"}"><span>${em}</span></div><span class="cm-etq">${esc(it.nombre)}</span>`,
      iconSize: [40, 40], iconAnchor: [20, 20]
    });
  }
  function pedirPintar() { if (tPintar) return; tPintar = setTimeout(() => { tPintar = null; try { pintar(); } catch (e) { console.warn("[clientes mapa]", e); } }, 120); }
  function pintar() {
    if (!listo || typeof mapa === "undefined" || !mapa) return;
    items = reunir();
    const ver = new Set();
    Object.values(items).forEach((it) => {
      if (it.uid && typeof ocultos !== "undefined" && ocultos.has(it.uid)) return;   // repartidor oculto → tampoco se ven sus clientes
      ver.add(it.k);
      const clave = [it.nombre, it.uid ? 1 : 0, it.fuente].join("|");
      let m = marcas[it.k];
      if (!m) {
        m = marcas[it.k] = L.marker([it.lat, it.lng], { icon: icono(it), pane: "paneClientes", keyboard: false, riseOnHover: false }).addTo(mapa);
        m._k = it.k; m._clave = clave;
        m.on("click", () => abrir(m._k));
      } else {
        m.setLatLng([it.lat, it.lng]);
        if (m._clave !== clave) { m.setIcon(icono(it)); m._clave = clave; }
      }
    });
    Object.keys(marcas).forEach((k) => { if (!ver.has(k)) { try { mapa.removeLayer(marcas[k]); } catch (_) {} delete marcas[k]; } });
    if (abierto) { if (ver.has(abierto)) pintarPanel(); else cerrar(); }
  }
  function limpiar() {
    Object.keys(marcas).forEach((k) => { try { if (mapa) mapa.removeLayer(marcas[k]); } catch (_) {} delete marcas[k]; });
    items = {}; cerrar();
  }

  /* ---------- panel flotante ---------- */
  function detalle(it) {
    if (it.tipo === "s") { const p = it.d.pedido || {}; return p.quiere ? `<div class="cm-det">🛍️ ${esc(p.quiere)}${p.origen ? " · de " + esc(p.origen) : ""}</div>` : ""; }
    if (it.tipo === "o") { const o = it.d; return `<div class="cm-det">📦 ${esc(PedidosAdmin.codigo(o.codigo))}${o.paquete ? " · " + esc(o.paquete) : ""}</div>`; }
    return it.d.pedido ? `<div class="cm-det">📦 Pedido ${esc(it.d.pedido)}</div>` : "";
  }
  function pintarPanel() {
    const it = items[abierto], c = g("panelCliente");
    if (!it || !c) return;
    const av = it.uid ? `<span class="avatar cm-av" data-av="${esc(it.uid)}">${typeof RIDER_SVG !== "undefined" ? RIDER_SVG : "🛵"}</span>` : '<span class="cm-av cm-sin">🛵</span>';
    c.innerHTML = `<div class="cm-cab"><span class="cm-ini">${esc((it.nombre || "C").charAt(0).toUpperCase())}</span>
        <div class="cm-tit"><strong>${esc(it.nombre)}</strong><small>${esc(it.fuente)} · ${esc(it.est)}</small></div>
        <button type="button" class="cm-x" data-cm="cerrar" aria-label="Cerrar panel">✕</button></div>
      <div class="cm-rep">${av}<div><small>Repartidor asignado</small><strong>${it.rep ? esc(it.rep) : "Sin asignar todavía"}</strong></div></div>
      ${detalle(it)}
      <div class="cm-acc"><button type="button" class="cm-btn pri" data-cm="factura">🧾 Factura</button><button type="button" class="cm-btn" data-cm="chat">👁 Espectar Chat</button></div>`;
    c.classList.remove("oculto");
    try { aplicarFotosAvatares(); } catch (_) {}
  }
  function abrir(k) {
    if (!items[k]) return;
    abierto = k; pintarPanel();
    NavAdmin.empujar("clienteMapa", atras);
    try { mapa.panTo([items[k].lat, items[k].lng], { animate: true }); } catch (_) {}
  }
  function cerrar() { NavAdmin.quitar("clienteMapa"); abierto = null; const c = g("panelCliente"); if (c) { c.classList.add("oculto"); c.innerHTML = ""; } }
  function atras() {
    if (!abierto || NavAdmin.tabActiva() !== "panelMapa") return false;
    cerrar(); return true;
  }

  /* ---------- factura: productos · delivery · mandados extra · total general ---------- */
  function desdeFactura(f, extraAparte) {
    const prods = arr(f.productos);
    let prod = 0, ex = 0;
    prods.forEach((p) => { const m = num(p.precio); if (String(p.nombre || "").indexOf("➕") === 0) ex += m; else prod += m; });
    if (!prods.length && hayNum(f.subtotal)) prod = f.subtotal;
    const mand = num(f.mandadoExtra);
    const deliv = hayNum(f.deliveryBase) ? f.deliveryBase : Math.max(0, num(f.delivery) - mand);
    ex += mand + num(extraAparte);
    const otros = num(f.prioridad) + num(f.ivaExtraMonto);
    const base = hayNum(f.totalFinal) ? f.totalFinal : hayNum(f.total) ? f.total : prod + deliv + ex + otros;
    return { prod, deliv, ex, otros, total: r2(base + num(extraAparte)) };
  }
  const sumaExtras = (ex) => arr(ex).reduce((t, x) => t + num(x.monto), 0);
  function resumen(it) {
    if (it.tipo === "s") { const ff = it.d.facturaFinal; return ff && typeof ff === "object" ? desdeFactura(ff, 0) : null; }
    if (it.tipo === "p") { const f = it.d.detalle || it.d.factura; return f && typeof f === "object" && (hayNum(f.total) || hayNum(f.totalFinal) || arr(f.productos).length) ? desdeFactura(f, sumaExtras(it.d.extras)) : null; }
    const o = it.d, ped = typeof activos !== "undefined" ? activos[it.id] : null;
    const f = ped && (ped.detalle || ped.factura);
    if (f && typeof f === "object" && (hayNum(f.total) || hayNum(f.totalFinal))) return desdeFactura(f, sumaExtras(ped.extras));
    const k = Ordenes.cobro(o, ped);
    return { prod: k.pagado, deliv: k.delivery, ex: k.extras, otros: k.prio, total: k.total };
  }
  /* Detalle de cada compra de la factura (productos, subfacturas y extras), con su precio. */
  function lineasCompras(it) {
    const out = [], nom = (p) => String(p.nombre || "Producto");
    const prod = (f) => arr(f && f.productos).forEach((p) => out.push({ n: nom(p).replace(/^➕\s*/, ""), m: num(p.precio), ex: nom(p).indexOf("➕") === 0 }));
    const sub = (sf) => {
      if (!sf || typeof sf !== "object") return;
      arr(sf.items).forEach((p) => out.push({ n: (sf.etiqueta ? sf.etiqueta + " · " : "") + nom(p).replace(/^➕\s*/, ""), m: num(p.precio), ex: nom(p).indexOf("➕") === 0 }));
      if (num(sf.envioExtra) > 0) out.push({ n: "Envío extra" + (sf.etiqueta ? " · " + sf.etiqueta : ""), m: num(sf.envioExtra), ex: true });
    };
    const exs = (e) => arr(e).forEach((x) => { if (hayNum(x.monto)) out.push({ n: (x.nota || "Extra") + (x.por ? " · " + x.por : ""), m: x.monto, ex: true }); });
    const ped = typeof activos !== "undefined" ? activos : {};
    if (it.tipo === "s") {
      prod(it.d.facturaFinal); sub(it.d.subfactura);
      const e = Object.values(ped).find((x) => x && x.solicitudId === it.id);
      if (e) { sub(e.subfactura); exs(e.extras); }
    } else if (it.tipo === "p") {
      prod(it.d.detalle || it.d.factura); sub(it.d.subfactura); exs(it.d.extras);
    } else {
      const e = ped[it.id], f = e && (e.detalle || e.factura);
      prod(f); if (e) { sub(e.subfactura); exs(e.extras); }
      if (!out.length) Ordenes.paradas(it.d).forEach((p) => { if (p.producto) out.push({ n: p.producto + (p.texto ? " · " + p.texto : ""), m: null, ex: false }); });
    }
    return out;
  }
  function abrirFactura() {
    const it = items[abierto]; if (!it) return;
    const k = it.k, r = resumen(it), ls = lineasCompras(it);
    const fila = (t, v, c) => `<div class="fv-fila${c ? " " + c : ""}"><span>${t}</span><b>${dinero(v)}</b></div>`;
    const compras = ls.length
      ? `<div class="fv-sec">🛍️ Detalle de cada compra</div><div class="fv-bloque">${ls.map((x) => `<div class="fv-fila${x.ex ? " fv-ex" : ""}"><span>${esc(x.n)}</span><b>${x.m == null ? "—" : dinero(x.m)}</b></div>`).join("")}</div>`
      : "";
    const cuerpo = r
      ? `<div class="fv-sec">Resumen</div><div class="fv-bloque">${fila("🛍️ Total de productos", r.prod)}${fila("🛵 Delivery", r.deliv)}${fila("➕ Mandados extras", r.ex, r.ex > 0 ? "fv-ex" : "")}${r.otros > 0 ? fila("⚡ Prioridad / IVA extra", r.otros, "fv-pri") : ""}<div class="fv-total"><span>Total General</span><b>${dinero(r.total)}</b></div></div>`
      : '<div class="fv-bloque"><div class="fv-fila"><span>Todavía no hay factura: el repartidor aún no la envía.</span></div></div>';
    modal(`<div class="fv-caja"><h2>🧾 Factura</h2>
      <div class="fv-resumen"><div class="fv-banner"><b>${esc(it.nombre)}</b><small>🛵 ${esc(it.rep || "Sin asignar")} · ${esc(it.fuente)}</small></div>${compras}${cuerpo}</div>
      <button id="cmFvCancelar" class="peligro" type="button">🚫 Cancelar factura por completo</button>
      <button id="cmFvCerrar" class="oscuro" type="button">Cerrar</button></div>`);
    g("cmFvCerrar").onclick = cerrarModal;
    g("cmFvCancelar").onclick = () => { PedidosAdmin.cancelarFactura(k); };
  }

  /* ---------- espectar chat (solo lectura) ---------- */
  function espectar() {
    const it = items[abierto]; if (!it) return;
    if (it.tipo === "s") return SolicitudesAdmin.abrirVisor(it.id, "panelMapa");
    try { if (typeof ChatMessenger !== "undefined") ChatMessenger.limpiar(); } catch (_) {}
    const cod = it.tipo === "o" ? PedidosAdmin.codigo(it.d.codigo) : (it.d.pedido || "—");
    Chat.iniciar({
      token: it.id, soloLectura: true, puedeBorrar: true, pedido: cod, nombreRepartidor: it.rep, nombreCliente: it.nombre,
      titulo: () => "Pedido " + cod + " · " + it.nombre,
      subtitulo: () => (it.rep ? "Repartidor: " + it.rep : "Sin repartidor") + " · modo lectura"
    });
    Chat.abrir();
  }

  function iniciar() {
    if (listo) { pedirPintar(); return; }
    if (typeof mapa === "undefined" || !mapa) { setTimeout(iniciar, 600); return; }
    listo = true;
    preparar();
    const panel = g("panelCliente");
    if (panel) panel.addEventListener("click", (e) => {
      const b = e.target.closest("[data-cm]"); if (!b) return;
      const a = b.dataset.cm;
      if (a === "cerrar") cerrar(); else if (a === "factura") abrirFactura(); else if (a === "chat") espectar();
    });
    document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => { if (b.dataset.tab !== "panelMapa") cerrar(); }));
    setInterval(pedirPintar, 4000);
    pedirPintar();
  }

  /* El pin rojo/azul antiguo de solicitudes (admin.js) se reemplaza por este marcador unificado; las líneas guía se conservan. */
  if (typeof pintarSolicitudesMapa === "function" && !window.__pintarSolEnvuelto) {
    const original = pintarSolicitudesMapa;
    window.__pintarSolEnvuelto = true;
    window.pintarSolicitudesMapa = function () {
      original.apply(this, arguments);
      try {
        Object.keys(marcasSolicitud).forEach((id) => { try { mapa.removeLayer(marcasSolicitud[id]); } catch (_) {} delete marcasSolicitud[id]; });
        pedirPintar();
      } catch (_) {}
    };
  }

  if (typeof auth !== "undefined") auth.onAuthStateChanged((u) => { if (u) iniciar(); else limpiar(); });
  return { iniciar, pedirPintar, pintar, abrir, cerrar, atras, quitarZoom };
})();


/* ============================================================
   FASE 1 · POLÍGONOS DE BARRIOS, REPARTOS Y COMARCAS
   Vectores sutiles casi translúcidos (no capturan toques). Se guardan en Firebase (nodo "zonas"),
   se dibujan tocando el mapa o se importan de OpenStreetMap para la vista actual.
   ============================================================ */
const ZonasMapa = (() => {
  const g = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const COLOR = { barrio: "#2E86DE", reparto: "#8E44AD", comarca: "#1E9B5A" };
  const TIPO = { barrio: "Barrio", reparto: "Reparto", comarca: "Comarca" };
  const CLAVE_VER = "admin_zonas_visibles";
  let ref = null, zonas = {}, capas = {}, visibles = true, dib = null, capaDib = null;
  try { visibles = localStorage.getItem(CLAVE_VER) !== "0"; } catch (_) {}

  const puntosDe = (z) => (Array.isArray(z && z.puntos) ? z.puntos : Object.values((z && z.puntos) || {})).filter((p) => p && isFinite(p.lat) && isFinite(p.lng));
  function centro(pts) {
    let la = 0, ln = 0; pts.forEach((p) => { la += p.lat; ln += p.lng; });
    return [la / pts.length, ln / pts.length];
  }
  function quitarCapas() { Object.keys(capas).forEach((id) => { try { mapa.removeLayer(capas[id]); } catch (_) {} delete capas[id]; }); }
  function pintar() {
    if (typeof mapa === "undefined" || !mapa) return;
    if (!mapa.getPane("paneZonas")) { const pz = mapa.createPane("paneZonas"); pz.style.zIndex = "350"; pz.style.pointerEvents = "none"; anclarPanesMapa(); }
    quitarCapas();
    if (!visibles) return;
    Object.entries(zonas).forEach(([id, z]) => {
      const pts = puntosDe(z); if (pts.length < 3) return;
      const color = z.color || COLOR[z.tipo] || COLOR.barrio, grupo = L.layerGroup();
      L.polygon(pts.map((p) => [p.lat, p.lng]), { pane: "paneZonas", color, weight: 1.2, opacity: .45, fillColor: color, fillOpacity: .06, interactive: false, lineJoin: "round" }).addTo(grupo);
      L.marker(centro(pts), { pane: "paneZonas", interactive: false, keyboard: false, icon: L.divIcon({ className: "zn-wrap", html: `<span class="zn-etq" style="color:${color}">${esc(z.nombre || "")}</span>`, iconSize: [0, 0] }) }).addTo(grupo);
      grupo.addTo(mapa); capas[id] = grupo;
    });
  }
  function iniciar() {
    if (typeof mapa === "undefined" || !mapa) return setTimeout(iniciar, 600);
    if (ref) ref.off();
    ref = db.ref("zonas");
    ref.on("value", (s) => { zonas = s.val() || {}; pintar(); }, () => { zonas = {}; pintar(); });
  }
  function detener() { if (ref) { ref.off(); ref = null; } zonas = {}; quitarCapas(); cancelarDibujo(true); }

  /* ---------- gestor ---------- */
  function abrirGestor() {
    const ids = Object.keys(zonas).sort((a, b) => String(zonas[a].nombre || "").localeCompare(String(zonas[b].nombre || "")));
    modal(`<div class="zn-gestor"><h2>🗺️ Zonas del mapa</h2>
      <p class="ayuda">Barrios, repartos y comarcas se dibujan como áreas casi transparentes para ubicarte mejor.</p>
      <label class="zn-ver"><input id="znVer" type="checkbox" ${visibles ? "checked" : ""}> Mostrar zonas en el mapa</label>
      <div class="zn-acc"><button id="znNueva" class="primario" type="button">✏️ Dibujar zona nueva</button><button id="znOSM" type="button">📥 Importar de OpenStreetMap (vista actual)</button></div>
      <div id="znMsg" class="estado oculto" role="status"></div>
      <div class="zn-lista">${ids.length ? ids.map((id) => `<div class="zn-fila"><i style="background:${esc(zonas[id].color || COLOR[zonas[id].tipo] || COLOR.barrio)}"></i><span><strong>${esc(zonas[id].nombre || "Sin nombre")}</strong><small>${esc(TIPO[zonas[id].tipo] || "Zona")} · ${puntosDe(zonas[id]).length} puntos</small></span><button type="button" class="mini peligro" data-zdel="${esc(id)}" aria-label="Eliminar zona">🗑</button></div>`).join("") : '<p class="ayuda">Aún no hay zonas. Dibuja una o impórtalas.</p>'}</div>
      <button id="znCerrar" class="oscuro" type="button">Cerrar</button></div>`);
    g("znCerrar").onclick = cerrarModal;
    g("znVer").onchange = (e) => { visibles = e.target.checked; try { localStorage.setItem(CLAVE_VER, visibles ? "1" : "0"); } catch (_) {} pintar(); };
    g("znNueva").onclick = formularioNueva;
    g("znOSM").onclick = importarOSM;
    g("modalCaja").querySelector(".zn-lista").onclick = (e) => {
      const b = e.target.closest("button[data-zdel]"); if (!b) return;
      const z = zonas[b.dataset.zdel]; if (!z) return;
      if (!confirm("¿Eliminar la zona “" + (z.nombre || "") + "”?")) return;
      db.ref("zonas/" + b.dataset.zdel).remove().then(() => setTimeout(abrirGestor, 250)).catch((err) => toast("No se pudo eliminar: " + err.message));
    };
  }
  function msgGestor(t, error) { const m = g("znMsg"); if (!m) return; m.textContent = t || ""; m.className = "estado" + (error ? " error" : "") + (t ? "" : " oculto"); }

  /* ---------- importar de OpenStreetMap ---------- */
  async function importarOSM() {
    const b = mapa.getBounds(), caja = `${b.getSouth()},${b.getWest()},${b.getNorth()},${b.getEast()}`;
    if (mapa.getZoom() < 12) return msgGestor("Acerca el mapa (zoom 12 o más) para importar solo tu zona.", true);
    msgGestor("Buscando zonas en OpenStreetMap…");
    const consulta = `[out:json][timeout:25];(way["place"~"^(suburb|neighbourhood|quarter|village|hamlet|locality)$"](${caja});way["landuse"="residential"]["name"](${caja}););out geom 80;`;
    const ctl = typeof AbortController !== "undefined" ? new AbortController() : null, t = setTimeout(() => { try { ctl && ctl.abort(); } catch (_) {} }, 28000);
    try {
      const r = await fetch("https://overpass-api.de/api/interpreter", { method: "POST", body: "data=" + encodeURIComponent(consulta), headers: { "Content-Type": "application/x-www-form-urlencoded" }, signal: ctl ? ctl.signal : undefined });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const j = await r.json(), upd = {};
      (j.elements || []).forEach((el) => {
        const geo = (el.geometry || []).map((p) => ({ lat: +p.lat.toFixed(6), lng: +p.lon.toFixed(6) })), tags = el.tags || {};
        if (el.type !== "way" || geo.length < 4 || !tags.name) return;
        const pl = tags.place || "", tipo = /village|hamlet|locality/.test(pl) ? "comarca" : /suburb|neighbourhood|quarter/.test(pl) ? "barrio" : "reparto";
        upd["osm_" + el.id] = { nombre: String(tags.name).slice(0, 60), tipo, puntos: geo.slice(0, geo.length - 1), fuente: "osm", creado: firebase.database.ServerValue.TIMESTAMP };
      });
      const n = Object.keys(upd).length;
      if (!n) return msgGestor("OpenStreetMap no tiene zonas con nombre aquí. Usa “Dibujar zona nueva”.", true);
      await db.ref("zonas").update(upd);
      msgGestor("✓ " + n + " zona" + (n === 1 ? "" : "s") + " importada" + (n === 1 ? "" : "s") + ".");
      setTimeout(abrirGestor, 900);
    } catch (e) { msgGestor("No se pudo importar: " + (e && e.name === "AbortError" ? "tiempo agotado" : (e.message || e)), true); }
    finally { clearTimeout(t); }
  }

  /* ---------- dibujo manual ---------- */
  function formularioNueva() {
    modal(`<div class="zn-gestor"><h2>✏️ Zona nueva</h2>
      <label>Nombre <input id="znNombre" maxlength="60" autocomplete="off" placeholder="Ej. Barrio San Antonio"></label>
      <label>Tipo <select id="znTipo"><option value="barrio">Barrio</option><option value="reparto">Reparto</option><option value="comarca">Comarca</option></select></label>
      <div id="znMsg" class="estado oculto" role="status"></div>
      <button id="znEmpezar" class="primario" type="button">Marcar esquinas en el mapa</button>
      <button id="znVolver" type="button">← Volver</button></div>`);
    g("znVolver").onclick = abrirGestor;
    g("znEmpezar").onclick = () => {
      const nombre = g("znNombre").value.trim();
      if (!nombre) return msgGestor("Escribe el nombre de la zona.", true);
      cerrarModal(); empezarDibujo(nombre, g("znTipo").value);
    };
  }
  function barra(texto) {
    const b = g("barraZona"); if (!b) return;
    b.classList.toggle("oculto", !dib);
    if (dib) { g("znTxt").textContent = texto || ""; g("znOk").disabled = dib.pts.length < 3; g("znUndo").disabled = !dib.pts.length; }
  }
  function empezarDibujo(nombre, tipo) {
    dib = { nombre, tipo, pts: [] };
    if (!capaDib) capaDib = L.layerGroup().addTo(mapa);
    redibujar();
    try { NavAdmin.irA("panelMapa"); } catch (_) {}
  }
  function redibujar() {
    if (!capaDib) return;
    capaDib.clearLayers();
    if (!dib) return barra();
    const ll = dib.pts.map((p) => [p.lat, p.lng]), color = COLOR[dib.tipo] || COLOR.barrio;
    if (ll.length >= 3) L.polygon(ll, { color, weight: 2, fillColor: color, fillOpacity: .12, interactive: false }).addTo(capaDib);
    else if (ll.length === 2) L.polyline(ll, { color, weight: 2, interactive: false }).addTo(capaDib);
    ll.forEach((p) => L.circleMarker(p, { radius: 5, color: "#fff", weight: 2, fillColor: color, fillOpacity: 1, interactive: false }).addTo(capaDib));
    barra(`${dib.nombre}: ${dib.pts.length} punto${dib.pts.length === 1 ? "" : "s"} · toca el mapa para añadir esquinas`);
  }
  function capturar(ll) {
    if (!dib) return false;
    dib.pts.push({ lat: +ll.lat.toFixed(6), lng: +ll.lng.toFixed(6) });
    redibujar(); return true;
  }
  function deshacer() { if (dib && dib.pts.length) { dib.pts.pop(); redibujar(); } }
  function cancelarDibujo(silencio) {
    if (!dib) return false;
    dib = null; if (capaDib) capaDib.clearLayers();
    barra(); if (!silencio) toast("Dibujo de zona cancelado");
    return true;
  }
  async function guardarDibujo() {
    if (!dib || dib.pts.length < 3) return toast("Marca al menos 3 esquinas.");
    const z = { nombre: dib.nombre, tipo: dib.tipo, puntos: dib.pts, creado: firebase.database.ServerValue.TIMESTAMP };
    try { await db.ref("zonas").push(z); cancelarDibujo(true); toast("Zona guardada ✓"); }
    catch (e) { toast("No se pudo guardar: " + (e.code || e.message)); }
  }
  function atras() { return cancelarDibujo(false); }

  (function enlazar() {
    const b = g("btnZonas"); if (b) b.onclick = abrirGestor;
    const u = g("znUndo"), o = g("znOk"), c = g("znCancel");
    if (u) u.onclick = deshacer; if (o) o.onclick = guardarDibujo; if (c) c.onclick = () => cancelarDibujo(false);
  })();
  if (typeof auth !== "undefined") auth.onAuthStateChanged((u) => { if (u) iniciar(); else detener(); });
  return { iniciar, detener, capturar, atras, abrirGestor, activo: () => !!dib };
})();


/* ============================================================
   FASE 2 · AVISOS DE CHAT INTEGRADOS EN LA BANDEJA
   El mensaje nuevo de un repartidor aparece dentro de la bandeja de Chats (arriba de la lista),
   con su foto de perfil, y no como aviso flotante en la esquina. Si el admin está en otra pestaña,
   la pestaña "Chats" muestra el contador y el aviso lo espera en la bandeja.
   ============================================================ */
const ChatBandeja = (() => {
  const g = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const avisos = new Map();   // clave → { uid, nombre, texto, n, abrir, ts }
  let ref = null, primera = true, previo = {};

  function pintar() {
    const caja = g("bannerChatBandeja"), badge = g("chatsBadge");
    const total = [...avisos.values()].reduce((t, a) => t + a.n, 0);
    if (badge) { badge.textContent = String(total); badge.classList.toggle("oculto", !total); }
    if (!caja) return;
    const lista = [...avisos.entries()].sort((a, b) => b[1].ts - a[1].ts).slice(0, 4);
    caja.innerHTML = lista.map(([k, a]) => `<div class="cb-aviso" data-k="${esc(k)}" role="button" tabindex="0" aria-label="Abrir chat con ${esc(a.nombre)}">
        <span class="avatar" data-av="${esc(a.uid)}">${typeof RIDER_SVG !== "undefined" ? RIDER_SVG : "🛵"}</span>
        <div class="cb-txt"><strong>${esc(a.nombre)}</strong><small>${esc(a.texto || "Mensaje nuevo")}</small></div>
        ${a.n > 1 ? `<span class="cb-mas">${a.n}</span>` : ""}
        <button type="button" class="cb-x" data-x="${esc(k)}" aria-label="Descartar aviso">✕</button></div>`).join("");
    try { aplicarFotosAvatares(); } catch (_) {}
  }
  function aviso(a) {
    const previoA = avisos.get(a.clave);
    avisos.set(a.clave, { uid: a.uid, nombre: a.nombre, texto: a.texto, abrir: a.abrir, n: (previoA ? previoA.n : 0) + 1, ts: Date.now() });
    pintar();
  }
  function quitar(k) { if (avisos.delete(k)) pintar(); }

  function escuchar() {
    if (ref) ref.off();
    primera = true; previo = {};
    ref = db.ref("chatsEquipoResumen");
    ref.on("value", (s) => {
      const n = s.val() || {};
      Object.entries(n).forEach(([uid, r]) => {
        if (!primera && r.ultimoDe === "repartidor" && (r.ts || 0) > ((previo[uid] && previo[uid].ts) || 0) && (typeof chatEqAbierto === "undefined" || chatEqAbierto !== uid)) {
          aviso({ clave: "eq:" + uid, uid, nombre: nombreUid(uid), texto: r.ultimo || "", abrir: () => abrirChatRep(uid) });
        }
        if (r.ultimoDe === "admin") quitar("eq:" + uid);   // ya respondiste: el aviso deja de tener sentido
      });
      primera = false; previo = n;
    }, () => {});
  }
  function detener() { if (ref) { ref.off(); ref = null; } avisos.clear(); pintar(); }

  const caja = g("bannerChatBandeja");
  if (caja) {
    const abrirDe = (e) => {
      const x = e.target.closest("[data-x]");
      if (x) { quitar(x.dataset.x); return; }
      const f = e.target.closest(".cb-aviso"); if (!f) return;
      const a = avisos.get(f.dataset.k); quitar(f.dataset.k);
      if (a && a.abrir) a.abrir();
    };
    caja.addEventListener("click", abrirDe);
    caja.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.classList.contains("cb-aviso")) { e.preventDefault(); abrirDe(e); } });
  }
  if (typeof auth !== "undefined") auth.onAuthStateChanged((u) => { if (u) escuchar(); else detener(); });
  return { aviso, quitar };
})();


/* ============================================================
   FASE 2 · RENDIMIENTO E INGRESOS POR REPARTIDOR (pestaña Equipo)
   Fuente: contabilidad/{uid}/* (un registro por pedido cobrado, sin importar el origen).
   Modelo: deducción fija por pedido (C$ 7 / 14 / 21 según el rango de precio + C$ 7 por cada IVA extra)
           → remanente (bolsa) → 30 % para Brother’s y 70 % para el repartidor.
   Entregar a Brother’s = Σ deducciones fijas + Σ 30 % de comisión (todas las fuentes unidas).
   ============================================================ */
const RendimientoEquipo = (() => {
  const g = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const hayNum = (n) => typeof n === "number" && isFinite(n);
  const num = (n) => (hayNum(n) ? n : Number(n) || 0);
  const r2 = (n) => Math.round(num(n) * 100) / 100;
  const dinero = (n) => "C$ " + r2(n).toFixed(2);
  const PCT_BROTHERS = 0.3, IVA = 7;
  const refs = {}, datos = {};        // uid → ref / registros
  /* Entregas a Brother’s: entregasBrothers/{uid}/{periodo} = { entregado, monto, ts, por }. periodo = "desde_hasta" o "total". */
  const entregas = {}, ovEnt = {};    // entregas: copia de Firebase · ovEnt: cambio local mientras se confirma
  let refEnt = null;
  const claveEnt = () => { const l = limites(modo, ref); return l.desde ? l.desde + "_" + l.hasta : "total"; };
  const LS_ENT = "brothersEntregasAdmin";
  const leerLS = () => { try { return JSON.parse(localStorage.getItem(LS_ENT) || "{}") || {}; } catch (_) { return {}; } };
  const guardarLS = (uid, k, v) => { try { const o = leerLS(); o[uid] = o[uid] || {}; if (v) o[uid][k] = v; else delete o[uid][k]; localStorage.setItem(LS_ENT, JSON.stringify(o)); } catch (_) {} };
  /* Web y APK deben ver lo mismo: Firebase manda. Si quedó una marca solo-local, se borra cuando Firebase ya tiene la misma, o se reintenta subirla */
  const reintentadas = new Set();
  function conciliarLS() {
    const o = leerLS();
    Object.keys(o).forEach((uid) => Object.keys(o[uid] || {}).forEach((k) => {
      if ((entregas[uid] || {})[k]) { guardarLS(uid, k, null); return; }
      const id = uid + "|" + k, v = o[uid][k];
      if (reintentadas.has(id) || !v || !v.entregado) return;
      reintentadas.add(id);
      db.ref("entregasBrothers/" + uid + "/" + k).set({ entregado: true, monto: r2(v.monto), ts: firebase.database.ServerValue.TIMESTAMP, por: "admin" }).then(() => guardarLS(uid, k, null), () => {});
    }));
  }
  /* Prioridad: cambio local en curso → Firebase → respaldo local (si Firebase no pudo guardar). Nunca se borra solo. */
  const regEnt = (uid) => { const k = claveEnt(), o = ovEnt[uid] && ovEnt[uid][k]; if (o !== undefined) return o; const f = (entregas[uid] || {})[k]; if (f) return f; return (leerLS()[uid] || {})[k] || null; };
  const esVerde = (reg) => !!(reg && reg.entregado);
  let modo = "dia", ref = null, timer = null, tPintar = null, activo = false, sigueHoy = true;   // modo: dia | semana | quincena | mes | total · por defecto HOY (monitoreo diario)

  /* ---------- Periodo: fechas locales (sin desfase de zona horaria) ---------- */
  const pad = (n) => String(n).padStart(2, "0");
  const clave = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  const parse = (t) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t || ""); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
  const hoyD = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
  const suma = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const finMes = (d) => new Date(d.getFullYear(), d.getMonth() + 1, 0);
  ref = hoyD();

  /* Tramo de fechas que contiene la fecha de referencia: semana de lunes a domingo, quincena 1–15 / 16–fin de mes. */
  function limites(m, r) {
    if (m === "total") return { desde: "", hasta: "" };
    if (m === "dia") return { desde: clave(r), hasta: clave(r) };
    if (m === "semana") { const ini = suma(r, -((r.getDay() + 6) % 7)); return { desde: clave(ini), hasta: clave(suma(ini, 6)) }; }
    const y = r.getFullYear(), mo = r.getMonth();
    if (m === "quincena") return r.getDate() <= 15 ? { desde: clave(new Date(y, mo, 1)), hasta: clave(new Date(y, mo, 15)) } : { desde: clave(new Date(y, mo, 16)), hasta: clave(finMes(r)) };
    return { desde: clave(new Date(y, mo, 1)), hasta: clave(finMes(r)) };
  }
  function mover(m, r, dir) {
    if (m === "dia") return suma(r, dir);
    if (m === "semana") return suma(r, 7 * dir);
    const y = r.getFullYear(), mo = r.getMonth();
    if (m === "quincena") { if (r.getDate() <= 15) return dir > 0 ? new Date(y, mo, 16) : new Date(y, mo - 1, 16); return dir > 0 ? new Date(y, mo + 1, 1) : new Date(y, mo, 1); }
    if (m === "mes") return new Date(y, mo + dir, 1);
    return r;
  }
  const corto = (d) => d.toLocaleDateString("es", { day: "numeric", month: "short" }).replace(/\./g, "");
  function etiqueta(m, r) {
    const l = limites(m, r), a = parse(l.desde), b = parse(l.hasta);
    if (m === "total") return { modo: "Total", txt: "Todo el tiempo" };
    if (m === "dia") return { modo: clave(r) === clave(hoyD()) ? "Hoy" : "Día", txt: r.toLocaleDateString("es", { weekday: "short", day: "numeric", month: "short", year: "numeric" }).replace(/\./g, "") };
    if (m === "semana") return { modo: "Semana", txt: corto(a) + " – " + corto(b) + " " + b.getFullYear() };
    if (m === "quincena") return { modo: (r.getDate() <= 15 ? "1ª" : "2ª") + " quincena", txt: corto(a) + " – " + corto(b) + " " + b.getFullYear() };
    return { modo: "Mes", txt: r.toLocaleDateString("es", { month: "long", year: "numeric" }) };
  }
  const fuenteDe = (o) => (o === "manual" ? "wa" : o === "chat" ? "app" : "admin");   // admin + invitado → Admin

  function calcular(recs) {
    const t = { n: 0, admin: 0, wa: 0, app: 0, bruto: 0, fijo: 0, ivaN: 0, ivaMonto: 0, d7: 0, d14: 0, d21: 0, dOtro: 0, bolsa: 0, brothers30: 0, rep70: 0 };
    recs.forEach((r) => {
      if (!r || typeof r !== "object") return;
      const fijo = num(r.fijo), bruto = num(r.bruto);
      const bolsa = hayNum(r.bolsa) ? r.bolsa : Math.max(0, bruto - fijo);
      const ivaMonto = num(r.ivasMonto) || num(r.ivasExtras) * IVA;
      const base = hayNum(r.fijoBase) ? r.fijoBase : Math.max(0, fijo - ivaMonto);
      const com = r2(bolsa * PCT_BROTHERS);
      t.n++; t[fuenteDe(r.origen)]++;
      t.bruto += bruto; t.fijo += fijo; t.bolsa += bolsa; t.brothers30 += com; t.rep70 += r2(bolsa - com);
      t.ivaMonto += ivaMonto; t.ivaN += Math.round(ivaMonto / IVA);
      const b = Math.round(base);
      if (b === 7) t.d7++; else if (b === 14) t.d14++; else if (b === 21) t.d21++; else t.dOtro++;
    });
    t.entregar = r2(t.fijo + t.brothers30);
    return t;
  }

  /* Tarjeta contraída = solo lo que debe entregar a Brother’s y lo que se le debe en transferencias pendientes. */
  const CLAVE_RT = "admin_rend_tarjetas";
  let rtPleg = {};
  try { rtPleg = JSON.parse(localStorage.getItem(CLAVE_RT) || "{}") || {}; } catch (_) { rtPleg = {}; }
  const guardarRt = () => { try { localStorage.setItem(CLAVE_RT, JSON.stringify(rtPleg)); } catch (_) {} };

  /* ---------- Deudas de DÍAS ANTERIORES (no dependen del periodo mostrado): comisión que falta entregar + transferencias por pagarle ---------- */
  const atr = {}, DIAS_ATRAS = 45;
  const diaTxt = (d) => { const x = parse(d); return x ? x.toLocaleDateString("es", { weekday: "short", day: "numeric", month: "short" }).replace(/\./g, "") : d; };
  function cubierto(uid, dia) {
    const m = {};
    Object.entries(entregas[uid] || {}).forEach(([k, v]) => { m[k] = v; });
    Object.entries(leerLS()[uid] || {}).forEach(([k, v]) => { if (!m[k]) m[k] = v; });
    Object.entries(ovEnt[uid] || {}).forEach(([k, v]) => { if (v) m[k] = v; else delete m[k]; });
    return Object.keys(m).some((k) => {
      const r = m[k]; if (!r || !r.entregado) return false;
      if (k === "total") return dia <= clave(new Date(Number(r.ts) || Date.now()));
      const q = k.split("_"); return q.length === 2 && dia >= q[0] && dia <= q[1];
    });
  }
  async function cargarAtrasos(uid, fuerza) {
    if (typeof db === "undefined") return;
    const a = atr[uid] || (atr[uid] = { ts: 0, dias: [], tr: [], sig: "" });
    if (a.cargando || (!fuerza && Date.now() - a.ts < 120000)) return;
    a.cargando = true;
    try {
      const hoy = hoyD(), ayer = clave(suma(hoy, -1)), desde = clave(suma(hoy, -DIAS_ATRAS));
      const [sc, sb] = await Promise.all([
        db.ref("contabilidad/" + uid).orderByChild("fecha").startAt(desde).endAt(ayer).once("value"),
        db.ref("cobrosAdmin/" + uid).orderByKey().startAt(desde).endAt(ayer).once("value")
      ]);
      const por = {}; Object.values(sc.val() || {}).forEach((r) => { if (r && r.fecha) (por[r.fecha] = por[r.fecha] || []).push(r); });
      a.dias = Object.keys(por).sort().map((d) => ({ dia: d, n: por[d].length, monto: calcular(por[d]).entregar }));
      const cob = sb.val() || {}, pk = [];
      Object.keys(cob).forEach((d) => Object.entries(cob[d] || {}).forEach(([k, r]) => { if (r && typeof r === "object" && r.metodo === "transferencia" && r.estado !== "cobrado") pk.push(d + "/" + k); }));
      const sig = pk.sort().join(",");
      if (!pk.length) { a.tr = []; a.sig = ""; }
      else if (sig !== a.sig) { a.tr = await EntregasAdmin.pendientesTransf(uid, desde, ayer); a.sig = sig; }
    } catch (_) { }
    a.ts = Date.now(); a.cargando = false; pedirPintar();
  }
  /* Neto de días anteriores: lo que te debe (comisión) menos lo que le debes (transferencias) */
  function netoAtr(com, tr) {
    const n = r2(num(com) - num(tr));
    if (n > 0) return { n, txt: "Te debe (neto)", color: "#0a5a2a" };
    if (n < 0) return { n: Math.abs(n), txt: "Le debes (neto)", color: "#9a1c1c" };
    return { n: 0, txt: "Cuentas saldadas", color: "#57606A" };
  }
  function resumenAtr(uid) {
    const a = atr[uid]; if (!a || !a.ts) return { listo: false, com: 0, tr: 0, dias: [], lista: [] };
    const dias = a.dias.filter((d) => d.monto > 0 && !cubierto(uid, d.dia));
    return { listo: true, com: r2(dias.reduce((t, d) => t + d.monto, 0)), tr: r2(a.tr.reduce((t, e) => t + num(e.debe != null ? e.debe : e.total), 0)), dias, lista: a.tr };
  }
  if (!document.getElementById("estiloAtr")) {
    const st = document.createElement("style"); st.id = "estiloAtr";
    st.textContent =
      ".atr{margin-top:10px;border:1px solid #f0c36d;background:#fff8e6;border-radius:14px;padding:10px;box-sizing:border-box;max-width:100%;overflow:hidden}" +
      ".atr *{box-sizing:border-box;min-width:0}" +
      ".atr-cab{appearance:none;background:none;border:0;padding:0;margin:0;width:100%;display:grid;grid-template-columns:1fr auto;align-items:center;gap:8px;text-align:left;font:inherit;color:inherit;cursor:pointer}" +
      ".atr-cab b{font-size:15px;overflow-wrap:anywhere}.atr-fl{font-size:20px;transition:transform .2s}" +
      ".atr-res{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:8px}" +
      ".atr-chip{border-radius:10px;padding:7px 8px;background:#fff;border:1px solid #ead9a8;text-align:center;line-height:1.2}" +
      ".atr-chip small{display:block;font-size:11.5px;font-weight:700;color:#57606A}.atr-chip b{display:block;font-size:15px;overflow-wrap:anywhere}" +
      ".atr-neto{grid-column:1 / -1;display:flex;align-items:center;justify-content:space-between;gap:8px;border-radius:10px;padding:9px 12px;background:#fff;border:2px solid currentColor}" +
      ".atr-neto small{font-size:13px;font-weight:800}.atr-neto b{font-size:20px}" +
      ".atr-sec{margin-top:12px}.atr-sec-t{display:flex;align-items:center;justify-content:space-between;gap:8px;font-weight:800;font-size:14px;padding-bottom:6px;border-bottom:1px dashed #d9c27d}" +
      ".atr-sec-t span{flex:1 1 auto;overflow-wrap:anywhere}.atr-sec-t b{flex:none;font-size:15px}" +
      ".atr-item{display:grid;grid-template-columns:1fr auto;gap:2px 10px;align-items:center;margin-top:8px;padding:9px 10px;border-radius:12px;background:#fff;border:1px solid #efe2b8}" +
      ".atr-item .t{font-weight:700;font-size:14px;overflow-wrap:anywhere}.atr-item .t small{display:block;font-weight:600;font-size:12.5px;color:#57606A}" +
      ".atr-item .m{font-weight:800;font-size:16px;text-align:right;white-space:nowrap}" +
      ".atr-item button{grid-column:1 / -1;margin-top:6px;width:100%;min-height:40px;border:0;border-radius:10px;background:#1E9B5A;color:#fff;font-weight:800;font-size:14px;white-space:nowrap;padding:0 10px}";
    document.head.appendChild(st);
  }
  function htmlAtr(uid) {
    const r = resumenAtr(uid);
    if (!r.listo) return '<div class="rd-fila sub"><span>📆 Revisando días anteriores…</span></div>';
    if (!r.dias.length && !r.lista.length) return '<div style="margin-top:8px;padding:9px 11px;border-radius:12px;background:#e7f9ee;color:#0a5a2a;font-size:13px;font-weight:700">✅ Al día: sin comisión ni transferencias pendientes de días anteriores</div>';
    const nt = netoAtr(r.com, r.tr);
    const fd = r.dias.map((d) => `<div class="atr-item"><div class="t">${esc(diaTxt(d.dia))}<small>${d.n} pedido${d.n === 1 ? "" : "s"}</small></div><div class="m">${dinero(d.monto)}</div><button type="button" data-rddia="${esc(uid + "|" + d.dia + "|" + d.monto)}">✔ Marcar entregado</button></div>`).join("");
    const ft = r.lista.map((e) => `<div class="atr-item"><div class="t">🧾 ${esc(e.codigo)}<small>${esc(e.cliente || "Cliente")}${e.dia ? " · " + esc(diaTxt(e.dia)) : ""}</small></div><div class="m">${dinero(e.debe != null ? e.debe : e.total)}</div><button type="button" data-rdpag="${esc(uid + "|" + e.k)}">✔ Marcar pagada</button></div>`).join("");
    const pleg = !!rtAtr[uid];
    return `<div class="atr">
      <button type="button" class="atr-cab" data-rdatr="${esc(uid)}" aria-expanded="${pleg ? "false" : "true"}"><b>📆 Pendiente de días anteriores</b><span class="atr-fl" style="transform:rotate(${pleg ? -90 : 0}deg)">▾</span></button>
      <div class="atr-res">
        <div class="atr-chip"><small>💵 Te debe</small><b>${dinero(r.com)}</b></div>
        <div class="atr-chip"><small>🏦 Le debes</small><b>${dinero(r.tr)}</b></div>
        <div class="atr-neto" style="color:${nt.color}"><small>${nt.txt}</small><b>${dinero(nt.n)}</b></div>
      </div>
      <div class="rd-atr-cuerpo" style="display:${pleg ? "none" : "block"}">
        ${r.dias.length ? `<div class="atr-sec"><div class="atr-sec-t"><span>💵 Te debe comisión y deducciones</span><b>${dinero(r.com)}</b></div>${fd}</div>` : ""}
        ${r.lista.length ? `<div class="atr-sec"><div class="atr-sec-t"><span>🏦 Le debes por transferencias</span><b>${dinero(r.tr)}</b></div>${ft}</div>` : ""}
      </div>
    </div>`;
  }
  const CLAVE_ATR = "admin_rd_atr";
  let rtAtr = {};
  try { rtAtr = JSON.parse(localStorage.getItem(CLAVE_ATR) || "{}") || {}; } catch (_) { rtAtr = {}; }
  async function pagarAnterior(uid, k) {
    const a = atr[uid], e = a && a.tr.find((x) => x.k === k); if (!e) return;
    const nombre = typeof nombreUid === "function" ? nombreUid(uid) : "el repartidor";
    if (!confirm("¿Marcar como PAGADA la factura " + e.codigo + " (" + dinero(e.debe != null ? e.debe : e.total) + ") de " + nombre + "?\n\nEl repartidor la verá pagada.")) return;
    let ok = false; try { ok = await EntregasAdmin.marcarPagadaAnterior(uid, k); } catch (_) { }
    if (ok) { a.tr = a.tr.filter((x) => x.k !== k); a.sig = ""; pedirPintar(); }
  }
  async function marcarDia(uid, dia, monto) {
    const nombre = typeof nombreUid === "function" ? nombreUid(uid) : "el repartidor", k = dia + "_" + dia;
    if (!confirm("¿Confirmas que " + nombre + " ya entregó " + dinero(monto) + " del " + diaTxt(dia) + "?")) return;
    const local = { entregado: true, monto: r2(monto), ts: Date.now() };
    ovEnt[uid] = ovEnt[uid] || {}; ovEnt[uid][k] = local; pintar();
    try { await db.ref("entregasBrothers/" + uid + "/" + k).set({ entregado: true, monto: r2(monto), ts: firebase.database.ServerValue.TIMESTAMP, por: "admin" }); toast("✅ " + diaTxt(dia) + " de " + nombre + " marcado como entregado."); }
    catch (err) { guardarLS(uid, k, Object.assign({ local: true }, local)); toast("Marcado solo en este dispositivo (Firebase no permitió guardar)."); }
    setTimeout(() => { if (ovEnt[uid]) delete ovEnt[uid][k]; pedirPintar(); }, 1500);
  }

  function filaEnt(uid, t, esTotal) {
    if (!uid || esTotal) return `<div class="rd-min-fila ent"><span>💵 Entregar a Brother’s<small>Deducciones fijas + 30 % acumulado</small></span><b>${dinero(t.entregar)}</b></div>`;
    const reg = regEnt(uid), hecha = !!(reg && reg.entregado);
    const igual = hecha && Math.abs(num(reg.monto) - t.entregar) < 0.01;
    const cuando = hecha && reg.ts ? new Date(reg.ts).toLocaleString("es", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
    const sub = hecha ? ("Confirmado" + (cuando ? " · " + cuando : "") + (igual ? "" : " · entregó " + dinero(reg.monto)) + (reg.local ? " · sin sincronizar" : "")) : "Toca para confirmar que ya entregó";
    const verde = hecha;
    return `<div class="rd-min-fila ent tocable${verde ? " entregada" : ""}" role="button" tabindex="0" data-rdent="${esc(uid)}" aria-pressed="${verde ? "true" : "false"}" aria-label="Entregar a Brother’s ${esc(dinero(t.entregar))}: ${verde ? "entregado, tocar para deshacer" : "pendiente, tocar para confirmar entrega"}"><span>${verde ? "✅ Entregado a Brother’s" : "💵 Entregar a Brother’s"}<small>${esc(sub)}</small></span><b>${dinero(verde ? reg.monto : t.entregar)}</b></div>`;
  }
  async function alternarEntrega(uid) {
    if (typeof db === "undefined" || !uid) return;
    const nombre = typeof nombreUid === "function" ? nombreUid(uid) : "el repartidor";
    const k = claveEnt(), reg = regEnt(uid), hecha = !!(reg && reg.entregado);
    const t = calcular(Object.values(datos[uid] || {}));
    if (!hecha && !(t.entregar > 0) && !confirm(nombre + " no tiene monto por entregar en este periodo. ¿Marcar como entregado de todos modos?")) return;
    const msg = hecha
      ? "¿Quitar la marca de entregado de " + nombre + "?\n\nLa tarjeta volverá a quedar pendiente."
      : "¿Confirmas que " + nombre + " ya entregó " + dinero(t.entregar) + " a Brother’s?\n\nLa tarjeta se pondrá en verde.";
    if (!confirm(msg)) return;
    const quitar = hecha;
    const nuevo = quitar ? null : { entregado: true, monto: t.entregar, ts: firebase.database.ServerValue.TIMESTAMP, por: "admin" };
    ovEnt[uid] = ovEnt[uid] || {};
    const local = quitar ? null : { entregado: true, monto: t.entregar, ts: Date.now() };
    ovEnt[uid][k] = local;
    pintar();
    try {
      await db.ref("entregasBrothers/" + uid + "/" + k).set(nuevo);
      guardarLS(uid, k, null);
      toast(quitar ? "Entrega de " + nombre + " quitada (pendiente)." : "✅ Entrega de " + nombre + " confirmada: " + dinero(t.entregar));
    } catch (err) {
      /* Firebase rechazó el guardado: se conserva el cambio en este dispositivo para que NO se quite solo */
      guardarLS(uid, k, quitar ? null : Object.assign({ local: true }, local));
      toast("Marcado solo en este dispositivo (Firebase no permitió guardar: " + (err.message || err) + "). Revisa las reglas de entregasBrothers.");
    }
    setTimeout(() => { if (ovEnt[uid]) delete ovEnt[uid][k]; pedirPintar(); }, 1500);
  }

  function tarjeta(titulo, sub, uid, t, esTotal) {
    const av = uid ? `<span class="avatar" data-av="${esc(uid)}">${typeof RIDER_SVG !== "undefined" ? RIDER_SVG : "🛵"}</span>` : '<span class="avatar" aria-hidden="true">👥</span>';
    const conteo = [t.d7 ? `C$ 7 × ${t.d7}` : "", t.d14 ? `C$ 14 × ${t.d14}` : "", t.d21 ? `C$ 21 × ${t.d21}` : "", t.dOtro ? `otras × ${t.dOtro}` : "", t.ivaN ? `IVA extra (C$ 7) × ${t.ivaN}` : ""].filter(Boolean).join(" · ") || "Sin deducciones";
    let tr = { n: 0, pend: 0, pag: 0, html: "" };
    if (uid) { try { tr = EntregasAdmin.resumenTarjeta(uid); } catch (_) {} }
    const plegada = !!uid && !!rtPleg[uid];
    const cortina = uid ? `<button class="eq-cortina rd-cortina" type="button" data-rdcort="${esc(uid)}" aria-expanded="${plegada ? "false" : "true"}" aria-label="${plegada ? "Expandir" : "Contraer"} la tarjeta de ${esc(titulo)}"><span class="eq-flecha" aria-hidden="true"></span></button>` : "";
    const filaTra = uid ? `<div class="rd-min-fila tra"><span>🏦 Se le debe en transferencias${tr.pag ? `<small>Ya pagado: ${esc(dinero(tr.pag))}</small>` : ""}</span><b>${dinero(tr.pend)}</b></div>` : "";
    const ra = uid && !esTotal ? resumenAtr(uid) : null;
    const filaAtr = ra && (ra.com > 0 || ra.tr > 0) ? `<div class="rd-min-fila tra" style="background:#fff3cd"><span>⚠️ Pendiente de días anteriores<small>${ra.com > 0 ? "Te debe " + esc(dinero(ra.com)) : ""}${ra.com > 0 && ra.tr > 0 ? " · " : ""}${ra.tr > 0 ? "Le debes " + esc(dinero(ra.tr)) : ""}</small></span><b style="text-align:right;color:${netoAtr(ra.com, ra.tr).color}">${dinero(netoAtr(ra.com, ra.tr).n)}<small style="display:block;font-size:12px;font-weight:700">${netoAtr(ra.com, ra.tr).txt}</small></b></div>` : "";
    const regT = uid && !esTotal ? regEnt(uid) : null, verdeT = esVerde(regT);
    return `<div class="rd-tarjeta${esTotal ? " total" : ""}${plegada ? " plegada" : ""}${verdeT ? " entregada" : ""}" data-uid="${esc(uid || "")}">
      <div class="rd-cab">${av}<div><strong>${esc(titulo)}</strong><small>${esc(sub)}</small></div><span class="rd-n" title="Pedidos realizados">${t.n}</span>${cortina}</div>
      <div class="rd-min">${filaEnt(uid, t, esTotal)}${filaTra}${filaAtr}</div>
      <div class="rd-cuerpo"><div class="rd-cuerpo-in"${plegada ? " inert" : ""}>
        <div class="rd-orig"><div><b>${t.admin}</b><small>🛡️ Admin</small></div><div><b>${t.wa}</b><small>💬 WhatsApp / Factura manual</small></div><div><b>${t.app}</b><small>📱 App Cliente</small></div></div>
        <div class="rd-filas">
          <div class="rd-fila"><span>Ingresos brutos (delivery + mandados)</span><b>${dinero(t.bruto)}</b></div>
          <div class="rd-fila"><span>− Deducciones fijas</span><b>${dinero(t.fijo)}</b></div>
          <div class="rd-fila sub"><span>${esc(conteo)}</span></div>
          <div class="rd-fila fuerte"><span>Remanente a repartir</span><b>${dinero(t.bolsa)}</b></div>
          <div class="rd-fila"><span>30 % comisión Brother’s</span><b>${dinero(t.brothers30)}</b></div>
          <div class="rd-fila"><span>70 % neto del repartidor</span><b>${dinero(t.rep70)}</b></div>
        </div>
        ${tr.html}
        ${uid && !esTotal ? htmlAtr(uid) : ""}
        ${uid ? `<button class="mini pri rd-btn-fac" type="button" data-rdfac="${esc(uid)}">🧾 Ver facturas hechas</button>` : ""}
      </div></div>
    </div>`;
  }

  function pintar() {
    const caja = g("rendLista"); if (!caja) return;
    const uids = Object.keys(typeof registrados !== "undefined" ? registrados : {}).sort((a, b) => nombreUid(a).localeCompare(nombreUid(b)));
    if (!uids.length) { caja.innerHTML = '<div class="rd-vacio">Aún no hay repartidores en el equipo.</div>'; return; }
    const todos = [], ocultos = [], tarjetas = [];
    uids.forEach((uid) => {
      const recs = Object.values(datos[uid] || {}); todos.push(...recs);
      if (!recs.length) { ocultos.push(uid); return; }   // solo aparecen los repartidores que trabajaron en el periodo
      tarjetas.push(tarjeta(nombreUid(uid), "Pedidos realizados en el periodo", uid, calcular(recs), false));
    });
    const total = tarjeta("Total del equipo", "Todas las fuentes unificadas", "", calcular(todos), true);
    const vacio = tarjetas.length ? "" : '<div class="rd-vacio">Nadie ha trabajado en este periodo todavía.</div>';
    const det = ocultos.length ? `<details class="rd-ocultos" style="margin:10px 0"><summary style="cursor:pointer;font-weight:700;font-size:13px">👥 Sin actividad en este periodo (${ocultos.length})</summary>${ocultos.map((u) => { const r = resumenAtr(u), deuda = r.listo && (r.com > 0 || r.tr > 0); return `<div class="rd-fila"><span>${esc(nombreUid(u))}</span><b style="font-size:12px;color:${deuda ? "#b26a00" : "#777"}">${deuda ? "⚠️ " + (r.com > 0 ? "Te debe " + dinero(r.com) : "") + (r.com > 0 && r.tr > 0 ? " · " : "") + (r.tr > 0 ? "Le debes " + dinero(r.tr) : "") : "al día"}</b></div>`; }).join("")}</details>` : "";
    caja.innerHTML = total + vacio + tarjetas.join("") + det;
    try { aplicarFotosAvatares(); } catch (_) {}
  }
  function pedirPintar() { if (tPintar) return; tPintar = setTimeout(() => { tPintar = null; pintar(); }, 150); }

  function suscribir(uid) {
    if (refs[uid]) return;
    const l = limites(modo, ref);
    const q = l.desde ? db.ref("contabilidad/" + uid).orderByChild("fecha").startAt(l.desde).endAt(l.hasta) : db.ref("contabilidad/" + uid);
    refs[uid] = q;
    q.on("value", (s) => { datos[uid] = s.val() || {}; pedirPintar(); try { EntregasAdmin.programar(uid); } catch (_) {} }, () => { datos[uid] = {}; pedirPintar(); });
  }
  function soltarTodo() { Object.keys(refs).forEach((u) => { try { refs[u].off(); } catch (_) {} delete refs[u]; }); Object.keys(datos).forEach((u) => delete datos[u]); }
  function sincronizar() {
    if (!activo || typeof registrados === "undefined") return;
    if (sigueHoy && clave(ref) !== clave(hoyD())) { ref = hoyD(); pintarPeriodo(); soltarTodo(); }   // pasó la medianoche: "Hoy" avanza solo
    const uids = Object.keys(registrados);
    uids.forEach(suscribir);
    uids.forEach((u) => cargarAtrasos(u));
    Object.keys(refs).forEach((u) => { if (uids.indexOf(u) < 0) { try { refs[u].off(); } catch (_) {} delete refs[u]; delete datos[u]; } });
    pedirPintar();
  }
  function escucharEntregas() {
    if (refEnt || typeof db === "undefined") return;
    refEnt = db.ref("entregasBrothers");
    refEnt.on("value", (s) => { const v = s.val() || {}; Object.keys(entregas).forEach((u) => delete entregas[u]); Object.assign(entregas, v); conciliarLS(); pedirPintar(); }, () => { pedirPintar(); });
  }
  function iniciar() { activo = true; escucharEntregas(); sincronizar(); clearInterval(timer); timer = setInterval(sincronizar, 5000); }
  function detener() { activo = false; Object.keys(atr).forEach((u) => delete atr[u]); clearInterval(timer); soltarTodo(); if (refEnt) { try { refEnt.off(); } catch (_) {} refEnt = null; } Object.keys(entregas).forEach((u) => delete entregas[u]); const c = g("rendLista"); if (c) c.innerHTML = ""; try { EntregasAdmin.limpiar(); } catch (_) {} }

  /* ---------- Selector de periodo (barra con flechas + ventana con calendario) ---------- */
  function pintarPeriodo() {
    const e = etiqueta(modo, ref), l = limites(modo, ref);
    const t = g("rendPeriodoTxt"), m = g("rendPeriodoModo"), pv = g("rendPrev"), nx = g("rendNext");
    if (t) t.textContent = e.txt; if (m) m.textContent = e.modo;
    if (pv) pv.disabled = modo === "total";
    if (nx) nx.disabled = modo === "total" || l.hasta >= clave(hoyD());   // no hay datos del futuro
  }
  function aplicar(m, r) { modo = m; ref = r; sigueHoy = m === "dia" && clave(r) === clave(hoyD()); pintarPeriodo(); soltarTodo(); sincronizar(); }

  function abrirVentana() {
    if (typeof modal !== "function") return;
    let sm = modo, sr = new Date(ref);
    modal(`<div class="rd-sheet" role="group" aria-label="Elegir periodo">
      <h2>📅 Periodo de ingresos</h2>
      <div class="rd-chips" id="rdChips">
        <button type="button" class="rd-chip" data-m="hoy">Hoy</button>
        <button type="button" class="rd-chip" data-m="dia">Día</button>
        <button type="button" class="rd-chip" data-m="semana">Semana</button>
        <button type="button" class="rd-chip" data-m="quincena">Quincena</button>
        <button type="button" class="rd-chip" data-m="mes">Mes</button>
        <button type="button" class="rd-chip" data-m="total">Total</button>
      </div>
      <label class="rd-fecha-campo">Fecha en el calendario<input id="rdFecha" type="date"></label>
      <div class="rd-resumen" id="rdResumen" role="status" aria-live="polite"></div>
      <div class="rd-sheet-acc"><button id="rdCancelar" type="button" class="oscuro">Cancelar</button><button id="rdVer" type="button" class="primario">Ver datos</button></div>
    </div>`);
    const fecha = g("rdFecha"), resumen = g("rdResumen");
    function pintarVentana() {
      const hoyAct = sm === "dia" && clave(sr) === clave(hoyD());
      g("rdChips").querySelectorAll(".rd-chip").forEach((b) => {
        const on = b.dataset.m === "hoy" ? hoyAct : b.dataset.m === "dia" ? (sm === "dia" && !hoyAct) : b.dataset.m === sm;
        b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on));
      });
      fecha.value = clave(sr); fecha.disabled = sm === "total";
      const e = etiqueta(sm, sr);
      resumen.innerHTML = sm === "total" ? "Se sumarán <b>todos</b> los pedidos registrados." : "Se mostrará: <b>" + esc(e.modo) + " · " + esc(e.txt) + "</b>";
    }
    g("rdChips").addEventListener("click", (ev) => {
      const b = ev.target.closest(".rd-chip"); if (!b) return;
      if (b.dataset.m === "hoy") { sm = "dia"; sr = hoyD(); } else sm = b.dataset.m;
      pintarVentana();
    });
    fecha.addEventListener("change", () => { const d = parse(fecha.value); if (d) { sr = d; if (sm === "total") sm = "mes"; } pintarVentana(); });
    g("rdCancelar").onclick = () => { try { cerrarModal(); } catch (_) {} };
    g("rdVer").onclick = () => { try { cerrarModal(); } catch (_) {} aplicar(sm, sr); };
    pintarVentana();
  }
  (function enlazarTarjetas() {
    const caja = g("rendLista"); if (!caja) return;
    caja.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      const en = ev.target.closest && ev.target.closest("[data-rdent]");
      if (en) { ev.preventDefault(); alternarEntrega(en.dataset.rdent); }
    });
    caja.addEventListener("click", (ev) => {
      const c = ev.target.closest("[data-rdcort]");
      if (c) {
        const card = c.closest(".rd-tarjeta"), uid = c.dataset.rdcort; if (!card) return;
        const plegar = !card.classList.contains("plegada");
        card.classList.toggle("plegada", plegar);
        if (plegar) rtPleg[uid] = true; else delete rtPleg[uid];
        guardarRt();
        c.setAttribute("aria-expanded", plegar ? "false" : "true");
        c.setAttribute("aria-label", (plegar ? "Expandir" : "Contraer") + " la tarjeta");
        const inner = card.querySelector(".rd-cuerpo-in"); if (inner && "inert" in inner) inner.inert = plegar;
        return;
      }
      const en = ev.target.closest("[data-rdent]");
      if (en) { alternarEntrega(en.dataset.rdent); return; }
      const ca = ev.target.closest("[data-rdatr]");
      if (ca) {
        const u = ca.dataset.rdatr, box = ca.closest(".atr"), cu = box && box.querySelector(".rd-atr-cuerpo"), fl = box && box.querySelector(".atr-fl");
        const plegar = !(rtAtr[u]); if (plegar) rtAtr[u] = true; else delete rtAtr[u];
        try { localStorage.setItem(CLAVE_ATR, JSON.stringify(rtAtr)); } catch (_) {}
        if (cu) cu.style.display = plegar ? "none" : "block"; if (fl) fl.style.transform = "rotate(" + (plegar ? -90 : 0) + "deg)";
        ca.setAttribute("aria-expanded", plegar ? "false" : "true");
        return;
      }
      const pg = ev.target.closest("[data-rdpag]");
      if (pg) { const q = pg.dataset.rdpag.split("|"); pagarAnterior(q[0], q.slice(1).join("|")); return; }
      const dd = ev.target.closest("[data-rddia]");
      if (dd) { const q = dd.dataset.rddia.split("|"); marcarDia(q[0], q[1], Number(q[2]) || 0); return; }
      const p = ev.target.closest("[data-tpago]");
      if (p) { try { EntregasAdmin.alternarPago(p.dataset.uid, p.dataset.tpago); } catch (e) { console.warn(e); } return; }
      const f = ev.target.closest("[data-rdfac]");
      if (f) { try { EntregasAdmin.abrirBandeja(f.dataset.rdfac); } catch (e) { toast("No se pudieron abrir las facturas."); } }
    });
  })();
  (function enlazarPeriodo() {
    const b = g("rendPeriodoBtn"), pv = g("rendPrev"), nx = g("rendNext");
    if (b) b.addEventListener("click", abrirVentana);
    if (pv) pv.addEventListener("click", () => { if (modo !== "total") aplicar(modo, mover(modo, ref, -1)); });
    if (nx) nx.addEventListener("click", () => { if (!nx.disabled) aplicar(modo, mover(modo, ref, 1)); });
    pintarPeriodo();
  })();
  if (typeof auth !== "undefined") auth.onAuthStateChanged((u) => { if (u) iniciar(); else detener(); });
  return { iniciar, detener, calcular, repintar: pedirPintar, periodo: () => { const l = limites(modo, ref); return { desde: l.desde, hasta: l.hasta, txt: etiqueta(modo, ref).txt }; } };
})();


/* ============================================================
   FASE 2 · FACTURAS HECHAS POR REPARTIDOR + PAGOS POR TRANSFERENCIA (pagada / pendiente)
   ------------------------------------------------------------
   Fuentes (se unifican sin duplicar): contabilidad/{uid} (un registro por pedido cobrado), ordenes (pedidos del admin),
   solicitudes_entrantes (chat de clientes) y pedidos (en curso / WhatsApp). Cada factura entregada es UNA entrada con:
   código, cliente, detalle de compras, totales, contabilidad y si fue pagada por TRANSFERENCIA.
   · Transferencia (campo metodoPago de contabilidad / metodo de cobrosAdmin): el cliente pagó a Brother’s, así que se le DEBE al
       repartidor el total de la factura. El estado Pagada / Pendiente se guarda en cobrosAdmin/{uid}/{día}/{id} (estado "cobrado" =
       pagada), el mismo nodo que lee la app del repartidor.
   · Eliminación profunda: borra contabilidad + pedido/solicitud + chat archivado, y descuenta el contador de facturas;
       los ingresos, el rendimiento y las transferencias se recalculan solos (escuchan esos mismos nodos).
   Para reconocer la transferencia se revisan estos campos (ajusta las listas si tu app usa otro nombre):
   ============================================================ */
const EntregasAdmin = (() => {
  const g = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const hayNum = (n) => typeof n === "number" && isFinite(n);
  const num = (n) => (hayNum(n) ? n : Number(n) || 0);
  const r2 = (n) => Math.round(num(n) * 100) / 100;
  const dinero = (n) => "C$ " + r2(n).toFixed(2);
  const arr = (x) => (Array.isArray(x) ? x : Object.values(x || {})).filter((p) => p && typeof p === "object");
  const PCT_BROTHERS = 0.3;
  const PAGO_TEXTO = ["pago", "pagoMetodo", "metodoPago", "metodo", "formaPago", "tipoPago", "medioPago", "pagoTipo", "cobroMetodo", "pagadoCon"];
  const PAGO_BOOL = ["transferencia", "esTransferencia", "pagoTransferencia", "porTransferencia", "pagadoPorTransferencia"];
  const pad = (n) => String(n).padStart(2, "0");
  const claveTs = (ts) => { const d = new Date(Number(ts)); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
  const hoyClave = () => claveTs(Date.now());
  const horaDe = (ts) => (ts ? new Date(ts).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" }) : "");
  const fechaHora = (ts) => (ts ? new Date(ts).toLocaleString("es", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).replace(/\./g, "") : "");
  const normCod = (c) => String(c == null ? "" : c).toUpperCase().replace(/[^A-Z0-9]/g, "");
  const claveSegura = (id) => String(id).replace(/[.#$\[\]\/]/g, "_");
  /* Día de negocio de la app del repartidor: corte a las 08:00 */
  const diaNegocio = (ts) => { const t = new Date(Number(ts) || Date.now()); if (t.getHours() < 8) t.setDate(t.getDate() - 1); return claveTs(t.getTime()); };
  const sumaExtras = (ex) => arr(ex).reduce((t, x) => t + num(x.monto), 0);

  /* ---------- ¿pagó por transferencia? ---------- */
  const esTexto = (v) => typeof v === "string" && /transfer/i.test(v);
  function marcaTransf(o, prof) {
    if (!o || typeof o !== "object" || (prof || 0) > 2) return false;
    for (const k of PAGO_BOOL) if (o[k] === true || o[k] === "true" || o[k] === 1) return true;
    for (const k of PAGO_TEXTO) {
      const v = o[k];
      if (esTexto(v)) return true;
      if (v && typeof v === "object" && marcaTransf(v, (prof || 0) + 1)) return true;
    }
    return !!prof && esTexto(o.tipo);   // pago: { tipo: "transferencia" }
  }
  const esTransf = (...xs) => xs.some((x) => marcaTransf(x, 0));

  /* ---------- carga y unificación ---------- */
  const leer = (q) => q.once("value").then((s) => s.val() || {}).catch(() => ({}));
  let cacheOrd = { ts: 0, v: null };
  async function ordenesRecientes() {
    if (cacheOrd.v && Date.now() - cacheOrd.ts < 15000) return cacheOrd.v;
    const v = await leer(db.ref("ordenes").orderByChild("creado").limitToLast(300));
    cacheOrd = { ts: Date.now(), v };
    return v;
  }
  const tsEntrega = (tipo, d) => Number(tipo === "o" ? (d.entregadoTs || d.actualizado || d.creado) : tipo === "s" ? (d.entregadoTs || d.fin || d.actualizado || d.ts) : (d.fin || d.entregadoTs || d.actualizado || d.inicio)) || 0;
  const nueva = (tipo, id, d) => ({ k: tipo + ":" + id, tipo, id, d, ped: tipo === "p" ? d : null, tokens: new Set([id]), pedTokens: new Set(tipo === "o" || tipo === "p" ? [id] : []), acct: [], ts: tipo === "c" ? 0 : tsEntrega(tipo, d), tsReal: tipo !== "c" });

  function completar(e) {
    const o = e.tipo === "o" ? e.d : null, s = e.tipo === "s" ? e.d : null, p = e.ped;
    const a0 = (e.acct[0] && e.acct[0].r) || (e.tipo === "c" ? e.d : null);
    const ff = s && s.facturaFinal && typeof s.facturaFinal === "object" ? s.facturaFinal : null;
    const fp = p ? (p.detalle || p.factura) : null;
    e.fact = ff || (fp && typeof fp === "object" ? fp : null);
    e.sub = (s && s.subfactura) || (p && p.subfactura) || null;
    e.extras = (!ff && p && p.extras) || null;
    e.cliente = (o && o.cliente) || (s && s.nombre) || (p && (p.clienteNombre || (p.factura && p.factura.cliente))) || (a0 && (a0.cliente || a0.clienteNombre)) || "Cliente";
    const bruto0 = o ? PedidosAdmin.codigo(o.codigo) : (ff && ff.pedido) ? String(ff.pedido) : (p && p.pedido) ? String(p.pedido) : (a0 && (a0.pedido || a0.codigo)) ? String(a0.pedido || a0.codigo) : "";
    e.codigo = bruto0 || "S/C";
    e.codigos = [e.codigo, o && o.codigo, ff && ff.pedido, p && p.pedido, a0 && a0.pedido, a0 && a0.codigo, e.id].filter((x) => x != null && x !== "").map(normCod).filter(Boolean);

    let total = null;
    if (e.fact) {
      const t = hayNum(e.fact.totalFinal) ? e.fact.totalFinal : hayNum(e.fact.total) ? e.fact.total : null;
      if (t != null) total = t + (!ff ? sumaExtras(p && p.extras) : 0);
    }
    if (total == null && o) total = typeof Ordenes.totalDelivery === "function" ? num(Ordenes.totalDelivery(o)) : num(o.delivery) + num(o.iva);
    if (total == null && a0) total = num(a0.bruto);
    e.total = r2(total || 0);

    if (e.acct.length) {
      let bruto = 0, fijo = 0, bolsa = 0;
      e.acct.forEach(({ r }) => { const f = num(r.fijo), b = num(r.bruto); bruto += b; fijo += f; bolsa += hayNum(r.bolsa) ? r.bolsa : Math.max(0, b - f); });
      const com = r2(bolsa * PCT_BROTHERS);
      e.cont = { bruto: r2(bruto), fijo: r2(fijo), bolsa: r2(bolsa), com, rep: r2(bolsa - com), entregar: r2(fijo + com) };
    } else e.cont = null;

    e.transf = esTransf(o, s, ff, p, e.fact, e.tipo === "c" ? e.d : null, ...e.acct.map((x) => x.r));
    e.debeAprox = false;
    e.debe = e.total;   // el cliente pagó a Brother’s: se le debe al repartidor el total de la factura
    const og = a0 && a0.origen;
    e.origen = og === "manual" ? "WhatsApp / factura manual" : og === "chat" ? "App cliente" : og ? "Admin" : o ? "Admin" : s ? "App cliente" : p ? (p.sinFactura ? "WhatsApp (sin factura)" : "WhatsApp / factura manual") : "—";
    if (e.tipo === "c" && a0) {
      const pf = /^(\d{4})-(\d{2})-(\d{2})$/.exec(a0.fecha || "");
      const t = Number(a0.ts || a0.creado || a0.fin) || 0;
      e.ts = t || (pf ? new Date(+pf[1], +pf[2] - 1, +pf[3], 12).getTime() : 0);
      e.tsReal = !!t;
    }
    e.dia = e.tsReal && e.ts ? claveTs(e.ts) : (a0 && a0.fecha) || (e.ts ? claveTs(e.ts) : "");
    e.diaNeg = (a0 && a0.fecha) || (e.tsReal && e.ts ? diaNegocio(e.ts) : e.dia);
    e.cobroKey = claveSegura(e.acct[0] ? e.acct[0].ck : e.id);
    return e;
  }

  /* Facturas ENTREGADAS de un repartidor entre dos fechas (YYYY-MM-DD; vacías = sin límite). */
  async function cargar(uid, desde, hasta) {
    if (typeof db === "undefined") throw new Error("Firebase no está inicializado");
    const enRango = (ts) => { if (!ts) return false; const c = claveTs(ts); return (!desde || c >= desde) && (!hasta || c <= hasta); };
    const [acct, peds, ords, solsQ] = await Promise.all([
      leer(desde ? db.ref("contabilidad/" + uid).orderByChild("fecha").startAt(desde).endAt(hasta) : db.ref("contabilidad/" + uid).limitToLast(400)),
      leer(db.ref("pedidos").orderByChild("repartidorUid").equalTo(uid).limitToLast(300)),
      ordenesRecientes(),
      leer(db.ref("solicitudes_entrantes").orderByChild("repartidorUid").equalTo(uid).limitToLast(200))
    ]);
    let vivas = {};
    try { vivas = (typeof SolicitudesAdmin !== "undefined" && SolicitudesAdmin.todas && SolicitudesAdmin.todas()) || {}; } catch (_) {}
    const sols = Object.assign({}, vivas, solsQ);
    const E = new Map();
    const uidOrden = (t, o) => { const a = o.asignacion || {}; return a.tipo === "invitado" ? Ordenes.uidInvitado(t) : a.uid; };

    Object.entries(ords).forEach(([t, o]) => {
      if (!o || typeof o !== "object" || o.estado !== "entregado" || uidOrden(t, o) !== uid || !enRango(tsEntrega("o", o))) return;
      E.set("o:" + t, nueva("o", t, o));
    });
    Object.entries(sols).forEach(([id, d]) => {
      if (!d || typeof d !== "object" || d.estado !== "entregado" || d.repartidorUid !== uid || !enRango(tsEntrega("s", d))) return;
      E.set("s:" + id, nueva("s", id, d));
    });
    Object.entries(peds).forEach(([t, d]) => {
      if (!d || typeof d !== "object" || d.estado !== "entregado" || d.repartidorUid !== uid) return;
      const raiz = E.get("o:" + t) || (d.solicitudId && E.get("s:" + d.solicitudId)) || null;
      if (raiz) { raiz.ped = d; raiz.tokens.add(t); raiz.pedTokens.add(t); return; }
      if ((ords[t] && ords[t].estado === "entregado") || (d.solicitudId && sols[d.solicitudId] && sols[d.solicitudId].estado === "entregado")) return;   // su pedido raíz cae fuera del periodo
      if (!enRango(tsEntrega("p", d))) return;
      E.set("p:" + t, nueva("p", t, d));
    });
    const codigosDe = (e) => [e.id, e.d && e.d.codigo, e.d && e.d.pedido, e.ped && e.ped.pedido, e.d && e.d.facturaFinal && e.d.facturaFinal.pedido].map(normCod).filter(Boolean);
    Object.entries(acct).forEach(([ck, r]) => {
      if (!r || typeof r !== "object") return;
      const ids = [ck, r.token, r.ordenId, r.orden, r.pedidoId, r.pedidoToken, r.solicitudId, r.solicitud, r.id].filter(Boolean).map(String);
      const cod = normCod(r.pedido || r.codigo);
      let raiz = null;
      for (const e of E.values()) { if (ids.some((x) => e.tokens.has(x))) { raiz = e; break; } }
      if (!raiz && cod) for (const e of E.values()) { if (codigosDe(e).indexOf(cod) >= 0) { raiz = e; break; } }
      if (raiz) raiz.acct.push({ ck, r });
      else { const e = nueva("c", ck, r); e.acct = [{ ck, r }]; E.set("c:" + ck, e); }
    });
    const lista = [...E.values()].map(completar).sort((a, b) => (b.ts || 0) - (a.ts || 0));
    let cobros = {};
    try { cobros = await leer(desde ? db.ref("cobrosAdmin/" + uid).orderByKey().startAt(desde).endAt(hasta) : db.ref("cobrosAdmin/" + uid).orderByKey().limitToLast(60)); } catch (_) {}
    lista.forEach((e) => {
      const r = cobros[e.diaNeg] && cobros[e.diaNeg][e.cobroKey];
      e.cobro = r && typeof r === "object" ? r : null;
      if (e.cobro && e.cobro.metodo === "transferencia") e.transf = true;
      if (e.transf && e.cobro && e.cobro.total != null && Number.isFinite(Number(e.cobro.total))) {
        if (e.cobro.mixto && Number(e.cobro.totalPedido) > 0) {
          /* Pago MIXTO: la factura vale el total del pedido; se le debe al repartidor solo lo que quedó por transferencia (total − efectivo) */
          e.total = r2(Number(e.cobro.totalPedido)); e.debe = r2(Number(e.cobro.total)); e.mixto = { efectivo: r2(Number(e.cobro.efectivo) || 0) };
        } else { e.total = r2(Number(e.cobro.total)); e.debe = e.total; }
      }   // monto que registró el repartidor
      e.estadoPago = e.cobro && e.cobro.estado === "cobrado" ? "pagada" : "pendiente";
      e.pagoTs = e.estadoPago === "pagada" ? (Number(e.cobro.cobradoTs) || 0) : 0;
    });
    return lista;
  }

  /* ---------- estado PAGADA / PENDIENTE de cada transferencia ----------
     Se guarda en cobrosAdmin/{uid}/{día de negocio}/{id} (estado "cobrado" = pagada, "pendiente"): el mismo registro que ya crea la
     app del repartidor al elegir "Transferencia". La app del repartidor solo lo muestra; el admin es quien lo declara. */
  const overlay = {};   // uid → { k: "pagada" | "pendiente" } mientras se confirma el cambio
  const pagada = (uid, e) => ((overlay[uid] && overlay[uid][e.k]) || e.estadoPago) === "pagada";
  /* Hora en que se marcó pagada: "2:32 p. m." (si no es de hoy, con la fecha). */
  const horaPago = (uid, e) => {
    if (!pagada(uid, e) || !e.pagoTs) return "";
    const d = new Date(e.pagoTs), h = d.toLocaleTimeString("es", { hour: "numeric", minute: "2-digit" });
    return d.toDateString() === new Date().toDateString() ? h : d.toLocaleDateString("es", { day: "2-digit", month: "short" }).replace(/\./g, "") + " " + h;
  };
  const txtPagada = (uid, e) => { const h = horaPago(uid, e); return "✔ Pagada" + (h ? " · " + h : ""); };
  async function fijarPago(uid, k, aPagada) {
    const todas = [...(transf[uid] || []), ...(ban && ban.uid === uid ? ban.lista : []), ...(anteriores[uid] || [])].filter((x) => x.k === k);
    const e = todas[0]; if (!e) return false;
    const estado = aPagada ? "pagada" : "pendiente";
    overlay[uid] = overlay[uid] || {};
    const previo = overlay[uid][k], tsPrev = e.pagoTs || 0, estPrev = e.estadoPago;
    const ahora = aPagada ? Date.now() : 0;
    todas.forEach((x) => { x.pagoTs = ahora; });
    overlay[uid][k] = estado; avisar();
    if (ban && ban.detalle === k) abrirDetalle(k);
    try {
      const ruta = "cobrosAdmin/" + uid + "/" + e.diaNeg + "/" + e.cobroKey, TSV = firebase.database.ServerValue.TIMESTAMP;
      const cambio = { estado: aPagada ? "cobrado" : "pendiente", cobradoTs: aPagada ? TSV : null };
      if (e.cobro) await db.ref(ruta).update(cambio);
      else {
        const a0 = e.acct[0] && e.acct[0].r;
        await db.ref(ruta).set(Object.assign({ id: String(e.cobroKey), origen: (a0 && a0.origen) || (e.tipo === "s" ? "chat" : e.tipo === "o" ? "admin" : "manual"), cliente: String(e.cliente).slice(0, 40), pedido: String(e.codigo).slice(0, 30), total: e.total, metodo: "transferencia", repartidorNombre: String(nombreUid(uid)).slice(0, 60), ts: TSV }, cambio));
      }
      todas.forEach((x) => { x.estadoPago = estado; x.cobro = x.cobro || { metodo: "transferencia", estado: cambio.estado }; });
      if (overlay[uid]) delete overlay[uid][k];
      avisar();
      if (ban && ban.detalle === k) abrirDetalle(k);
      toast(aPagada ? `✔ Factura ${e.codigo} marcada como PAGADA (el repartidor la verá pagada)` : `⏳ Factura ${e.codigo} marcada como PENDIENTE`);
      return true;
    } catch (err) {
      todas.forEach((x) => { x.pagoTs = tsPrev; x.estadoPago = estPrev; });
      if (previo) overlay[uid][k] = previo; else delete overlay[uid][k];
      avisar();
      if (ban && ban.detalle === k) abrirDetalle(k);
      toast("No se pudo guardar el estado: " + (err.message || err));
      return false;
    }
  }
  function alternarPago(uid, k) {
    const e = (transf[uid] || []).find((x) => x.k === k) || (ban && ban.uid === uid && ban.lista.find((x) => x.k === k));
    if (e) fijarPago(uid, k, !pagada(uid, e));
  }

  /* ---------- transferencias del periodo (tarjeta del repartidor en Rendimiento) ---------- */
  const transf = {}, firmas = {}, tProg = {}, tSeq = {};
  let periodoTxt = "";
  function avisar() { try { RendimientoEquipo.repintar(); } catch (_) {} }
  async function recalcular(uid) {
    if (typeof db === "undefined") return;
    const seq = (tSeq[uid] = (tSeq[uid] || 0) + 1);
    let per = { desde: "", hasta: "", txt: "" };
    try { per = RendimientoEquipo.periodo(); } catch (_) {}
    try {
      const l = (await cargar(uid, per.desde, per.hasta)).filter((e) => e.transf);
      if (seq !== tSeq[uid]) return;
      const firma = per.txt + "|" + JSON.stringify(l.map((e) => [e.k, e.total, e.debe, e.estadoPago, e.pagoTs]));
      periodoTxt = per.txt || periodoTxt;
      delete overlay[uid];
      if (firma !== firmas[uid]) { firmas[uid] = firma; transf[uid] = l; avisar(); }
    } catch (err) { console.warn("[transferencias]", uid, err); }
  }
  function programar(uid) { clearTimeout(tProg[uid]); tProg[uid] = setTimeout(() => recalcular(uid), 900); }
  function limpiar() {
    Object.keys(tProg).forEach((u) => { clearTimeout(tProg[u]); delete tProg[u]; });
    Object.keys(transf).forEach((u) => { delete transf[u]; delete firmas[u]; delete tSeq[u]; });
    Object.keys(overlay).forEach((u) => delete overlay[u]); cacheOrd = { ts: 0, v: null }; ban = null;
  }
  function resumenTarjeta(uid) {
    const l = transf[uid] || [];
    if (!l.length) return { n: 0, pend: 0, pag: 0, html: "" };
    let pend = 0, pag = 0;
    const filas = l.map((e) => {
      const p = pagada(uid, e);
      if (p) pag += e.debe; else pend += e.debe;
      return `<div class="tr-fila${p ? " pagada" : ""}"><span class="tr-cod">🧾 ${esc(e.codigo)}<small>${esc(e.cliente)}${e.tsReal && e.ts ? " · " + esc(fechaHora(e.ts)) : ""} · factura ${esc(dinero(e.total))}${e.mixto ? " · efectivo " + esc(dinero(e.mixto.efectivo)) : ""}</small></span><span class="tr-der"><b>${esc(dinero(e.debe))}</b><button type="button" class="tr-estado ${p ? "pagada" : "pendiente"}" data-tpago="${esc(e.k)}" data-uid="${esc(uid)}" aria-pressed="${p ? "true" : "false"}" aria-label="Factura ${esc(e.codigo)}: ${p ? "pagada, tocar para dejar pendiente" : "pendiente, tocar para marcar pagada"}">${p ? txtPagada(uid, e) : "⏳ Pendiente"}</button></span></div>`;
    }).join("");
    pend = r2(pend); pag = r2(pag);
    const html = `<div class="tr-transf" role="group" aria-label="Pagos por transferencia"><div class="tr-tit"><b>🏦 Pagos por transferencia</b><small>${esc(periodoTxt)}</small></div>${filas}<div class="tr-total"><span>Pendiente de pagarle</span><b>${esc(dinero(pend))}</b></div><small class="tr-nota">Se le debe el total de cada factura pagada por transferencia (el cliente pagó a Brother’s). Toca “Pendiente/Pagada” para declarar el pago; el repartidor lo verá en su app.</small></div>`;
    return { n: l.length, pend, pag, html };
  }

  /* ---------- bandeja: facturas hechas del periodo de Rendimiento (por defecto, el día de hoy) ---------- */
  let ban = null;   // { uid, desde, hasta, txt, modoDia, dia, q, lista, cargando, error, seq, detalle }
  const tagPago = (uid, e) => (e.transf ? `<i class="en-tag ${pagada(uid, e) ? "pagada" : "pendiente"}">🏦 ${pagada(uid, e) ? txtPagada(uid, e).replace("✔ ", "") : "Pendiente"}</i>` : "");
  const item = (e) => `<button type="button" class="en-item" data-k="${esc(e.k)}">
      <span class="en-cod">${esc(e.codigo)}</span><b class="en-monto">${esc(dinero(e.total))}</b>
      <span class="en-cli">${esc(e.cliente)}</span>${tagPago(ban.uid, e)}
      <small class="en-meta">${e.tsReal && e.ts ? "🕒 " + esc(ban.modoDia ? horaDe(e.ts) : fechaHora(e.ts)) + " · " : ""}${esc(e.origen)}${e.transf ? (e.mixto ? " · 🔀 mixto" : "") + " · se le debe " + esc(dinero(e.debe)) : ""}</small></button>`;

  function pintarLista() {
    const caja = g("enLista"), res = g("enResumen"); if (!caja || !res || !ban) return;
    const f = g("enFecha"), nx = g("enNext");
    if (f && f.value !== ban.dia) f.value = ban.dia;
    if (nx) nx.disabled = ban.dia >= hoyClave();
    if (ban.cargando) { caja.innerHTML = '<p class="ayuda">Cargando facturas…</p>'; res.textContent = ""; return; }
    if (ban.error) { caja.innerHTML = '<p class="ayuda">No se pudieron cargar: ' + esc(ban.error) + "</p>"; res.textContent = ""; return; }
    const q = normCod(ban.q);
    const vis = q ? ban.lista.filter((e) => e.codigos.some((c) => c.indexOf(q) >= 0)) : ban.lista;
    const total = r2(vis.reduce((t, e) => t + e.total, 0)), nt = vis.filter((e) => e.transf).length;
    res.innerHTML = `<b>${vis.length}</b> factura${vis.length === 1 ? "" : "s"}${q ? " de " + ban.lista.length : ""} · Total <b>${esc(dinero(total))}</b>${nt ? " · 🏦 " + nt + " por transferencia" : ""}`;
    caja.innerHTML = vis.length ? vis.map(item).join("") : `<p class="ayuda">${ban.lista.length ? "Ninguna factura coincide con ese código." : "No hay facturas hechas en este periodo."}</p>`;
  }
  function pintarBandeja() {
    if (!ban) return;
    ban.detalle = null;
    const nav = ban.modoDia
      ? '<div class="en-dia" role="group" aria-label="Día a consultar"><button id="enPrev" type="button" aria-label="Día anterior">‹</button><input id="enFecha" type="date" aria-label="Día a consultar"><button id="enNext" type="button" aria-label="Día siguiente">›</button><button id="enHoy" type="button">Hoy</button></div>'
      : `<div class="en-per">📅 ${esc(ban.txt || "Todo el tiempo")}</div>`;
    modal(`<div class="en-caja"><h2>🧾 Facturas · ${esc(nombreUid(ban.uid))}</h2>${nav}
      <input id="enBuscar" class="en-buscar" type="search" inputmode="search" autocomplete="off" enterkeyhint="search" placeholder="🔎 Buscar por código de factura (ej. APP00012)" aria-label="Buscar por código de factura">
      <div id="enResumen" class="en-resumen" role="status" aria-live="polite"></div>
      <div id="enLista" class="en-lista"></div>
      <button id="enCerrar" class="oscuro" type="button">Cerrar</button></div>`);
    const b = g("enBuscar"); b.value = ban.q;
    if (ban.modoDia) {
      const f = g("enFecha"); f.value = ban.dia; f.max = hoyClave();
      const ir = (c) => { if (c > hoyClave()) return; ban.dia = ban.desde = ban.hasta = c; recargarBandeja(); };
      const mover = (n) => { const [y, m, d] = ban.dia.split("-").map(Number); ir(claveTs(new Date(y, m - 1, d + n).getTime())); };
      g("enPrev").onclick = () => mover(-1);
      g("enNext").onclick = () => mover(1);
      g("enHoy").onclick = () => ir(hoyClave());
      f.onchange = () => { if (f.value) ir(f.value); };
    }
    b.oninput = () => { ban.q = b.value; pintarLista(); };
    g("enLista").onclick = (ev) => { const it = ev.target.closest("[data-k]"); if (it) abrirDetalle(it.dataset.k); };
    g("enCerrar").onclick = cerrarModal;
    pintarLista();
  }
  async function recargarBandeja() {
    if (!ban) return;
    const seq = ++ban.seq;
    ban.cargando = true; ban.error = ""; pintarLista();
    try {
      const l = await cargar(ban.uid, ban.desde, ban.hasta);
      if (!ban || seq !== ban.seq) return;
      ban.lista = l;
    } catch (err) {
      if (!ban || seq !== ban.seq) return;
      ban.lista = []; ban.error = (err && err.message) || "error desconocido";
    }
    ban.cargando = false; pintarLista();
  }
  function abrirBandeja(uid) {
    if (!uid) return;
    let per = { desde: hoyClave(), hasta: hoyClave(), txt: "Hoy" };
    try { per = RendimientoEquipo.periodo(); } catch (_) {}
    const modoDia = !!per.desde && per.desde === per.hasta;
    ban = { uid, desde: per.desde, hasta: per.hasta, txt: per.txt, modoDia, dia: per.desde || hoyClave(), q: "", lista: [], cargando: true, error: "", seq: 0, detalle: null };
    pintarBandeja();
    recargarBandeja();
  }

  /* ---------- detalle compacto de la factura: compras, precios, totales ---------- */
  function lineas(e) {
    const out = [], nom = (p) => String(p.nombre || "Producto");
    const prod = (f) => arr(f && f.productos).forEach((p) => out.push({ n: nom(p).replace(/^➕\s*/, ""), m: num(p.precio), ex: nom(p).indexOf("➕") === 0 }));
    const sub = (sf) => {
      if (!sf || typeof sf !== "object") return;
      arr(sf.items).forEach((p) => out.push({ n: (sf.etiqueta ? sf.etiqueta + " · " : "") + nom(p).replace(/^➕\s*/, ""), m: num(p.precio), ex: nom(p).indexOf("➕") === 0 }));
      if (num(sf.envioExtra) > 0) out.push({ n: "Envío extra" + (sf.etiqueta ? " · " + sf.etiqueta : ""), m: num(sf.envioExtra), ex: true });
    };
    prod(e.fact); sub(e.sub);
    arr(e.extras).forEach((x) => { if (hayNum(x.monto)) out.push({ n: (x.nota || "Extra") + (x.por ? " · " + x.por : ""), m: x.monto, ex: true }); });
    if (!out.length && e.tipo === "o") Ordenes.paradas(e.d).forEach((p) => { if (p.producto) out.push({ n: p.producto + (p.texto ? " · " + p.texto : ""), m: null, ex: false }); });
    return out;
  }
  function desglose(e) {
    let prod = 0, ex = 0, deliv = 0, otros = 0;
    lineas(e).forEach((x) => { if (x.m == null) return; if (x.ex) ex += x.m; else prod += x.m; });
    const f = e.fact;
    if (f) {
      const mand = num(f.mandadoExtra);
      deliv = hayNum(f.deliveryBase) ? f.deliveryBase : Math.max(0, num(f.delivery) - mand);
      ex += mand; otros = num(f.prioridad) + num(f.ivaExtraMonto);
    } else if (e.tipo === "o") { deliv = num(e.d.delivery); otros = num(e.d.iva); }
    const ajuste = r2(e.total - (prod + deliv + ex + otros));
    return { prod: r2(prod), deliv: r2(deliv), ex: r2(ex), otros: r2(otros), ajuste: Math.abs(ajuste) > 0.009 ? ajuste : 0 };
  }
  function abrirDetalle(k) {
    const e = ban && ban.lista.find((x) => x.k === k); if (!e) return;
    ban.detalle = k;
    const uid = ban.uid, nom = nombreUid(uid), ls = lineas(e), d = desglose(e), pg = e.transf && pagada(uid, e);
    const tabla = ls.length
      ? `<div class="fa-tabla">${ls.map((x) => `<div class="fa-fila${x.ex ? " ex" : ""}"><span>${esc(x.n)}</span><b>${x.m == null ? "—" : esc(dinero(x.m))}</b></div>`).join("")}</div>`
      : '<p class="fa-vacio">Sin productos detallados.</p>';
    const t = (txt, v, c) => `<div class="fa-t${c ? " " + c : ""}"><span>${txt}</span><b>${esc(dinero(v))}</b></div>`;
    const tot = `<div class="fa-tot">${t("🛍️ Total de productos", d.prod)}${t("🛵 Delivery", d.deliv)}${d.ex > 0 ? t("➕ Extras / mandados", d.ex, "ex") : ""}${d.otros > 0 ? t("⚡ Prioridad / IVA", d.otros) : ""}${d.ajuste ? t("Ajustes", d.ajuste) : ""}${t("Total general", e.total, "total")}</div>`;
    const caja = e.transf
      ? `<div class="en-transf-box"><div><b>${e.mixto ? "🔀 Pago mixto" : "🏦 Pago por transferencia"}</b><span>Se le debe <b>${esc(dinero(e.debe))}</b> a ${esc(nom)}</span><small>${e.mixto ? "= total " + esc(dinero(e.total)) + " − " + esc(dinero(e.mixto.efectivo)) + " que el cliente dio en efectivo al repartidor" : "= total de la factura (el cliente pagó a Brother’s)"}</small></div><button type="button" id="enPago" class="tr-estado ${pg ? "pagada" : "pendiente"}" aria-pressed="${pg ? "true" : "false"}">${pg ? txtPagada(uid, e) : "⏳ Pendiente"}</button></div>`
      : "";
    const cont = e.cont
      ? `<details class="fa-det"><summary>Contabilidad del repartidor</summary><div class="fa-tot">${t("Ingresos brutos", e.cont.bruto)}${t("− Deducciones fijas", e.cont.fijo)}${t("Remanente", e.cont.bolsa)}${t("30 % Brother’s", e.cont.com)}${t("70 % repartidor", e.cont.rep)}${t("💵 Entregar a Brother’s", e.cont.entregar, "total")}</div></details>`
      : '<p class="fa-vacio">Sin registro contable: no suma a ingresos.</p>';
    modal(`<div class="fa-caja">
      <div class="fa-cab"><div><strong>${esc(e.codigo)}</strong><span>${esc(e.cliente)}</span></div><small>🛵 ${esc(nom)} · ${esc(e.origen)}${e.tsReal && e.ts ? " · " + esc(fechaHora(e.ts)) : ""}</small></div>
      ${caja}
      <div class="fa-sec">🛍️ Compras</div>${tabla}${tot}${cont}
      <div class="fa-acc"><button id="enEliminar" class="peligro" type="button">🗑 Eliminar</button><button id="enVolver" type="button">← Lista</button><button id="enCerrar2" class="oscuro" type="button">Cerrar</button></div></div>`);
    NavAdmin.fijarVolverModal(pintarBandeja);   // Atrás: detalle → lista → Equipo
    if (e.transf) g("enPago").onclick = () => fijarPago(uid, k, !pagada(uid, e));
    g("enEliminar").onclick = () => eliminar(k);
    g("enVolver").onclick = pintarBandeja;
    g("enCerrar2").onclick = cerrarModal;
  }

  /* Día en el formato de estadisticas/{día}: se usa Dia.clave si acepta una fecha; si no, AAAA-MM-DD. */
  function claveStat(dia) {
    try {
      if (typeof Dia !== "undefined" && Dia && typeof Dia.clave === "function") {
        const a = Dia.clave(new Date()), b = Dia.clave(new Date(2000, 0, 15));
        if (a === Dia.clave() && b !== a) { const [y, m, d] = dia.split("-").map(Number); return Dia.clave(new Date(y, m - 1, d)); }
      }
    } catch (_) {}
    return dia;
  }
  const descuentaContador = (e) => e.tipo === "s" || e.tipo === "p" || e.acct.some(({ r }) => r.origen === "manual" || r.origen === "chat");

  async function eliminar(k) {
    const e = ban && ban.lista.find((x) => x.k === k); if (!e) return;
    const uid = ban.uid, nom = nombreUid(uid);
    if (!confirm(`¿ELIMINAR la factura ${e.codigo} (${e.cliente}) de ${nom}?\n\n• Se borra su registro de los pedidos del repartidor y su chat archivado.${e.cont ? "\n• Se restan " + dinero(e.cont.bruto) + " de sus ingresos brutos, su rendimiento y las métricas del equipo." : ""}\n\nNo se puede deshacer.`)) return;
    const upd = {};
    e.acct.forEach(({ ck }) => { upd["contabilidad/" + uid + "/" + ck] = null; });
    if (e.cobro || e.transf) upd["cobrosAdmin/" + uid + "/" + e.diaNeg + "/" + e.cobroKey] = null;
    if (e.tipo === "o") upd["ordenes/" + e.id] = null;
    if (e.tipo === "s") { upd["solicitudes_entrantes/" + e.id] = null; upd["solicitudes_fotos/" + e.id] = null; }
    const RUTAS = ["chats", "chatsResumen", "fotos", "chatsInvitado", "chatsInvitadoResumen", "fotosInvitado", "leidosInvitado"];
    e.pedTokens.forEach((t) => {
      upd["pedidos/" + t] = null;
      RUTAS.forEach((r) => { upd[r + "/" + t] = null; });
      try { if (guias[uid] && guias[uid].ordenId === t) upd["guias/" + uid] = null; } catch (_) {}
    });
    const btn = g("enEliminar"); if (btn) btn.disabled = true;
    try {
      await db.ref().update(upd);
      if (descuentaContador(e) && e.dia) {
        try { await db.ref("estadisticas/" + claveStat(e.dia) + "/" + uid + "/facturas").transaction((v) => (Number(v) > 0 ? Number(v) - 1 : undefined)); } catch (_) {}
      }
      cacheOrd = { ts: 0, v: null };
      ban.lista = ban.lista.filter((x) => x.k !== k);
      toast(`🗑 Factura ${e.codigo} eliminada. Ingresos y rendimiento actualizados.`);
      pintarBandeja();
      recalcular(uid);
      avisar();
    } catch (err) {
      toast("No se pudo eliminar: " + (err.message || err));
      const b2 = g("enEliminar"); if (b2) b2.disabled = false;
    }
  }

  const anteriores = {};   // uid → facturas por transferencia de días anteriores (objetos completos, para poder marcarlas pagadas)
  const marcarPagadaAnterior = (uid, k) => fijarPago(uid, k, true);
  async function pendientesTransf(uid, desde, hasta) {
    const l = (await cargar(uid, desde, hasta)).filter((e) => e.transf && e.estadoPago !== "pagada");
    anteriores[uid] = l;
    return l.map((e) => ({ k: e.k, codigo: e.codigo, cliente: e.cliente, debe: hayNum(e.debe) ? e.debe : e.total, total: e.total, ts: e.ts, dia: e.diaNeg || e.dia || "" }));
  }
  return { programar, recalcular, limpiar, resumenTarjeta, abrirBandeja, alternarPago, cargar, pendientesTransf, marcarPagadaAnterior };
})();


/* ============================================================
   ALERTAS DE VOZ SIEMPRE ACTIVAS
   El navegador/WebView exige un toque del usuario para permitir la voz. Se pide UNA sola vez (botón "Activar", o cualquier
   activación previa) y se guarda en admin_voz_activada. Desde entonces:
     · al abrir la app se reactiva sola la voz (en la app instalada no hace falta ni tocar);
     · si el sistema la deja "dormida" (al reabrir en el navegador), el primer toque en cualquier parte la reactiva sin avisos;
     · se reactiva al volver a primer plano, al recuperar la conexión y cada 15 s, y se quita cualquier pausa de la síntesis.
   El aviso "Toca para activar" no vuelve a aparecer.
   ============================================================ */
const VozSiempre = (() => {
  const CLAVE = "admin_voz_activada";
  const guardada = () => { try { return localStorage.getItem(CLAVE) === "1"; } catch (_) { return false; } };
  const guardar = () => { try { localStorage.setItem(CLAVE, "1"); } catch (_) {} };
  const lista = () => { try { return typeof Voz !== "undefined" && !!Voz.lista(); } catch (_) { return false; } };
  function ocultarAviso() { const a = document.getElementById("avisoVoz"); if (a && guardada()) a.classList.add("oculto"); }
  function reactivar() {
    if (!guardada()) { if (lista()) guardar(); return; }   // una activación previa también cuenta como "ya pedida"
    if (!lista()) { try { Voz.activar(); } catch (_) {} }
    try { if (typeof speechSynthesis !== "undefined" && speechSynthesis.paused) speechSynthesis.resume(); } catch (_) {}
    ocultarAviso();
  }
  ["pointerdown", "touchstart", "keydown", "click"].forEach((t) => document.addEventListener(t, () => { if (guardada() && !lista()) reactivar(); }, { capture: true, passive: true }));
  document.addEventListener("visibilitychange", () => { if (!document.hidden) reactivar(); });
  window.addEventListener("focus", reactivar);
  window.addEventListener("pageshow", reactivar);
  window.addEventListener("online", reactivar);
  const btn = document.getElementById("btnActivarVoz");
  if (btn) btn.addEventListener("click", () => { guardar(); ocultarAviso(); });
  setInterval(reactivar, 15000);
  reactivar();
  return { reactivar, activada: guardada };
})();

/* ============================================================
   FASE 3 · ALERTAS PUSH DE ALTA PRIORIDAD (lado página) + VOZ
   sw.js muestra el banner (pantalla encendida, vibración) con la app cerrada o en segundo plano y avisa a la página
   (PUSH_RECIBIDO). Con la app abierta: vibración + voz "Hay una solicitud de pedido".
   ============================================================ */
const AlertasPush = (() => {
  const FRASE = "Hay una solicitud de pedido";
  try {
    if (typeof Voz !== "undefined" && Voz && typeof Voz.alertaPedido !== "function") {
      Voz.alertaPedido = () => {
        try { if (typeof Voz.hablar === "function") return Voz.hablar(FRASE, { forzar: true }); } catch (_) {}
        try { const u = new SpeechSynthesisUtterance(FRASE); u.lang = "es-MX"; speechSynthesis.cancel(); speechSynthesis.speak(u); } catch (_) {}
      };
    }
  } catch (_) {}
  window.addEventListener("push-admin-recibido", () => { try { if (navigator.vibrate) navigator.vibrate([300, 120, 300, 120, 500]); } catch (_) {} });
  return { FRASE };
})();


/* ============================================================
   NEGOCIACIÓN DEL ENVÍO (Admin) · ventana compacta por pestañas, sin scroll
   Pestañas: 💬 Ofertas · 📢 Proponer · 👤 Asignar · ✉️ Mensaje al cliente
   · El admin ve las tarifas, propone un precio, asigna a cualquier repartidor del Equipo,
     escribe al cliente y puede cancelar el pedido.
   ============================================================ */
const TarifaAdmin = (() => {
  const RAIZ = "solicitudes_entrantes";
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const dinero = (n) => "C$ " + Math.round(Number(n) || 0);
  const hora = (ts) => { try { return new Date(Number(ts)).toLocaleTimeString("es-NI", { hour: "2-digit", minute: "2-digit" }); } catch (_) { return ""; } };
  const hace = (ts) => {
    const t = Number(ts); if (!t) return "";
    const m = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (m < 1) return "ahora"; if (m < 60) return "hace " + m + " min";
    const h = Math.round(m / 60); if (h < 24) return "hace " + h + " h";
    const dd = Math.round(h / 24); return "hace " + dd + (dd === 1 ? " día" : " días");
  };
  const RESPUESTAS = [
    "✅ Estamos atendiendo tu pedido, ya lo estamos gestionando.",
    "⏳ Un momento, estamos buscando un repartidor para tu pedido.",
    "📞 Estamos confirmando tu pedido con el restaurante.",
    "🙏 Por el momento no estamos atendiendo. Disculpa las molestias."
  ];
  let sol = {}, reps = {}, ref = null, refR = null, abierto = null, modo = "ofertas", F = { sel: "" };
  const extra = {}, extraVal = {};
  let tmp = { prop: "", msg: "", precio: "", editado: false };

  const ofertasDe = (d) => Object.entries((d && d.negociacion && d.negociacion.ofertas) || {}).filter(([, o]) => o && Number(o.monto) > 0).sort((a, b) => a[1].monto - b[1].monto);
  const acordadoDe = (d) => {
    const n = d && d.negociacion; if (!n) return null;
    if (n.aceptada && Number(n.aceptada.monto) > 0) return { monto: Number(n.aceptada.monto), nombre: n.aceptada.nombre || "", ts: n.aceptada.ts };
    if (n.fijo && Number(n.fijo.monto) > 0) return { monto: Number(n.fijo.monto), nombre: "", ts: n.fijo.ts, fijo: true };
    return null;
  };
  const nombreRep = (uid) => { const r = reps[uid] || {}; return String((typeof nombreUid === "function" ? nombreUid(uid) : "") || r.usuario || r.nombre || "Repartidor"); };
  const libre = (d) => !!d && !d.repartidorUid && (d.estado === "nuevo" || d.estado == null);
  function rechazada(d) {
    if (!libre(d)) return false;
    const n = d.negociacion; if (!n || n.aceptada || n.fijo) return false;
    const of = ofertasDe(d); if (!of.length) return false;
    const desc = n.descartadas || {};
    return of.every(([uid, o]) => Number(desc[uid]) === Number(o.monto));
  }
  function listaEquipo() {
    const base = typeof repsEquipoAdmin === "function" ? repsEquipoAdmin().filter((r) => !r.invitado) : [];
    const vistos = new Set(base.map((r) => r.uid));
    Object.keys(reps).forEach((uid) => { if (!vistos.has(uid)) base.push({ uid, nombre: nombreRep(uid), etiqueta: "", conPedido: false }); });
    return base;
  }
  const msg = (t, ok) => { const m = document.getElementById("ngMsg2"); if (m) { m.textContent = t || ""; m.className = "ng-msg" + (ok ? " ok" : ""); } };

  /* ---------- Cancelar pedido ---------- */
  async function cancelarPedido(id) {
    await asegurar(id);
    const d = sol[id];
    if (!d || !libre(d)) return toast("Este pedido ya no está disponible.");
    const porTarifa = rechazada(d), nom = String(d.nombre || "Cliente").slice(0, 30);
    if (!confirm("¿Cancelar el pedido de " + nom + "?\n\nAl cliente le aparecerá que su pedido fue cancelado" + (porTarifa ? " porque no se llegó a un acuerdo con la tarifa." : " por la central."))) return;
    const base = RAIZ + "/" + id + "/", TS = firebase.database.ServerValue.TIMESTAMP, upd = {};
    upd[base + "estado"] = "cancelado"; upd[base + "canceladoPor"] = "admin"; upd[base + "canceladoTs"] = TS;
    upd[base + "forzadoPorAdmin"] = true; upd[base + "forzadoTs"] = TS;
    upd[base + "motivoForzado"] = porTarifa ? "Tarifa rechazada por el cliente" : "Cancelado por la central";
    try {
      await db.ref().update(upd);
      toast("Pedido cancelado ✓ El cliente ya lo ve cancelado.");
      if (abierto === id) { abierto = null; cerrarModal(); }
    } catch (e) { toast("No se pudo cancelar" + (e && e.code === "PERMISSION_DENIED" ? ": revisa que las reglas de Firebase estén publicadas." : ".")); }
  }

  /* ---------- Paneles ---------- */
  function panelOfertas(d) {
    const n = d.negociacion || {}, desc = n.descartadas || {}, of = ofertasDe(d);
    const alerta = rechazada(d) ? `<div class="ng-alerta">⚠️ El cliente rechazó todas las ofertas. Envíale otra propuesta, asigna el pedido o cancélalo.</div>` : "";
    const filas = of.map(([uid, o]) => {
      const gan = n.aceptada && n.aceptada.uid === uid, esC = o.tipo === "central", subio = !esC && Number(o.monto) > Number(o.sugerida), no = Number(desc[uid]) === Number(o.monto);
      const det = esC ? "Propuesta de la central" : [o.origen && o.origen.nombre ? "🏪 " + esc(o.origen.nombre) : "", Number(o.km) > 0 ? Number(o.km).toFixed(1) + " km" : "", subio ? "sugerida " + dinero(o.sugerida) : "en la sugerida"].filter(Boolean).join(" · ");
      return `<div class="ng-of${gan ? " gan" : ""}${no && !gan ? " no" : ""}"><div class="ng-of-i"><b>${esC ? "Central (tú)" : esc(o.nombre || "Repartidor")}${gan ? " ⭐" : ""}</b><small>${det}${no && !gan ? " · el cliente no aceptó" : ""}</small></div><strong>${dinero(o.monto)}</strong></div>`;
    }).join("");
    return `${alerta}<div class="ng-lista">${filas || `<div class="ng-vacio"><span>🕒</span>Todavía ningún repartidor envía su tarifa.<small>Mientras tanto puedes proponer un precio o asignar el pedido.</small></div>`}</div>`;
  }
  function panelProponer(d) {
    const n = d.negociacion || {}, a = acordadoDe(d), of = ofertasDe(d), cen = n.ofertas && n.ofertas.central, desc = n.descartadas || {};
    if (!libre(d)) return `<div class="ng-vacio"><span>🔒</span>Este pedido ya no está libre.</div>`;
    if (n.aceptada) return `<div class="ng-vacio"><span>✅</span>El cliente ya aceptó <b>${dinero(n.aceptada.monto)}</b>.<small>Ve a «Asignar» para elegir al repartidor.</small></div>`;
    const sug = of.filter(([, o]) => o.tipo !== "central" && Number(o.sugerida) > 0).map(([, o]) => Math.round(Number(o.sugerida)));
    const base = sug.length ? Math.min(...sug) : 0;
    const chips = (base ? [base, base + 10, base + 20] : [52, 82, 117]).map((v) => `<button type="button" class="ng-chip" data-tf="chip" data-v="${v}">${dinero(v)}</button>`).join("");
    const estado = cen ? `Tu propuesta: <b>${dinero(cen.monto)}</b> ${Number(desc.central) === Number(cen.monto) ? "· el cliente no la aceptó" : "· esperando al cliente"}` : "Aún no envías propuesta.";
    return `<p class="ng-ayuda">${base ? "Sugerida más baja: <b>" + dinero(base) + "</b> · " : ""}${estado}</p>
      <div class="ng-chips">${chips}</div>
      <div class="ng-fila"><input id="ngProp" type="number" min="1" step="1" inputmode="numeric" placeholder="Precio C$" value="${esc(tmp.prop)}"><button type="button" class="ng-pri" data-tf="proponer">📢 Enviar</button></div>`;
  }
  function panelAsignar(d) {
    if (!libre(d)) return `<div class="ng-vacio"><span>🔒</span>Este pedido ya no está libre.</div>`;
    const omit = d.omitidoPor || {}, a = acordadoDe(d);
    const filas = listaEquipo().map((r) => {
      const nota = [r.etiqueta, r.conPedido ? "con pedido" : "", omit[r.uid] ? "lo devolvió" : ""].filter(Boolean).join(" · ");
      return `<button type="button" class="ng-rep${F.sel === r.uid ? " sel" : ""}" data-tf="sel" data-uid="${esc(r.uid)}"><b>${esc(r.nombre || nombreRep(r.uid))}</b>${nota ? "<small>" + esc(nota) + "</small>" : ""}</button>`;
    }).join("");
    const precio = a ? a.monto : tmp.precio;
    return `<div class="ng-reps">${filas || `<div class="ng-vacio">Aún no hay repartidores en el equipo.</div>`}</div>
      <div class="ng-fila"><label for="ngPrecio">💵 Envío</label><input id="ngPrecio" type="number" min="0" step="1" inputmode="numeric" placeholder="${a ? "" : "Opcional"}" value="${esc(precio)}" ${a ? "readonly" : ""}><button type="button" class="ng-pri" data-tf="asignar"${F.sel ? "" : " disabled"}>✅ Asignar</button></div>
      <p class="ng-ayuda">${a ? "Tarifa acordada con el cliente: se mantiene y el repartidor no puede cambiarla." : "Déjalo vacío si el repartidor fija el delivery en la factura."}</p>`;
  }
  function panelMensaje(d) {
    const chips = RESPUESTAS.map((t, i) => `<button type="button" class="ng-resp" data-tf="resp" data-i="${i}">${esc(t)}</button>`).join("");
    return `<div class="ng-resps">${chips}</div>
      <textarea id="ngMsg" rows="2" maxlength="500" placeholder="Escribe un mensaje para ${esc(String(d.nombre || "el cliente").slice(0, 24))}…">${esc(tmp.msg)}</textarea>
      <button type="button" class="ng-pri ancho" data-tf="enviarmsg">✉️ Enviar al cliente</button>`;
  }

  function html(d) {
    const a = acordadoDe(d), of = ofertasDe(d), p = d.pedido || {}, rech = rechazada(d), lib = libre(d);
    const hero = a ? { c: "ok", t: "✅ Envío acordado" + (a.fijo ? " · fijo" : ""), v: dinero(a.monto) }
      : rech ? { c: "mal", t: "⚠️ Tarifa rechazada", v: "—" }
      : of.length ? { c: "pen", t: "⏳ Negociando", v: "desde " + dinero(of[0][1].monto) }
      : { c: "nue", t: "🆕 Sin ofertas", v: "—" };
    const tabs = [["ofertas", "💬", "Ofertas", of.length], ["proponer", "📢", "Proponer", 0], ["asignar", "👤", "Asignar", 0], ["mensaje", "✉️", "Mensaje", 0]]
      .map(([m, i, t, n]) => `<button type="button" role="tab" class="ng-tab${modo === m ? " on" : ""}" data-tf="tab" data-m="${m}" aria-selected="${modo === m}"><span>${i}</span>${t}${n ? `<em>${n}</em>` : ""}</button>`).join("");
    const panel = modo === "proponer" ? panelProponer(d) : modo === "asignar" ? panelAsignar(d) : modo === "mensaje" ? panelMensaje(d) : panelOfertas(d);
    return `<div class="ng">
      <div class="ng-cab"><div class="ng-av">${esc((String(d.nombre || "?").trim()[0] || "?").toUpperCase())}</div>
        <div class="ng-t"><b>${esc(d.nombre || "Cliente")}</b><small>#${esc(String(abierto).slice(-5).toUpperCase())} · ${hace(d.creado || d.ts)}</small></div>
        <button type="button" class="ng-x" data-tf="cerrar" aria-label="Cerrar">✕</button></div>
      <div class="ng-ped">🛍️ ${esc(p.quiere || "Pedido")}${p.origen ? " · 🏪 " + esc(p.origen) : ""}</div>
      <div class="ng-hero ${hero.c}"><span>${hero.t}</span><b>${hero.v}</b></div>
      <div class="ng-tabs" role="tablist">${tabs}</div>
      <div class="ng-panel">${panel}</div>
      <div id="ngMsg2" class="ng-msg" aria-live="polite"></div>
      <div class="ng-pie">${lib ? `<button type="button" class="ng-canc" data-tf="cancelarped">🚫 Cancelar pedido</button>` : ""}<button type="button" class="ng-cerrar" data-tf="cerrar">Cerrar</button></div>
    </div>`;
  }

  /* ---------- Acciones ---------- */
  async function proponer() {
    const d = sol[abierto]; if (!d || !libre(d)) return;
    const pe = document.getElementById("ngProp"), monto = Math.round(parseFloat(pe && pe.value));
    if (!(monto > 0) || monto > 100000) return msg("Escribe un monto válido en córdobas.");
    if (d.negociacion && d.negociacion.aceptada) return msg("El cliente ya aceptó una tarifa.");
    try {
      await db.ref(RAIZ + "/" + abierto + "/negociacion/ofertas/central").set({ nombre: "Central", tipo: "central", monto, ts: firebase.database.ServerValue.TIMESTAMP });
      tmp.prop = ""; toast("Propuesta de " + dinero(monto) + " enviada al cliente ✓"); modo = "ofertas"; pintar();
    } catch (e) { msg("No se pudo enviar" + (e && e.code === "PERMISSION_DENIED" ? ": sube las reglas de Firebase nuevas." : ".")); }
  }
  async function asignar() {
    const d = sol[abierto]; if (!d || !F.sel) return;
    if (!libre(d)) return msg("Este pedido ya no está libre.");
    const uid = F.sel, nombre = nombreRep(uid).slice(0, 60), a = acordadoDe(d);
    const el = document.getElementById("ngPrecio"), monto = a ? a.monto : Math.round(parseFloat(el && el.value) || 0);
    if (monto < 0 || monto > 100000) return msg("Escribe un monto válido.");
    if (!confirm("¿Asignar este pedido a " + nombre + (monto > 0 ? " con envío de " + dinero(monto) : "") + "?")) return;
    const base = RAIZ + "/" + abierto;
    try {
      const r = await db.ref(base + "/repartidorUid").transaction((cur) => (cur === null ? uid : undefined));
      if (!r.committed || r.snapshot.val() !== uid) return msg("Otro repartidor ya tomó este pedido.");
      const TS = firebase.database.ServerValue.TIMESTAMP;
      const upd = { estado: "atendido", asignadoPor: "admin", repartidorNombre: nombre, atendidoTs: TS, negociacion: monto > 0 ? { fijo: { monto, ts: TS } } : null };
      upd["omitidoPor/" + uid] = null;
      try { await db.ref(base).update(upd); }
      catch (e) { try { await db.ref(base + "/repartidorUid").set(null); } catch (_) {} throw e; }
      toast("Pedido asignado a " + nombre + " ✓ Ya le llegó a sus chats.");
      abierto = null; cerrarModal();
    } catch (e) { msg("No se pudo asignar" + (e && e.code === "PERMISSION_DENIED" ? ": revisa que las reglas de Firebase estén publicadas." : ".")); }
  }
  async function enviarMensaje() {
    const d = sol[abierto]; if (!d) return;
    const el = document.getElementById("ngMsg"), t = String((el && el.value) || "").trim().slice(0, 500);
    if (!t) return msg("Escribe un mensaje para el cliente.");
    const base = RAIZ + "/" + abierto, TS = firebase.database.ServerValue.TIMESTAMP;
    try {
      await db.ref(base + "/mensajes").push({ de: "admin", tipo: "texto", texto: t, ts: TS });
      await db.ref(base).update({ ultimoMensaje: t.slice(0, 200), ultimoDe: "admin", ts: TS });
      tmp.msg = ""; if (el) el.value = "";
      msg("✓ Mensaje enviado al cliente", true); toast("Mensaje enviado al cliente ✓");
    } catch (e) { msg("No se pudo enviar" + (e && e.code === "PERMISSION_DENIED" ? ": sube las reglas de Firebase nuevas." : ".")); }
  }

  /* ---------- Modal ---------- */
  function pintar() {
    const c = document.getElementById("modalCaja"); if (!c || abierto == null) return;
    const d = sol[abierto]; if (!d) return;
    const act = document.activeElement && document.activeElement.id;
    const pe = document.getElementById("ngProp"), me = document.getElementById("ngMsg"), pr = document.getElementById("ngPrecio");
    if (pe) tmp.prop = pe.value; if (me) tmp.msg = me.value; if (pr && !pr.readOnly) { tmp.precio = pr.value; tmp.editado = true; }
    c.innerHTML = html(d);
    c.onclick = alClick;
    if (act && ["ngProp", "ngMsg", "ngPrecio"].includes(act)) {
      const ne = document.getElementById(act); if (ne) { ne.focus(); try { ne.setSelectionRange(ne.value.length, ne.value.length); } catch (_) {} }
    }
  }
  function alClick(e) {
    const b = e.target.closest("[data-tf]"); if (!b) return;
    const a = b.dataset.tf, d = sol[abierto];
    if (a === "cerrar") { abierto = null; return cerrarModal(); }
    if (a === "tab") { modo = b.dataset.m; return pintar(); }
    if (a === "chip") { tmp.prop = b.dataset.v; const pe = document.getElementById("ngProp"); if (pe) { pe.value = b.dataset.v; pe.focus(); } return; }
    if (a === "resp") { tmp.msg = RESPUESTAS[+b.dataset.i] || ""; const me = document.getElementById("ngMsg"); if (me) { me.value = tmp.msg; me.focus(); } return; }
    if (a === "sel") { F.sel = b.dataset.uid; if (!tmp.editado) { const ac = acordadoDe(d); if (!ac) { const mia = ofertasDe(d).find(([u]) => u === F.sel); tmp.precio = mia ? String(Math.round(mia[1].monto)) : ""; } } return pintar(); }
    if (a === "proponer") return proponer();
    if (a === "asignar") return asignar();
    if (a === "enviarmsg") return enviarMensaje();
    if (a === "cancelarped") return cancelarPedido(abierto);
  }
  /* Ventana de ofertas/asignar: compacta y con scroll táctil (en el celular salía enorme y no se podía deslizar para elegir repartidor) */
  function inyectarCss() {
    if (document.getElementById("ngFix")) return;
    const st = document.createElement("style"); st.id = "ngFix";
    st.textContent = `
#modalAdmin{overflow:hidden}
#modalAdmin #modalCaja{max-height:90vh;max-height:90dvh;overflow-y:auto;overflow-x:hidden;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;touch-action:pan-y;padding:12px!important;width:min(480px,95vw)!important;box-sizing:border-box}
#modalCaja .ng{display:flex;flex-direction:column;gap:8px;font-size:14px;min-width:0}
#modalCaja .ng-cab{gap:8px}#modalCaja .ng-av{width:34px!important;height:34px!important;font-size:15px!important;flex:none}
#modalCaja .ng-t b{font-size:15px}#modalCaja .ng-t small{font-size:12px}
#modalCaja .ng-x{width:34px;height:34px;padding:0;font-size:16px;flex:none}
#modalCaja .ng-ped{font-size:13px;line-height:1.3;max-height:3.9em;overflow:hidden;padding:6px 10px}
#modalCaja .ng-hero{padding:7px 12px!important;margin:0!important}#modalCaja .ng-hero span{font-size:12.5px}#modalCaja .ng-hero b{font-size:17px}
#modalCaja .ng-tabs{display:flex;gap:4px;overflow-x:auto;-webkit-overflow-scrolling:touch}
#modalCaja .ng-tab{padding:6px 9px!important;font-size:12.5px!important;white-space:nowrap;flex:1 0 auto}
#modalCaja .ng-reps{display:grid!important;grid-template-columns:1fr 1fr;gap:6px;max-height:none}
#modalCaja .ng-rep{padding:8px 10px!important;min-height:0!important;font-size:14px;text-align:left;display:flex;flex-direction:column;gap:2px}
#modalCaja .ng-rep b{font-size:14px}#modalCaja .ng-rep small{font-size:11.5px}
#modalCaja .ng-fila input,#modalCaja .ng textarea{font-size:16px}
#modalCaja .ng-pie{position:sticky;bottom:-12px;background:#fff;padding:8px 0 2px;display:flex;gap:8px;z-index:2}
#modalCaja .ng-pie button{flex:1;padding:9px 10px;font-size:14px}`;
    document.head.appendChild(st);
  }
  function iniciar() {
    inyectarCss();
    detener();
    ref = db.ref(RAIZ).limitToLast(60);
    ref.on("value", (s) => { sol = Object.assign({}, extraVal, s.val() || {}); if (abierto != null) pintar(); }, () => { sol = Object.assign({}, extraVal); });
    refR = db.ref("repartidores");
    refR.on("value", (s) => { const v = s.val(); reps = v && typeof v === "object" ? v : {}; if (abierto != null && modo === "asignar") pintar(); }, () => { reps = {}; });
  }
  function detener() {
    if (ref) { ref.off(); ref = null; }
    if (refR) { refR.off(); refR = null; }
    Object.keys(extra).forEach((k) => { try { extra[k].off(); } catch (_) { } delete extra[k]; delete extraVal[k]; });
    sol = {}; reps = {};
  }
  try { APP.auth().onAuthStateChanged((u) => { if (u) iniciar(); else detener(); }); } catch (_) {}

  /* La lista de arriba solo carga las últimas 60 por clave; un pedido más viejo que sigue en pantalla no estaba en `sol` y no se podía cancelar ni asignar.
     Si falta, se pide directo y se queda escuchando (extra). */
  async function asegurar(id) {
    if (sol[id]) return true;
    try {
      const x = await db.ref(RAIZ + "/" + id).once("value"); if (!x.exists()) return false;
      extraVal[id] = x.val(); sol[id] = x.val();
      if (!extra[id]) {
        extra[id] = db.ref(RAIZ + "/" + id);
        extra[id].on("value", (y) => { if (y.exists()) { extraVal[id] = y.val(); sol[id] = y.val(); } else { delete extraVal[id]; delete sol[id]; } if (abierto === id) pintar(); }, () => { });
      }
      return true;
    } catch (_) { return false; }
  }
  async function abrir(id, m) {
    if (!(await asegurar(id))) return toast("Solicitud no disponible todavía.");
    abierto = id; modo = m || (ofertasDe(sol[id]).length ? "ofertas" : "proponer"); F = { sel: "" }; tmp = { prop: "", msg: "", precio: "", editado: false };
    modal(""); pintar();
  }
  function boton(id, d) {
    const b = document.createElement("button"), a = acordadoDe(d), n = ofertasDe(d).length;
    b.type = "button"; b.className = "tf-btn"; b.title = "Negociación del envío";
    b.textContent = a ? "💰 Envío " + dinero(a.monto) : "💰 Ofertas (" + n + ")";
    b.addEventListener("click", () => abrir(id));
    return b;
  }
  function botonAsignar(id) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "tf-btn"; b.title = "Asignar a un repartidor"; b.textContent = "👤 Asignar";
    b.addEventListener("click", () => abrir(id, "asignar"));
    return b;
  }
  function botonCancelar(id) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "peligro"; b.title = "Cancelar pedido"; b.textContent = "🚫 Cancelar pedido";
    b.addEventListener("click", () => cancelarPedido(id));
    return b;
  }
  function resumen(d) {
    if (rechazada(d)) return "⚠️ El cliente rechazó la tarifa";
    const a = acordadoDe(d);
    if (a) return "💰 Envío acordado " + dinero(a.monto) + (a.nombre ? " · " + a.nombre : a.fijo ? " · tarifa fija" : "");
    const of = ofertasDe(d);
    return of.length ? "💰 " + of.length + (of.length === 1 ? " oferta" : " ofertas") + " · desde " + dinero(of[0][1].monto) : "";
  }
  const acordadoTxt = (d) => { const a = acordadoDe(d); return a ? dinero(a.monto) : ""; };
  return { abrir, boton, botonAsignar, botonCancelar, rechazada, libre, resumen, acordadoTxt };
})();

/* ============================================================
   TICKET DEL PEDIDO (visor del admin) · tarjeta clara + hoja limpia para captura y envío al restaurante
   ============================================================ */
const TicketPedido = (() => {
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let ultimo = null;
  function datos(d, id, dir) {
    const p = d.pedido || {}, f = new Date(Number(d.creado || d.ts) || Date.now());
    const lugar = (x) => (x && x.texto) ? String(x.texto) : (x && typeof x.lat === "number" ? "Pin del mapa" : "");
    return {
      codigo: "#" + String(id).slice(-5).toUpperCase(),
      fecha: f.toLocaleDateString("es", { day: "numeric", month: "short" }),
      hora: f.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" }),
      cliente: String(d.nombre || "Cliente"), quiere: String(p.quiere || ""), origen: String(p.origen || ""),
      destino: lugar(p.destino) || String(dir || ""), contacto: String(p.contacto || ""),
      rep: String(d.repartidorNombre || ""), envio: TarifaAdmin.acordadoTxt(d)
    };
  }
  const fila = (ic, tit, val) => val ? `<div class="tk-f"><span class="tk-i">${ic}</span><div><small>${tit}</small><b>${esc(val)}</b></div></div>` : "";
  function html(d, id, dir) {
    const t = datos(d, id, dir); ultimo = { d, id, dir };
    return `<div class="tk">
      <div class="tk-h"><b>🧾 Pedido ${esc(t.codigo)}</b><small>${esc(t.fecha)} · ${esc(t.hora)}</small></div>
      ${fila("🛍️", "Pedido", t.quiere)}${fila("🏪", "Comprar en", t.origen)}${fila("📍", "Entregar en", t.destino)}${fila("📞", "Contacto", t.contacto)}
      <div class="tk-p"><span class="tk-chip">👤 ${esc(t.cliente)}</span>${t.envio ? `<span class="tk-chip g">💰 Envío ${esc(t.envio)}</span>` : ""}${t.rep ? `<span class="tk-chip">🛵 ${esc(t.rep)}</span>` : ""}</div>
      <div class="tk-b"><button type="button" data-tk="captura">📸 Ticket para el restaurante</button><button type="button" data-tk="copiar">📋 Copiar</button></div>
    </div>`;
  }
  const texto = (t) => ["🧾 Pedido " + t.codigo + " · Brother’s Deliverys", "Para: " + (t.origen || "—"), "A nombre de: " + t.cliente, "Pedido: " + (t.quiere || "—"), t.rep ? "Repartidor: " + t.rep : "", "Hora: " + t.fecha + " " + t.hora].filter(Boolean).join("\n");
  function copiar() {
    if (!ultimo) return;
    const tx = texto(datos(ultimo.d, ultimo.id, ultimo.dir));
    const ok = () => toast("Pedido copiado ✓ Pégalo en WhatsApp.");
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(tx).then(ok, () => toast("No se pudo copiar."));
    else { const a = document.createElement("textarea"); a.value = tx; document.body.appendChild(a); a.select(); try { document.execCommand("copy"); ok(); } catch (_) { toast("No se pudo copiar."); } a.remove(); }
  }
  function cerrarCaptura() { const o = document.getElementById("tkOverlay"); if (o) o.remove(); }
  function captura() {
    if (!ultimo) return;
    cerrarCaptura();
    const t = datos(ultimo.d, ultimo.id, ultimo.dir);
    const o = document.createElement("div");
    o.id = "tkOverlay"; o.className = "tk-ov"; o.setAttribute("role", "dialog"); o.setAttribute("aria-modal", "true");
    o.innerHTML = `<div class="tk-hoja">
        <div class="tk-hoja-cab"><span class="tk-logo">🛵</span><div><b>Brother’s Deliverys</b><small>Pedido para preparar</small></div></div>
        <div class="tk-cod">${esc(t.codigo)}</div><div class="tk-fh">${esc(t.fecha)} · ${esc(t.hora)}</div>
        <div class="tk-bl"><small>🏪 Restaurante / lugar</small><b class="g">${esc(t.origen || "—")}</b></div>
        <div class="tk-bl"><small>👤 A nombre de</small><b>${esc(t.cliente)}</b></div>
        <div class="tk-bl grande"><small>🛍️ Pedido</small><b>${esc(t.quiere || "—")}</b></div>
        ${t.rep ? `<div class="tk-bl"><small>🛵 Repartidor que recoge</small><b>${esc(t.rep)}</b></div>` : ""}
        <div class="tk-gr">Gracias por preparar el pedido 🙏</div>
      </div>
      <div class="tk-ov-bt"><button type="button" data-tk="copiar">📋 Copiar texto</button><button type="button" data-tk="cerrarov">Cerrar</button></div>`;
    document.body.appendChild(o);
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("[data-tk]"); if (!b) return;
    const a = b.dataset.tk;
    if (a === "captura") captura(); else if (a === "copiar") copiar(); else if (a === "cerrarov") cerrarCaptura();
  });
  return { html };
})();

/* ============================================================
   HORARIO DE ATENCIÓN + MENSAJE DE AUSENCIA (Admin)
   Guarda configuracion/horarioAtencion. Fuera de horario (o con "cerrado ahora"), la Cloud Function
   respuestaAusencia le escribe al cliente el mensaje de ausencia en cuanto hace su pedido.
   ============================================================ */
const HorarioAdmin = (() => {
  const DIAS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
  const ORDEN = [1, 2, 3, 4, 5, 6, 0];
  const ZONA = "America/Managua";
  const MENSAJE = "👋 ¡Hola! En este momento estamos fuera de nuestro horario de atención. Recibimos tu pedido y lo atenderemos en cuanto abramos. ¡Gracias por escribirnos! 🛵";
  const g = (id) => document.getElementById(id);
  let cfg = null, ref = null, sucio = false;
  const defecto = () => ({ activo: false, cerradoManual: false, zona: ZONA, mensaje: MENSAJE, dias: DIAS.map((_, i) => ({ abierto: i !== 0, desde: "08:00", hasta: "20:00" })) });
  const aMin = (h) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(h || "")); return m ? (+m[1]) * 60 + (+m[2]) : null; };
  function ahora() {
    const f = new Intl.DateTimeFormat("en-US", { timeZone: (cfg && cfg.zona) || ZONA, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const p = {}; f.formatToParts(new Date()).forEach((x) => { p[x.type] = x.value; });
    return { dia: { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[p.weekday], min: (parseInt(p.hour, 10) % 24) * 60 + parseInt(p.minute, 10) };
  }
  function abiertoAhora(c) {
    const { dia, min } = ahora(), dias = c.dias || [];
    const win = (d) => (d && d.abierto ? [aMin(d.desde), aMin(d.hasta)] : null);
    const h = win(dias[dia]);
    if (h && h[0] != null && h[1] != null) { if (h[1] > h[0]) { if (min >= h[0] && min < h[1]) return true; } else if (min >= h[0]) return true; }
    const y = win(dias[(dia + 6) % 7]);
    return !!(y && y[0] != null && y[1] != null && y[1] <= y[0] && min < y[1]);
  }
  function estadoTxt() {
    if (!cfg) return "";
    if (cfg.cerradoManual) return "🔴 Cerrado (manual)";
    if (!cfg.activo) return "⚪ Horario desactivado";
    return abiertoAhora(cfg) ? "🟢 Abierto ahora" : "🔴 Fuera de horario";
  }
  function pintarEstado() { const e = g("saHorarioEstado"); if (e) e.textContent = estadoTxt(); const e2 = g("horEstado"); if (e2) e2.textContent = estadoTxt(); }
  function construir() {
    const box = g("saHorarioBox"); if (!box || box.dataset.listo) return;
    box.dataset.listo = "1";
    box.innerHTML = `<label class="hor-sw"><input type="checkbox" id="horActivo"><span>Activar horario de atención automático</span></label>
      <label class="hor-sw rojo"><input type="checkbox" id="horManual"><span>🔴 Estoy cerrado ahora (manual)</span></label>
      <div class="hor-dias">${ORDEN.map((i) => `<div class="hor-d" data-d="${i}"><label class="hor-dn"><input type="checkbox" class="hor-ab"><span>${DIAS[i]}</span></label><input type="time" class="hor-de" aria-label="Abre ${DIAS[i]}"><span class="hor-a">a</span><input type="time" class="hor-ha" aria-label="Cierra ${DIAS[i]}"></div>`).join("")}</div>
      <label class="hor-l" for="horMsg">Mensaje de ausencia (le llega al cliente cuando haga su pedido fuera de horario)</label>
      <textarea id="horMsg" rows="3" maxlength="500"></textarea>
      <div class="hor-pie"><span id="horEstado" class="hor-est"></span><button type="button" id="horDef" class="hor-sec">Restaurar mensaje</button><button type="button" id="horGuardar" class="hor-pri">💾 Guardar</button></div>
      <div id="horMsgOk" class="hor-ok" aria-live="polite"></div>`;
    box.addEventListener("input", () => { sucio = true; const o = g("horMsgOk"); if (o) o.textContent = ""; });
    g("horDef").addEventListener("click", () => { g("horMsg").value = MENSAJE; sucio = true; });
    g("horGuardar").addEventListener("click", guardar);
  }
  function llenar() {
    const c = cfg || defecto();
    g("horActivo").checked = !!c.activo; g("horManual").checked = !!c.cerradoManual; g("horMsg").value = c.mensaje || MENSAJE;
    document.querySelectorAll("#saHorarioBox .hor-d").forEach((f) => {
      const d = (c.dias || [])[+f.dataset.d] || { abierto: false, desde: "08:00", hasta: "20:00" };
      f.querySelector(".hor-ab").checked = !!d.abierto; f.querySelector(".hor-de").value = d.desde || "08:00"; f.querySelector(".hor-ha").value = d.hasta || "20:00";
    });
    pintarEstado();
  }
  async function guardar() {
    const dias = DIAS.map((_, i) => { const f = document.querySelector('#saHorarioBox .hor-d[data-d="' + i + '"]'); return { abierto: f.querySelector(".hor-ab").checked, desde: f.querySelector(".hor-de").value || "08:00", hasta: f.querySelector(".hor-ha").value || "20:00" }; });
    const nuevo = { activo: g("horActivo").checked, cerradoManual: g("horManual").checked, zona: ZONA, mensaje: String(g("horMsg").value || MENSAJE).trim().slice(0, 500), dias, actualizado: firebase.database.ServerValue.TIMESTAMP };
    const ok = g("horMsgOk");
    try { await db.ref("configuracion/horarioAtencion").set(nuevo); sucio = false; ok.textContent = "✓ Guardado"; ok.className = "hor-ok bien"; }
    catch (e) { ok.textContent = "No se pudo guardar" + (e && e.code === "PERMISSION_DENIED" ? ": sube las reglas de Firebase nuevas." : "."); ok.className = "hor-ok mal"; }
  }
  function iniciar() {
    construir(); detener();
    ref = db.ref("configuracion/horarioAtencion");
    ref.on("value", (s) => { cfg = s.val() || defecto(); if (!sucio) llenar(); else pintarEstado(); }, () => { cfg = defecto(); if (!sucio) llenar(); });
  }
  function detener() { if (ref) { ref.off(); ref = null; } }
  try { APP.auth().onAuthStateChanged((u) => { if (u) iniciar(); else detener(); }); } catch (_) {}
  setInterval(pintarEstado, 60000);
  return {};
})();

/* ============================================================
   COBERTURA POR CIUDADES (Admin)
   Guarda configuracion/cobertura: { chinandega: { activa, zonasMapa, zonas }, ..., actualizado }.
   · «activa»: la ciudad la pueden elegir/detectar clientes y repartidores.
   · «zonasMapa»: nombres de los barrios, repartos y comarcas dibujados/importados en el MAPA (nodo `zonas`).
     Se sincroniza solo mientras el admin está abierto; cada zona pasa a la ciudad más cercana a su centro.
     Es lo que permite reconocer a qué ciudad pertenece lo que escribe el cliente.
   · «zonas»: nombres extra opcionales escritos a mano.
   ============================================================ */
const CoberturaAdmin = (() => {
  const g = (id) => document.getElementById(id);
  const esc2 = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const MAX = 20000;
  let ref = null, refZ = null, cfg = null, zonas = null, mapa = {}, sucio = false, tSync = null;

  const puntosDe = (z) => (Array.isArray(z.puntos) ? z.puntos : Object.values(z.puntos || {})).filter((p) => p && Number.isFinite(+p.lat) && Number.isFinite(+p.lng));
  function ciudadDeZona(z) {
    const pts = puntosDe(z); if (!pts.length) return null;
    const lat = pts.reduce((s, p) => s + (+p.lat), 0) / pts.length, lng = pts.reduce((s, p) => s + (+p.lng), 0) / pts.length;
    let mejor = null, md = Infinity;
    Ciudades.CATALOGO.forEach((c) => { const d = Ciudades.km({ lat, lng }, c); if (d < md) { md = d; mejor = c; } });
    return mejor && md <= Ciudades.MAX_ZONA_KM ? mejor.id : null;
  }
  function calcularMapa() {
    const por = {}; Ciudades.CATALOGO.forEach((c) => { por[c.id] = []; });
    Object.values(zonas || {}).forEach((z) => {
      if (!z || !z.nombre) return;
      const c = ciudadDeZona(z);
      if (c) por[c].push(String(z.nombre).replace(/[,;\n]+/g, " ").replace(/\s+/g, " ").trim());
    });
    const res = {};
    Object.keys(por).forEach((id) => {
      const vistos = new Set();
      const l = por[id].filter((n) => { const k = n.toLowerCase(); if (!n || vistos.has(k)) return false; vistos.add(k); return true; }).sort((a, b) => a.localeCompare(b, "es"));
      let t = l.join(", "); if (t.length > MAX) t = t.slice(0, MAX).replace(/,[^,]*$/, "");
      res[id] = t;
    });
    return res;
  }
  const activaDe = (id) => (cfg && cfg[id] ? cfg[id].activa === true : Ciudades.COBERTURA_DEFECTO.indexOf(id) >= 0);
  const cuenta = (t) => String(t || "").split(", ").filter(Boolean).length;
  function msg(t, mal) { const o = g("cobOk"); if (!o) return; o.textContent = t || ""; o.className = "cob-ok" + (t ? (mal ? " mal" : " bien") : ""); }
  function pintarConteos() {
    document.querySelectorAll("#cobLista .cob-fila").forEach((f) => {
      const n = cuenta(mapa[f.dataset.c]), el = f.querySelector(".cob-mapa");
      if (el) el.textContent = "🗺️ Del mapa: " + n + " zona" + (n === 1 ? "" : "s") + (n ? "" : " (dibuja o importa zonas en el mapa)");
    });
  }
  async function sincronizar(manual) {
    if (zonas === null) { if (manual) msg("Aún cargando las zonas del mapa…", true); return; }
    mapa = calcularMapa();
    const upd = {}, sembrar = !cfg;   // sin configuración previa se guardan todas las ciudades para no alterar la cobertura por defecto
    Ciudades.CATALOGO.forEach((c) => {
      const actual = (cfg && cfg[c.id] && cfg[c.id].zonasMapa) || "", nuevo = mapa[c.id] || "";
      if (!sembrar && actual === nuevo) return;
      if (!sembrar && !nuevo && !actual) return;
      upd[c.id + "/activa"] = activaDe(c.id);
      upd[c.id + "/zonasMapa"] = nuevo;
    });
    pintarConteos();
    if (!Object.keys(upd).length) { if (manual) msg("✓ Ya está al día con el mapa"); return; }
    upd.actualizado = firebase.database.ServerValue.TIMESTAMP;
    try { await db.ref("configuracion/cobertura").update(upd); if (manual) msg("✓ Barrios, repartos y comarcas tomados del mapa"); }
    catch (e) { if (manual) msg("No se pudo sincronizar" + (e && e.code === "PERMISSION_DENIED" ? ": sube las reglas de Firebase nuevas." : "."), true); }
  }
  function programarSync() { clearTimeout(tSync); tSync = setTimeout(() => sincronizar(false), 1500); }

  function montar() {
    const box = g("saCoberturaBox"); if (!box) return false;
    if (box.dataset.listo) return true;
    box.dataset.listo = "1";
    box.innerHTML = '<p class="cob-ayuda">Solo las ciudades habilitadas aparecen para clientes y repartidores. Los barrios, repartos y comarcas se toman del <b>mapa</b> (las zonas que dibujas o importas en Zonas): cada zona se asigna a la ciudad más cercana. Un nombre que existe en dos ciudades se resuelve con la ciudad del cliente.</p><div id="cobLista"></div><div class="cob-pie"><span id="cobOk" class="cob-ok" aria-live="polite"></span><button type="button" id="cobSync" class="cob-sec">🔄 Sincronizar con el mapa</button><button type="button" id="cobGuardar" class="cob-pri">💾 Guardar cobertura</button></div>';
    box.addEventListener("input", () => { sucio = true; msg(""); });
    g("cobGuardar").addEventListener("click", guardar);
    g("cobSync").addEventListener("click", () => sincronizar(true));
    return true;
  }
  function llenar() {
    const l = g("cobLista"); if (!l) return;
    l.innerHTML = Ciudades.CATALOGO.map((c) => '<div class="cob-fila" data-c="' + c.id + '"><label class="cob-sw"><input type="checkbox" class="cob-act"' + (activaDe(c.id) ? " checked" : "") + '><span>' + esc2(c.nombre) + '</span></label><small class="cob-mapa"></small><textarea class="cob-zonas" rows="2" maxlength="' + MAX + '" placeholder="Nombres extra de ' + esc2(c.nombre) + ' (opcional), separados por coma">' + esc2((cfg && cfg[c.id] && cfg[c.id].zonas) || "") + "</textarea></div>").join("");
    if (zonas !== null) mapa = calcularMapa();
    pintarConteos();
  }
  async function guardar() {
    const nuevo = { actualizado: firebase.database.ServerValue.TIMESTAMP };
    let hay = false;
    document.querySelectorAll("#cobLista .cob-fila").forEach((f) => {
      const act = f.querySelector(".cob-act").checked; if (act) hay = true;
      const id = f.dataset.c;
      nuevo[id] = { activa: act, zonasMapa: (zonas !== null ? mapa[id] : (cfg && cfg[id] && cfg[id].zonasMapa)) || "", zonas: String(f.querySelector(".cob-zonas").value || "").replace(/\s+/g, " ").trim().slice(0, MAX) };
    });
    if (!hay) return msg("Habilita al menos una ciudad.", true);
    try { await db.ref("configuracion/cobertura").set(nuevo); sucio = false; msg("✓ Guardado"); }
    catch (e) { msg("No se pudo guardar" + (e && e.code === "PERMISSION_DENIED" ? ": sube las reglas de Firebase nuevas." : "."), true); }
  }
  function iniciar() {
    if (!montar()) return setTimeout(iniciar, 1500);
    detener();
    ref = db.ref("configuracion/cobertura");
    ref.on("value", (s) => { cfg = s.val() || null; if (!sucio) llenar(); programarSync(); }, () => { cfg = null; if (!sucio) llenar(); });
    refZ = db.ref("zonas");
    refZ.on("value", (s) => { zonas = s.val() || {}; if (!sucio) llenar(); else pintarConteos(); programarSync(); }, () => { zonas = null; });
  }
  function detener() { if (ref) { ref.off(); ref = null; } if (refZ) { refZ.off(); refZ = null; } clearTimeout(tSync); }
  try { APP.auth().onAuthStateChanged((u) => { if (u) iniciar(); else detener(); }); } catch (_) {}
  return {};
})();

/* ============================================================
   LIMPIEZA DE PUSH «👀 El cliente abrió su enlace»
   Quita de la bandeja del teléfono (APK Admin) o del navegador el aviso de los pedidos ya entregados/cancelados.
   Se identifica por data.tipo === "cliente_abrio" + data.token, o por la etiqueta «cliente_abrio_<token>» que pone el Worker.
   ============================================================ */
let _limpiandoPush = false, _ultLimpiezaPush = 0;
async function limpiarPushCliente(tokens) {
  const fin = new Set((tokens || []).map(String));
  if (!fin.size || _limpiandoPush || Date.now() - _ultLimpiezaPush < 3000) return;
  _limpiandoPush = true; _ultLimpiezaPush = Date.now();
  const datosDe = (n) => { const d = n && n.data; if (!d || typeof d !== "object") return {}; if (d.FCM_MSG && d.FCM_MSG.data) return d.FCM_MSG.data; if (d.data && typeof d.data === "object") return d.data; return d; };
  const esDeCliente = (n) => { const d = datosDe(n), tag = String((n && n.tag) || ""); return (d.tipo === "cliente_abrio" && fin.has(String(d.token))) || (tag.indexOf("cliente_abrio_") === 0 && fin.has(tag.slice(14))); };
  try {
    const PN = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.PushNotifications;   // APK Admin
    if (PN && PN.getDeliveredNotifications && PN.removeDeliveredNotifications) {
      const r = await PN.getDeliveredNotifications();
      const quitar = ((r && r.notifications) || []).filter(esDeCliente);
      if (quitar.length) await PN.removeDeliveredNotifications({ notifications: quitar });
    }
    if ("serviceWorker" in navigator && navigator.serviceWorker.getRegistrations) {   // navegador / PWA del admin
      const regs = await navigator.serviceWorker.getRegistrations();
      for (const reg of regs) { if (!reg.getNotifications) continue; (await reg.getNotifications()).filter(esDeCliente).forEach((n) => n.close()); }
    }
  } catch (_) {} finally { _limpiandoPush = false; }
}
