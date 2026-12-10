/* ============================================================
   RESPONDER · responder un mensaje en específico (tipo WhatsApp)
   - Deslizar una burbuja hacia la derecha (o doble toque) → barra "Respondiendo a…" sobre la caja de texto.
   - El mensaje enviado lleva  resp: { id, de, texto }  (copia corta del original).
   - La burbuja muestra la cita; tocarla lleva al mensaje original.
   Uso:
     const R = Responder.crear({ lista, form, input, rotulo: (de) => "Nombre", selector: ".burbuja" , alResponder })
     R.enlazar(); R.resp() → objeto o null; R.limpiar(); R.cita(resp) → elemento
   ============================================================ */
const Responder = (() => {
  const MAX_TXT = 120;
  if (!document.getElementById("responder-css")) {
    const st = document.createElement("style"); st.id = "responder-css";
    st.textContent =
      ".resp-barra{display:flex;align-items:stretch;gap:8px;margin:0 8px 4px;padding:6px 8px;background:rgba(127,140,150,.16);border-radius:10px;border-left:4px solid #25D366;font-size:13px;line-height:1.25;color:inherit;box-sizing:border-box;max-width:calc(100% - 16px)}" +
      ".resp-barra.oculto{display:none}" +
      ".resp-barra .resp-cont{flex:1 1 auto;min-width:0}" +
      ".resp-barra b{display:block;font-size:12px;color:#128C7E;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      ".resp-barra span{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.85}" +
      ".resp-barra button{flex:0 0 auto;align-self:center;border:0;background:transparent;color:inherit;font-size:18px;line-height:1;padding:4px 6px;cursor:pointer}" +
      ".resp-cita{display:block;margin:0 0 4px;padding:4px 8px;border-left:4px solid #25D366;border-radius:6px;background:rgba(0,0,0,.07);font-size:12.5px;line-height:1.25;cursor:pointer;max-width:100%;box-sizing:border-box;overflow:hidden}" +
      ".resp-cita b{display:block;font-size:11.5px;color:#128C7E;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
      ".resp-cita span{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.85}" +
      ".resp-flash{animation:respFlash 1.1s ease}" +
      "@keyframes respFlash{0%,60%{box-shadow:0 0 0 3px rgba(37,211,102,.75)}100%{box-shadow:0 0 0 0 rgba(37,211,102,0)}}" +
      ".resp-desliza{transition:transform .18s ease}";
    document.head.appendChild(st);
  }
  const corto = (s) => { s = String(s == null ? "" : s).replace(/\s+/g, " ").trim(); return s.length > MAX_TXT ? s.slice(0, MAX_TXT - 1) + "…" : s; };

  /* Texto corto de un mensaje (cualquier tipo) para la cita */
  function resumen(m) {
    if (!m) return "";
    if (m.tipo === "factura" || (m.factura && typeof m.factura === "object")) return "🧾 Factura";
    if (m.tipo === "foto" || m.foto) return m.texto ? "📷 " + corto(m.texto) : "📷 Foto";
    return corto(m.texto);
  }

  function crear(o) {
    const lista = o.lista;
    const getForm = () => (typeof o.form === "function" ? o.form() : o.form), getInput = () => (typeof o.input === "function" ? o.input() : o.input);
    const selector = o.selector || ".burbuja";
    const rotulo = o.rotulo || ((de) => de || "");
    let actual = null, barra = null;

    function montarBarra() {
      const form = getForm();
      if (barra && barra.parentNode) return;
      if (!form || !form.parentNode) return;
      barra = document.createElement("div");
      barra.className = "resp-barra oculto";
      barra.innerHTML = '<div class="resp-cont"><b></b><span></span></div><button type="button" aria-label="Cancelar respuesta">✕</button>';
      barra.querySelector("button").onclick = limpiar;
      form.parentNode.insertBefore(barra, form);
    }
    function fijar(info) {
      if (!info || !info.id) return;
      montarBarra(); if (!barra) return;
      actual = { id: String(info.id).slice(0, 64), de: String(info.de || "").slice(0, 20), texto: corto(info.texto) };
      barra.querySelector("b").textContent = rotulo(actual.de);
      barra.querySelector("span").textContent = actual.texto || "Mensaje";
      barra.classList.remove("oculto");
      try { const i = getInput(); i && i.focus(); } catch (_) {}
    }
    function limpiar() { actual = null; if (barra) barra.classList.add("oculto"); }
    const resp = () => (actual ? { id: actual.id, de: actual.de, texto: actual.texto } : null);

    /* Cita dentro de una burbuja: toca → salta al mensaje original */
    function cita(r) {
      if (!r || typeof r !== "object" || !r.id) return null;
      const c = document.createElement("div");
      c.className = "resp-cita";
      const b = document.createElement("b"); b.textContent = rotulo(r.de);
      const t = document.createElement("span"); t.textContent = corto(r.texto) || "Mensaje";
      c.appendChild(b); c.appendChild(t);
      c.addEventListener("click", (e) => {
        e.stopPropagation();
        let n = null;
        try { n = lista.querySelector('[data-id="' + String(r.id).replace(/["\\]/g, "") + '"]'); } catch (_) {}
        if (!n) return;
        n.scrollIntoView({ block: "center", behavior: "smooth" });
        n.classList.remove("resp-flash"); void n.offsetWidth; n.classList.add("resp-flash");
      });
      return c;
    }

    /* Deslizar a la derecha (táctil o ratón) o doble toque sobre una burbuja */
    function enlazar() {
      if (!lista || lista._respEnlazada) return; lista._respEnlazada = true;
      let b = null, x0 = 0, y0 = 0, dx = 0, activo = false, decidido = false;
      const burbujaDe = (t) => (t && t.closest ? t.closest(selector) : null);
      const info = (n) => (o.infoDe ? o.infoDe(n) : null);
      function ini(x, y, t) {
        const n = burbujaDe(t); if (!n || !info(n)) return;
        b = n; x0 = x; y0 = y; dx = 0; activo = true; decidido = false;
      }
      function mov(x, y, ev) {
        if (!activo || !b) return;
        const ddx = x - x0, ddy = y - y0;
        if (!decidido) {
          if (Math.abs(ddy) > 14 && Math.abs(ddy) > Math.abs(ddx)) { activo = false; return; }   // es scroll vertical
          if (Math.abs(ddx) > 10) decidido = true; else return;
        }
        if (ddx <= 0) { dx = 0; b.style.transform = ""; return; }
        dx = Math.min(ddx, 90);
        b.classList.remove("resp-desliza"); b.style.transform = "translateX(" + dx + "px)";
        if (ev && ev.cancelable && decidido) ev.preventDefault();
      }
      function fin() {
        if (!b) return;
        const n = b, hecho = dx >= 55;
        n.classList.add("resp-desliza"); n.style.transform = "";
        setTimeout(() => n.classList.remove("resp-desliza"), 220);
        activo = false; b = null; dx = 0;
        if (hecho) { const i = info(n); if (i) { fijar(i); if (navigator.vibrate) navigator.vibrate(15); } }
      }
      lista.addEventListener("touchstart", (e) => { const t = e.touches[0]; if (t) ini(t.clientX, t.clientY, e.target); }, { passive: true });
      lista.addEventListener("touchmove", (e) => { const t = e.touches[0]; if (t) mov(t.clientX, t.clientY, e); }, { passive: false });
      lista.addEventListener("touchend", fin, { passive: true });
      lista.addEventListener("touchcancel", () => { if (b) { b.style.transform = ""; } activo = false; b = null; dx = 0; }, { passive: true });
      /* Ratón (computador) */
      lista.addEventListener("mousedown", (e) => { if (e.button === 0) ini(e.clientX, e.clientY, e.target); });
      window.addEventListener("mousemove", (e) => { if (activo) mov(e.clientX, e.clientY, e); });
      window.addEventListener("mouseup", () => { if (activo) fin(); });
      lista.addEventListener("dblclick", (e) => { const n = burbujaDe(e.target); const i = n && info(n); if (i) fijar(i); });
    }
    return { enlazar, fijar, limpiar, resp, cita };
  }
  return { crear, resumen, corto };
})();
