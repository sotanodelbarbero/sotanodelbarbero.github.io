// =========================================================
//  ¿De qué barbería es esta página? (29_negocios.sql)
//  Va después de config.js y conexion.js, y ANTES de sucursales.js y del
//  script de la página.
//
//  - Con su enlace propio: tudominio.com/sotano/cita.html → «sotano».
//    (El servidor sirve la misma página para cualquier barbería.)
//  - Sin eso (pruebas, o una sola barbería): ?n=sotano, la última que se
//    abrió en este celular, o la de config.js (negocio: "...").
//  - Cada consulta a la base de datos lleva la cabecera «x-negocio».
//  - Pone el nombre, el nombre corto y el logo de la barbería en la página:
//      .nombre-negocio  → «Sótano del Barbero»
//      .corto-negocio   → «Sótano»
//      img.logo-negocio → su logo
//    y cambia el nombre viejo por el nuevo en el título de la pestaña.
// =========================================================
window.NEG = (() => {
  const cfg = window.BARBERIA;
  const valido = (v) => /^[a-z][a-z0-9-]{1,39}$/.test(v || "") ? v : null;
  const guardar = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v)); } catch {} };
  const leer = (k) => { try { return localStorage.getItem(k); } catch { return null; } };

  // 1 · El nombre corto de la barbería
  const PAGINAS = /\.(html|js|css|png|jpe?g|svg|webmanifest|ico|txt|xml)$/i;
  const primero = location.pathname.split("/").filter(Boolean)[0] || "";
  const deRuta = !PAGINAS.test(primero) ? valido(primero) : null;
  const deEnlace = valido(new URLSearchParams(location.search).get("n"));
  const slug = deRuta || deEnlace || valido(cfg.negocio) || valido(leer("negocio")) || null;
  if (deRuta || deEnlace) guardar("negocio", slug);

  // 2 · Que la base de datos sepa de cuál se trata
  if (slug && typeof window.conexion === "function") {
    const original = window.conexion;
    window.conexion = (url, op = {}) => {
      if (!String(url?.url || url).includes("/rest/v1/")) return original(url, op);
      const headers = new Headers(op.headers); if (!headers.has("x-negocio")) headers.set("x-negocio", slug);
      return original(url, { ...op, headers });
    };
  }

  // 3 · Nombre y logo en la página (primero lo guardado, para que no parpadee)
  const LOGO = cfg.logo || "logo-generico.svg";
  const nombreBase = cfg.nombre || "Barbería";
  let datos = null;
  // Sin nombre corto: el nombre completo si cabe; si no, la primera palabra que no sea «Barbería», «La»…
  const corto = (nombre) => {
    if (nombre.length <= 14) return nombre;
    const comunes = /^(barber[ií]a|barber|barbershop|barbero|la|el|los|las|de|del|y)$/i;
    const palabras = nombre.split(/\s+/);
    return (palabras.find((p) => !comunes.test(p)) || palabras[0]).slice(0, 14);
  };
  function aplicar(n) {
    if (!n) return;
    datos = n;
    const antes = cfg.nombre || nombreBase;
    cfg.nombre = n.nombre || nombreBase;
    cfg.corto = n.corto || corto(cfg.nombre);
    cfg.logo = n.logo || LOGO;
    if (n.instagram) cfg.instagram = n.instagram;
    if (n.whatsapp) cfg.whatsapp = n.whatsapp;
    // El diseño de su página (pagina.js). Sin la columna (falta 36_pagina.sql) se queda como siempre
    if (window.Pagina?.esCliente && "pagina" in n) window.Pagina.aplicar(n.pagina);
    const pintar = () => {
      if (antes && antes !== cfg.nombre && !document.title.includes(cfg.nombre) && document.title.includes(antes)) document.title = document.title.split(antes).join(cfg.nombre);
      document.querySelectorAll(".nombre-negocio").forEach((el) => { el.textContent = cfg.nombre; });
      document.querySelectorAll(".corto-negocio").forEach((el) => { el.textContent = cfg.corto; });
      document.querySelectorAll("[data-aria-negocio]").forEach((el) => el.setAttribute("aria-label", el.dataset.ariaNegocio.replace("{n}", cfg.nombre)));
      document.querySelectorAll("img.logo-negocio").forEach((img) => {
        // Si el logo no carga (borrado, sin internet…), el genérico
        img.onerror = () => { img.onerror = null; img.src = "logo-generico.svg"; };
        if (img.getAttribute("src") !== cfg.logo) img.src = cfg.logo;
      });
      document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]').forEach((l) => { if (l.getAttribute("href") !== cfg.logo) l.href = cfg.logo; });
      document.dispatchEvent(new CustomEvent("negocio", { detail: n }));
    };
    document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", pintar, { once: true }) : pintar();
  }
  const clave = "negocio:" + (slug || "-");
  try { aplicar(JSON.parse(leer(clave) || "null")); } catch {}
  if (!datos) aplicar({ nombre: nombreBase, logo: cfg.logo || LOGO });

  // Enlace que no existe, o barbería vencida o pausada (31_planes.sql): un aviso en vez de una página vacía
  function avisoNoDisponible() {
    if (/(^|\/)(panel|registro|dueno)\.html$/.test(location.pathname)) return;
    const poner = () => {
      if (document.getElementById("noDisponible")) return;
      const d = document.createElement("div");
      d.id = "noDisponible"; d.setAttribute("role", "alert");
      d.style.cssText = "position:fixed;inset:0;z-index:9999;display:grid;place-items:center;padding:24px;background:var(--bg,#f5f5f7);color:var(--text,#1d1d1f);text-align:center;font:17px/1.45 system-ui,-apple-system,sans-serif";
      d.innerHTML = "<div style=\"max-width:340px\"><div style=\"font-size:44px\">💈</div><h1 style=\"font-size:26px;letter-spacing:-.02em;margin:10px 0 6px\">Esta página no está disponible</h1><p style=\"margin:0;opacity:.7\">Revisa el enlace o pregúntale a tu barbería.</p></div>";
      document.body.append(d);
    };
    document.body ? poner() : document.addEventListener("DOMContentLoaded", poner, { once: true });
  }

  // 4 · Los datos de verdad
  let existe = true;   // false = ese enlace no es de ninguna barbería
  const listo = (async () => {
    if (!cfg.supabaseUrl) return datos;
    try {
      const headers = { apikey: cfg.supabaseKey, Authorization: "Bearer " + cfg.supabaseKey };
      if (slug) headers["x-negocio"] = slug;
      const pedir = (extra) => fetch(`${cfg.supabaseUrl}/rest/v1/negocios?select=id,nombre,slug,corto,logo,instagram,whatsapp${extra}&limit=1`, { headers });
      let r = await pedir(",pagina");
      if (r.status === 400) r = await pedir("");   // todavía sin 36_pagina.sql
      if (!r.ok) return datos;   // base de datos sin 29_negocios.sql: se queda lo de config.js
      const [n] = await r.json();
      if (!n) { existe = false; avisoNoDisponible(); return datos; }
      guardar(clave, n);
      aplicar(n);
    } catch {}
    return datos;
  })();

  // Enlace a una página de esta barbería: enlace("cita.html") → /sotano/cita.html
  const enlace = (pagina = "") => deRuta ? `/${slug}/${pagina}` : pagina || "index.html";
  return { slug, listo, enlace, get datos() { return datos; }, get existe() { return existe; } };
})();
