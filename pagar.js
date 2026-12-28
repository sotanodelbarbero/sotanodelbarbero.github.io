/* Pagar la mensualidad con tarjeta, sin salir de la página (33_mensualidad.sql y la función «mensualidad»).
   Los campos de la tarjeta y los botones de Apple Pay, Google Pay y Link los pone Stripe; aquí solo llega un código de un solo uso. */
(() => {
  const cfg = window.BARBERIA, $ = (id) => document.getElementById(id);
  const db = supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, { global: { fetch: (u, o) => window.conexion(u, o) } });
  const dinero = (n) => "$" + Number(n).toLocaleString("es-MX", { maximumFractionDigits: 2 });
  const plural = (m) => `${m} ${m === 1 ? "mes" : "meses"}`, espera = (ms) => new Promise((r) => setTimeout(r, ms));
  let plan = null, datos = null, meses = 1, stripe = null, conBoton = null, conTarjeta = null;

  function avisar(titulo, texto, boton = "Ir a mi panel") {
    $("vPagar").hidden = true; $("vAviso").hidden = false;
    $("aTitulo").textContent = titulo; $("aTexto").textContent = texto;
    $("aBoton").textContent = boton; $("aBoton").hidden = !boton; scrollTo(0, 0);
  }
  async function pedir(cuerpo) {
    const { data, error } = await db.functions.invoke("mensualidad", { body: cuerpo });
    if (!error) return data;
    let x = null; try { x = await error.context.json(); } catch {}
    return { error: x?.error || "", perdido: !x };   // perdido: no sabemos si llegó
  }

  // ---------- Cuánto y hasta cuándo ----------
  const total = () => Number(plan.precio) * meses;
  function pintarCuenta() {
    $("cConcepto").textContent = `${plural(meses)} × ${dinero(plan.precio)}`; $("cPrecio").textContent = $("cTotal").textContent = dinero(total());
    $("btnPagar").textContent = `Pagar ${dinero(total())}`;
    for (const g of [conBoton, conTarjeta]) g?.update({ amount: Math.round(total() * 100) });
    const desde = Math.max(Date.now(), plan.pagado_hasta ? Date.parse(plan.pagado_hasta) : 0);
    $("cHasta").textContent = new Date(desde + meses * 30 * 864e5).toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric" });
  }
  function pintarMeses() {
    for (const m of [1, 3, 6, 12]) {
      const l = document.createElement("label"); l.innerHTML = `<input type="radio" name="meses" value="${m}"${m === meses ? " checked" : ""}><span>${plural(m)}<b>${dinero(plan.precio * m)}</b></span>`;
      $("meses").append(l);
    }
    $("meses").addEventListener("change", (e) => { meses = Number(e.target.value); pintarCuenta(); });
  }

  // ---------- El formulario de Stripe ----------
  const cargarSDK = () => new Promise((si, no) => { const s = document.createElement("script"); s.src = "https://js.stripe.com/endive/stripe.js"; s.onload = si; s.onerror = no; document.head.append(s); });
  const apariencia = { theme: "night", variables: { colorPrimary: "#cb9a5a", colorBackground: "#0d0b0a", colorText: "#f1ece3", colorTextSecondary: "#aba396", colorDanger: "#ff9d8a", borderRadius: "5px", fontSizeBase: "16px",
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif' }, rules: { ".Input": { border: "1px solid #4d463d", boxShadow: "none" }, ".Input:focus": { border: "1px solid #cb9a5a", boxShadow: "0 0 0 1px #cb9a5a" } } };
  const sinForma = () => { $("carga").hidden = true; $("mal").textContent = "No se pudo cargar el formulario. Si usas un bloqueador de anuncios, apágalo en esta página y vuelve a cargarla."; };
  function ponerForma() {
    const grupo = () => stripe.elements({ mode: "payment", amount: Math.round(total() * 100), currency: "mxn", locale: "es-419", allowedPaymentMethodTypes: ["card", "link"], appearance: apariencia });
    conBoton = grupo(); conTarjeta = grupo();   // aparte: pagar con un botón no debe pedir los campos de la tarjeta
    const botones = conBoton.create("expressCheckout", { buttonHeight: 50, layout: { maxColumns: 1, overflow: "never" }, paymentMethods: { applePay: "always", googlePay: "always", link: "auto" }, buttonType: { applePay: "plain", googlePay: "plain" } });
    // Solo salen los que sirven en ese celular o navegador; si no hay ninguno, queda la tarjeta
    botones.on("availablepaymentmethodschange", ({ paymentMethods: m }) => { $("oTarjeta").hidden = !m || !Object.values(m).some((x) => x === true || x?.available); });
    botones.on("confirm", (e) => pagar(conBoton, e)); botones.on("loaderror", () => { $("rapido").hidden = $("oTarjeta").hidden = true; });
    botones.mount("#rapido");
    const campos = conTarjeta.create("payment", { layout: "tabs", defaultValues: { billingDetails: { email: datos.correo || "", address: { country: "MX" } } }, wallets: { applePay: "never", googlePay: "never", link: "never" } });
    campos.on("ready", () => { $("carga").hidden = true; }); campos.on("loaderror", () => { $("fPago").hidden = true; sinForma(); });
    $("fPago").hidden = false; campos.mount("#tarjeta");
    $("fPago").onsubmit = (e) => { e.preventDefault(); pagar(conTarjeta); };
  }

  // ---------- Pagar ----------
  const listo = (texto) => avisar("Pago aprobado", datos.prueba ? "Fue una prueba: no se cobró dinero ni se sumaron días." : texto || `Pagaste ${dinero(total())}. Tu acceso queda hasta el ${$("cHasta").textContent}.`);
  async function seguir(id, veces = 40) {   // pregunta hasta saber cómo quedó
    for (let i = 0; i < veces; i++) { await espera(3000); const r = await pedir({ accion: "revisar", id }); if (r.estado && !["pendiente", "nada"].includes(r.estado)) return r; }
    return { estado: "pendiente" };
  }
  let ocupado = false;
  const ocupar = (si) => { ocupado = si; $("meses").disabled = $("btnPagar").disabled = si; $("btnPagar").textContent = si ? "Procesando…" : `Pagar ${dinero(total())}`; };
  async function pagar(grupo, boton) {   // si termina con error, el formulario se queda con sus datos para corregir
    if (ocupado) return boton?.paymentFailed({ reason: "fail" });
    ocupar(true); $("mal").textContent = "";
    const fallo = (texto) => {
      boton?.paymentFailed({ reason: "fail" }); $("vAviso").hidden = true; $("vPagar").hidden = false;
      $("mal").textContent = texto; $("mal").scrollIntoView({ block: "center" });
    };
    try {
      const revisado = await grupo.submit();
      if (revisado.error) return revisado.error.type === "validation_error" ? boton?.paymentFailed({ reason: "fail" }) : fallo(revisado.error.message);   // Stripe ya marca el campo que falta
      const { error, confirmationToken } = await stripe.createConfirmationToken({ elements: grupo, params: { return_url: location.origin + location.pathname } });
      if (error) return fallo(error.message || "Revisa los datos de tu tarjeta.");
      const id = crypto.randomUUID();
      let r = await pedir({ accion: "pagar", id, meses, monto: total(), tarjeta: confirmationToken.id });
      if (r.reto) {   // algunos bancos piden confirmar que eres tú: Stripe enseña aquí mismo la pantalla del banco
        const reto = await stripe.handleNextAction({ clientSecret: r.reto });
        r = await pedir({ accion: "revisar", id, cancelar: !!reto.error });
      }
      if (r.perdido || r.estado === "pendiente") { avisar("Estamos confirmando tu pago", "No cierres esta página ni pagues otra vez.", ""); r = await seguir(id); }
      if (r.estado === "pagado") return listo(r.mensaje);
      if (r.estado === "pendiente") return avisar("Tu pago está en revisión", "Stripe lo está revisando. En cuanto lo apruebe, tu acceso se extiende solo. No pagues otra vez.");
      if (datos.prueba && r.estado === "rechazado") return fallo("No pasó. En modo de prueba solo sirve la tarjeta 4242 4242 4242 4242; las tarjetas de verdad se rechazan y no se les cobra.");
      fallo(r.mensaje || r.error || "No se pudo completar el pago. Intenta otra vez.");
    } catch { fallo("Algo falló. Revisa tu internet y tu panel antes de pagar otra vez."); } finally { ocupar(false); }
  }

  (async () => {
    const { data } = await db.auth.getSession();
    if (!data.session) return avisar("Entra a tu panel", "Para pagar, primero entra con tu cuenta de administrador.", "Entrar");
    const [p, d] = await Promise.all([db.rpc("mi_plan"), pedir({ accion: "datos" })]); plan = p.data; datos = d;
    if (!plan) return avisar("No encontramos tu barbería", "Entra con la cuenta del administrador de tu barbería.");
    if (!plan.activo) return avisar("Tu barbería está pausada", "Escríbenos antes de pagar.");
    if (d.error !== undefined || !plan.tarjeta) return avisar("El pago con tarjeta no está disponible", d.error || "Vuelve a tu panel para ver las otras formas de pago.");
    if (!plan.pagado_hasta && !datos.prueba) return avisar("No necesitas pagar", "Tu barbería tiene acceso sin fecha de vencimiento.");
    $("deQuien").textContent = plan.nuevo ? `Tu cuenta ya está creada. Al pagar, se abre ${plan.nombre}.` : plan.nombre; if (plan.nuevo) $("pTitulo").textContent = "Falta pagar tu plan";
    $("otras").hidden = !(plan.datos_pago || plan.whatsapp); $("esPrueba").hidden = !datos.prueba;
    pintarMeses(); pintarCuenta(); $("vAviso").hidden = true; $("vPagar").hidden = false;
    try { await cargarSDK(); stripe = window.Stripe(datos.publica, { locale: "es-419" }); ponerForma(); } catch { sinForma(); }
  })().catch(() => avisar("No se pudo abrir tu pago", "Revisa tu internet y vuelve a cargar la página."));
})();
