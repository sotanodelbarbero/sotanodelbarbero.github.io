/* La portada: las tijeras en 3D (registro-3d.js) y las ventanas del panel. */
(() => {
  const $ = (id) => document.getElementById(id), quieto = matchMedia("(prefers-reduced-motion: reduce)").matches, escena = $("escena");
  if (!quieto) {
    const cargar = () => window.Piezas3D?.($("lienzo")).then((x) => {
      x.ir(0); escena.classList.add("con-3d");
      new IntersectionObserver(([e]) => x.ver(e.isIntersecting)).observe(escena);
      if (matchMedia("(pointer:fine)").matches) addEventListener("pointermove", (e) => x.cursor(e.clientX / innerWidth - .5, e.clientY / innerHeight - .5), { passive: true });
    }).catch(() => {});   // sin 3D se queda la imagen fija
    document.readyState === "complete" ? cargar() : addEventListener("load", cargar);
  }

  // ---------- Las ventanas del panel llegan una tras otra ----------
  if (!quieto && "IntersectionObserver" in window) {
    const caja = document.querySelector(".ventanas"); caja.classList.add("espera");
    new IntersectionObserver(([e], ob) => { if (e.isIntersecting) { caja.classList.remove("espera"); ob.disconnect(); } }, { threshold: .12 }).observe(caja);
  }
})();
