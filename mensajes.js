// «Escribir a todos»: un solo mensaje para muchos clientes (Clientes, solo admin).
// WhatsApp no deja que una página mande mensajes sola: se abre el chat de cada cliente con el mensaje ya escrito
// y la persona toca enviar. Aquí se guarda a quién ya se le mandó, para seguir otro día donde se quedó.
window.MENSAJES = (() => {
  "use strict";
  const tel10 = (t) => String(t || "").replace(/\D/g, "").slice(-10);
  const cuantos = (n) => `${n} ${n === 1 ? "cliente" : "clientes"}`;
  const GRUPOS = { todos: ["Todos", () => true], frecuentes: ["Frecuentes (3 visitas o más)", (c) => c.visitas >= 3], ausentes: ["Los que no han vuelto en 30 días", (c, dias) => c.visitas > 0 && dias(c) > 30] };

  // «{nombre}» se cambia por el nombre de cada quien. A quien quedó guardado como «Cliente» se le escribe sin nombre.
  function personal(texto, nombre) {
    const n = String(nombre || "").trim().split(/\s+/)[0];
    return !n || /^(cliente|sin|walk)$/i.test(n) ? texto.replace(/[ \t]*\{nombre\}/gi, "") : texto.replace(/\{nombre\}/gi, () => n);
  }

  function montar({ boton, clientes, dias, enlace, negocio, toast }) {
    const clave = () => "msj-todos-" + negocio();
    const lee = () => { try { return JSON.parse(localStorage.getItem(clave())) || null; } catch { return null; } };
    const guarda = (x) => { try { x ? localStorage.setItem(clave(), JSON.stringify(x)) : localStorage.removeItem(clave()); } catch {} };
    const css = document.createElement("style");
    css.textContent = `#dlgMsj textarea { width: 100%; min-height: 130px; resize: vertical; } #dlgMsj .mj-ay { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0 14px; } #dlgMsj .mj-ay button { min-height: 40px; }
      #dlgMsj .mj-ver { margin: 6px 0 14px; padding: 12px 14px; border: 1px solid rgba(128,128,128,.32); border-radius: 10px; white-space: pre-wrap; overflow-wrap: anywhere; font-size: .9375rem; line-height: 1.45; max-height: 210px; overflow: auto; }
      #dlgMsj .mj-barra { height: 6px; margin: 12px 0 16px; border-radius: 6px; background: rgba(128,128,128,.25); overflow: hidden; } #dlgMsj .mj-barra i { display: block; height: 100%; background: var(--tint); }
      #dlgMsj .mj-quien { margin: 0; text-align: center; font-size: 1.375rem; font-weight: 700; overflow-wrap: anywhere; } #dlgMsj p.small { margin: 6px 0; } #dlgMsj button.big { width: 100%; margin-top: 8px; } #dlgMsj .fila { margin-top: 8px; }`;
    document.head.append(css);
    const d = document.createElement("dialog"); d.id = "dlgMsj"; d.setAttribute("aria-labelledby", "mjTitulo"); document.body.append(d);
    const q = (s) => d.querySelector(s);

    const lista = (grupo) => {
      const vistos = new Set();
      return clientes().filter((c) => { const t = tel10(c.telefono); if (t.length !== 10 || vistos.has(t) || !GRUPOS[grupo][1](c, dias)) return false; vistos.add(t); return true; })
        .sort((a, b) => String(b.ultima_visita).localeCompare(String(a.ultima_visita)));
    };

    function escribir(previo = {}) {
      d.innerHTML = `<h2 id="mjTitulo">Escribir a todos</h2>
        <label>¿A quién?<select id="mjGrupo">${Object.entries(GRUPOS).map(([k, [t]]) => `<option value="${k}">${t}: ${lista(k).length}</option>`).join("")}</select></label>
        <label style="display:block;margin-top:12px">Tu mensaje<textarea id="mjTexto" maxlength="1000" placeholder="Hola {nombre}, el 1 de enero no abrimos. Te esperamos el día 2."></textarea></label>
        <div class="mj-ay"><button type="button" data-pon="{nombre}">Poner su nombre</button><button type="button" data-pon="${enlace().replace(/"/g, "&quot;")}">Poner enlace para citas</button></div>
        <div id="mjVista" hidden><b class="small">Así le llega</b><div class="mj-ver"></div></div>
        <p class="muted small">WhatsApp pide enviarlos uno por uno: se abre cada chat con tu mensaje ya escrito y tú solo tocas enviar.</p>
        <div class="fila"><button type="button" data-a="cerrar">Cancelar</button><button type="button" class="primary" data-a="empezar" disabled>Continuar</button></div>`;
      const t = q("#mjTexto"), g = q("#mjGrupo"); t.value = previo.texto || ""; if (previo.grupo) g.value = previo.grupo;
      const ver = () => {
        const l = lista(g.value), hay = !!t.value.trim();
        q("#mjVista").hidden = !hay || !l.length; if (l.length) q(".mj-ver").textContent = personal(t.value.trim(), l[0].nombre);
        const b = q("[data-a=empezar]"); b.disabled = !hay || !l.length; b.textContent = l.length ? `Continuar con ${cuantos(l.length)}` : "No hay clientes con teléfono";
      };
      t.oninput = g.onchange = ver; ver();
      d.onclick = (e) => {
        const b = e.target.closest("button"); if (!b) return;
        if (b.dataset.pon) { const p = t.selectionStart, antes = t.value.slice(0, p), pon = (antes && !/\s$/.test(antes) ? " " : "") + b.dataset.pon; t.setRangeText(pon, p, t.selectionEnd, "end"); t.focus(); ver(); }
        else if (b.dataset.a === "cerrar") d.close();
        else if (b.dataset.a === "empezar") { const x = { texto: t.value.trim(), grupo: g.value, hechos: [], saltados: [] }; guarda(x); enviar(x); }
      };
      t.focus();
    }

    function enviar(x) {
      const l = lista(x.grupo), pasados = new Set([...x.hechos, ...x.saltados]), faltan = l.filter((c) => !pasados.has(tel10(c.telefono)));
      const c = faltan[0], total = x.hechos.length + x.saltados.length + faltan.length;
      if (!c) {
        d.innerHTML = `<h2 id="mjTitulo">Terminaste</h2><p class="mj-quien"></p><div class="mj-barra"><i style="width:100%"></i></div>
          <button type="button" class="big primary" data-a="fin">Listo</button>${x.hechos.length ? `<button type="button" class="big" data-a="atras">El último no se envió</button>` : ""}`;
        q(".mj-quien").textContent = `Le escribiste a ${cuantos(x.hechos.length)}`;
      } else {
        const url = `https://api.whatsapp.com/send?phone=52${tel10(c.telefono)}&text=${encodeURIComponent(personal(x.texto, c.nombre))}`;
        d.innerHTML = `<h2 id="mjTitulo">Llevas ${x.hechos.length}, faltan ${faltan.length}</h2><div class="mj-barra"><i style="width:${Math.round((total - faltan.length) / total * 100)}%"></i></div>
          <p class="mj-quien"></p><div class="mj-ver"></div>
          <button type="button" class="big primary" data-a="abrir">Abrir su WhatsApp</button>
          <div class="fila"><button type="button" data-a="saltar">Saltar</button>${x.hechos.length ? `<button type="button" data-a="atras">El anterior no se envió</button>` : ""}</div>
          <p class="muted small">Envía el mensaje en WhatsApp y regresa aquí: ya estará el siguiente. Mejor mándalos poco a poco; si WhatsApp ve muchos seguidos puede bloquear tu número.</p>
          <div class="fila"><button type="button" data-a="otro">Cambiar mensaje</button><button type="button" data-a="cerrar">Seguir después</button></div>`;
        q(".mj-quien").textContent = c.nombre; q(".mj-ver").textContent = personal(x.texto, c.nombre);
        d.onclick = null; q("[data-a=abrir]").dataset.url = url;
      }
      d.onclick = (e) => {
        const b = e.target.closest("button"), a = b?.dataset.a; if (!a) return;
        if (a === "cerrar") { d.close(); return toast("Guardado. Con «Escribir a todos» sigues donde te quedaste"); }
        if (a === "fin") { guarda(null); return d.close(); }
        if (a === "otro") { if (!x.hechos.length || confirm("¿Cambiar el mensaje? Se empieza otra vez con todos.")) escribir(x); return; }
        if (a === "abrir") { window.open(b.dataset.url, "whatsapp-todos"); x.hechos.push(tel10(c.telefono)); }   // siempre la misma pestaña
        if (a === "saltar") x.saltados.push(tel10(c.telefono));
        if (a === "atras") x.hechos.pop();
        guarda(x); enviar(x);
      };
      (q("[data-a=abrir]") || q("[data-a=fin]")).focus();
    }

    boton.onclick = () => { const x = lee(); d.showModal(); if (x?.texto && GRUPOS[x.grupo] && (x.hechos.length || x.saltados.length)) enviar(x); else escribir(x || {}); };
  }
  return { montar, personal };
})();
