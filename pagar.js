/* Pagar la mensualidad con tarjeta, sin salir de la página (33_mensualidad.sql y la función «mensualidad»).
   Los campos de la tarjeta los pone Mercado Pago (Card Payment Brick); aquí solo llega un código de un solo uso. */
(() => {
  const cfg = window.BARBERIA, $ = (id) => document.getElementById(id);
  const db = supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, { global: { fetch: (u, o) => window.conexion(u, o) } });
  const dinero = (n) => "$" + Number(n).toLocaleString("es-MX", { maximumFractionDigits: 2 });
  const plural = (m) => `${m} ${m === 1 ? "mes" : "meses"}`, espera = (ms) => new Promise((r) => setTimeout(r, ms));
  let plan = null, datos = null, meses = 1, bricks = null, forma = null, vuelta = 0;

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
    const desde = Math.max(Date.now(), plan.pagado_hasta ? Date.parse(plan.pagado_hasta) : 0);
    $("cHasta").textContent = new Date(desde + meses * 30 * 864e5).toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric" });
  }
  function pintarMeses() {
    for (const m of [1, 3, 6, 12]) {
      const l = document.createElement("label"); l.innerHTML = `<input type="radio" name="meses" value="${m}"${m === meses ? " checked" : ""}><span>${plural(m)}<b>${dinero(plan.precio * m)}</b></span>`;
      $("meses").append(l);
    }
    $("meses").addEventListener("change", (e) => { meses = Number(e.target.value); pintarCuenta(); ponerForma(); });
  }

  // ---------- El formulario de Mercado Pago ----------
  const cargarSDK = () => new Promise((si, no) => { const s = document.createElement("script"); s.src = "https://sdk.mercadopago.com/js/v2"; s.onload = si; s.onerror = no; document.head.append(s); });
  const estilo = { theme: "dark", customVariables: { formBackgroundColor: "#161412", inputBackgroundColor: "#0d0b0a", baseColor: "#cb9a5a", baseColorFirstVariant: "#dcae70", baseColorSecondVariant: "#b9894b",
    buttonTextColor: "#17100a", textPrimaryColor: "#f1ece3", textSecondaryColor: "#aba396", outlinePrimaryColor: "#cb9a5a", outlineSecondaryColor: "#4d463d", errorColor: "#ff9d8a", borderRadiusSmall: "4px", borderRadiusMedium: "5px", borderRadiusLarge: "6px", formPadding: "0px" } };
  const sinForma = () => { $("carga").hidden = true; $("mal").textContent = "No se pudo cargar el formulario. Si usas un bloqueador de anuncios, apágalo en esta página y vuelve a cargarla."; };
  async function ponerForma() {
    const mia = ++vuelta; $("mal").textContent = ""; $("carga").hidden = false;
    try { await forma?.unmount(); } catch {} forma = null;
    if (mia !== vuelta) return;
    try {
      const f = await bricks.create("cardPayment", "mpTarjeta", {
        initialization: { amount: total(), payer: { email: datos.correo } },
        customization: { paymentMethods: { minInstallments: 1, maxInstallments: 1 }, visual: { hideFormTitle: true, style: estilo, texts: { formSubmit: `Pagar ${dinero(total())}` } } },
        callbacks: { onReady: () => { if (mia === vuelta) $("carga").hidden = true; }, onError: (e) => { if (e?.type === "critical") sinForma(); }, onSubmit: pagar },
      });
      if (mia !== vuelta) { try { await f?.unmount(); } catch {} return; }
      forma = f;
    } catch { if (mia === vuelta) sinForma(); }
  }

  // ---------- Pagar ----------
  const listo = (texto) => avisar("Pago aprobado", datos.prueba ? "Fue una prueba: no se cobró dinero ni se sumaron días." : texto || `Pagaste ${dinero(total())}. Tu acceso queda hasta el ${$("cHasta").textContent}.`);
  async function seguir(id, veces = 40) {   // pregunta hasta saber cómo quedó
    for (let i = 0; i < veces; i++) { await espera(3000); const r = await pedir({ accion: "revisar", id }); if (r.estado && !["pendiente", "nada"].includes(r.estado)) return r; }
    return { estado: "pendiente" };
  }
  let ocupado = false;
  async function pagar(tarjeta) {   // si termina con error, el formulario se queda con sus datos para corregir
    if (ocupado) throw new Error("ocupado");
    ocupado = true; $("mal").textContent = ""; $("meses").disabled = true;
    const id = crypto.randomUUID();
    try {
      let r = await pedir({ accion: "pagar", id, meses, monto: total(), tarjeta });
      if (r.reto) r = await confirmarConBanco(id, r.reto);
      else if (r.perdido || r.estado === "pendiente") { avisar("Estamos confirmando tu pago", "No cierres esta página ni pagues otra vez.", ""); r = await seguir(id); }
      if (r.estado === "pagado") return listo(r.mensaje);
      if (r.estado === "pendiente") return avisar("Tu pago está en revisión", "Mercado Pago lo está revisando. En cuanto lo apruebe, tu acceso se extiende solo. No pagues otra vez.");
      $("vAviso").hidden = true; $("vPagar").hidden = false;
      $("mal").textContent = r.mensaje || r.error || "No se pudo completar el pago. Intenta otra vez."; $("mal").scrollIntoView({ block: "center" });
      throw new Error("rechazado");
    } finally { ocupado = false; $("meses").disabled = false; }
  }
  // Algunos bancos piden confirmar que eres tú: Mercado Pago enseña aquí mismo la pantalla del banco
  async function confirmarConBanco(id, reto) {
    $("mpTarjeta").hidden = true; $("mpBanco").hidden = false; $("tTitulo").textContent = "Confirma con tu banco";
    let b = null;
    try {
      b = await bricks.create("statusScreen", "mpBanco", { initialization: { paymentId: reto.pago, additionalInfo: { externalResourceURL: reto.url, creq: reto.creq } },
        customization: { visual: { style: estilo } }, callbacks: { onReady() {}, onError() {} } });
    } catch {}
    const r = await seguir(id, 120);
    try { await b?.unmount(); } catch {}
    $("mpTarjeta").hidden = false; $("mpBanco").hidden = true; $("tTitulo").textContent = "Datos de tu tarjeta";
    return r;
  }

  (async () => {
    const { data } = await db.auth.getSession();
    if (!data.session) return avisar("Entra a tu panel", "Para pagar, primero entra con tu cuenta de administrador.", "Entrar");
    const [p, d] = await Promise.all([db.rpc("mi_plan"), pedir({ accion: "datos" })]); plan = p.data; datos = d;
    if (!plan) return avisar("No encontramos tu barbería", "Entra con la cuenta del administrador de tu barbería.");
    if (!plan.activo) return avisar("Tu barbería está pausada", "Escríbenos antes de pagar.");
    if (d.error !== undefined || !plan.tarjeta) return avisar("El pago con tarjeta no está disponible", d.error || "Vuelve a tu panel para ver las otras formas de pago.");
    if (!plan.pagado_hasta && !datos.prueba) return avisar("No necesitas pagar", "Tu barbería tiene acceso sin fecha de vencimiento.");
    $("deQuien").textContent = plan.nombre; $("esPrueba").hidden = !datos.prueba;
    pintarMeses(); pintarCuenta(); $("vAviso").hidden = true; $("vPagar").hidden = false;
    try { await cargarSDK(); bricks = new window.MercadoPago(datos.publica, { locale: "es-MX" }).bricks(); } catch { return sinForma(); }
    ponerForma();
  })().catch(() => avisar("No se pudo abrir tu pago", "Revisa tu internet y vuelve a cargar la página."));
})();
