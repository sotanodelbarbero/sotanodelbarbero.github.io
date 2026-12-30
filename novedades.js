// =========================================================
//  Novedades del cliente y «Trae a un amigo» (23_recomendados.sql)
//
//  - Avisos discretos: un cuadrito abajo que sale UNA sola vez por novedad,
//    se quita solo a los 8 segundos y nunca más de uno por visita a la página.
//    (ganaste un sello por tu amigo, te falta poco para tu premio, ya te toca)
//  - Enlace para recomendar: cita.html?amigo=CÓDIGO
//  - En los formularios: «¿Te recomendó alguien?»
//  Se usa en index.html, turno.html y cita.html.
// =========================================================
(function () {
  const cfg = window.BARBERIA || {};
  const SITIO = location.origin + (window.NEG?.slug ? `/${NEG.slug}/` : location.pathname.replace(/[^/]*$/, ""));
  const leer = (k) => { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch { return null; } };
  const leerTxt = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const guardarTxt = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let db = null;
  const cliente = () => {
    if (!db && window.supabase && cfg.supabaseUrl) { try { db = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, window.conexion ? { global: { fetch: (u, o) => window.conexion(u, o) } } : {}); } catch {} }
    return db;
  };

  // Llegó con el enlace de un amigo: se recuerda el código
  const cod = new URLSearchParams(location.search).get("amigo");
  if (cod && /^[A-Za-z0-9]{4,10}$/.test(cod)) guardarTxt("amigo", cod.toUpperCase());

  // El último enlace de turno o cita con el que vino (para sus sellos y novedades)
  function miToken() {
    const t = leer("turno")?.token || leer("cita")?.token;
    if (t) guardarTxt("mi-token", t);
    return t || leerTxt("mi-token");
  }

  // ---------- El aviso discreto ----------
  const css = document.createElement("style");
  css.textContent = `
    .nov-aviso{position:fixed;left:50%;bottom:calc(16px + env(safe-area-inset-bottom));transform:translate(-50%,24px);opacity:0;z-index:60;
      width:min(440px,calc(100% - 24px));display:flex;gap:10px;align-items:center;padding:12px 12px 12px 16px;border-radius:16px;
      background:rgba(20,20,20,.94);color:#fff;font:500 .9375rem/1.35 Inter,system-ui,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.25);
      backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);transition:transform .35s cubic-bezier(.2,.8,.2,1),opacity .35s}
    .nov-aviso.ver{transform:translate(-50%,0);opacity:1}
    .nov-aviso p{margin:0;flex:1}
    .nov-aviso button{flex:0 0 auto;border:0;background:rgba(255,255,255,.14);color:#fff;width:30px;height:30px;border-radius:50%;font-size:1rem;cursor:pointer}
    .sc-amigo{display:block;width:100%;margin-top:10px;padding:10px 14px;border-radius:999px;border:1px dashed currentColor;background:transparent;color:inherit;font:600 .875rem Inter,system-ui,sans-serif;cursor:pointer;opacity:.9}
    .amigo-form{margin:10px 0 0;font-size:.9rem}
    .amigo-form summary{cursor:pointer;opacity:.8;padding:6px 0}
    .amigo-form input{margin-top:6px;width:100%}
    .amigo-ok{margin:10px 0 0;padding:10px 12px;border-radius:12px;background:rgba(201,162,39,.14);font-size:.9rem;line-height:1.35}
    .amigo-ok a{color:inherit;opacity:.7;margin-left:6px}
    @media (prefers-reduced-motion:reduce){.nov-aviso{transition:none}}`;
  document.head.appendChild(css);

  let mostrado = false;
  function aviso(texto, { forzar = false } = {}) {
    if (mostrado && !forzar) return;   // nunca más de uno por visita
    mostrado = true;
    document.querySelector(".nov-aviso")?.remove();
    const el = document.createElement("div");
    el.className = "nov-aviso"; el.setAttribute("role", "status"); el.setAttribute("aria-live", "polite");
    el.innerHTML = `<p>${texto}</p><button type="button" aria-label="Cerrar">✕</button>`;
    document.body.appendChild(el);
    const quitar = () => { el.classList.remove("ver"); setTimeout(() => el.remove(), 400); };
    el.querySelector("button").onclick = quitar;
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add("ver")));
    setTimeout(quitar, 8000);
  }
  const vistas = () => leer("nov-vistas") || [];
  const yaVisto = (k) => vistas().includes(k);
  const marcar = (k) => { const v = vistas(); v.push(k); try { localStorage.setItem("nov-vistas", JSON.stringify(v.slice(-60))); } catch {} };

  // ---------- Revisar novedades (una sola vez por carga de página) ----------
  let revisado = false;
  async function revisar(token) {
    token = token || miToken();
    if (revisado || !token || !cliente()) return;
    revisado = true;
    let data;
    try { ({ data } = await cliente().rpc("mis_novedades", { p_token: token })); } catch { return; }
    if (!data) return;
    const s = data.sellos, premio = s?.premio ? s.premio.toLowerCase() : "premio";
    const lista = [];
    for (const a of data.amigos || []) {
      lista.push([`amigo-${a.id}`, a.tipo === "recomendaste"
        ? `🎉 <b>${esc(a.amigo)}</b> vino por tu recomendación: ¡ganaste 1 sello!`
        : `🎁 Ganaste 1 sello extra por venir recomendado por <b>${esc(a.amigo)}</b>.`]);
    }
    if (s?.cada) {
      const total = s.pagados + (s.bonos || 0);
      if (s.toca) lista.push([`toca-${total}`, `🎁 ¡Juntaste tus sellos! Te toca <b>${esc(premio)}</b>. Díselo a tu barbero al cobrar.`]);
      else { const f = s.cada - s.progreso; if (f > 0 && f <= 2 && total > 0) lista.push([`falta-${total}`, `✂️ Te ${f === 1 ? "falta 1 sello" : `faltan ${f} sellos`} para tu <b>${esc(premio)}</b>.`]); }
    }
    const nueva = lista.find(([k]) => !yaVisto(k));
    if (!nueva) return;
    // Que no salga encima de la página mientras carga: un respiro
    setTimeout(() => { aviso(nueva[1]); marcar(nueva[0]); }, 1800);
  }

  // ---------- Recomendar a un amigo ----------
  async function recomendar(token) {
    token = token || miToken();
    if (!token || !cliente()) return;
    let r;
    try { r = await cliente().rpc("mi_codigo_amigo", { p_token: token }); } catch { return; }
    if (r.error || !r.data?.codigo) return aviso("Para recomendar necesitas haber dejado tu teléfono al registrarte.", { forzar: true });
    const url = `${SITIO}cita.html?amigo=${r.data.codigo}`;
    const texto = `Te recomiendo ${cfg.nombre || "mi barbería"} 💈 Agenda aquí y cuando vayas los dos ganamos un sello para corte gratis 👉 ${url}`;
    if (navigator.share) { try { await navigator.share({ text: texto }); return; } catch (e) { if (e?.name === "AbortError") return; } }
    window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(texto)}`, "_blank", "noopener");
  }
  document.addEventListener("click", (e) => {
    if (e.target.closest("[data-recomendar]")) { e.preventDefault(); recomendar(); }
    if (e.target.closest("[data-amigo-quitar]")) { e.preventDefault(); guardarTxt("amigo", null); pintarFormulario(); }
  });
  const botonRecomendar = () => `<button type="button" class="sc-amigo" data-recomendar>🤝 Recomienda a un amigo: los dos ganan un sello</button>`;

  // ---------- En el formulario: ¿quién te recomendó? ----------
  async function pintarFormulario() {
    const box = document.getElementById("amigoBox"); if (!box) return;
    const c = leerTxt("amigo");
    if (c && cliente()) {
      let nombre = null;
      try { ({ data: nombre } = await cliente().rpc("quien_recomienda", { p_codigo: c })); } catch {}
      if (nombre) {
        box.innerHTML = `<div class="amigo-ok">🎁 Vienes recomendado por <b>${esc(nombre)}</b>: en tu primer corte los dos ganan un sello.<a href="#" data-amigo-quitar>No es así</a></div>`;
        return;
      }
      guardarTxt("amigo", null);
    }
    box.innerHTML = `<details class="amigo-form"><summary>🤝 ¿Te recomendó alguien? (opcional)</summary>
      <input id="amigoTel" type="tel" inputmode="tel" maxlength="20" placeholder="Teléfono de quien te recomendó"></details>`;
  }
  function refDelFormulario() {
    return leerTxt("amigo") || (document.getElementById("amigoTel")?.value || "").replace(/\D/g, "") || null;
  }
  // Después de registrarse: anotar la recomendación (en silencio si no aplica)
  async function aplicar(token, telefono) {
    const ref = refDelFormulario();
    if (!ref || !token || !cliente()) return;
    const porCodigo = !!leerTxt("amigo");
    if (!String(telefono || "").replace(/\D/g, "")) {
      return aviso("Para que cuente la recomendación, la próxima vez deja tu teléfono 🙂", { forzar: true });
    }
    const { error } = await cliente().rpc("poner_recomendador", { p_token: token, p_ref: ref });
    if (!error) { guardarTxt("amigo", null); return aviso("🤝 ¡Listo! Cuando termines tu corte, tú y quien te recomendó ganan un sello.", { forzar: true }); }
    const m = error.message || "";
    if (m.includes("nuevos")) { guardarTxt("amigo", null); if (!porCodigo) aviso("La recomendación es solo para tu primera visita, pero ¡gracias por regresar! 💈", { forzar: true }); }
    else if (!porCodigo) aviso(m.includes("No encontramos") ? "No encontramos ese teléfono como cliente; revisa el número con tu amigo." : esc(m), { forzar: true });
  }

  window.Novedades = { revisar, recomendar, botonRecomendar, aplicar, pintarFormulario };
  const iniciar = () => { pintarFormulario(); revisar(); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar); else iniciar();
})();
