// =========================================================
//  «Cómo llegar»: el mapa de la barbería y la ruta desde donde está el cliente,
//  sin salir de la página. El punto se pone en el panel (Ajustes → Ubicación).
//  - Llegar.montar(caja)  dibuja el mapa y los botones dentro de «caja» (portada)
//  - Llegar.abrir()       lo mismo en una ventana (cita y turno)
//  La ubicación del cliente solo se pide al tocar el botón y no se guarda.
// =========================================================
window.Llegar = (() => {
  const cfg = window.BARBERIA;   // sucursales.js le pone la dirección y el mapa de la sucursal
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // El panel guarda el punto exacto como enlace de Google Maps: …&destination=19.0433,-98.1981
  const punto = () => { const m = String(cfg.mapa || "").match(/[?&]destination=(-?\d+(?:\.\d+)?)(?:,|%2C)(-?\d+(?:\.\d+)?)/i); return m ? `${m[1]},${m[2]}` : null; };
  const destino = () => punto() || cfg.direccion || "";
  const hay = () => !!(cfg.mapa || cfg.direccion);
  const google = () => (!punto() && cfg.mapa) || "https://www.google.com/maps/dir/?api=1&destination=" + encodeURIComponent(destino());
  const waze = () => !destino() ? "" : "https://waze.com/ul?navigate=yes&" + (punto() ? "ll=" : "q=") + encodeURIComponent(destino());
  const mapa = (desde) => "https://www.google.com/maps?output=embed&hl=es&" + (desde ? `saddr=${encodeURIComponent(desde)}&daddr=` : "z=16&q=") + encodeURIComponent(destino());

  function estilos() {
    if (document.getElementById("llegar-css")) return;
    const css = document.createElement("style"); css.id = "llegar-css";
    css.textContent = `.lle iframe { display: block; box-sizing: border-box; width: 100%; height: clamp(260px, 44vh, 420px); border: 0; border-radius: 14px; background: rgba(128,128,128,.15); }
      .lle-b { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 12px; }
      .lle-b > * { box-sizing: border-box; display: flex; align-items: center; justify-content: center; min-height: 48px; margin: 0; padding: 10px 14px; border: 1px solid var(--line, rgba(128,128,128,.35)); border-radius: 999px;
        background: transparent; color: inherit; font: inherit; font-size: 1rem; font-weight: 600; letter-spacing: 0; text-align: center; text-decoration: none; text-transform: none; cursor: pointer; }
      .lle-b .lle-ruta { grid-column: 1 / -1; background: var(--text, #0a0a0a); color: var(--bg, #fff); border-color: transparent; }
      .lle-b > :active { transform: scale(.98); } .lle-b [disabled] { opacity: .6; }
      .lle-b > :focus-visible, .lle-x:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
      .lle-n { margin: 10px 0 0; font-size: .875rem; line-height: 1.4; opacity: .8; } .lle-n:empty { display: none; }
      dialog.lle-dlg.lle-dlg { box-sizing: border-box; margin: auto; width: min(560px, calc(100% - 24px)); max-width: none; max-height: 92vh; overflow: auto; border: 0; border-radius: 20px; padding: 20px; background: var(--surface, #fff); color: var(--text, #0a0a0a); }
      .lle-dlg::backdrop { background: rgba(0,0,0,.6); }
      .lle-cab { display: flex; gap: 12px; align-items: flex-start; justify-content: space-between; margin: 0 0 14px; }
      .lle-cab h2 { margin: 0; font-size: 1.25rem; line-height: 1.2; text-align: left; } .lle-cab p { margin: 4px 0 0; text-align: left; font-size: .9375rem; opacity: .8; }
      .lle-x { flex: 0 0 auto; min-width: 44px; min-height: 44px; margin: -8px -8px 0 0; border: 0; background: none; color: inherit; font: inherit; font-weight: 600; cursor: pointer; }`;
    document.head.appendChild(css);
  }

  const dondeEstoy = () => new Promise((ok, mal) => {
    if (!navigator.geolocation) return mal(new Error("sin gps"));
    navigator.geolocation.getCurrentPosition((p) => ok(`${p.coords.latitude.toFixed(5)},${p.coords.longitude.toFixed(5)}`), mal, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  });

  function montar(caja) {
    if (!caja || !hay()) return;
    const clave = google() + mapa(); if (caja.dataset.lle === clave) return;   // ya está dibujado
    caja.dataset.lle = clave; estilos(); caja.classList.add("lle");
    caja.innerHTML = `${destino() ? `<iframe title="Mapa para llegar a ${esc(cfg.nombre)}" loading="lazy" referrerpolicy="no-referrer-when-downgrade" src="${esc(mapa())}"></iframe>` : ""}
      <div class="lle-b">${destino() ? '<button type="button" class="lle-ruta">Ver la ruta desde donde estoy</button>' : ""}
        <a href="${esc(google())}" target="_blank" rel="noopener">Google Maps</a>${waze() ? `<a href="${esc(waze())}" target="_blank" rel="noopener">Waze</a>` : ""}</div>
      <p class="lle-n" role="status"></p>`;
    const b = caja.querySelector(".lle-ruta"); if (b) b.onclick = () => ruta(caja);
  }
  // Traza la ruta en el mismo mapa
  async function ruta(caja) {
    const b = caja.querySelector(".lle-ruta"), n = caja.querySelector(".lle-n"); if (!b || b.disabled) return;
    b.disabled = true; b.textContent = "Buscando dónde estás…"; n.textContent = "";
    let desde = null, falla = null;
    try { desde = await dondeEstoy(); } catch (e) { falla = e; }
    b.disabled = false; b.textContent = desde ? "Actualizar la ruta" : "Ver la ruta desde donde estoy";
    if (desde) caja.querySelector("iframe").src = mapa(desde);
    n.textContent = desde ? "Para que te vaya guiando con voz, ábrela en Google Maps o en Waze."
      : (falla?.code === 1 ? "No diste permiso de ver tu ubicación." : "No pudimos encontrar tu ubicación.") + " Abre Google Maps o Waze y te llevan desde ahí.";
  }
  function abrir() {
    if (!hay()) return;
    estilos();
    const d = document.createElement("dialog"); d.className = "lle-dlg"; d.setAttribute("aria-labelledby", "lleT");
    d.innerHTML = `<div class="lle-cab"><div><h2 id="lleT">Cómo llegar</h2>${cfg.direccion ? `<p>${esc(cfg.direccion)}</p>` : ""}</div><button type="button" class="lle-x">Cerrar</button></div><div></div>`;
    document.body.appendChild(d); montar(d.lastElementChild);
    d.querySelector(".lle-x").onclick = () => d.close();
    d.addEventListener("click", (e) => { if (e.target === d) d.close(); });
    d.addEventListener("close", () => d.remove());
    d.showModal();
  }
  return { hay, punto, google, waze, mapa, montar, ruta, abrir };
})();
