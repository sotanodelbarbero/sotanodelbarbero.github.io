// =========================================================
//  Sucursales para los clientes (index.html, cita.html, turno.html, tienda.html).
//  Va después de config.js y de supabase, y ANTES del script de la página.
//
//  - Con una sola sucursal no cambia nada de lo que se ve.
//  - Con dos o más: cada enlace lleva la suya (turno.html?s=centro). Si el
//    cliente no ha elegido, se le pregunta antes de agendar o formarse.
//  - turno.html sin «?s=» es el QR que ya está impreso en la principal.
//  - Si aún no se ejecuta supabase/24_sucursales.sql, todo sigue como antes.
// =========================================================
window.SUC = (() => {
  const cfg = window.BARBERIA;
  const base = { ...cfg };
  const params = new URLSearchParams(location.search);
  const pagina = (p) => (p.split("/").pop() || "index").replace(/\.html$/, "");
  const aqui = pagina(location.pathname);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const recordar = (v) => { try { v ? localStorage.setItem("sucursal", v) : localStorage.removeItem("sucursal"); } catch {} };
  const recordada = () => { try { return localStorage.getItem("sucursal"); } catch { return null; } };
  const valido = (v) => /^[a-z][a-z0-9-]{0,39}$/.test(v || "") ? v : null;

  const deEnlace = valido(params.get("s"));
  let slug = deEnlace || (aqui === "turno" ? null : valido(recordada()));   // null = la principal
  let elegida = !!slug;      // ¿el cliente (o su enlace) ya dijo cuál?
  let lista = [], actual = null;
  if (deEnlace) recordar(deEnlace);

  // Cliente de Supabase que dice de qué sucursal se trata. Sin sesión: aunque en este celular
  // esté abierto el panel, estas páginas siempre se ven como las ve un cliente.
  const conSucursal = (url, op = {}) => {
    if (!slug || !String(url).includes("/rest/v1/")) return window.conexion(url, op);
    const headers = new Headers(op.headers); headers.set("x-sucursal", slug);
    return window.conexion(url, { ...op, headers });
  };
  const cliente = () => window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }, global: { fetch: conSucursal },
  });
  const varias = () => lista.length > 1;

  // Dirección, WhatsApp y reseñas de la sucursal; lo que no tenga se toma de config.js
  // (la dirección no: la de la principal no sirve para otra).
  function aplicar() {
    if (!actual) return;
    const principal = !lista.length || actual.id === lista[0].id;
    cfg.nombre = varias() ? `${base.nombre} · ${actual.nombre}` : base.nombre;
    cfg.direccion = actual.direccion || (principal ? base.direccion : "");
    cfg.mapa = actual.mapa || (principal ? base.mapa : "");
    cfg.whatsapp = actual.whatsapp || base.whatsapp;
    cfg.resenas = actual.resenas || (principal ? base.resenas : "");
    pintarBarra();
  }

  // La sucursal de SU cita o turno manda (viene en estado_cita / estado_turno). Devuelve si cambió.
  function fijar(s) {
    if (!s?.slug) return false;
    const antes = slug || lista[0]?.slug || null;
    slug = s.slug; elegida = true; actual = s; aplicar();
    return antes !== s.slug;
  }

  // ---------- Lo que se ve ----------
  function estilos() {
    if (document.getElementById("suc-css")) return;
    const css = document.createElement("style"); css.id = "suc-css";
    css.textContent = `.suc-actual { display: flex; gap: 4px 10px; align-items: center; justify-content: center; flex-wrap: wrap; margin: 16px auto 0; font-size: .875rem; line-height: 1.4; text-align: center; }
      .suc-actual button { font: inherit; font-weight: 600; color: inherit; background: none; border: 0; padding: 10px 4px; margin: -8px 0; min-height: 44px; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
      .suc-dlg { box-sizing: border-box; width: min(440px, 100%); max-width: 100%; max-height: 85vh; overflow: auto; border: 0; padding: 24px; background: #fff; color: #0a0a0a; font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, system-ui, sans-serif; }
      .suc-dlg::backdrop { background: rgba(10,10,10,.6); }
      .suc-dlg h2 { margin: 0 0 4px; font-size: 1.375rem; line-height: 1.2; }
      .suc-dlg p { margin: 0 0 16px; color: #5c5b58; font-size: .9375rem; }
      .suc-op { display: block; width: 100%; min-height: 56px; text-align: left; background: #fff; color: #0a0a0a; border: 1px solid rgba(10,10,10,.25); border-radius: 0; padding: 14px 16px; margin: 0 0 10px; font: inherit; cursor: pointer; }
      .suc-op:hover, .suc-op[aria-current="true"] { border-color: #0a0a0a; box-shadow: inset 0 0 0 1px #0a0a0a; }
      .suc-op:focus-visible, .suc-actual button:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
      .suc-op b { display: block; font-size: 1.0625rem; } .suc-op span { display: block; color: #5c5b58; font-size: .875rem; margin-top: 2px; }`;
    document.head.appendChild(css);
  }
  function pintarBarra() {
    const intro = document.getElementById("intro"); if (!intro || !varias()) return;
    estilos();
    let p = document.getElementById("sucActual");
    if (!p) { p = document.createElement("div"); p.id = "sucActual"; p.className = "suc-actual"; (intro.querySelector(".modo") || intro.lastElementChild).after(p); }
    p.innerHTML = `<span>Sucursal <b>${esc(actual.nombre)}</b>${actual.direccion ? ` · ${esc(actual.direccion)}` : ""}</span><button type="button">Cambiar</button>`;
    p.querySelector("button").onclick = async () => {
      const s = await preguntar(); if (!s || s.slug === actual.slug) return;
      ir(aqui === "cita" ? "cita.html?nueva" : ["turno", "tienda"].includes(aqui) ? aqui + ".html" : "index.html", s);
    };
  }
  function ir(href, s) {
    recordar(s.slug);
    const u = new URL(href, location.href); u.searchParams.set("s", s.slug); location.href = u.href;
  }
  // Lista para elegir. Devuelve la sucursal, o null si la cerró sin elegir.
  function preguntar() {
    estilos();
    return new Promise((ok) => {
      const d = document.createElement("dialog"); d.className = "suc-dlg"; d.setAttribute("aria-labelledby", "sucTitulo");
      d.innerHTML = `<h2 id="sucTitulo">¿A qué sucursal vas?</h2><p>Cada una tiene su fila, sus horarios y sus barberos.</p>`
        + lista.map((s) => `<button type="button" class="suc-op" data-s="${esc(s.slug)}"${elegida && s.slug === actual?.slug ? ' aria-current="true"' : ""}><b>${esc(s.nombre)}</b>${s.direccion ? `<span>${esc(s.direccion)}</span>` : ""}</button>`).join("");
      let r = null;
      d.addEventListener("click", (e) => {
        const b = e.target.closest("[data-s]");
        if (b) r = lista.find((s) => s.slug === b.dataset.s);
        if (b || e.target === d) d.close();
      });
      d.addEventListener("close", () => { d.remove(); ok(r); });
      document.body.appendChild(d); d.showModal();
    });
  }
  // Antes de mostrar el formulario de cita: si hay varias y no ha elegido, preguntar
  async function asegurar() {
    await listo;
    if (!varias() || elegida) return;
    const s = await preguntar() || lista[0];
    recordar(s.slug); fijar(s);
  }

  // Los enlaces entre páginas llevan la sucursal; si falta elegir, se pregunta al tocarlos
  document.addEventListener("click", async (e) => {
    const a = e.target.closest?.("a[href]"); if (!a || !varias()) return;
    const u = new URL(a.href, location.href), destino = pagina(u.pathname);
    if (u.origin !== location.origin || !["turno", "cita", "index", "tienda"].includes(destino) || u.searchParams.has("s") || u.searchParams.has("c") || u.searchParams.has("p")) return;
    if (u.hash && destino === aqui && !u.search) return;   // «#servicios» en la misma página
    if (elegida || aqui === "turno" || u.searchParams.has("b")) { u.searchParams.set("s", actual.slug); a.href = u.href; return; }
    if (destino !== "turno") return;                       // la página de cita pregunta sola; la portada no lo necesita
    const hoy = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City" }).format(new Date());
    try { if (JSON.parse(localStorage.getItem("turno") || "null")?.fecha === hoy) return; } catch {}   // va a ver su turno
    e.preventDefault();
    const s = await preguntar(); if (s) ir(u.href, s);
  }, true);

  const listo = (async () => {
    try {
      // Primero el nombre y los datos de la barbería (negocio.js): son la base de cada sucursal
      if (window.NEG) { await window.NEG.listo; Object.assign(base, cfg); }
      const { data, error } = await cliente().from("sucursales").select("id,nombre,slug,direccion,mapa,whatsapp,resenas").order("id");
      if (error || !data?.length) return;
      lista = data;
      const s = lista.find((x) => x.slug === slug);
      if (slug && !s && !actual) { slug = null; elegida = false; recordar(null); }   // ya no existe o está oculta
      if (!actual) actual = s || lista[0];
      aplicar();
    } catch {}
  })();

  return { cliente, listo, fijar, asegurar, preguntar, ir, varias, get lista() { return lista; }, get actual() { return actual; }, get elegida() { return elegida; }, get slug() { return slug; } };
})();
