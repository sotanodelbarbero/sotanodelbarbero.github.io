// =========================================================
//  Función "mensualidad": las barberías pagan su plan con tarjeta en pagar.html.
//
//  La tarjeta se escribe en los campos de Mercado Pago (Card Payment Brick):
//  aquí solo llega un código de un solo uso, nunca el número. El precio sale de
//  la base de datos y el acceso se extiende solo si Mercado Pago confirma el pago.
//
//  Cómo instalarla (después de ejecutar 33_mensualidad.sql):
//  1. Deploy a new function → Via Editor, nombre: mensualidad, pega este archivo.
//  2. En Details, apaga «Verify JWT with legacy secret» (Mercado Pago no manda
//     esa llave; la función revisa la sesión y la firma por su cuenta).
//  3. Las llaves se conectan en dueno.html › Cómo nos pagan.
// =========================================================
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-negocio, x-sucursal",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const responder = (cuerpo: unknown, estado = 200) =>
  new Response(JSON.stringify(cuerpo), { status: estado, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store, max-age=0" } });
const PREFIJO = "mensualidad-";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class ErrorMP extends Error { constructor(public estado: number, mensaje: string) { super(mensaje); } }
async function mp(llave: string, ruta: string, op: RequestInit = {}) {
  const r = await fetch("https://api.mercadopago.com" + ruta, {
    ...op, signal: AbortSignal.timeout(25000),
    headers: { Authorization: `Bearer ${llave}`, "Content-Type": "application/json", ...(op.headers || {}) },
  });
  const datos = await r.json().catch(() => ({}));
  if (!r.ok) throw new ErrorMP(r.status, `Mercado Pago ${r.status}: ${datos?.message || "sin detalle"}`);
  return datos;
}

// x-signature: «ts=…,v1=…», HMAC-SHA256 de id:<data.id>;request-id:<x-request-id>;ts:<ts>;
async function firmaValida(req: Request, id: string, firma: string) {
  const partes = Object.fromEntries((req.headers.get("x-signature") || "").split(",").map((p) => p.split("=").map((s) => s.trim())));
  const pedido = req.headers.get("x-request-id") || "";
  if (!partes.ts || !/^[0-9a-f]{64}$/i.test(partes.v1 || "") || !pedido) return false;
  const te = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", te.encode(firma), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const v1 = Uint8Array.from(partes.v1.match(/../g)!, (x: string) => parseInt(x, 16));
  return await crypto.subtle.verify("HMAC", k, v1, te.encode(`id:${id.toLowerCase()};request-id:${pedido};ts:${partes.ts};`));
}

// Por qué no pasó, dicho para la persona que está pagando
const MOTIVOS: Record<string, string> = {
  cc_rejected_insufficient_amount: "La tarjeta no tiene saldo suficiente. Prueba con otra.",
  cc_rejected_bad_filled_security_code: "El código de seguridad no es correcto.",
  cc_rejected_bad_filled_date: "La fecha de vencimiento no es correcta.",
  cc_rejected_bad_filled_card_number: "El número de la tarjeta no es correcto.",
  cc_rejected_bad_filled_other: "Revisa los datos de la tarjeta.",
  cc_rejected_call_for_authorize: "Tu banco pide que autorices este pago. Llámales y vuelve a intentar.",
  cc_rejected_card_disabled: "La tarjeta no está activa. Llama a tu banco para activarla.",
  cc_rejected_duplicated_payment: "Ya hiciste un pago igual hace poco. Revisa tu panel antes de pagar otra vez.",
  cc_rejected_max_attempts: "Llegaste al límite de intentos con esta tarjeta. Prueba con otra.",
  cc_rejected_high_risk: "Mercado Pago no aprobó este pago por seguridad. Prueba con otra tarjeta.",
};
const motivo = (d?: string) => MOTIVOS[d || ""] || "Tu banco no aprobó el pago. Prueba con otra tarjeta.";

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
      const id = String(p.external_reference || "").slice(PREFIJO.length);
      if (!String(p.external_reference || "").startsWith(PREFIJO) || !UUID.test(id) || p.currency_id !== "MXN") return Promise.resolve(null);
      return rpc("_plat_cobro_anotar", { p_id: id, p_mp: String(p.id), p_estado: p.status, p_detalle: p.status_detail || null, p_monto: p.transaction_amount });
    };
    const url = new URL(req.url);
    const cuerpo = await req.json().catch(() => ({}));

    // ---------- Aviso de Mercado Pago ----------
    if (!cuerpo.accion) {
      const id = String(url.searchParams.get("data.id") || cuerpo.data?.id || "");
      const llaves = await rpc("_plat_mp");
      if (!llaves?.firma || !id || !(await firmaValida(req, id, llaves.firma))) return responder({ error: "Firma inválida" }, 401);
      if ((url.searchParams.get("type") || cuerpo.type) !== "payment" || !/^\d+$/.test(id)) return responder({ ok: true });
      // Se consulta el pago de verdad. Si algo falla se responde 500 y Mercado Pago lo vuelve a mandar.
      await anotar(await mp(llaves.token, `/v1/payments/${id}`));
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
      const [publica, token, firma] = ["publica", "token", "firma"].map((k) => String(cuerpo[k] || "").trim());
      const forma = /^(APP_USR|TEST)-[A-Za-z0-9_-]{20,250}$/;
      if (!forma.test(publica)) return responder({ error: "Esa Public Key no es válida. Cópiala completa." }, 400);
      if (!forma.test(token)) return responder({ error: "Ese Access Token no es válido. Cópialo completo." }, 400);
      if (publica === token) return responder({ error: "Pegaste la misma clave dos veces." }, 400);
      if (publica.startsWith("TEST") !== token.startsWith("TEST")) return responder({ error: "Una clave es de prueba y la otra no. Copia las dos de la misma pantalla." }, 400);
      if (!/^[A-Za-z0-9]{32,128}$/.test(firma)) return responder({ error: "Esa clave secreta no es válida. Cópiala completa de «Webhooks»." }, 400);
      let cuenta;
      try { cuenta = await mp(token, "/users/me"); } catch (e) {
        if (e instanceof ErrorMP && [400, 401, 403].includes(e.estado)) return responder({ error: "Mercado Pago no reconoce ese Access Token. Cópialo otra vez." }, 400);
        throw e;
      }
      if (cuenta.site_id && cuenta.site_id !== "MLM") return responder({ error: "Esa cuenta de Mercado Pago no es de México." }, 400);
      const prueba = token.startsWith("TEST") || (cuenta.tags || []).includes("test_user") || /^TEST(USER)?/i.test(cuenta.nickname || "");
      await rpc("_plat_mp_guardar", { p_publica: publica, p_token: token, p_firma: firma, p_prueba: prueba });
      return responder({ listo: true, prueba, termina: token.slice(-4) });
    }

    // ---------- La barbería paga ----------
    const llaves = await rpc("_plat_mp");
    if (!llaves?.token || (llaves.prueba && !(await rpc("_plat_es_dueno", { p_user: yo.id })))) return responder({ error: "El pago con tarjeta todavía no está activo." }, 503);
    // Pregunta a Mercado Pago cómo quedó un intento
    // deno-lint-ignore no-explicit-any
    const resolver = async (c: any): Promise<string> => {
      if (c.estado !== "pendiente") return c.estado;
      let p = null;
      const soltar = () => rpc("_plat_cobro_anotar", { p_id: c.id, p_mp: null, p_estado: "cancelled", p_detalle: "sin_pago", p_monto: null });
      if (c.prueba !== llaves.prueba) return c.prueba ? (await soltar()) || c.estado : c.estado;   // cambió la cuenta: el de prueba se suelta, el real se queda en revisión
      if (c.mp_id) p = await mp(llaves.token, `/v1/payments/${c.mp_id}`);
      else p = (await mp(llaves.token, `/v1/payments/search?sort=date_created&criteria=desc&external_reference=${PREFIJO}${c.id}`)).results?.[0];
      if (p) { c.detalle = p.status_detail; return (await anotar(p)) || c.estado; }
      // Nunca llegó a Mercado Pago: se da por cancelado y se puede volver a intentar
      if (c.segundos > 180) return (await soltar()) || c.estado;
      return c.estado;
    };

    if (cuerpo.accion === "datos") return responder({ publica: llaves.publica, prueba: llaves.prueba, correo: yo.email });

    if (cuerpo.accion === "revisar") {
      // deno-lint-ignore no-explicit-any
      const c = (await rpc("_plat_cobros_de", { p_user: yo.id })).find((x: any) => x.id === cuerpo.id);
      if (!c) return responder({ estado: "nada" });
      const estado = await resolver(c);
      return responder({ estado, mensaje: estado === "rechazado" ? motivo(c.detalle) : undefined });
    }

    if (cuerpo.accion === "pagar") {
      const t = cuerpo.tarjeta || {}, correo = String(t.payer?.email || yo.email || "").trim();
      if (!UUID.test(cuerpo.id || "") || typeof t.token !== "string" || !/^[\w-]{10,100}$/.test(t.token) || !/^[a-z_]{2,30}$/.test(t.payment_method_id || "")) return responder({ error: "Faltan datos de la tarjeta. Actualiza la página." }, 400);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(correo)) return responder({ error: "Escribe un correo completo." }, 400);
      // Si un intento anterior quedó sin respuesta, primero se averigua: así nadie paga dos veces
      for (const c of await rpc("_plat_cobros_de", { p_user: yo.id })) {
        if (c.estado === "pendiente" && c.id !== cuerpo.id && (await resolver(c)) === "pagado") return responder({ estado: "pagado", mensaje: "Tu pago anterior sí pasó. No te cobramos otra vez." });
      }
      const cobro = await rpc("_plat_cobro_crear", { p_user: yo.id, p_id: cuerpo.id, p_meses: Number(cuerpo.meses), p_monto: Number(cuerpo.monto) });
      if (!cobro.nuevo) return responder({ estado: cobro.estado });
      const doc = t.payer?.identification;
      let p;
      try {
        p = await mp(llaves.token, "/v1/payments", {
          method: "POST", headers: { "X-Idempotency-Key": cuerpo.id },
          body: JSON.stringify({
            transaction_amount: Number(cobro.monto), token: t.token, installments: 1, payment_method_id: t.payment_method_id,
            ...(t.issuer_id ? { issuer_id: t.issuer_id } : {}),
            description: `Software para Barberos, ${cuerpo.meses === 1 ? "1 mes" : `${Number(cuerpo.meses)} meses`}`,
            payer: { email: correo, ...(doc?.type && doc?.number ? { identification: { type: String(doc.type), number: String(doc.number) } } : {}) },
            external_reference: PREFIJO + cuerpo.id, statement_descriptor: "SOFTBARBEROS",
            notification_url: `${Deno.env.get("SUPABASE_URL")}/functions/v1/mensualidad?source_news=webhooks`,
            three_d_secure_mode: "optional",   // si el banco lo pide, la persona confirma que es ella
          }),
        });
      } catch (e) {
        console.log("mensualidad:", String((e as Error)?.message || e));
        if (e instanceof ErrorMP && e.estado >= 400 && e.estado < 500 && ![408, 409, 429].includes(e.estado)) {   // no lo aceptó: seguro no cobró
          await rpc("_plat_cobro_anotar", { p_id: cuerpo.id, p_mp: null, p_estado: "rejected", p_detalle: "datos", p_monto: null });
          return responder({ estado: "rechazado", mensaje: "Mercado Pago no aceptó los datos. Revísalos e intenta otra vez." });
        }
        return responder({ estado: "pendiente", mensaje: "Estamos confirmando tu pago. No pagues otra vez." });   // no se sabe: se averigua con «revisar»
      }
      const estado = await anotar(p);
      const reto = p.status_detail === "pending_challenge" && p.three_ds_info?.external_resource_url
        ? { pago: String(p.id), url: p.three_ds_info.external_resource_url, creq: p.three_ds_info.creq } : undefined;
      return responder({ estado: estado || "pendiente", reto, mensaje: estado === "rechazado" ? motivo(p.status_detail) : undefined });
    }
    return responder({ error: "Acción desconocida" }, 400);
  } catch (e) {
    const x = e as Error & { nuestro?: boolean };
    if (x.nuestro) return responder({ error: x.message }, 409);   // los avisos de la base de datos ya están escritos para la persona
    console.log("mensualidad:", String(x?.message || e));
    return responder({ error: "No se pudo completar. Intenta otra vez." }, 500);
  }
});
