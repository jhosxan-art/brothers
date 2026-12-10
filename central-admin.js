/* ============================================================
   MODO CENTRAL · ADMIN. Interruptor en Solicitudes: ACTIVADO = los pedidos nuevos de la app cliente caen SOLO al admin
   (ni repartidores ni negocio) hasta que el admin los envía a la app del negocio («📲 App negocio») o los asigna.
   DESACTIVADO = todo como siempre. Guarda configuracion/modoCentral {activo, desde, por}. Se carga DESPUÉS de admin.js.
   ============================================================ */
(() => {
  "use strict";
  if (typeof db === "undefined" || typeof auth === "undefined" || typeof firebase === "undefined") return;
  const URL_PUSH = "https://brothers-push.jhosxan.workers.dev";
  const MC = window.ModoCentral = { activo: false, desde: 0 };
  let btn = null;
  const avisar = (t) => { try { toast(t); } catch (_) { alert(t); } };
  MC.retenida = (d) => !!(MC.activo && d && !d.repartidorUid && !(d.rest && d.rest.liberado) && (Number(d.creado || d.ts) || 0) >= MC.desde);

  function pintarBoton() {
    if (!btn) return;
    btn.style.background = MC.activo ? "#1E9B5A" : "#5b6770";
    btn.style.color = "#fff";
    btn.textContent = MC.activo ? "🧭 Central ON" : "🧭 Central OFF";
    btn.title = MC.activo ? "ACTIVO: solo el admin recibe los pedidos nuevos" : "APAGADO: los pedidos caen a todos los repartidores";
  }
  function boton() {
    const cab = document.querySelector(".sa-cab-sol");
    if (!cab || document.getElementById("btnModoCentral")) return;
    btn = document.createElement("button");
    btn.id = "btnModoCentral"; btn.type = "button";
    btn.style.cssText = "margin-left:8px;border:0;border-radius:999px;padding:8px 12px;font-weight:800;font-size:13px;cursor:pointer";
    btn.onclick = cambiar; cab.appendChild(btn); pintarBoton();
  }
  async function cambiar() {
    const on = !MC.activo;
    if (!confirm(on ? "¿ACTIVAR modo central?\n\nLos pedidos NUEVOS de la app cliente caerán solo a ti (no a repartidores ni negocios) hasta que tú los envíes o asignes." : "¿DESACTIVAR modo central?\n\nLos pedidos vuelven a caer a todos como antes. Los pedidos que ya tienes en mano siguen igual.")) return;
    try {
      await db.ref("configuracion/modoCentral").set({ activo: on, desde: firebase.database.ServerValue.TIMESTAMP, por: String((auth.currentUser || {}).uid || "").slice(0, 40) });
      avisar(on ? "🧭 Modo central ACTIVADO" : "🧭 Modo central apagado: los pedidos ya están disponibles para los repartidores");
      if (!on) {   // aviso push a los repartidores de lo que estaba retenido
        try {
          const idToken = await auth.currentUser.getIdToken();
          await fetch(URL_PUSH, { method: "POST", headers: { "Content-Type": "application/json", "Authorization": "Bearer " + idToken }, body: JSON.stringify({ accion: "central_off", desde: MC.desde }) });
        } catch (_) {}
      }
    } catch (e) { alert("No se pudo cambiar el modo central: " + (e.code || e.message)); }
  }
  /* Enviar el pedido a la app del negocio: lo muestra en restaurante.html y le manda el push invasivo */
  MC.liberar = async (id) => {
    try {
      await db.ref("solicitudes_entrantes/" + id + "/rest/liberado").set(firebase.database.ServerValue.TIMESTAMP);
      let r = null;
      try {
        const idToken = await auth.currentUser.getIdToken();
        const x = await fetch(URL_PUSH, { method: "POST", headers: { "Content-Type": "application/json", "Authorization": "Bearer " + idToken }, body: JSON.stringify({ accion: "liberar_rest", solicitud: id }) });
        r = await x.json().catch(() => ({}));
      } catch (_) {}
      avisar(r && r.ok ? "📲 Enviado a la app del negocio ✓" : "📲 Enviado a la app del negocio (sin push: " + ((r && r.error) || "revisa el Worker") + ")");
    } catch (e) { avisar("No se pudo enviar: " + (e.code || e.message)); }
  };
  /* CHAT DEL ADMIN COMO UN REPARTIDOR MÁS: caja de escribir dentro del visor de la solicitud. Al primer mensaje el pedido pasa a «atendido» (así el cliente puede contestar) */
  let visorId = null;
  function cajaChat() {
    const pie = document.querySelector("#modalSolicitud .sa-footer"); if (!pie) return null;
    let f = document.getElementById("cenChat");
    if (!f) {
      f = document.createElement("form"); f.id = "cenChat"; f.autocomplete = "off";
      f.style.cssText = "display:flex;gap:8px;align-items:center;margin:0 0 8px";
      f.innerHTML = '<input id="cenTxt" type="text" maxlength="600" placeholder="Escribe al cliente…" enterkeyhint="send" style="flex:1;min-width:0;height:46px;padding:0 14px;border:1.5px solid #D5DCE3;border-radius:23px;font:inherit;font-size:15px;background:#fff;color:#0E141B">'
        + '<button id="cenEnv" type="submit" aria-label="Enviar" style="flex:none;width:46px;height:46px;border:0;border-radius:50%;background:#1E9B5A;color:#fff;font-size:20px;line-height:1;display:grid;place-items:center;padding:0">➤</button>';
      pie.insertBefore(f, pie.firstChild);
      f.addEventListener("submit", enviar);
    }
    const lec = pie.querySelector(".sa-lectura"); if (lec) lec.style.display = "none";
    return f;
  }
  async function enviar(ev) {
    ev.preventDefault();
    const id = visorId, inp = document.getElementById("cenTxt"); if (!id || !inp) return;
    const texto = inp.value.trim().slice(0, 600); if (!texto) return;
    const base = "solicitudes_entrantes/" + id, TS = firebase.database.ServerValue.TIMESTAMP;
    inp.value = "";
    try {
      const est = (await db.ref(base + "/estado").once("value")).val();
      if (est === "entregado" || est === "cancelado") { inp.value = texto; return avisar("Ese pedido ya terminó."); }
      const k = db.ref(base + "/mensajes").push().key, c = {};
      c["mensajes/" + k] = { de: "admin", tipo: "texto", texto, ts: TS };
      { const rv = window.RespVisor && window.RespVisor(), rs = rv && rv.resp(); if (rs) { c["mensajes/" + k].resp = rs; rv.limpiar(); } }
      c.ultimoMensaje = texto.slice(0, 80); c.ultimoDe = "admin"; c.ts = TS;
      if (est === "nuevo") { c.estado = "atendido"; c.repartidorNombre = "Central"; c.atendidoTs = TS; }   // el cliente solo puede contestar cuando el pedido está atendido
      await db.ref(base).update(c);
    } catch (e) { inp.value = texto; alert("No se pudo enviar: " + (e.code || e.message)); }
    inp.focus();
  }
  /* Pedido enviado por un NEGOCIO: el teléfono del cliente solo lo ve la central (envioContacto/<id>, regla solo admin) */
  async function telNegocio(id) {
    let cx = document.getElementById("cenTel");
    if (cx) cx.remove();
    const base = document.getElementById("saMsgs"); if (!base || !id) return;
    try {
      const d = (await db.ref("solicitudes_entrantes/" + id + "/origenRest").once("value")).val(); if (!d) return;
      const c = (await db.ref("envioContacto/" + id).once("value")).val(); if (!c || !c.tel || visorId !== id) return;
      const dig = String(c.tel).replace(/\D/g, ""), wa = dig.length === 8 ? "505" + dig : dig;
      cx = document.createElement("div"); cx.id = "cenTel";
      cx.style.cssText = "display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:6px 10px;padding:8px 12px;border-radius:12px;background:#FFF8E1;border:1px solid #F0D98A;font-size:14px;font-weight:700";
      const t = document.createElement("span"); t.textContent = "📞 Cliente del negocio: " + c.tel; t.style.cssText = "flex:1 1 140px;min-width:0;overflow-wrap:anywhere";
      const a1 = document.createElement("a"); a1.href = "tel:" + c.tel; a1.textContent = "Llamar";
      const a2 = document.createElement("a"); a2.href = "https://wa.me/" + wa; a2.target = "_blank"; a2.rel = "noopener"; a2.textContent = "WhatsApp";
      [a1, a2].forEach((a) => { a.style.cssText = "padding:8px 14px;border-radius:10px;background:#1E9B5A;color:#fff;text-decoration:none;font-weight:800"; });
      cx.appendChild(t); cx.appendChild(a1); cx.appendChild(a2);
      base.parentNode.insertBefore(cx, base);
    } catch (_) {}
  }
  window.addEventListener("visor-abierto", (e) => { visorId = e.detail && e.detail.id; telNegocio(visorId); try { const rv = window.RespVisor && window.RespVisor(); if (rv) rv.limpiar(); } catch (_) {} setTimeout(cajaChat, 0); });

  function iniciar() {
    db.ref("configuracion/modoCentral").on("value", (s) => {
      const v = s.val(); MC.activo = !!(v && v.activo === true); MC.desde = v ? Number(v.desde) || 0 : 0;
      pintarBoton(); window.dispatchEvent(new Event("modocentral"));
    }, () => {});
    boton(); setInterval(boton, 2000);   // el encabezado de Solicitudes se arma después del inicio de sesión
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar); else iniciar();
})();
