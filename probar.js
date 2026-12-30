/* El ejemplo de apartar cita: funciona, pero no guarda nada. */
(() => {
  const $ = (id) => document.getElementById(id);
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
})();
