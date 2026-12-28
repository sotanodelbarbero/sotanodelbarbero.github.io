/* La portada del registro: la pieza en 3D sigue el recorrido, y el ejemplo de apartar cita funciona. */
(() => {
  const $ = (id) => document.getElementById(id), quieto = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const escena = $("escena"), etapas = [...document.querySelectorAll(".etapa")], marcas = [...document.querySelectorAll(".indice button")];

  // ---------- El recorrido ----------
  let piezas = null, pide = 0;
  const suave = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
  function mover() {
    pide = 0; const r = escena.getBoundingClientRect(), largo = r.height - innerHeight; if (largo <= 0) return;
    const p = Math.min(1, Math.max(0, -r.top / largo)) * (etapas.length - 1), n = Math.min(etapas.length - 2, Math.floor(p));
    const a = n + suave((p - n - .22) / .56);   // se detiene en cada parte y cambia entre una y otra
    etapas.forEach((e, i) => { const d = i - a, o = Math.max(0, 1 - Math.abs(d) * 2.3); e.style.opacity = o; e.style.transform = `translateY(${d * 90}px)`; e.style.visibility = o ? "visible" : "hidden"; });
    marcas.forEach((m, i) => m.setAttribute("aria-current", String(Math.round(a) === i)));
    piezas?.ir(a);
  }
  const pedir = () => { pide ||= requestAnimationFrame(mover); };
  if (!quieto) {
    document.body.classList.add("con-recorrido");
    addEventListener("scroll", pedir, { passive: true }); addEventListener("resize", pedir); mover();
    marcas.forEach((m, i) => (m.onclick = () => { const r = escena.getBoundingClientRect(); scrollTo({ top: scrollY + r.top + (r.height - innerHeight) * i / (etapas.length - 1), behavior: "smooth" }); }));
    const cargar = () => window.Piezas3D?.($("lienzo")).then((x) => {
      piezas = x; mover(); escena.classList.add("con-3d");
      new IntersectionObserver(([e]) => x.ver(e.isIntersecting)).observe(escena);
      if (matchMedia("(pointer:fine)").matches) addEventListener("pointermove", (e) => x.cursor(e.clientX / innerWidth - .5, e.clientY / innerHeight - .5), { passive: true });
    }).catch(() => {});   // sin 3D se queda la imagen fija
    document.readyState === "complete" ? cargar() : addEventListener("load", cargar);
  }

  // ---------- El ejemplo de apartar ----------
  const servicios = [["Corte", 150, 30], ["Barba", 100, 20], ["Corte y barba", 220, 50], ["Ceja", 50, 10]], barberos = ["Cualquiera", "Juan", "Luis", "Toño"];
  const horas = ["10:00", "10:30", "11:00", "11:30", "12:00", "1:00", "4:00", "4:30", "5:00"], MES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"], DIA = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  const man = new Date(hoy); do man.setDate(man.getDate() + 1); while (man.getDay() === 0);
  const sel = { s: 0, b: 1, d: man, h: null, listo: false }; let ver = new Date(man.getFullYear(), man.getMonth(), 1);
  const ocupada = (i) => (sel.d.getDate() * 7 + i * 5 + sel.b * 3) % 4 === 0;   // horas de mentira, siempre las mismas para cada día
  const boton = (dentro, si, extra = "") => `<button type="button" aria-pressed="${si}" ${extra}>${dentro}</button>`;
  function pintar() {
    $("rServ").innerHTML = servicios.map(([n, p, m], i) => boton(`<span>${n}</span><small>${m} min</small><b>$${p}</b>`, sel.s === i, `data-s="${i}"`)).join("");
    $("rBarb").innerHTML = barberos.map((n, i) => boton(`<span>${n}</span>`, sel.b === i, `data-b="${i}"`)).join("");
    $("rMes").textContent = `${MES[ver.getMonth()]} ${ver.getFullYear()}`; $("rAntes").disabled = ver <= hoy;
    const dias = new Date(ver.getFullYear(), ver.getMonth() + 1, 0).getDate(), hueco = (ver.getDay() + 6) % 7;
    $("rCal").innerHTML = ["L", "M", "M", "J", "V", "S", "D"].map((x) => `<span>${x}</span>`).join("") + "<i></i>".repeat(hueco) + Array.from({ length: dias }, (_, i) => {
      const f = new Date(ver.getFullYear(), ver.getMonth(), i + 1), no = f <= hoy || f.getDay() === 0; return boton(i + 1, +f === +sel.d, `data-d="${i + 1}" ${no ? "disabled" : ""}`); }).join("");
    $("rHoras").innerHTML = horas.map((h, i) => boton(h, sel.h === i, `data-h="${i}" ${ocupada(i) ? "disabled" : ""}`)).join("");
    const [n, p] = servicios[sel.s], dia = `${DIA[sel.d.getDay()]} ${sel.d.getDate()} de ${MES[sel.d.getMonth()].toLowerCase()}`;
    $("rRes").innerHTML = sel.listo
      ? `<h3>Cita apartada</h3><p class="r-ok">${n}, ${dia} a las ${horas[sel.h]}${sel.b ? ` con ${barberos[sel.b]}` : ""}.</p><p>Así de rápido. A ti te aparece en la agenda del panel.</p><button type="button" class="n-linea" data-otra>Probar otra vez</button>`
      : `<h3>Tu cita</h3><dl><div><dt>Servicio</dt><dd>${n}</dd></div><div><dt>Barbero</dt><dd>${barberos[sel.b]}</dd></div><div><dt>Día</dt><dd>${dia}</dd></div><div><dt>Hora</dt><dd>${sel.h === null ? "Escoge una" : horas[sel.h]}</dd></div></dl><p class="r-total"><span>Total</span><b>$${p}</b></p><button type="button" class="n-oro" data-apartar ${sel.h === null ? "disabled" : ""}>Apartar</button>`;
  }
  $("reserva").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b || b.disabled) return; const x = b.dataset, clave = ["s", "b", "d", "h"].find((k) => k in x);
    if (b.id === "rAntes" || b.id === "rDesp") ver = new Date(ver.getFullYear(), ver.getMonth() + (b.id === "rDesp" ? 1 : -1), 1);
    else if ("apartar" in x) sel.listo = true;
    else if ("otra" in x) { sel.listo = false; sel.h = null; }
    else if (clave) { sel.listo = false; if (clave === "d") sel.d = new Date(ver.getFullYear(), ver.getMonth(), +x.d); else sel[clave] = +x[clave]; if ((clave === "d" || clave === "b") && sel.h !== null && ocupada(sel.h)) sel.h = null; }
    pintar();
    const foco = clave ? `[data-${clave}="${x[clave]}"]` : "apartar" in x ? "[data-otra]" : "otra" in x ? "[data-s='0']" : null; if (foco) $("reserva").querySelector(foco)?.focus({ preventScroll: true });
  });
  pintar();

  // ---------- Las ventanas del panel llegan una tras otra ----------
  if (!quieto && "IntersectionObserver" in window) {
    const caja = document.querySelector(".ventanas"); caja.classList.add("espera");
    new IntersectionObserver(([e], ob) => { if (e.isIntersecting) { caja.classList.remove("espera"); ob.disconnect(); } }, { threshold: .12 }).observe(caja);
  }
})();
