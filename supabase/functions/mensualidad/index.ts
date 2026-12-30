// =========================================================
//  Función "mensualidad": las barberías pagan su plan con tarjeta en pagar.html.
//
//  La tarjeta se escribe en los campos de Stripe (o se paga con Apple Pay, Google
//  Pay o Link): aquí solo llega un código de un solo uso, nunca el número. El precio
//  sale de la base de datos y el acceso se extiende solo si Stripe confirma el pago.
//
//  Cómo instalarla (después de ejecutar 33_mensualidad.sql):
//  1. Deploy a new function → Via Editor, nombre: mensualidad, pega este archivo.
//  2. En Details, apaga «Verify JWT with legacy secret» (Stripe no manda esa
//     llave; la función revisa la sesión y la firma por su cuenta).
//  3. Las llaves se conectan en dueno.html › Cómo nos pagan. Al conectarlas, la
//     función da de alta en Stripe los avisos de pago y el dominio.
// =========================================================
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-negocio, x-sucursal",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const responder = (cuerpo: unknown, estado = 200) =>
  new Response(JSON.stringify(cuerpo), { status: estado, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store, max-age=0" } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERSION = "2026-12-16.endive";   // la misma familia que el stripe.js de pagar.js
const AVISOS = ["payment_intent.succeeded", "payment_intent.payment_failed", "payment_intent.canceled", "charge.refunded", "charge.dispute.closed"];

// deno-lint-ignore no-explicit-any
class ErrorStripe extends Error { constructor(public estado: number, public error: any) { super(`Stripe ${estado}: ${error?.code || error?.type || "sin detalle"} ${error?.param || ""}`); } }
// Stripe recibe formularios: { a: { b: 1 }, c: [2] } → a[b]=1&c[0]=2
function formulario(datos: Record<string, unknown>, dentro = "", f = new URLSearchParams()) {
  for (const [k, v] of Object.entries(datos)) {
    const nombre = dentro ? `${dentro}[${k}]` : k;
    if (v && typeof v === "object") formulario(v as Record<string, unknown>, nombre, f);
    else if (v !== undefined && v !== null) f.append(nombre, String(v));
  }
  return f;
}
async function stripe(llave: string, metodo: string, ruta: string, datos?: Record<string, unknown>, unaVez?: string) {
  const r = await fetch("https://api.stripe.com/v1/" + ruta, {
    method: metodo, signal: AbortSignal.timeout(25000), body: datos ? formulario(datos).toString() : undefined,
    headers: { Authorization: `Bearer ${llave}`, "Stripe-Version": VERSION, "Content-Type": "application/x-www-form-urlencoded", ...(unaVez ? { "Idempotency-Key": unaVez } : {}) },
  });
  const x = await r.json().catch(() => ({}));
  if (!r.ok) throw new ErrorStripe(r.status, x?.error);
  return x;
}

// Stripe-Signature: «t=…,v1=…», HMAC-SHA256 de <t>.<cuerpo tal cual>. Puede traer varias v1.
async function firmaValida(cabecera: string, texto: string, firma: string) {
  const partes = cabecera.split(",").map((p) => p.trim().split("="));
  const t = partes.find(([k]) => k === "t")?.[1] || "";
  if (!/^\d+$/.test(t) || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const te = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", te.encode(firma), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  for (const [n, v] of partes) {
    if (n !== "v1" || !/^[0-9a-f]{64}$/i.test(v || "")) continue;
    if (await crypto.subtle.verify("HMAC", k, Uint8Array.from(v.match(/../g)!, (x: string) => parseInt(x, 16)), te.encode(`${t}.${texto}`))) return true;
  }
  return false;
}

// Por qué no pasó, dicho para la persona que está pagando
const MOTIVOS: Record<string, string> = {
  insufficient_funds: "La tarjeta no tiene saldo suficiente. Prueba con otra.",
  incorrect_cvc: "El código de seguridad no es correcto.", invalid_cvc: "El código de seguridad no es correcto.",
  expired_card: "La tarjeta está vencida. Prueba con otra.",
  incorrect_number: "El número de la tarjeta no es correcto.", invalid_number: "El número de la tarjeta no es correcto.",
  call_issuer: "Tu banco pide que autorices este pago. Llámales y vuelve a intentar.",
  card_not_supported: "Esa tarjeta no acepta este tipo de pago. Prueba con otra.",
  card_velocity_exceeded: "Llegaste al límite de esa tarjeta. Prueba con otra.", withdrawal_count_limit_exceeded: "Llegaste al límite de esa tarjeta. Prueba con otra.",
  processing_error: "Hubo un error al procesar la tarjeta. Intenta otra vez.", try_again_later: "Tu banco no contestó. Intenta otra vez en unos minutos.",
  payment_intent_authentication_failure: "No se pudo confirmar con tu banco. Intenta otra vez o usa otra tarjeta.",
  authentication_required: "Tu banco pide confirmar este pago. Intenta otra vez.",
  sin_pago: "El pago no se completó. No se te cobró; puedes intentar otra vez.",
};
const motivo = (d?: string) => MOTIVOS[d || ""] || "Tu banco no aprobó el pago. Prueba con otra tarjeta.";
// Cómo va un pago, en las palabras de la base de datos
// deno-lint-ignore no-explicit-any
const estadoDe = (p: any) => p.status === "succeeded" ? (p.latest_charge?.refunded ? "refunded" : "approved") : p.status === "canceled" ? "cancelled" : p.status === "requires_payment_method" ? "rejected" : "pending";
// deno-lint-ignore no-explicit-any
const detalleDe = (p: any) => p.last_payment_error?.decline_code || p.last_payment_error?.code || (p.status === "canceled" ? "sin_pago" : null);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return responder({ error: "Método no permitido" }, 405);
  try {
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    // deno-lint-ignore no-explicit-any
    const rpc = async (f: string, a: Record<string, unknown> = {}): Promise<any> => {
      const { data, error } = await sb.rpc(f, a);
      if (error) throw Object.assign(new Error(error.message), { nuestro: error.code === "P0001" });
      return data;
    };
    // deno-lint-ignore no-explicit-any
    const anotar = (p: any): Promise<string | null> => {
      const id = String(p.metadata?.cobro || "");
      if (!UUID.test(id) || p.currency !== "mxn") return Promise.resolve(null);
      return rpc("_plat_cobro_anotar", { p_id: id, p_ref: String(p.id), p_estado: estadoDe(p), p_detalle: detalleDe(p), p_monto: Number(p.amount_received || 0) / 100 });
    };
    const consultar = (llave: string, id: string) => stripe(llave, "GET", `payment_intents/${id}?expand[]=latest_charge`);
    const texto = await req.text();
    let cuerpo; try { cuerpo = JSON.parse(texto) || {}; } catch { cuerpo = {}; }

    // ---------- Aviso de Stripe ----------
    const firmado = req.headers.get("Stripe-Signature");
    if (firmado) {
      const llaves = await rpc("_plat_stripe");
      if (!llaves?.firma || !(await firmaValida(firmado, texto, llaves.firma))) return responder({ error: "Firma inválida" }, 401);
      const o = cuerpo.data?.object || {}, id = o.object === "payment_intent" ? o.id : o.payment_intent;
      if (!AVISOS.includes(cuerpo.type) || !/^pi_\w+$/.test(id || "")) return responder({ ok: true });
      // Se consulta el pago de verdad. Si algo falla se responde 500 y Stripe lo vuelve a mandar.
      const p = await consultar(llaves.secreta, id);
      if (cuerpo.type !== "charge.dispute.closed") await anotar(p);
      else if (o.status === "lost" && UUID.test(p.metadata?.cobro || "")) await rpc("_plat_cobro_anotar", { p_id: p.metadata.cobro, p_ref: p.id, p_estado: "charged_back", p_detalle: "disputa", p_monto: null });
      return responder({ ok: true });
    }

    // ---------- Quién llama ----------
    const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: sesion } = await sb.auth.getUser(jwt);
    const yo = sesion?.user;
    if (!yo) return responder({ error: "Tu sesión expiró. Vuelve a entrar al panel." }, 401);

    // ---------- Los dueños conectan su cuenta ----------
    if (cuerpo.accion === "conectar") {
      if (!(await rpc("_plat_es_dueno", { p_user: yo.id }))) return responder({ error: "Solo los dueños del sistema." }, 403);
      const publica = String(cuerpo.publica || "").trim(), secreta = String(cuerpo.secreta || "").trim();
      if (!/^pk_(test|live)_[A-Za-z0-9]{10,250}$/.test(publica)) return responder({ error: "Esa clave publicable no es válida. Empieza con pk_; cópiala completa." }, 400);
      // rk_ es la clave limitada de Stripe: cobra, pero no puede sacar dinero de la cuenta
      if (!/^[sr]k_(test|live)_[A-Za-z0-9]{10,250}$/.test(secreta)) return responder({ error: "Esa clave secreta no es válida. Empieza con sk_ o rk_; cópiala completa." }, 400);
      const prueba = /^[sr]k_test_/.test(secreta), sinPermiso = (e: unknown) => e instanceof ErrorStripe && e.estado === 403;
      if (publica.startsWith("pk_test_") !== prueba) return responder({ error: "Una clave es de prueba y la otra no. Copia las dos de la misma pantalla." }, 400);
      let cuenta: { charges_enabled?: boolean } = {};
      try { cuenta = await stripe(secreta, "GET", "account"); } catch (e) {
        // Una clave limitada puede no tener permiso de ver la cuenta; los permisos que sí hacen falta se prueban abajo
        if (!(secreta.startsWith("rk_") && sinPermiso(e))) {
          if (e instanceof ErrorStripe && [400, 401, 403].includes(e.estado)) return responder({ error: "Stripe no reconoce esa clave secreta. Cópiala otra vez." }, 400);
          throw e;
        }
      }
      if (!prueba && cuenta.charges_enabled === false) return responder({ error: "Stripe todavía no activa tu cuenta para cobrar. Termina de llenar tus datos en Stripe y vuelve." }, 400);
      // Los avisos de pago llegan aquí. Los anteriores con esta misma dirección son de una conexión vieja y se quitan.
      const aqui = `${Deno.env.get("SUPABASE_URL")}/functions/v1/mensualidad`;
      let viejos: { id: string; url: string }[], aviso;
      try {
        await stripe(secreta, "GET", "payment_intents?limit=1");
        viejos = ((await stripe(secreta, "GET", "webhook_endpoints?limit=100")).data || []).filter((x: { url: string }) => x.url === aqui);
        aviso = await stripe(secreta, "POST", "webhook_endpoints", { url: aqui, enabled_events: AVISOS, api_version: VERSION, description: "Mensualidad de Software para Barberos" });
      } catch (e) {
        if (sinPermiso(e)) return responder({ error: "A esa clave le faltan permisos. En Stripe crea otra con «Acceso total, excepto operaciones confidenciales»." }, 400);
        throw e;
      }
      await rpc("_plat_stripe_guardar", { p_publica: publica, p_secreta: secreta, p_firma: aviso.secret, p_prueba: prueba });
      for (const v of viejos) await stripe(secreta, "DELETE", `webhook_endpoints/${v.id}`).catch(() => {});
      // Apple Pay, Google Pay y Link piden registrar el dominio. Sin esto la tarjeta funciona igual.
      let sitio = ""; try { const u = new URL(req.headers.get("Origin") || ""); if (u.protocol === "https:") sitio = u.hostname; } catch { /* sin página */ }
      if (sitio) await stripe(secreta, "POST", "payment_method_domains", { domain_name: sitio }).catch((e) => console.log("mensualidad:", String(e?.message || e)));
      return responder({ listo: true, prueba, termina: secreta.slice(-4) });
    }

    // ---------- La barbería paga ----------
    const llaves = await rpc("_plat_stripe");
    if (!llaves?.secreta || (llaves.prueba && !(await rpc("_plat_es_dueno", { p_user: yo.id })))) return responder({ error: "El pago con tarjeta todavía no está activo." }, 503);
    // Pregunta a Stripe cómo quedó un intento. Con «cancelar», uno que el banco dejó a medias se cierra para que ya no pueda cobrarse.
    // deno-lint-ignore no-explicit-any
    const resolver = async (c: any, cancelar = false): Promise<string> => {
      if (c.estado !== "pendiente") return c.estado;
      const soltar = () => { c.detalle = "sin_pago"; return rpc("_plat_cobro_anotar", { p_id: c.id, p_ref: null, p_estado: "cancelled", p_detalle: "sin_pago", p_monto: null }); };
      if (c.prueba !== llaves.prueba) return c.prueba ? (await soltar()) || c.estado : c.estado;   // cambió la cuenta: el de prueba se suelta, el real se queda en revisión
      let p;
      if (c.ref) p = await consultar(llaves.secreta, c.ref);
      else {
        const t = Math.floor(Date.now() / 1000) - c.segundos;
        const lista = await stripe(llaves.secreta, "GET", `payment_intents?limit=100&created[gte]=${t - 60}&created[lte]=${t + 180}&expand[]=data.latest_charge`);
        p = (lista.data || []).find((x: { metadata?: { cobro?: string } }) => x.metadata?.cobro === c.id);
      }
      if (p?.status === "requires_action" && (cancelar || c.segundos > 900)) {
        const id = p.id;
        p = await stripe(llaves.secreta, "POST", `payment_intents/${id}/cancel`).catch(() => consultar(llaves.secreta, id));   // si justo pasó, no se deja cancelar
      }
      if (p) { c.detalle = detalleDe(p); return (await anotar(p)) || c.estado; }
      // Nunca llegó a Stripe: se da por cancelado y se puede volver a intentar
      if (c.segundos > 180) return (await soltar()) || c.estado;
      return c.estado;
    };

    if (cuerpo.accion === "datos") return responder({ publica: llaves.publica, prueba: llaves.prueba, correo: yo.email });

    if (cuerpo.accion === "revisar") {
      // deno-lint-ignore no-explicit-any
      const c = (await rpc("_plat_cobros_de", { p_user: yo.id })).find((x: any) => x.id === cuerpo.id);
      if (!c) return responder({ estado: "nada" });
      const estado = await resolver(c, cuerpo.cancelar === true);
      return responder({ estado, mensaje: estado === "rechazado" ? motivo(c.detalle) : undefined });
    }

    if (cuerpo.accion === "pagar") {
      if (!UUID.test(cuerpo.id || "") || !/^ctoken_\w{5,100}$/.test(cuerpo.tarjeta || "")) return responder({ error: "Faltan datos de la tarjeta. Actualiza la página." }, 400);
      // Si un intento anterior quedó sin respuesta, primero se averigua: así nadie paga dos veces
      for (const c of await rpc("_plat_cobros_de", { p_user: yo.id })) {
        if (c.estado === "pendiente" && c.id !== cuerpo.id && (await resolver(c, true)) === "pagado") return responder({ estado: "pagado", mensaje: "Tu pago anterior sí pasó. No te cobramos otra vez." });
      }
      const cobro = await rpc("_plat_cobro_crear", { p_user: yo.id, p_id: cuerpo.id, p_meses: Number(cuerpo.meses), p_monto: Number(cuerpo.monto) });
      if (!cobro.nuevo) return responder({ estado: cobro.estado });
      let p;
      try {
        p = await stripe(llaves.secreta, "POST", "payment_intents", {
          amount: Math.round(Number(cobro.monto) * 100), currency: "mxn", confirm: true, confirmation_token: cuerpo.tarjeta, use_stripe_sdk: true,
          allowed_payment_method_types: ["card", "link"],
          description: `Software para Barberos, ${Number(cuerpo.meses) === 1 ? "1 mes" : `${Number(cuerpo.meses)} meses`}`,
          ...(yo.email ? { receipt_email: yo.email } : {}), metadata: { cobro: cuerpo.id }, expand: ["latest_charge"],
        }, cuerpo.id);
      } catch (e) {
        console.log("mensualidad:", String((e as Error)?.message || e));
        const s = e instanceof ErrorStripe ? e : null;
        if (!s || s.estado >= 500 || [408, 409, 429].includes(s.estado)) return responder({ estado: "pendiente", mensaje: "Estamos confirmando tu pago. No pagues otra vez." });   // no se sabe: se averigua con «revisar»
        const porque = s.error?.decline_code || s.error?.code || "datos";
        await rpc("_plat_cobro_anotar", { p_id: cuerpo.id, p_ref: s.error?.payment_intent?.id || null, p_estado: "rejected", p_detalle: porque, p_monto: null });
        return responder({ estado: "rechazado", mensaje: s.error?.type === "card_error" ? motivo(porque) : "No se pudo hacer el cobro. No se te cobró nada; intenta otra vez." });
      }
      const estado = (await anotar(p)) || "pendiente";
      return responder({ estado, reto: p.status === "requires_action" ? p.client_secret : undefined, mensaje: estado === "rechazado" ? motivo(detalleDe(p)) : undefined });
    }
    return responder({ error: "Acción desconocida" }, 400);
  } catch (e) {
    const x = e as Error & { nuestro?: boolean };
    if (x.nuestro) return responder({ error: x.message }, 409);   // los avisos de la base de datos ya están escritos para la persona
    console.log("mensualidad:", String(x?.message || e));
    return responder({ error: "No se pudo completar. Intenta otra vez." }, 500);
  }
});
