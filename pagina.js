// =========================================================
//  El diseño de la página de cada barbería (36_pagina.sql).
//  Va en el <head>, después de limpio.css y pagina.css: pinta primero lo que
//  ya se guardó en este celular, para que no parpadee.
//  negocio.js le pasa después lo que diga la base de datos, y el panel
//  (Mi página › Diseño) lo usa para la vista previa.
//
//  Todo lo que llega se revisa aquí: solo se usan opciones de estas listas,
//  colores #rrggbb y textos puestos como texto (nunca como HTML).
// =========================================================
window.Pagina = (() => {
  const SIS = '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI Variable Display", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
  // [nombre, fondo, fondo 2, tarjetas, texto, texto suave, ¿oscuro?]
  const FONDOS = {
    auto:   ["Según el celular"],
    claro:  ["Blanco", "#f5f5f7", "#ffffff", "#ffffff", "#1d1d1f", "#66666b", false],
    crema:  ["Hueso", "#efe6d6", "#f8f2e7", "#fdfaf4", "#2a1f17", "#6d5c4d", false],
    negro:  ["Negro", "#000000", "#121212", "#1b1b1b", "#f5f5f5", "#a6a6a6", true],
    carbon: ["Carbón", "#100d0b", "#181411", "#211b17", "#f1ece3", "#aba396", true],
    azul:   ["Azul noche", "#0a1220", "#101b2d", "#17243a", "#eef2f8", "#9fadc2", true],
    verde:  ["Verde botella", "#0b1813", "#11221b", "#183026", "#eef4ef", "#9fb5a8", true],
    vino:   ["Vino", "#1a0b0e", "#251115", "#32181d", "#f7edec", "#c0a3a3", true],
  };
  // [nombre, familia, hoja de Google]
  const LETRAS = {
    sistema: ["Sencilla", SIS, ""],
    clasica: ["Elegante", '"Libre Caslon Text", Georgia, serif', "Libre+Caslon+Text:wght@400;700"],
    cartel:  ["Cartel", '"Bebas Neue", "Arial Narrow", Impact, sans-serif', "Bebas+Neue"],
    placa:   ["Placa", '"Zilla Slab", Rockwell, Georgia, serif', "Zilla+Slab:wght@600;700"],
    gotica:  ["Gótica", '"Pirata One", "Old English Text MT", serif', "Pirata+One"],
    letrero: ["Letrero", '"Lobster", "Brush Script MT", cursive', "Lobster"],
  };
  const ESQUINAS = { rectas: ["Rectas", "2px", "2px", "3px"], suaves: ["Suaves", "8px", "12px", "16px"], redondas: ["Redondas", "12px", "18px", "28px"] };
  const PORTADAS = { nombre: "Nombre grande", foto: "Con foto", logo: "Con logo" };
  // Un estilo es solo una combinación de lo de arriba; después se puede cambiar cada cosa
  const ESTILOS = {
    limpio:  ["Limpio",  { fondo: "auto",   color: "",        letra: "sistema", esquinas: "redondas" }],
    navaja:  ["Navaja",  { fondo: "carbon", color: "#cb9a5a", letra: "clasica", esquinas: "rectas" }],
    cartel:  ["Cartel",  { fondo: "negro",  color: "#d8342a", letra: "cartel",  esquinas: "rectas" }],
    abuelo:  ["Abuelo",  { fondo: "crema",  color: "#7a1f24", letra: "placa",   esquinas: "suaves" }],
    barrio:  ["Barrio",  { fondo: "negro",  color: "#f2efe8", letra: "gotica",  esquinas: "suaves" }],
    club:    ["Club",    { fondo: "verde",  color: "#d9b876", letra: "clasica", esquinas: "redondas" }],
    puerto:  ["Puerto",  { fondo: "azul",   color: "#e4b04a", letra: "cartel",  esquinas: "suaves" }],
    letrero: ["Letrero", { fondo: "claro",  color: "#1f4fd1", letra: "letrero", esquinas: "redondas" }],
  };
  const SECCIONES = {
    servicios: "Servicios y precios", invitacion: "Invitación a agendar", ventajas: "Ventajas", equipo: "Equipo", trabajos: "Nuestros cortes",
    tienda: "Tienda", galeria: "Galería", nosotros: "Quiénes somos", opiniones: "Opiniones", como: "Cómo funciona", visitanos: "Visítanos",
  };
  const TEXTOS = { aviso: 120, lema: 80, invTitulo: 40, invTexto: 160, nosTitulo: 40, nosotros: 700, pie: 140 };
  const DEF = { estilo: "limpio", ...ESTILOS.limpio[1], portada: "nombre", ocultas: ["equipo"], orden: Object.keys(SECCIONES) };

  const de = (lista, v, d) => (typeof v === "string" && Object.hasOwn(lista, v) ? v : d);
  const FOTO = /^\d{1,9}\/pagina\/[a-z0-9-]{1,60}\.jpg$/;
  function limpiar(p) {
    p = p && typeof p === "object" && !Array.isArray(p) ? p : {};
    const claves = Object.keys(SECCIONES), pedidas = Array.isArray(p.orden) ? [...new Set(p.orden.filter((x) => claves.includes(x)))] : [];
    const r = {
      estilo: de(ESTILOS, p.estilo, DEF.estilo), fondo: de(FONDOS, p.fondo, DEF.fondo), letra: de(LETRAS, p.letra, DEF.letra),
      esquinas: de(ESQUINAS, p.esquinas, DEF.esquinas), portada: de(PORTADAS, p.portada, DEF.portada),
      color: /^#[0-9a-f]{6}$/.test(p.color || "") ? p.color : "",
      orden: pedidas.concat(claves.filter((x) => !pedidas.includes(x))),
      ocultas: Array.isArray(p.ocultas) ? claves.filter((x) => p.ocultas.includes(x)) : [...DEF.ocultas],
      fotoPortada: FOTO.test(p.fotoPortada || "") ? p.fotoPortada : "", fotoNosotros: FOTO.test(p.fotoNosotros || "") ? p.fotoNosotros : "",
      facebook: /^https:\/\/(www\.|m\.)?facebook\.com\/[^\s"<>]+$/.test(p.facebook || "") ? p.facebook : "",
      tiktok: /^https:\/\/(www\.)?tiktok\.com\/@[^\s"<>]+$/.test(p.tiktok || "") ? p.tiktok : "",
    };
    for (const [k, max] of Object.entries(TEXTOS)) r[k] = typeof p[k] === "string" ? p[k].trim().slice(0, max) : "";
    return r;
  }

  // ---------- Color: que siempre se lea ----------
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const hex = (c) => "#" + c.map((x) => Math.round(x).toString(16).padStart(2, "0")).join("");
  const luz = (h) => { const [r, g, b] = rgb(h).map((x) => (x /= 255) <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
  const contraste = (a, b) => { const x = luz(a), y = luz(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
  const mezcla = (a, b, k) => { const x = rgb(a), y = rgb(b); return hex(x.map((v, i) => v + (y[i] - v) * k)); };
  // Acerca el color al del texto hasta que contraste lo suficiente con todos los fondos
  const legible = (c, fondos, texto, min) => { for (let k = 0; k < 1; k += .05) { const x = mezcla(c, texto, k); if (fondos.every((f) => contraste(x, f) >= min)) return x; } return texto; };

  const h = document.documentElement, oscuroCel = matchMedia("(prefers-color-scheme: dark)"), masContraste = matchMedia("(prefers-contrast: more)");
  let actual = null, metas = null;
  const poner = (k, v) => (v ? h.style.setProperty(k, v) : h.style.removeProperty(k));

  function vestir(p) {
    const auto = p.fondo === "auto", clave = auto ? (oscuroCel.matches ? "negro" : "claro") : p.fondo;
    const [, bg, bg2, sup, txt, suave, osc] = FONDOS[clave], linea = masContraste.matches ? .45 : osc ? .14 : .11;
    const T = auto ? {} : {
      "--bg": bg, "--bg-2": bg2, "--surface": sup, "--text": txt, "--muted": masContraste.matches ? txt : suave,
      "--surface-2": osc ? "rgba(255,255,255,.1)" : "rgba(60,45,30,.09)", "--line": osc ? `rgba(255,255,255,${linea})` : `rgba(30,20,10,${linea})`,
      "--vidrio": bg + "d9", "--sombra": osc ? "none" : "0 1px 2px rgba(0,0,0,.04), 0 8px 24px rgba(0,0,0,.06)",
      "--ok": osc ? "#30d158" : "#187a3d", "--bad": osc ? "#ff6961" : "#c4001a", "--warn": osc ? "#ff9f0a" : "#a34e00", "--wa": osc ? "#30d158" : "#187a3d",
      "color-scheme": osc ? "dark" : "light",
    };
    if (p.color) {
      T["--accent"] = legible(p.color, [bg, sup], txt, 1.6);   // el botón se distingue del fondo
      T["--accent-ink"] = contraste("#ffffff", T["--accent"]) >= 4.5 || contraste("#ffffff", T["--accent"]) > contraste("#111111", T["--accent"]) ? "#ffffff" : "#111111";
      T["--tint"] = legible(p.color, [bg, bg2, sup], txt, 4.6);
    } else if (!auto) { T["--accent"] = txt; T["--accent-ink"] = bg; T["--tint"] = txt; }
    if (p.letra !== "sistema") T["--sans-display"] = LETRAS[p.letra][1];
    if (p.esquinas !== "redondas") [T["--r-chico"], T["--r"], T["--r-grande"]] = ESQUINAS[p.esquinas].slice(1);
    for (const k of ["--bg", "--bg-2", "--surface", "--text", "--muted", "--surface-2", "--line", "--vidrio", "--sombra", "--ok", "--bad", "--warn", "--wa", "color-scheme",
      "--accent", "--accent-ink", "--tint", "--sans-display", "--r-chico", "--r", "--r-grande"]) poner(k, T[k]);
    if (T["--accent-ink"]) h.dataset.tinta = contraste(T["--accent-ink"], "#000000") > 6 ? "clara" : "oscura"; else delete h.dataset.tinta;   // palomita sobre el color
    h.dataset.letra = p.letra; h.dataset.esquinas = p.esquinas; h.dataset.fondo = p.fondo;
    // La barra del navegador, del color de la página
    metas ||= [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => [m, m.content]);
    metas.forEach(([m, c]) => { m.content = auto ? c : bg; });
    const hoja = LETRAS[p.letra][2];
    if (hoja && !document.getElementById("letra-" + p.letra)) {
      const l = document.createElement("link"); l.id = "letra-" + p.letra; l.rel = "stylesheet"; l.href = `https://fonts.googleapis.com/css2?family=${hoja}&display=swap`;
      document.head.append(l);
    }
  }

  let vista = null;   // el borrador que se está probando en el panel: manda sobre lo publicado
  const previsualizar = (p) => { vista = limpiar(p); return aplicar(vista); };
  function aplicar(p) {
    actual = vista || limpiar(p); vestir(actual);
    const avisar = () => document.dispatchEvent(new CustomEvent("pagina", { detail: actual }));
    document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", avisar, { once: true }) : avisar();
    return actual;
  }
  for (const m of [oscuroCel, masContraste]) m.addEventListener?.("change", () => actual && vestir(actual));

  // Lo guardado en este celular (misma regla que negocio.js para saber de qué barbería es)
  const esCliente = !/(^|\/)(panel|registro|dueno|pagar)\.html$/.test(location.pathname);   // en el panel solo son las listas de opciones
  if (esCliente) try {
    const ok = (v) => /^[a-z][a-z0-9-]{1,39}$/.test(v || "") ? v : null, uno = location.pathname.split("/").filter(Boolean)[0];
    const slug = ok(uno) || ok(new URLSearchParams(location.search).get("n")) || localStorage.getItem("negocio");
    const n = slug && JSON.parse(localStorage.getItem("negocio:" + slug) || "null");
    if (n?.pagina) aplicar(n.pagina);
  } catch {}

  return { FONDOS, LETRAS, ESQUINAS, PORTADAS, ESTILOS, SECCIONES, TEXTOS, DEF, esCliente, limpiar, aplicar, previsualizar, contraste, get actual() { return actual || limpiar(null); } };
})();
