/* El botón de menú en el celular (navega.css) */
(() => {
  const boton = document.querySelector(".nv-menu"), menu = document.querySelector(".nv"); if (!boton || !menu) return;
  const abrir = (si) => { menu.classList.toggle("abierto", si); boton.setAttribute("aria-expanded", si); boton.setAttribute("aria-label", si ? "Cerrar el menú" : "Abrir el menú"); };
  boton.addEventListener("click", () => abrir(!menu.classList.contains("abierto")));
  menu.addEventListener("click", (e) => { if (e.target.closest("a")) abrir(false); });
  document.addEventListener("click", (e) => { if (!menu.contains(e.target) && !boton.contains(e.target)) abrir(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && menu.classList.contains("abierto")) { abrir(false); boton.focus(); } });
})();

/* Retroceder y avanzar: recorren las páginas en orden. En la compu van en la cabecera; en el celular, abajo */
(() => {
  const menu = document.querySelector(".nv"), oro = document.querySelector(".nv-oro"); if (!menu || !oro) return;
  const [inicio, panel, precio, probar, entrar] = menu.querySelectorAll("a"), orden = [inicio, panel, precio, probar, oro, entrar];
  const nombre = (a) => (a === oro ? "Crear barbería" : a.textContent), cab = menu.parentElement, casa = cab.parentElement, logo = cab.firstElementChild;
  const caja = document.createElement("div"); caja.className = "nv-pasos"; caja.setAttribute("role", "group"); caja.setAttribute("aria-label", "Retroceder y avanzar");
  caja.innerHTML = '<button type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg><span></span></button><button type="button"><span></span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></button>';
  const [atras, sigue] = caja.children;
  let en = Math.max(0, orden.findIndex((a) => a.hasAttribute("aria-current"))), viaje = 0;
  const pintar = () => [[atras, en - 1, "Retroceder"], [sigue, en + 1, "Avanzar"]].forEach(([b, i, que]) => {
    const a = orden[i]; b.disabled = !a; b.querySelector("span").textContent = a ? nombre(a) : ""; b.title = a ? `${que} a ${nombre(a)}` : que; b.setAttribute("aria-label", b.title);
  });
  // La cabecera tiene fondo borroso y encerraría lo fijo: en el celular los botones salen de ella
  const chico = matchMedia("(max-width: 960px)"), acomodar = () => (chico.matches ? casa.append(caja) : logo.after(caja));
  acomodar(); chico.addEventListener("change", acomodar);

  // La página principal son tres lugares: se marca en cuál vas
  const corte = document.getElementById("corte"), sPrecio = document.getElementById("precio"), sPanel = document.getElementById("panel");
  const marcar = (i) => { if (i !== en) { orden[en].removeAttribute("aria-current"); en = i; orden[en].setAttribute("aria-current", "page"); } pintar(); };
  const mirar = () => {
    if (viaje) return;
    const mitad = innerHeight * .5, enPanel = corte.classList.contains("con-corte") ? -corte.getBoundingClientRect().top > innerHeight * 1.3 : sPanel.getBoundingClientRect().top < mitad;
    marcar(sPrecio.getBoundingClientRect().top < mitad ? 2 : enPanel ? 1 : 0);
  };
  const llegar = () => { clearTimeout(viaje); viaje = 0; mirar(); };
  const ir = (i) => {
    const a = orden[i]; if (!a) return;
    if (corte && i < 3) { marcar(i); clearTimeout(viaje); viaje = setTimeout(llegar, 2500); }
    a.click();
  };
  atras.onclick = () => ir(en - 1); sigue.onclick = () => ir(en + 1);
  if (corte) { addEventListener("scroll", mirar, { passive: true }); addEventListener("scrollend", () => viaje && llegar()); addEventListener("load", mirar); }
  pintar();
})();
