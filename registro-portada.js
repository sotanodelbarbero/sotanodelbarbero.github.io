/* La portada: al bajar, las tijeras en 3D (registro-3d.js) la cortan a la mitad y detrás aparece el panel. */
(() => {
  const $ = (id) => document.getElementById(id), quieto = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (quieto) return;   // quien pide menos movimiento ve la portada y el panel, uno debajo del otro
  const corte = $("corte"), telon = $("telon"), panel = $("panel"), figura = corte.querySelector(".figura"), primera = corte.querySelector(".mitad");
  const entre = (x) => Math.min(1, Math.max(0, x)), suave = (x) => { x = entre(x); return x * x * x * (x * (x * 6 - 15) + 10); }, mezcla = (a, b, k) => a + (b - a) * k;

  // ---------- El corte ----------
  // Si la portada no cabe completa en la pantalla (celular acostado) no se corta: hay que poder leerla
  const cabe = primera.offsetHeight <= innerHeight + 2;
  let ancho = 0, alto = 0, sitio = null, tramo = 1, p = 0, meta = 0, pedido = 0, antes = 0, piezas = null, viendo = true, mitades = [primera];
  if (cabe) {
    const otra = primera.cloneNode(true); otra.setAttribute("aria-hidden", "true"); otra.querySelectorAll("a").forEach((a) => (a.tabIndex = -1));
    primera.after(otra); mitades = [primera, otra];
    mitades.forEach((m) => m.insertAdjacentHTML("beforeend", '<svg class="filo" aria-hidden="true"><path/><path/></svg>'));
    corte.classList.add("con-corte");
  }

  function medir() {
    const t = telon.getBoundingClientRect(), f = figura.getBoundingClientRect(), z = Math.max(17, 17 * .62 / Math.max(.42, f.width / f.height));
    if (cabe && p > 0 && sitio && t.width === ancho && t.height === alto) return;
    ancho = t.width; alto = t.height; tramo = cabe ? parseFloat(getComputedStyle(corte, "::after").height) || innerHeight : 1;
    const m = primera.getBoundingClientRect();   // la figura se mide contra su mitad, que puede ir ya corrida
    if (!p || !sitio) sitio = { x: f.left - m.left + f.width / 2, y: f.top - m.top + f.height / 2, u: Math.min(f.height / (2 * Math.tan(Math.PI / 180 * 14) * z) * 1.05, f.width / (f.width < ancho * .6 ? 7.2 : 1)) };   // al lado del texto no deben tapar los botones
  }

  // Dónde van las tijeras: de su lugar suben al centro, bajan a tijeretazos y salen por abajo
  const CORTES = 4, INICIO = .2, FIN = .7;
  function tijeras() {
    const u = Math.min(sitio.u * 1.15, alto / 10.5), q = entre((p - INICIO) / (FIN - INICIO)), onda = Math.PI * 2 * CORTES * q;
    const y = mezcla(-u * .6, alto + u * 3.5, q + Math.sin(onda) / (Math.PI * 2 * CORTES) * .45);
    return { u, q, y, abre: .24 - Math.sin(onda) * .17 };
  }
  function guion(t) {
    const e = Math.pow(1 - entre(t / 1.7), 3), k = suave(p / INICIO), c = tijeras();   // e: al cargar llegan girando y dan dos tijeretazos
    return {
      x: mezcla(sitio.x, ancho / 2, k), y: mezcla(sitio.y, c.y, k) - Math.sin(k * Math.PI) * alto * .04, u: mezcla(sitio.u, c.u, k) * (1 - e * .35),
      giro: mezcla(-.32, -Math.PI, k) + e * 1.6, vuelta: e * 3.4, suelta: 1 - k * .75,
      abre: mezcla(.2 + Math.sin(t * .9) * .025 + e * .3 + Math.abs(Math.sin(t * 5)) * .28 * entre(2 - t) * entre(t), c.abre, k)
    };
  }

  function pintar() {
    const c = tijeras(), corta = p > INICIO, b = suave((p - .58) / .42), x = ancho / 2, punta = Math.min(alto, Math.max(0, c.y + c.u * 1.7));
    corte.classList.toggle("cortando", corta); telon.style.visibility = p > .998 ? "hidden" : "";
    panel.style.setProperty("--abre", b.toFixed(4));
    mitades.forEach((m, i) => {
      const l = i ? 1 : -1, hoja = m.firstElementChild;
      if (!corta) { hoja.style.clipPath = m.style.transform = ""; return; }
      const w = Math.min(ancho * .09, 100) * (punta / alto), junta = i ? 0 : .7, borde = [0, .3, .6, .85, 1].map((k) => [x + l * w * Math.pow(1 - k, 1.35) + junta, punta * k]);
      hoja.style.clipPath = `polygon(${[[i ? ancho : 0, 0], ...borde, [x + junta, alto * 1.35], [i ? ancho : 0, alto * 1.35]].map(([a, d]) => a.toFixed(1) + "px " + d.toFixed(1) + "px").join(",")})`;
      const linea = "M" + (punta < alto ? borde : [...borde, [x + junta, alto * 1.35]]).map(([a, d]) => a.toFixed(1) + " " + d.toFixed(1)).join("L"); for (const f of m.lastElementChild.children) f.setAttribute("d", linea);
      m.style.transformOrigin = (i ? 100 : 0) + "% 100%"; m.style.transform = b ? `translateX(${(l * b * 56).toFixed(2)}%) rotate(${(l * b * 9).toFixed(2)}deg)` : "";
    });
    const ver = viendo && p < .998; if (piezas && piezas.v !== ver) piezas.ver(piezas.v = ver);
  }
  function cuadro(ahora) {
    pedido = 0; const dt = Math.min(.05, (ahora - antes) / 1000 || .016); antes = ahora;
    // Sigue al dedo con calma y con tope de velocidad: aunque bajes de golpe, el corte se alcanza a ver
    const paso = (meta - p) * (1 - Math.exp(-dt * 5)), tope = dt * .5; p += Math.max(-tope, Math.min(tope, paso)); if (Math.abs(meta - p) < .0006) p = meta;
    pintar(); if (p !== meta) pedir();
  }
  const pedir = () => { if (!pedido) { if (p === meta) antes = performance.now(); pedido = requestAnimationFrame(cuadro); } };
  const leer = () => { if (cabe) { const n = entre(-corte.getBoundingClientRect().top / tramo); if (n !== meta) { pedir(); meta = n; pedir(); } } };
  medir();
  // «El panel» del menú: esa parte está fija detrás de la portada, así que se llega bajando todo el corte
  const irPanel = (behavior) => scrollTo({ top: corte.getBoundingClientRect().top + scrollY + tramo, behavior });
  if (cabe) {
    document.querySelector('.nv a[href="#panel"]').addEventListener("click", (e) => { e.preventDefault(); history.replaceState(null, "", "#panel"); irPanel("smooth"); });
    if (location.hash === "#panel") { irPanel("instant"); addEventListener("load", () => irPanel("instant"), { once: true }); }
  }
  if (cabe) { leer(); p = meta; pintar(); addEventListener("scroll", leer, { passive: true }); }
  new ResizeObserver(() => { medir(); leer(); pintar(); }).observe(telon);
  if (!cabe) new IntersectionObserver(([e]) => { viendo = e.isIntersecting; pintar(); }).observe(telon);

  // ---------- Las tijeras en 3D ----------
  const cargar = () => window.Piezas3D?.($("lienzo"), { guion }).then((x) => {
    piezas = x; corte.classList.add("con-3d"); pintar();
    if (matchMedia("(pointer:fine)").matches) addEventListener("pointermove", (e) => x.cursor(e.clientX / innerWidth - .5, e.clientY / innerHeight - .5), { passive: true });
  }).catch(() => {});   // sin 3D se queda la imagen fija y el corte se abre igual
  document.readyState === "complete" ? cargar() : addEventListener("load", cargar);

  // ---------- Sin corte, las ventanas del panel llegan una tras otra ----------
  if (!cabe) {
    const caja = document.querySelector(".ventanas"); caja.classList.add("espera");
    new IntersectionObserver(([e], ob) => { if (e.isIntersecting) { caja.classList.remove("espera"); ob.disconnect(); } }, { threshold: .12 }).observe(caja);
  }
})();
