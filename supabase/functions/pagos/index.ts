// =========================================================
//  Función "pagos": cobro con tarjeta por Mercado Pago (Checkout Pro).
//
//  El cliente paga en la página de Mercado Pago: aquí nunca pasan ni se
//  guardan datos de tarjetas. El monto sale de la base de datos, no del
//  navegador, y un pago solo se da por bueno si Mercado Pago lo confirma.
//
//  Cada barbería conecta SU cuenta en el panel (Mi página › Tarjeta) y ahí le
//  llega el dinero. Sus llaves se leen de la base de datos (32_funciones.sql).
//
//  Cómo instalarla (después de ejecutar 32_funciones.sql; ver LEEME):
//  1. Deploy a new function → Via Editor, nombre: pagos, pega este archivo.
//  2. En Details, apaga «Verify JWT with legacy secret» (Mercado Pago no manda
//     esa llave; la función revisa la firma por su cuenta).
// =========================================================
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const responder = (cuerpo: unknown, estado = 200) =>
  new Response(JSON.stringify(cuerpo), { status: estado, headers: { ...CORS, "Content-Type": "application/json" } });
const PREFIJO = "barberia-";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Llaves = { token: string; firma: string };
// Lo que sale en el estado de cuenta del cliente: hasta 13 letras, sin acentos
const enEstadoDeCuenta = (n: string) =>
  n.normalize("NFD").replace(/[^A-Za-z0-9 ]/g, "").replace(/\s+/g, " ").trim().toUpperCase().slice(0, 13).trim() || "BARBERIA";

async function mp(llave: string, ruta: string, op: RequestInit = {}) {
  const r = await fetch("https://api.mercadopago.com" + ruta, {
    ...op, signal: AbortSignal.timeout(12000),
    headers: { Authorization: `Bearer ${llave}`, "Content-Type": "application/json", ...(op.headers || {}) },
  });
  const datos = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Mercado Pago ${r.status}: ${datos?.message || "sin detalle"}`);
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
  // verify compara en tiempo constante
  return await crypto.subtle.verify("HMAC", k, v1, te.encode(`id:${id.toLowerCase()};request-id:${pedido};ts:${partes.ts};`));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return responder({ error: "Método no permitido" }, 405);
  try {
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const llavesDe = async (neg: number): Promise<Llaves | null> => {
      const { data, error } = await sb.rpc("_mp_llaves", { p_neg: neg });
      if (error) throw new Error(error.message);
      return data?.token && data?.firma ? data : null;
    };
    // Guarda lo que la cuenta de esa barbería dice de un pago. Repetirlo no cambia nada.
    // La base de datos no lo acepta si el pago es de otra barbería.
    // deno-lint-ignore no-explicit-any
    const anotar = async (neg: number, p: any) => {
      const ref = String(p.external_reference || "");
      if (!ref.startsWith(PREFIJO) || p.currency_id !== "MXN") return;
      const id = Number(ref.slice(PREFIJO.length));
      if (!Number.isSafeInteger(id)) return;
      const { error } = await sb.rpc("pago_mercadopago_de", { p_neg: neg, p_id: id, p_mp: String(p.id), p_estado: p.status, p_monto: p.transaction_amount });
      if (error) throw new Error(error.message);
    };

    const url = new URL(req.url);
    const cuerpo = await req.json().catch(() => ({}));

    // ---------- Aviso de Mercado Pago ----------
    if (!cuerpo.accion) {
      const tipo = url.searchParams.get("type") || cuerpo.type;
      const id = String(url.searchParams.get("data.id") || cuerpo.data?.id || "");
      // De qué barbería es: va en la dirección del aviso (…/pagos?neg=3). Con su clave se revisa la firma.
      const neg = Number(url.searchParams.get("neg"));
      const llaves = Number.isSafeInteger(neg) && neg > 0 ? await llavesDe(neg) : null;
      if (!llaves || !id || !(await firmaValida(req, id, llaves.firma))) return responder({ error: "Firma inválida" }, 401);
      if (tipo !== "payment" || !/^\d+$/.test(id)) return responder({ ok: true });
      // Se consulta el pago de verdad: el contenido del aviso no se toma en cuenta.
      // Si algo falla se responde 500 y Mercado Pago lo vuelve a intentar.
      await anotar(neg, await mp(llaves.token, `/v1/payments/${id}`));
      return responder({ ok: true });
    }

    // ---------- Página del cliente (con el enlace secreto de su cita o pedido) ----------
    if (!UUID.test(cuerpo.token || "")) return responder({ error: "Enlace inválido" }, 400);
    const { data: g, error } = await sb.rpc("_pago_de", { p_token: cuerpo.token });
    if (error) throw new Error(error.message);
    if (!g?.id) return responder({ error: "No encontramos ese pago." }, 404);
    const { data: app, error: eA } = await sb.rpc("datos_funciones");
    if (eA || !app?.sitio) throw new Error("falta 32_funciones.sql");
    const suc = app.sucursales.find((s: { id: number }) => s.id === g.sucursal_id);
    const neg = app.negocios.find((n: { id: number }) => n.id === suc?.negocio_id);
    const llaves = neg ? await llavesDe(neg.id) : null;
    if (!llaves) return responder({ error: "El pago con tarjeta todavía no está activo." }, 503);

    // Al volver de Mercado Pago: preguntar ahí mismo, por si el aviso tarda
    if (cuerpo.accion === "revisar") {
      if (g.estado !== "pagado" && g.mp_url) {
        const r = await mp(llaves.token, `/v1/payments/search?sort=date_created&criteria=desc&external_reference=${PREFIJO}${g.id}`);
        // deno-lint-ignore no-explicit-any
        const bueno = (r.results || []).find((p: any) => p.status === "approved");
        if (bueno) await anotar(neg.id, bueno);
      }
      const { data } = await sb.from("pagos").select("estado").eq("id", g.id).single();
      return responder({ estado: data?.estado });
    }

    if (cuerpo.accion === "crear") {
      if (g.estado !== "pendiente" || Date.parse(g.vence_en) < Date.now()) return responder({ error: "Este pago ya no está pendiente. Actualiza la página." }, 409);
      const { data: cfg } = await sb.from("cobros_config").select("tarjeta").eq("sucursal_id", g.sucursal_id).maybeSingle();
      if (!cfg?.tarjeta) return responder({ error: "El pago con tarjeta no está activo." }, 409);
      if (g.mp_url) return responder({ url: g.mp_url });   // el mismo cobro: evita pagar dos veces
      const vuelta = `${app.sitio}/${neg.slug}/${g.cita_id ? `cita.html?c=${cuerpo.token}` : `tienda.html?p=${cuerpo.token}`}&pago=vuelta`;
      const pref = await mp(llaves.token, "/checkout/preferences", {
        method: "POST",
        body: JSON.stringify({
          items: [{ id: String(g.id), title: `${g.tipo === "anticipo" ? "Anticipo: " : ""}${g.concepto}`, quantity: 1, currency_id: "MXN", unit_price: Number(g.monto) }],
          external_reference: `${PREFIJO}${g.id}`,
          back_urls: { success: vuelta, failure: vuelta, pending: vuelta }, auto_return: "approved",
          notification_url: `${Deno.env.get("SUPABASE_URL")}/functions/v1/pagos?neg=${neg.id}&source_news=webhooks`,
          expires: true, expiration_date_to: new Date(g.vence_en).toISOString(),
          binary_mode: true,   // aprobado o rechazado, sin quedar «en proceso»
          payment_methods: { excluded_payment_types: [{ id: "ticket" }, { id: "atm" }, { id: "bank_transfer" }] },   // solo lo que se confirma al momento
          statement_descriptor: enEstadoDeCuenta(neg.corto || neg.nombre),
        }),
      });
      await sb.from("pagos").update({ mp_url: pref.init_point }).eq("id", g.id);
      return responder({ url: pref.init_point });
    }
    return responder({ error: "Acción desconocida" }, 400);
  } catch (e) {
    console.log("pagos:", String((e as Error)?.message || e));
    return responder({ error: "No se pudo completar el pago. Intenta otra vez." }, 500);
  }
});
