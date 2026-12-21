// =========================================================
//  Lo que comparten las páginas del cliente (26_en_linea.sql):
//  - EnLinea.pago():    cuadro para pagar el anticipo o el pedido
//  - EnLinea.opinion(): estrellas y comentario al terminar la visita
//  - Conteo de visitas a la página (un número al azar por celular, sin datos personales)
//  Va después de sucursales.js. Si aún no se ejecuta 26_en_linea.sql, no se ve nada.
// =========================================================
window.EnLinea = (() => {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const peso = (n) => Number(n).toLocaleString("es-MX", { style: "currency", currency: "MXN", minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 });
  let _db = null;
  const db = () => (_db ||= SUC.cliente());
  const rpc = async (f, p) => { try { const { data, error } = await db().rpc(f, p); return error ? { error } : { data }; } catch (error) { return { error }; } };
  const estrellas = (n) => `<span class="el-est" role="img" aria-label="${n} de 5 estrellas">${"★".repeat(n)}<i>${"★".repeat(5 - n)}</i></span>`;

  const css = document.createElement("style");
  css.textContent = `
    .el-caja { margin: 12px 0; padding: 20px 16px; background: #fff; color: #0a0a0a; border: 1px solid #0a0a0a; font-size: .9375rem; line-height: 1.45; text-align: left; }
    .el-caja h3 { margin: 0 0 6px; font: 600 1.25rem/1.15 "Jost", "Futura", system-ui, sans-serif; }
    .el-caja p { margin: 0 0 12px; } .el-caja p:last-child { margin-bottom: 0; }
    .el-caja .el-gris { color: #5c5b58; font-size: .8125rem; }
    .el-caja.el-bien { border-color: #1f8f4a; } .el-caja.el-bien h3 { color: #17703a; }
    .el-btn { display: flex; align-items: center; justify-content: center; box-sizing: border-box; width: 100%; min-height: 50px; padding: 12px 16px; margin: 0 0 12px; border: 1px solid #0a0a0a; border-radius: 0;
      background: #0a0a0a; color: #fff; font: 600 .9375rem/1.2 "Inter", system-ui, sans-serif; text-decoration: none; cursor: pointer; }
    .el-btn.el-linea { background: #fff; color: #0a0a0a; } .el-btn:disabled { opacity: .5; cursor: default; }
    .el-btn:focus-visible, .el-copiar:focus-visible, .el-estrellas input:focus-visible + label { outline: 2px solid #0a0a0a; outline-offset: 2px; }
    .el-dato { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 10px 0; border-bottom: 1px solid rgba(10,10,10,.14); }
    .el-dato span { color: #5c5b58; } .el-dato b { text-align: right; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
    .el-copiar { min-height: 44px; padding: 0 12px; margin: -8px 0; border: 0; background: none; color: #0a0a0a; font: 600 .875rem "Inter", system-ui, sans-serif; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
    .el-caja label.el-l { display: block; margin: 14px 0 6px; font-weight: 600; font-size: .875rem; color: #0a0a0a; }
    .el-caja input[type=text], .el-caja textarea { box-sizing: border-box; width: 100%; padding: 12px; margin: 0 0 12px; border: 1px solid rgba(10,10,10,.35); border-radius: 0; background: #fff; color: #0a0a0a; font: 16px/1.4 "Inter", system-ui, sans-serif; }
    .el-error { color: #b3261e; font-size: .875rem; } .el-error:empty { display: none; }
    .el-est { color: #0a0a0a; letter-spacing: .08em; white-space: nowrap; } .el-est i { color: rgba(10,10,10,.2); font-style: normal; }
    .el-estrellas { display: flex; flex-direction: row-reverse; justify-content: flex-end; margin: 0 0 8px; border: 0; padding: 0; }
    .el-estrellas input { position: absolute; opacity: 0; width: 1px; height: 1px; }
    .el-estrellas label { width: 48px; height: 48px; display: grid; place-items: center; margin: 0; font-size: 2rem; line-height: 1; color: rgba(10,10,10,.2); cursor: pointer; }
    .el-estrellas input:checked ~ label, .el-estrellas label:hover, .el-estrellas label:hover ~ label { color: #0a0a0a; }`;
  document.head.appendChild(css);

  // ---------- Pago ----------
  const pagoDe = async (token) => (await rpc("pago_publico", { p_token: token })).data || null;
  // Al volver de Mercado Pago: se le pregunta directo, por si su aviso tarda unos segundos
  async function revisar(token) {
    for (let i = 0; i < 4; i++) {
      try { const { data } = await db().functions.invoke("pagos", { body: { accion: "revisar", token } }); if (data?.estado === "pagado") return true; } catch {}
      await new Promise((ok) => setTimeout(ok, 2000));
    }
    return false;
  }
  const limite = (iso) => {
    const d = new Date(iso), z = { timeZone: "America/Mexico_City" }, dia = (x) => x.toLocaleDateString("es-MX", z);
    const hora = d.toLocaleTimeString("es-MX", { ...z, hour: "numeric", minute: "2-digit", hour12: true });
    return dia(d) === dia(new Date()) ? `las ${hora}` : `el ${d.toLocaleDateString("es-MX", { ...z, weekday: "long", day: "numeric", month: "long" })} a las ${hora}`;
  };
  let reloj = null, revisionPago = 0;

  // cont: dónde se pinta · de: «cita» o «pedido» · cancelado: la cita o el pedido ya no sigue
  function pago(cont, token, g, { de = "cita", cancelado = false, nombre = "", alCambiar } = {}) {
    const revision = ++revisionPago;
    clearTimeout(reloj);
    cont.innerHTML = "";
    if (!g || g.estado === "cancelado") return;
    const cosa = g.tipo === "anticipo" ? "anticipo" : "pago", resta = Math.max(0, g.total - g.monto);
    const politica = g.politica ? `<p class="el-gris">${esc(g.politica)}</p>` : "";
    const caja = (html, clase = "") => (cont.innerHTML = `<div class="el-caja ${clase}">${html}</div>`);

    if (g.estado === "pagado") {
      caja(cancelado ? `<h3>Ya habías pagado ${peso(g.monto)}</h3><p>Escríbele a la barbería para tu devolución o para cambiar la fecha.</p>${politica}`
        : `<h3>✓ Recibimos tu ${cosa} de ${peso(g.monto)}</h3><p>${resta ? `Al terminar pagas los ${peso(resta)} que faltan.` : "Ya no tienes que pagar nada más."}</p>`, cancelado ? "" : "el-bien");
    } else if (g.estado === "devuelto") {
      caja(`<h3>Te devolvimos ${peso(g.monto)}</h3><p>Puede tardar unos días en verse en tu cuenta.</p>`);
    } else if (g.estado === "vencido") {
      caja(`<h3>Se acabó el tiempo para pagar</h3><p>${de === "cita" ? "El lugar se liberó. Puedes agendar otra vez." : "El pedido se canceló. Puedes hacerlo otra vez."} Si sí pagaste, escríbenos.</p>`);
    } else if (cancelado) {
      return;
    } else if (g.estado === "por_confirmar") {
      caja(`<h3>Estamos revisando tu transferencia</h3><p>${de === "cita" ? "Tu lugar sigue apartado." : "Tu pedido sigue apartado."} Aquí mismo verás cuando la confirmemos.</p>`);
    } else {
      const c = g.cuenta;
      caja(`<h3>Falta tu ${cosa} de ${peso(g.monto)}</h3>
        <p>Paga antes de <b>${esc(limite(g.vence_en))}</b> para no perder ${de === "cita" ? "tu lugar" : "tu pedido"}.${resta ? ` Los otros ${peso(resta)} los pagas al terminar.` : ""}</p>
        ${g.tarjeta ? `<button type="button" class="el-btn" data-el="tarjeta">Pagar con tarjeta</button><p class="el-gris">Pagas en Mercado Pago. Nosotros no vemos los datos de tu tarjeta.</p>` : ""}
        ${c ? `${g.tarjeta ? "<p><b>O por transferencia:</b></p>" : "<p><b>Haz una transferencia a esta cuenta:</b></p>"}
          <div>${c.banco ? `<div class="el-dato"><span>Banco</span><b>${esc(c.banco)}</b></div>` : ""}
          <div class="el-dato"><span>A nombre de</span><b>${esc(c.titular)}</b></div>
          <div class="el-dato"><span>${c.clabe.length === 18 ? "CLABE" : "Tarjeta"}</span><b>${esc(c.clabe)}</b><button type="button" class="el-copiar" data-el="copiar">Copiar</button></div>
          <div class="el-dato"><span>Monto</span><b>${peso(g.monto)}</b></div>
          ${nombre ? `<div class="el-dato"><span>Concepto</span><b>${esc(nombre)}</b></div>` : ""}</div>
          <label class="el-l" for="elRef">Referencia o folio (opcional)</label>
          <input type="text" id="elRef" maxlength="60" autocomplete="off">
          <button type="button" class="el-btn el-linea" data-el="transferi">Ya hice la transferencia</button>` : ""}
        ${!g.tarjeta && !c ? "<p>Escríbele a la barbería para pagar.</p>" : ""}
        <div class="el-error" role="alert"></div>${politica}`);
      const err = cont.querySelector(".el-error"), btn = (x) => cont.querySelector(`[data-el="${x}"]`);
      if (btn("tarjeta")) btn("tarjeta").onclick = async (e) => {
        const b = e.currentTarget; b.disabled = true; b.textContent = "Abriendo Mercado Pago…"; err.textContent = "";
        let url = null, m = "";
        try {
          const { data, error } = await db().functions.invoke("pagos", { body: { accion: "crear", token } });
          url = data?.url;
          if (error) m = (await error.context?.json?.().catch(() => null))?.error || "";
        } catch {}
        if (url && /^https:\/\/([a-z0-9-]+\.)*mercadopago\.com(\.mx)?\//.test(url)) { location.href = url; return; }
        b.disabled = false; b.textContent = "Pagar con tarjeta";
        err.textContent = m || "No se pudo abrir el pago. Revisa tu conexión e inténtalo otra vez.";
      };
      if (btn("copiar")) btn("copiar").onclick = async (e) => {
        const b = e.currentTarget;
        try { await navigator.clipboard.writeText(c.clabe); b.textContent = "Copiada"; setTimeout(() => (b.textContent = "Copiar"), 1800); }
        catch { prompt("Copia el número:", c.clabe); }
      };
      if (btn("transferi")) btn("transferi").onclick = async (e) => {
        const b = e.currentTarget; b.disabled = true; err.textContent = "";
        const { data, error } = await rpc("avisar_transferencia", { p_token: token, p_referencia: cont.querySelector("#elRef").value });
        if (error) { b.disabled = false; err.textContent = "No se pudo avisar. Revisa tu conexión e inténtalo otra vez."; return; }
        if (!data) err.textContent = "Este pago ya cambió.";
        alCambiar?.();
      };
    }
    // Mientras falte algo, se revisa solo. Solo se vuelve a pintar si cambió, para no borrar lo que escribe.
    if (!["pendiente", "por_confirmar"].includes(g.estado)) return;
    const otra = () => { reloj = setTimeout(async () => {
      if (revision !== revisionPago || !cont.isConnected) return;
      const n = document.hidden ? null : await pagoDe(token);
      if (revision !== revisionPago) return;
      if (n && n.estado !== g.estado) alCambiar?.(); else otra();
    }, 15000); };
    otra();
  }

  // ---------- Opinión ----------
  let opinionDe = null;
  async function opinion(cont, token) {
    if (!cont || !token || (opinionDe === token && cont.hasChildNodes())) return;
    opinionDe = token;
    const { data: o } = await rpc("mi_opinion", { p_token: token });
    if (opinionDe !== token) return;
    if (!o) { opinionDe = null; cont.innerHTML = ""; return; }
    const hecha = () => {
      cont.innerHTML = `<div class="el-caja"><h3>Gracias por tu opinión</h3><p>${estrellas(o.estrellas)}</p>${o.comentario ? `<p>${esc(o.comentario)}</p>` : ""}<button type="button" class="el-copiar" style="padding-left:0">Cambiarla</button></div>`;
      cont.querySelector("button").onclick = forma;
    };
    const forma = () => {
      cont.innerHTML = `<form class="el-caja" novalidate><h3>¿Cómo quedó tu corte${o.barbero ? ` con ${esc(o.barbero)}` : ""}?</h3>
        <fieldset class="el-estrellas" aria-label="Estrellas">${[5, 4, 3, 2, 1].map((n) => `<input type="radio" name="elEst" id="elE${n}" value="${n}"${o.estrellas === n ? " checked" : ""}><label for="elE${n}" aria-label="${n} ${n === 1 ? "estrella" : "estrellas"}">★</label>`).join("")}</fieldset>
        <label class="el-l" for="elCom">Comentario (opcional)</label>
        <textarea id="elCom" rows="3" maxlength="500">${esc(o.comentario || "")}</textarea>
        <button class="el-btn" style="margin-bottom:8px">Enviar opinión</button>
        <div class="el-error" role="alert"></div><p class="el-gris">Se publica en la página con tu primer nombre.</p></form>`;
      cont.querySelector("form").onsubmit = async (e) => {
        e.preventDefault();
        const n = Number(cont.querySelector("input:checked")?.value), txt = cont.querySelector("#elCom").value.trim(), err = cont.querySelector(".el-error"), b = cont.querySelector(".el-btn");
        if (!n) { err.textContent = "Elige de 1 a 5 estrellas."; return; }
        b.disabled = true;
        const { error } = await rpc("dejar_opinion", { p_token: token, p_estrellas: n, p_comentario: txt });
        if (error) { b.disabled = false; err.textContent = "No se pudo enviar. Inténtalo otra vez."; return; }
        Object.assign(o, { estrellas: n, comentario: txt }); hecha();
      };
    };
    o.estrellas ? hecha() : forma();
  }

  // ---------- Visitas a la página (no cuenta los celulares del equipo) ----------
  (async () => {
    try {
      if (navigator.webdriver || localStorage.getItem("equipo")) return;
      const pag = { index: "inicio", "": "inicio", cita: "cita", turno: "turno", tienda: "tienda" }[location.pathname.split("/").pop().replace(/\.html$/, "")];
      if (!pag) return;
      let v = localStorage.getItem("visitante");
      if (!v) { v = crypto.randomUUID(); localStorage.setItem("visitante", v); }
      await SUC.listo;
      await rpc("registrar_vista", { p_pagina: pag, p_visitante: v });
    } catch {}
  })();

  return { pago, pagoDe, revisar, opinion, estrellas, peso, esc, rpc };
})();
