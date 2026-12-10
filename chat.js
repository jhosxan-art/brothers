/* ============================================================
   CHAT cliente ↔ repartidor (con fotos y aviso por voz)
   - Mensajes en  chats/{token}/{id}      (solo texto, livianos)
   - Fotos en     fotos/{token}/{id}      (JPEG comprimido en base64)
   - Resumen en   chatsResumen/{token}    (lista del administrador)
   Las reglas dejan leer/escribir solo mientras el pedido está "en_ruta";
   el administrador puede leer siempre (archivo permanente).

   AJUSTES (Fase 4):
   - Palomitas ✓ (enviado, gris) y ✓✓ (leído, verde #25D366).
   - Indicador "escribiendo…" en el subtítulo, con debounce 1500 ms y caducidad 4 s.
   - Al escribir en el input se actualiza leidos/{token}/typing/{rol} = ts.
   - Al llegar un snapshot con typing fresco del otro rol, se muestra "escribiendo…".
   - Al enviar un mensaje se borra el typing propio para no dejarlo colgado.
   ============================================================ */
const Chat = (() => {
  // Rutas en la base de datos. El chat administrador ↔ repartidor usa otras (opciones.ruta)
  const RUTA_CLIENTE = { chats: "chats", resumen: "chatsResumen", fotos: "fotos", leido: "leidos" };
  let R = RUTA_CLIENTE;
  const db = APP.database();   // misma sesión que la página que lo usa
  const TS = firebase.database.ServerValue.TIMESTAMP;
  const COLOR_LEIDO = "#25D366";   // verde WhatsApp cuando el mensaje fue leído
  const COLOR_ENVIADO = "#8696A0"; // gris cuando solo fue enviado
  const TYPING_MS = 1500;          // debounce del "escribiendo…"
  const TYPING_CADUCA = 4000;      // el "escribiendo…" se apaga a los 4 s sin nuevos latidos

  let token = null, yo = null, soloLectura = false, ctx = {}, opciones = {};
  let ref = null, el = null, abierto = false, cargando = true, audio = null;
  let refLeido = null, lect = {}, tLeido = 0, tmLeido = null;   // confirmación de lectura: lect = { cliente: ts, repartidor: ts, admin: ts }
  let refTyping = null, typingOtro = 0, tmTyping = null, tUltTyping = 0, tmEscribiendo = null;
  let subtituloBase = "";
  let RESP = null, cacheMsg = {};   // responder mensajes (swipe)
  const q = (id) => el.querySelector("#" + id);

  // El sonido y la voz viven en voz.js (se desbloquean con el primer toque)
  const pitido = () => Voz.pitido(2);

  function montar() {
    if (el) return;
    el = document.createElement("div");
    el.className = "chat oculto";
    el.innerHTML = `
      <div class="chat-barra">
        <button class="chat-atras" type="button" aria-label="Volver">‹</button>
        <div><strong id="chatTitulo"></strong><small id="chatSub"></small></div>
      </div>
      <div class="chat-lista" id="chatLista" role="log" aria-live="polite"></div>
      <div class="chat-estado oculto" id="chatEstado"></div>
      <form class="chat-entrada" id="chatForm">
        <button class="chat-foto" id="chatCamara" type="button" aria-label="Tomar foto">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#0E141B" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
        </button>
        <label class="chat-foto" aria-label="Elegir foto de la galería">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#0E141B" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>
          <input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/*" id="chatArchivo" hidden>
        </label>
        <input id="chatTexto" type="text" maxlength="600" placeholder="Escribe un mensaje" autocomplete="off">
        <button class="primario" type="submit">Enviar</button>
      </form>`;
    document.body.appendChild(el);
    el.querySelector(".chat-atras").onclick = () => { cerrar(); atras(); };
    q("chatForm").onsubmit = (e) => {
      e.preventDefault();
      const t = q("chatTexto").value.trim();
      if (!t) return;
      q("chatTexto").value = "";
      apagarTypingPropio();
      enviarOk(t, null).catch((err) => aviso("No se pudo enviar: " + err.message));
    };
    if (typeof Responder !== "undefined") {
      RESP = Responder.crear({
        lista: q("chatLista"), form: q("chatForm"), input: q("chatTexto"), selector: ".burbuja",
        rotulo: (de) => (de === yo ? "Tú" : de === "cliente" ? "Cliente" : de === "admin" ? "Brothers" : (ctx.nombreRepartidor || "Repartidor")),
        infoDe: (n) => { const m = cacheMsg[n.dataset.id]; return m ? { id: n.dataset.id, de: m.de, texto: Responder.resumen(m) } : null; }
      });
      RESP.enlazar();
    }
    q("chatCamara").onclick = abrirCamara;
    q("chatArchivo").onchange = async (e) => {
      const f = e.target.files[0]; e.target.value = "";
      if (!f) return;
      try { aviso("Enviando foto…"); await enviarOk("", await comprimir(f)); aviso(""); }
      catch (err) { aviso("No se pudo enviar la foto: " + err.message); }
    };
    // Aviso de "escribiendo…" mientras el usuario teclea
    q("chatTexto").addEventListener("input", () => {
      if (soloLectura || !refTyping) return;
      marcarTypingPropio();
    });
  }
  /* ---------- Cámara propia (sin abrir otra app) ---------- */
  let cam = null, camStream = null, camFrente = false, camFoto = null;
  function pararCamara() { if (camStream) { camStream.getTracks().forEach((t) => t.stop()); camStream = null; } }
  async function encenderCamara() {
    pararCamara();
    const v = cam.querySelector("video");
    try {
      camStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: camFrente ? "user" : "environment" }, width: { ideal: 1280 }, height: { ideal: 1280 } }, audio: false });
      v.srcObject = camStream; await v.play();
      cam.querySelector(".cam-msg").textContent = "";
    } catch (err) {
      cam.querySelector(".cam-msg").textContent = err && err.name === "NotAllowedError"
        ? "Permiso de cámara denegado. Actívalo en Ajustes del teléfono."
        : "No se pudo abrir la cámara (" + (err && err.message || err) + ").";
    }
  }
  function abrirCamara() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return aviso("Este dispositivo no permite usar la cámara aquí. Usa la galería.");
    if (!cam) {
      cam = document.createElement("div");
      cam.className = "cam oculto";
      cam.innerHTML = `
        <video playsinline autoplay muted></video>
        <img class="cam-previa oculto" alt="Vista previa">
        <div class="cam-msg"></div>
        <button type="button" class="cam-x" aria-label="Cerrar cámara">✕</button>
        <div class="cam-barra cam-barra-toma">
          <span></span>
          <button type="button" class="cam-disparo" aria-label="Tomar foto"></button>
          <button type="button" class="cam-giro" aria-label="Cambiar cámara">⟲</button>
        </div>
        <div class="cam-barra cam-barra-previa oculto">
          <button type="button" class="cam-otra">Repetir</button>
          <button type="button" class="cam-enviar primario">Enviar foto</button>
        </div>`;
      document.body.appendChild(cam);
      const cerrarCam = () => { pararCamara(); cam.classList.add("oculto"); };
      const modoToma = (si) => {
        cam.querySelector("video").classList.toggle("oculto", !si);
        cam.querySelector(".cam-previa").classList.toggle("oculto", si);
        cam.querySelector(".cam-barra-toma").classList.toggle("oculto", !si);
        cam.querySelector(".cam-barra-previa").classList.toggle("oculto", si);
      };
      cam.querySelector(".cam-x").onclick = cerrarCam;
      cam.querySelector(".cam-giro").onclick = () => { camFrente = !camFrente; encenderCamara(); };
      cam.querySelector(".cam-disparo").onclick = () => {
        const v = cam.querySelector("video");
        if (!v.videoWidth) return;
        const k = Math.min(1, 900 / Math.max(v.videoWidth, v.videoHeight));
        const c = document.createElement("canvas");
        c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k);
        c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
        try { camFoto = canvasAJpeg(c); } catch (e) { cam.querySelector(".cam-msg").textContent = e.message; return; }
        cam.querySelector(".cam-previa").src = camFoto;
        pararCamara(); modoToma(false);
      };
      cam.querySelector(".cam-otra").onclick = () => { camFoto = null; modoToma(true); encenderCamara(); };
      cam.querySelector(".cam-enviar").onclick = async () => {
        const foto = camFoto; if (!foto) return;
        cerrarCam(); camFoto = null;
        try { aviso("Enviando foto…"); await enviarOk("", foto); aviso(""); }
        catch (err) { aviso("No se pudo enviar la foto: " + err.message); }
      };
      cam._modoToma = modoToma;
    }
    camFoto = null; cam._modoToma(true);
    cam.classList.remove("oculto");
    encenderCamara();
  }

  function aviso(t) { const e = q("chatEstado"); e.textContent = t || ""; e.classList.toggle("oculto", !t); }
  function titular() {
    q("chatTitulo").textContent = opciones.titulo ? opciones.titulo(ctx) : "Chat";
    subtituloBase = opciones.subtitulo ? opciones.subtitulo(ctx) : "";
    q("chatSub").textContent = subtituloBase;
    pintarTyping();
  }

  // Foto → JPEG de máx. 900 px (≈ 60–150 KB) para guardarla en la base de datos
  function canvasAJpeg(c) {
    let calidad = 0.7, d = c.toDataURL("image/jpeg", calidad);
    while (d.length > 350000 && calidad > 0.3) { calidad -= 0.1; d = c.toDataURL("image/jpeg", calidad); }
    if (d.length >= 390000) throw new Error("la foto es demasiado grande");
    return d;
  }
  function tieneAlfa(c) {
    try {
      const d = c.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
      for (let i = 3; i < d.length; i += 16) if (d[i] < 250) return true;
    } catch (_) {}
    return false;
  }
  /* PNG/WebP con canal alfa: se conserva la transparencia (WebP, o PNG si el equipo no lo soporta) */
  function canvasAAlfa(c) {
    let d = c.toDataURL("image/webp", 0.85);
    if (d.indexOf("data:image/webp") !== 0 || d.length > 350000) { const p = c.toDataURL("image/png"); if (d.indexOf("data:image/webp") !== 0 || p.length < d.length) d = p; }
    if (d.length >= 390000) throw new Error("la foto es demasiado grande");
    return d;
  }
  function comprimir(file) {
    return new Promise((ok, fallo) => {
      const nombre = String(file.name || "");
      if (!/^image\//.test(file.type) && !/\.(png|jpe?g|webp|gif|bmp)$/i.test(nombre)) return fallo(new Error("el archivo no es una imagen"));
      const esPng = /png|webp|gif/i.test(file.type) || /\.(png|webp|gif)$/i.test(nombre);
      const img = new Image(), url = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(url);
        let lado = 900, alfa = null, ultimo = null;
        for (let i = 0; i < 6; i++) {
          const k = Math.min(1, lado / Math.max(img.width, img.height));
          const c = document.createElement("canvas");
          c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
          const cx = c.getContext("2d", { willReadFrequently: true });
          cx.clearRect(0, 0, c.width, c.height);
          cx.drawImage(img, 0, 0, c.width, c.height);
          if (alfa === null) alfa = esPng && tieneAlfa(c);
          try { return ok(alfa ? canvasAAlfa(c) : canvasAJpeg(c)); } catch (e) { ultimo = e; }
          lado = Math.round(lado * 0.78);
        }
        fallo(ultimo || new Error("la foto es demasiado grande"));
      };
      img.onerror = () => { URL.revokeObjectURL(url); fallo(new Error("no se pudo leer la imagen")); };
      img.src = url;
    });
  }

  // Mismo formato de siempre; sirve también para responder sin abrir el chat (notificación)
  async function enviarA(tk, de, c, texto, foto, ruta, resp) {
    const r = ruta || RUTA_CLIENTE;
    const id = db.ref(`${r.chats}/${tk}`).push().key;
    const msg = { de, ts: TS };
    if (texto) msg.texto = texto;
    if (foto) msg.foto = true;
    if (resp && resp.id) msg.resp = { id: String(resp.id).slice(0, 64), de: String(resp.de || "").slice(0, 20), texto: String(resp.texto || "").slice(0, 120) };
    const upd = {};
    upd[`${r.chats}/${tk}/${id}`] = msg;
    upd[`${r.resumen}/${tk}`] = {
      pedido: String(c.pedido || "").slice(0, 40), repartidor: String(c.nombreRepartidor || "").slice(0, 40),
      ultimoDe: de, ultimo: (texto || "Foto enviada").slice(0, 100), ts: TS
    };
    if (foto) upd[`${r.fotos}/${tk}/${id}`] = foto;
    await db.ref().update(upd);
  }
  /* opciones.alEnviar({ texto, foto }) se llama después de enviar bien (el administrador lo usa para mandar el aviso push) */
  const enviar = (texto, foto) => { const rs = RESP ? RESP.resp() : null; if (RESP) RESP.limpiar(); return enviarA(token, yo, ctx, texto, foto, R, rs); };
  const _enviarFin = (pr, texto, foto) => pr.then((r) => {
    try { if (opciones && typeof opciones.alEnviar === "function") opciones.alEnviar({ texto: texto || "", foto: !!foto }); } catch (_) {}
    return r;
  });
  const enviarOk = (texto, foto) => _enviarFin(enviar(texto, foto), texto, foto);

  /* ---------- Confirmación de lectura: ✓ enviado · ✓✓ leído (verde WhatsApp) ---------- */
  const lectorDe = (m) => (m.de === "cliente" || m.de === "admin" ? "repartidor" : (R.leido === "leidosEquipo" ? "admin" : "cliente"));
  function actualizarTicks() {
    if (!el) return;
    q("chatLista").querySelectorAll(".ticks").forEach((t) => {
      const ts = +t.dataset.ts || 0, leido = ts > 0 && (+lect[t.dataset.lector] || 0) >= ts;
      t.textContent = leido ? "✓✓" : "✓";
      t.classList.toggle("leido", leido);
      t.style.color = leido ? COLOR_LEIDO : COLOR_ENVIADO;
      t.title = leido ? "Leído" : "Enviado";
    });
  }
  function marcarLeido() {   // solo si el chat está abierto y a la vista
    if (!token || soloLectura || !abierto || !yo || document.visibilityState !== "visible") return;
    clearTimeout(tmLeido);
    const espera = 1500 - (Date.now() - tLeido);
    if (espera > 0) { tmLeido = setTimeout(marcarLeido, espera + 50); return; }
    tLeido = Date.now();
    db.ref(`${R.leido}/${token}/${yo}`).set(TS).catch(() => {});
  }
  document.addEventListener("visibilitychange", () => { if (abierto) marcarLeido(); });

  /* ---------- Indicador "escribiendo…" ---------- */
  function marcarTypingPropio() {
    if (soloLectura || !refTyping) return;
    const ahora = Date.now();
    if (ahora - tUltTyping < TYPING_MS) {   // reprograma el siguiente latido
      clearTimeout(tmEscribiendo);
      tmEscribiendo = setTimeout(marcarTypingPropio, TYPING_MS);
      return;
    }
    tUltTyping = ahora;
    refTyping.child(yo || "cliente").set(TS).catch(() => {});
    clearTimeout(tmEscribiendo);
    tmEscribiendo = setTimeout(marcarTypingPropio, TYPING_MS);
  }
  function apagarTypingPropio() {
    clearTimeout(tmEscribiendo);
    if (refTyping) refTyping.child(yo || "cliente").remove().catch(() => {});
    tUltTyping = 0;
  }
  function pintarTyping() {
    if (!el) return;
    const ahora = Date.now();
    const otros = Object.entries(typingOtro || {}).filter(([rol, ts]) => rol !== yo && Number(ts) > ahora - TYPING_CADUCA);
    const sub = q("chatSub");
    if (otros.length) {
      const nombres = otros.map(([rol]) => rol === "cliente" ? "Cliente" : rol === "repartidor" ? (ctx.nombreRepartidor || "Repartidor") : "Brothers");
      sub.textContent = nombres.join(" y ") + (otros.length > 1 ? " están escribiendo…" : " está escribiendo…");
      sub.classList.add("escribiendo");
    } else {
      sub.textContent = subtituloBase;
      sub.classList.remove("escribiendo");
    }
  }
  function escucharTyping() {
    if (refTyping) { refTyping.off(); refTyping = null; }
    if (!token) return;
    // Mismo nodo para los tres chats (chats/leidosEquipo/chatsEquipo): se reutiliza leidos/{token}/typing/{rol}
    refTyping = db.ref(`${R.leido}/${token}/typing`);
    refTyping.on("value", (s) => {
      typingOtro = s.val() || {};
      pintarTyping();
      clearTimeout(tmTyping);
      // Programa un repintado para cuando caduque el último typing visto
      const ahora = Date.now();
      const caducidades = Object.values(typingOtro).map((ts) => Number(ts) + TYPING_CADUCA - ahora).filter((x) => x > 0);
      if (caducidades.length) tmTyping = setTimeout(pintarTyping, Math.min(...caducidades) + 50);
    }, () => {});
  }

  function pintar(id, m) {
    const lista = q("chatLista");
    const propia = soloLectura ? m.de === "repartidor" : m.de === yo;
    const b = document.createElement("div");
    b.className = "burbuja " + (propia ? "propia" : "ajena");
    b.dataset.id = id; b.dataset.de = m.de || "";
    if (soloLectura || !propia) {
      const quien = document.createElement("span");
      quien.className = "quien";
      quien.textContent = m.de === "cliente" ? "Cliente" : m.de === "admin" ? "Brothers" : (ctx.nombreRepartidor || "Repartidor");
      b.appendChild(quien);
    }
    cacheMsg[id] = m;
    if (m.resp && RESP) { const ci = RESP.cita(m.resp); if (ci) b.appendChild(ci); }
    if (m.foto) {
      if (!m.texto) b.classList.add("solo-foto");
      const img = document.createElement("img");
      img.className = "foto-chat"; img.alt = "Foto";
      img.onclick = () => img.classList.toggle("grande");
      img.onload = () => { lista.scrollTop = lista.scrollHeight; };
      b.appendChild(img);
      db.ref(`${R.fotos}/${token}/${id}`).once("value").then((s) => { img.src = s.val() || ""; }).catch(() => { img.alt = "Foto no disponible"; });
    }
    if (m.texto) { const p = document.createElement("p"); p.textContent = m.texto; p.style.whiteSpace = "pre-wrap"; b.appendChild(p); }
    const h = document.createElement("small");
    h.className = "hora";
    const f = m.ts ? new Date(m.ts) : null;
    const hoy = f && f.toDateString() === new Date().toDateString();
    h.textContent = !f ? "" : (soloLectura || yo === "admin")
      ? (hoy ? f.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" }) : f.toLocaleString("es", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }))
      : f.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
    if (propia || soloLectura) {   // palomitas en los mensajes que yo envié (el administrador las ve en todos)
      const k = document.createElement("span");
      k.className = "ticks"; k.dataset.ts = m.ts || 0; k.dataset.lector = lectorDe(m); k.textContent = "✓";
      k.style.color = COLOR_ENVIADO;
      h.appendChild(k);
    }
    b.appendChild(h);
    if (opciones.puedeBorrar) {   // administrador: eliminar este mensaje para todos
      const x = document.createElement("button");
      x.type = "button"; x.className = "borrar-msg"; x.textContent = "🗑 Eliminar"; x.setAttribute("aria-label", "Eliminar mensaje");
      x.onclick = () => borrar(id);
      b.appendChild(x);
    }
    lista.appendChild(b);
    lista.scrollTop = lista.scrollHeight;
  }

  async function borrar(id) {
    if (!confirm("¿Eliminar este mensaje? Desaparecerá para todos.")) return;
    const tk = token, r = R;
    try {
      await db.ref().update({ [`${r.chats}/${tk}/${id}`]: null, [`${r.fotos}/${tk}/${id}`]: null });
      const rest = (await db.ref(`${r.chats}/${tk}`).once("value")).val();
      if (!rest) { await db.ref(`${r.resumen}/${tk}`).remove(); return; }
      const ult = Object.values(rest).sort((a, b) => (a.ts || 0) - (b.ts || 0)).pop();   // el resumen vuelve a mostrar el último mensaje que queda
      await db.ref(`${r.resumen}/${tk}`).update({ ultimoDe: ult.de, ultimo: (ult.texto || "Foto enviada").slice(0, 100), ts: ult.ts || TS });
    } catch (e) { aviso("No se pudo eliminar: " + e.message); }
  }

  let sinLeer = 0;
  /* Frase de voz según quién recibe y quién escribió (el administrador oye el nombre) */
  function fraseMensaje(m) {
    if (yo === "repartidor") return m.de === "admin" ? Voz.FRASES.mensajeAdmin : Voz.FRASES.mensajeCliente;
    if (yo === "admin") return m.de === "cliente" ? Voz.clienteEscribio(ctx.nombreCliente) : Voz.repartidorEscribio(ctx.nombreRepartidor);
    return Voz.FRASES.mensajeRepartidor;
  }
  function iniciar(o) {
    detener(); montar();
    opciones = o; token = o.token; yo = o.yo || null; soloLectura = !!o.soloLectura;
    R = Object.assign({}, RUTA_CLIENTE, o.ruta || {});
    if (o.ruta && !o.ruta.leido) R.leido = "leidosEquipo";   // chat administrador ↔ repartidor
    lect = {}; cacheMsg = {}; if (RESP) RESP.limpiar();
    ctx = { pedido: o.pedido, nombreRepartidor: o.nombreRepartidor, nombreCliente: o.nombreCliente };
    titular();
    q("chatForm").classList.toggle("oculto", soloLectura);
    q("chatLista").innerHTML = ""; aviso(""); sinLeer = 0; cargando = true;
    ref = db.ref(`${R.chats}/${token}`);
    refLeido = db.ref(`${R.leido}/${token}`);
    refLeido.on("value", (s) => { lect = s.val() || {}; actualizarTicks(); }, () => {});
    // Se ignora el nodo typing dentro de leidos: el listener real es refTyping
    escucharTyping();
    ref.on("child_added", (s) => {
      const m = s.val(); pintar(s.key, m);
      actualizarTicks();
      if (abierto && m.de !== yo) marcarLeido();
      if (!cargando && !soloLectura && m.de !== yo) {
        // opciones.avisos === false: otra parte de la app (repartidor con varios pedidos) se encarga de avisar
        if (opciones.avisos !== false) {
          if (yo === "admin" && m.de === "repartidor" && Voz.mensajeRepartidorResumen) Voz.mensajeRepartidorResumen(ctx.nombreRepartidor, m.texto, { foto: !!m.foto, clave: "chat:" + token + ":" + s.key });
          else Voz.hablar(fraseMensaje(m));
          if (!abierto) { navigator.vibrate && navigator.vibrate(200); }
        }
        if (!abierto) { sinLeer++; opciones.alNoLeidos && opciones.alNoLeidos(sinLeer); }
      }
    }, () => aviso("Sin acceso al chat."));
    // Si el administrador elimina un mensaje, desaparece también de esta pantalla
    ref.on("child_removed", (s) => { const n = q("chatLista").querySelector(`[data-id="${s.key}"]`); if (n) n.remove(); });
    ref.once("value", () => { cargando = false; });   // llega después de los mensajes ya existentes
  }
  function setContexto(c) { Object.assign(ctx, c); if (el) titular(); }
  function abrir() {
    if (!el || !token) return;
    abierto = true; sinLeer = 0; opciones.alNoLeidos && opciones.alNoLeidos(0);
    el.classList.remove("oculto");
    const l = q("chatLista"); l.scrollTop = l.scrollHeight;
    marcarLeido();
    if (!soloLectura) setTimeout(() => q("chatTexto").focus(), 60);
  }
  /* Atrás hecho por el usuario (flecha del chat o botón del teléfono): permite volver a la bandeja de chats */
  function atras() { try { if (opciones && typeof opciones.alAtras === "function") opciones.alAtras(); } catch (_) {} }
  function cerrar() {
    abierto = false; if (el) el.classList.add("oculto");
    apagarTypingPropio();
    if (opciones.alCerrar) opciones.alCerrar();
    if (soloLectura) detener();
  }
  // Borra todo rastro local del chat (el repartidor no conserva nada al terminar)
  function detener() {
    if (ref) { ref.off(); ref = null; }
    if (refLeido) { refLeido.off(); refLeido = null; }
    if (refTyping) { refTyping.off(); refTyping = null; }
    lect = {}; typingOtro = {}; clearTimeout(tmLeido); clearTimeout(tmTyping); clearTimeout(tmEscribiendo);
    pararCamara(); if (cam) cam.classList.add("oculto");
    abierto = false; sinLeer = 0; cacheMsg = {}; if (RESP) RESP.limpiar();
    if (el) { el.classList.add("oculto"); q("chatLista").innerHTML = ""; q("chatTexto").value = ""; }
    if (opciones.alNoLeidos) opciones.alNoLeidos(0);
    token = null;
  }
  /* Para el botón "atrás": cierra la cámara o el chat si están abiertos */
  function cerrarCapa() {
    if (cam && !cam.classList.contains("oculto")) { pararCamara(); cam.classList.add("oculto"); return true; }
    if (abierto) { cerrar(); atras(); return true; }
    return false;
  }
  return { iniciar, abrir, cerrar, detener, setContexto, pitido, enviarA, cerrarCapa, COLOR_LEIDO, COLOR_ENVIADO };
})();
