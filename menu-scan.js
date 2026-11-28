/* ESCANEAR MENÚ · foto → texto (OCR en el aparato, Tesseract.js) → categorías, platos, precios, tamaños y adicionales → revisión → crear.
   Parte pura (parsear) sin dependencias; la interfaz recibe del app Restaurante lo que necesita (ctx). */
(() => {
  "use strict";
  const SIZE = /^(peque[nñ][oa]s?|mediano|mediana|grande|familiar|media|medio|cuarto|libra|junior|jr|personal|sencill[oa]|doble|triple|combo|mini|jumbo|litro|litros|botella|lata|porci[oó]n|orden|xl|xxl|chico|chica|regular|normal)$/i;
  const RE_EXTRAS = /(adicional|extra|agregad|complement|acompa[nñ]amiento|aderezo|topping|salsas?)/i;
  const RE_RUIDO = /(tel[eé]?f|whatsapp|whats|direcci[oó]n|horario|facebook|instagram|www\.|@|\.com|delivery|domicilio|ruc|\bpedidos?\b.*\d{4})/i;
  const RE_DESC = /^(con|sin|acompa[nñ]ad|incluye|servid|viene|lleva|\(|\+|y |de |en |m[aá]s)/i;
  const PRECIO = /(?<![\w/.,])(?:(?:C\$|\$|NIO)\s*)?(\d{1,5}(?:[.,]\d{1,2})?)(?![\w/]|[.,]\d)/gi;

  const limpiar = (s) => String(s || "").replace(/[|~_`´¨^]/g, " ").replace(/[\s.·…\-–—:;,]+$/g, "").replace(/^[\s\-–—•*·▪►●■□>o]+(?=\S)/, "").replace(/\s+/g, " ").trim();
  const tit = (s) => { s = limpiar(s); const l = s.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ]/g, ""); if (l && l === l.toUpperCase()) s = s.toLowerCase(); return s.charAt(0).toUpperCase() + s.slice(1); };
  const num = (t) => Math.round(parseFloat(String(t).replace(",", ".")) * 100) / 100;

  /* Busca los precios de una línea. Un número solo cuenta como precio si no es cantidad de nombre («2 tacos») */
  function precios(l) {
    const out = []; let m; PRECIO.lastIndex = 0;
    while ((m = PRECIO.exec(l))) {
      const v = num(m[1]), conMoneda = /^(C\$|\$|NIO)/i.test(m[0].trim()), ini = m.index, fin = ini + m[0].length;
      if (ini === 0 && !conMoneda) continue;                                  // empieza con número → parte del nombre
      if (v < 5 && !conMoneda) continue;
      if (v > 20000) continue;
      const resto = l.slice(fin).trim();
      if (!conMoneda && v < 10 && /^[A-Za-zÁÉÍÓÚÑáéíóúñ]/.test(resto) && out.length === 0 && !/^(c[oó]rdobas?|pesos)/i.test(resto)) continue;   // «combo 2 personas»
      out.push({ v, ini, fin });
    }
    return out;
  }

  function parsear(texto) {
    const cats = [], extras = [];
    let cat = null, enExtras = false, ultimo = null;
    const nuevaCat = (n) => { n = tit(n).slice(0, 24); if (n.length < 2) return; cat = cats.find((c) => c.nombre.toLowerCase() === n.toLowerCase()); if (!cat) { cat = { nombre: n, platos: [] }; cats.push(cat); } ultimo = null; };
    String(texto || "").split(/\r?\n/).forEach((crudo) => {
      let l = crudo.replace(/1\/2/g, "media").replace(/1\/4/g, "cuarto").replace(/[.·…_]{2,}/g, " ").replace(/\s+/g, " ").trim();
      if (l.length < 2 || !/[A-Za-zÁÉÍÓÚÑáéíóúñ0-9]/.test(l)) return;
      if (RE_RUIDO.test(l) || (l.match(/\d/g) || []).length >= 7) return;   // teléfonos, direcciones, redes
      const ps = precios(l);
      if (ps.length) {
        let nombre = limpiar(l.slice(0, ps[0].ini).replace(/(C\$|\$|NIO)\s*$/i, ""));
        const variantes = []; let precio = ps[0].v, dudoso = false;
        if (ps.length >= 2) {
          /* «Nombre Etiqueta1 p1 Etiqueta2 p2»: las etiquetas conocidas (media, libra, grande…) son tamaños */
          const etiquetas = [];
          const ult = nombre.split(" "); const e0 = ult[ult.length - 1];
          const tomar = (t) => limpiar(t).replace(/(C\$|\$|NIO)\s*$/i, "").trim();
          for (let i = 1; i < ps.length; i++) etiquetas.push(tomar(l.slice(ps[i - 1].fin, ps[i].ini)));
          const validas = etiquetas.every((e) => e && e.split(" ").length <= 3 && e.split(" ").some((w) => SIZE.test(w)));
          if (validas) {
            let e0txt = "";
            if (SIZE.test(e0) && ult.length > 1) { e0txt = e0; nombre = ult.slice(0, -1).join(" "); }
            else if (ult.length > 2 && SIZE.test(ult[ult.length - 2])) { e0txt = ult.slice(-2).join(" "); nombre = ult.slice(0, -2).join(" "); }
            variantes.push({ n: tit(e0txt || "Normal").slice(0, 24), p: ps[0].v });
            etiquetas.forEach((e, i) => variantes.push({ n: tit(e).slice(0, 24), p: ps[i + 1].v }));
            precio = Math.min(...variantes.map((v) => v.p));
          } else dudoso = true;   // varios precios sin etiquetas claras: se deja el primero y se avisa
        }
        nombre = tit(nombre).slice(0, 60);
        if (nombre.length < 2) return;
        if (enExtras) { if (extras.length < 8 && !extras.some((x) => x.n.toLowerCase() === nombre.slice(0, 24).toLowerCase())) extras.push({ n: nombre.slice(0, 24), p: precio }); return; }
        if (!cat) nuevaCat("Platos");
        if (cat.platos.some((x) => x.nombre.toLowerCase() === nombre.toLowerCase())) return;
        ultimo = { nombre, precio, desc: "", variantes: variantes.slice(0, 6), dudoso };
        cat.platos.push(ultimo);
        return;
      }
      /* Sin precio: descripción del plato anterior, o título de categoría */
      const palabras = l.split(" ").length;
      const letras = l.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ]/g, ""), mayus = letras.length >= 3 && letras === letras.toUpperCase();
      if (ultimo && !mayus && (RE_DESC.test(l) || /^[a-záéíóúñ]/.test(l) || palabras > 4)) {
        ultimo.desc = (ultimo.desc ? ultimo.desc + " " : "") + limpiar(l);
        ultimo.desc = ultimo.desc.slice(0, 160); return;
      }
      if (palabras > 5 || l.length > 40) return;   // frase suelta: no es categoría
      enExtras = RE_EXTRAS.test(l);
      if (enExtras) { cat = null; ultimo = null; return; }
      nuevaCat(l);
    });
    return { cats: cats.filter((c) => c.platos.length), extras };
  }

  /* ---------- OCR ---------- */
  function cargarTesseract() {
    if (window.Tesseract) return Promise.resolve();
    return new Promise((ok, no) => {
      const s = document.createElement("script");
      s.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
      s.onload = ok; s.onerror = () => no(new Error("No se pudo cargar el lector de texto. Revisa tu internet."));
      document.head.appendChild(s);
    });
  }
  /* Foto → lienzo en grises con contraste, lado largo entre 1600 y 2400 px (lo que mejor lee el OCR) */
  function prepararImagen(file) {
    return new Promise((res, rej) => {
      const img = new Image(), url = URL.createObjectURL(file);
      img.onload = () => {
        const lado = Math.max(img.width, img.height), k = Math.max(1600 / lado, Math.min(1, 2400 / lado));
        const c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
        const d = g.getImageData(0, 0, c.width, c.height), px = d.data; let mn = 255, mx = 0;
        for (let i = 0; i < px.length; i += 4) { const y = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000; px[i] = y; if (y < mn) mn = y; if (y > mx) mx = y; }
        const r = Math.max(40, mx - mn);
        for (let i = 0; i < px.length; i += 4) { const v = Math.max(0, Math.min(255, ((px[i] - mn) * 255) / r)); px[i] = px[i + 1] = px[i + 2] = v; }
        g.putImageData(d, 0, 0); res(c);
      };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error("No se pudo leer la foto.")); };
      img.src = url;
    });
  }

  /* ---------- Interfaz ---------- */
  function abrir(ctx) {
    const { db, mid, getMenu, listaCats, TS, toast, modal, cerrarModal, esc } = ctx;
    const $ = (id) => document.getElementById(id);
    const msg = (t, tipo) => { const e = $("msMsg"); e.textContent = t || ""; e.className = "estado" + (tipo ? " " + tipo : "") + (t ? "" : " oculto"); };
    const norm = (s) => String(s || "").toLowerCase().trim();
    let res = { cats: [], extras: [] };
    modal(`<h2>📷 Escanear menú</h2>
      <p class="ayuda">Foto clara y de frente, con buena luz. Si el menú es largo o tiene columnas, toma una foto por parte: puedes agregar varias.</p>
      <div id="msProg" class="estado oculto" role="status"></div>
      <div class="acciones-fila"><button id="msFoto" class="primario" type="button">📷 Elegir foto del menú</button></div>
      <input id="msFile" type="file" accept="image/*" hidden>
      <div id="msRev" class="oculto">
        <details style="margin:8px 0"><summary style="font-weight:800">Texto leído (corrígelo si hace falta)</summary>
          <textarea id="msTxt" rows="7" style="width:100%;box-sizing:border-box"></textarea>
          <button id="msRe" class="mini" type="button">↻ Analizar otra vez</button></details>
        <div id="msLista"></div>
        <label id="msExtrasCaja" class="oculto" style="display:flex;gap:8px;align-items:flex-start;margin:8px 0;font-weight:700"><input id="msExtras" type="checkbox" checked style="width:auto;margin-top:3px"><span id="msExtrasTxt"></span></label>
      </div>
      <div id="msMsg" class="estado oculto" role="alert"></div>
      <button id="msOk" class="primario oculto" type="button">Crear menú</button>
      <button id="msNo" class="oscuro" type="button">Cancelar</button>`);
    $("msNo").onclick = cerrarModal;
    $("msFoto").onclick = () => $("msFile").click();
    const existe = (cat, nom) => Object.values(getMenu() || {}).some((p) => p && norm(p.cat) === norm(cat) && norm(p.nombre) === norm(nom));
    const opcTxt = (a) => (a || []).map((v) => v.n + " = " + v.p).join("; ");

    function pintar() {
      const L = $("msLista"); L.textContent = "";
      res.cats.forEach((c, ci) => {
        const caja = document.createElement("div"); caja.dataset.ci = ci; caja.style.cssText = "border:1.5px solid #cfd8dc;border-radius:12px;padding:8px;margin:8px 0";
        caja.innerHTML = `<div style="display:flex;gap:6px;margin-bottom:6px"><input class="ms-cn" maxlength="24" value="${esc(c.nombre)}" style="flex:1;font-weight:800"><button class="mini peligro" type="button" data-delc="${ci}" aria-label="Quitar categoría">🗑</button></div>`;
        c.platos.forEach((p, pi) => {
          const dup = existe(c.nombre, p.nombre), f = document.createElement("div"); f.dataset.pi = pi;
          f.style.cssText = "display:grid;grid-template-columns:auto 1fr 84px;gap:6px;align-items:center;margin:4px 0;padding-top:6px;border-top:1px solid #eee";
          f.innerHTML = `<input class="ms-ck" type="checkbox" ${dup ? "" : "checked"} style="width:auto"><input class="ms-n" maxlength="60" value="${esc(p.nombre)}"><input class="ms-p" type="number" inputmode="decimal" min="0" step="0.01" value="${esc(p.precio)}">
            <span></span><input class="ms-d" maxlength="160" value="${esc(p.desc)}" placeholder="Descripción / acompañamientos" style="grid-column:2/4;font-size:12.5px">
            ${p.variantes.length ? `<span></span><input class="ms-v" value="${esc(opcTxt(p.variantes))}" style="grid-column:2/4;font-size:12.5px" title="Tamaños: Nombre = precio; Nombre = precio">` : ""}
            ${p.dudoso || dup ? `<span></span><small style="grid-column:2/4;color:#B45309">${dup ? "Ya existe en tu menú (desmarcado)." : "⚠️ Había varios precios: revisa."}</small>` : ""}`;
          caja.appendChild(f);
        });
        L.appendChild(caja);
      });
      const n = res.cats.reduce((a, c) => a + c.platos.length, 0);
      $("msExtrasCaja").classList.toggle("oculto", !res.extras.length);
      $("msExtrasTxt").textContent = "Poner como adicionales opcionales en los platos: " + res.extras.map((x) => x.n + " +" + x.p).join(", ");
      $("msOk").classList.toggle("oculto", !n);
      $("msOk").textContent = "✅ Crear " + n + " plato" + (n === 1 ? "" : "s");
      if (!n) msg("No encontré platos con precio. Revisa el texto leído o prueba con otra foto.", "error"); else msg("");
    }
    /* lo editado en pantalla vuelve al modelo antes de borrar un renglón */
    function leerPantalla() {
      const cs = $("msLista").querySelectorAll("[data-ci]"), out = [];
      cs.forEach((caja) => {
        const ci = Number(caja.dataset.ci), base = res.cats[ci]; if (!base) return;
        const nueva = { nombre: caja.querySelector(".ms-cn").value.trim(), platos: [] };
        caja.querySelectorAll("[data-pi]").forEach((f) => {
          const p = base.platos[Number(f.dataset.pi)]; if (!p) return;
          nueva.platos.push({ ...p, _ok: f.querySelector(".ms-ck").checked, nombre: f.querySelector(".ms-n").value.trim(), precio: parseFloat(f.querySelector(".ms-p").value), desc: f.querySelector(".ms-d").value.trim(), _v: f.querySelector(".ms-v") ? f.querySelector(".ms-v").value : null });
        });
        out.push(nueva);
      });
      return out;
    }
    $("msLista").onclick = (e) => {
      const b = e.target.closest("[data-delc]"); if (!b) return;
      const cs = leerPantalla(); cs.splice(Number(b.dataset.delc), 1);
      res.cats = cs.map((c) => ({ nombre: c.nombre, platos: c.platos.map((p) => ({ nombre: p.nombre, precio: p.precio, desc: p.desc, variantes: p._v ? leerVar(p._v) : [], dudoso: p.dudoso })) })); pintar();
    };
    function leerVar(t) {
      return String(t || "").split(/[;\n]/).map((x) => x.trim().match(/^(.{1,24}?)\s*[=:]\s*\+?\s*(\d+(?:[.,]\d+)?)$/)).filter(Boolean).slice(0, 6).map((m) => ({ n: m[1].trim(), p: num(m[2]) }));
    }
    const analizar = () => { res = parsear($("msTxt").value); $("msRev").classList.remove("oculto"); pintar(); };
    $("msRe").onclick = analizar;

    $("msFile").onchange = async (e) => {
      const f = e.target.files && e.target.files[0]; e.target.value = ""; if (!f) return;
      const pr = $("msProg"); $("msFoto").disabled = true; msg("");
      const prog = (t) => { pr.textContent = t; pr.className = "estado ok"; };
      try {
        prog("Preparando la foto…"); const lienzo = await prepararImagen(f);
        prog("Cargando el lector de texto (la primera vez tarda un poco)…"); await cargarTesseract();
        const r = await window.Tesseract.recognize(lienzo, "spa", { logger: (m) => { if (m && m.status) prog((m.status === "recognizing text" ? "Leyendo el menú… " : "Preparando idioma… ") + Math.round((m.progress || 0) * 100) + "%"); } });
        const t = String((r && r.data && r.data.text) || "").trim();
        if (t.length < 8) throw new Error("No pude leer texto en la foto. Prueba con más luz y de frente.");
        $("msTxt").value = ($("msTxt").value.trim() ? $("msTxt").value.trim() + "\n" : "") + t;
        pr.className = "estado oculto"; $("msFoto").textContent = "📷 Agregar otra foto"; analizar();
      } catch (err) { pr.className = "estado oculto"; msg(err.message || String(err), "error"); }
      finally { $("msFoto").disabled = false; }
    };

    $("msOk").onclick = async () => {
      const cs = leerPantalla(), hechos = [], catsNuevas = [], extrasOn = $("msExtras").checked && res.extras.length;
      for (const c of cs) {
        if (c.nombre.length < 2) return msg("Una categoría no tiene nombre.", "error");
        for (const p of c.platos) {
          if (!p._ok) continue;
          if (p.nombre.length < 2) return msg("Hay un plato sin nombre en «" + c.nombre + "».", "error");
          if (!(p.precio >= 0) || p.precio > 100000) return msg("Revisa el precio de «" + p.nombre + "».", "error");
          const variantes = p._v != null ? leerVar(p._v) : [];
          if (p._v && p._v.trim() && !variantes.length) return msg("Tamaños de «" + p.nombre + "»: usa «Nombre = precio; Nombre = precio».", "error");
          const bebida = /(beb|refresc|jugo|postre|licor|cerve|helado)/i.test(c.nombre);
          hechos.push({ cat: c.nombre.slice(0, 24), nombre: p.nombre.slice(0, 60), desc: p.desc.slice(0, 160), precio: Math.round(p.precio * 100) / 100, variantes, extras: extrasOn && !bebida ? res.extras.slice(0, 8) : [] });
        }
      }
      if (!hechos.length) return msg("No hay platos marcados.", "error");
      if (hechos.length > 150) return msg("Son demasiados platos de una vez (máximo 150). Quita algunos.", "error");
      $("msOk").disabled = true; msg("Creando el menú…", "ok");
      try {
        const upd = {}, base = Date.now(), raiz = "menus/" + mid() + "/";
        hechos.forEach((h, i) => {
          const k = db.ref(raiz).push().key;
          const d = { nombre: h.nombre, precio: h.precio, cat: h.cat, activo: true, orden: base + i, creado: TS, actualizado: TS };
          if (h.desc) d.desc = h.desc; if (h.variantes.length) d.variantes = h.variantes; if (h.extras.length) d.extras = h.extras;
          upd[raiz + k] = d;
        });
        const lista = listaCats().slice();
        hechos.forEach((h) => { if (!lista.some((c) => norm(c) === norm(h.cat))) lista.push(h.cat); });
        upd["menusCats/" + mid()] = lista.slice(0, 30);
        await db.ref().update(upd);
        cerrarModal(); toast("✅ " + hechos.length + " platos creados. Revísalos y agrega las fotos.");
      } catch (err) { $("msOk").disabled = false; msg("No se pudo crear: " + (err.code || err.message), "error"); }
    };
  }
  window.MenuScan = { abrir, parsear };
})();
