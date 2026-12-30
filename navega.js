/* El botón de menú en el celular (navega.css) */
(() => {
  const boton = document.querySelector(".nv-menu"), menu = document.querySelector(".nv"); if (!boton || !menu) return;
  const abrir = (si) => { menu.classList.toggle("abierto", si); boton.setAttribute("aria-expanded", si); boton.setAttribute("aria-label", si ? "Cerrar el menú" : "Abrir el menú"); };
  boton.addEventListener("click", () => abrir(!menu.classList.contains("abierto")));
  menu.addEventListener("click", (e) => { if (e.target.closest("a")) abrir(false); });
  document.addEventListener("click", (e) => { if (!menu.contains(e.target) && !boton.contains(e.target)) abrir(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && menu.classList.contains("abierto")) { abrir(false); boton.focus(); } });
})();
