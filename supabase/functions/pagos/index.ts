// =========================================================
//  Función "pagos": cobro con tarjeta por Mercado Pago (Checkout Pro).
//
//  El cliente paga en la página de Mercado Pago: aquí nunca pasan ni se
//  guardan datos de tarjetas. El monto sale de la base de datos, no del
//  navegador, y un pago solo se da por bueno si Mercado Pago lo confirma.
//
//  Cómo instalarla (después de ejecutar 26_en_linea.sql; ver LEEME):
//  1. Supabase → Edge Functions → Secrets: MP_ACCESS_TOKEN y MP_WEBHOOK_SECRET.
//  2. Deploy a new function → Via Editor, nombre: pagos, pega este archivo.
//  3. En Details, apaga «Verify JWT with legacy secret» (Mercado Pago no manda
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
const SITIO = "https://sotanodelbarbero.github.io";
const PREFIJO = "barberia-";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LLAVE = Deno.env.get("MP_ACCESS_TOKEN") || "";
const FIRMA = Deno.env.get("MP_WEBHOOK_SECRET") || "";

async function mp(ruta: string, op: RequestInit = {}) {
  const r = await fetch("https://api.mercadopago.com" + ruta, {
    ...op, signal: AbortSignal.timeout(12000),
    headers: { Authorization: `Bearer ${LLAVE}`, "Content-Type": "application/json", ...(op.headers || {}) },
  });
  const datos = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Mercado Pago ${r.status}: ${datos?.message || "sin detalle"}`);
  return datos;
}

// x-signature: «ts=…,v1=…», HMAC-SHA256 de id:<data.id>;request-id:<x-request-id>;ts:<ts>;
async function firmaValida(req: Request, id: string) {
  const partes = Object.fromEntries((req.headers.get("x-signature") || "").split(",").map((p) => p.split("=").map((s) => s.trim())));
  const pedido = req.headers.get("x-request-id") || "";
  if (!partes.ts || !/^[0-9a-f]{64}$/i.test(partes.v1 || "") || !pedido) return false;
  const te = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", te.encode(FIRMA), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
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
    // Guarda lo que Mercado Pago dice de un pago. Repetirlo no cambia nada.
    // deno-lint-ignore no-explicit-any
    const anotar = async (p: any) => {
      const ref = String(p.external_reference || "");
      if (!ref.startsWith(PREFIJO) || p.currency_id !== "MXN") return;
      const id = Number(ref.slice(PREFIJO.length));
      if (!Number.isSafeInteger(id)) return;
      const { error } = await sb.rpc("pago_mercadopago", { p_id: id, p_mp: String(p.id), p_estado: p.status, p_monto: p.transaction_amount });
      if (error) throw new Error(error.message);
    };

    const url = new URL(req.url);
    const cuerpo = await req.json().catch(() => ({}));

    // ---------- Aviso de Mercado Pago ----------
    if (!cuerpo.accion) {
      const tipo = url.searchParams.get("type") || cuerpo.type;
      const id = String(url.searchParams.get("data.id") || cuerpo.data?.id || "");
      if (!FIRMA) return responder({ error: "Falta MP_WEBHOOK_SECRET" }, 503);
      if (!id || !(await firmaValida(req, id))) return responder({ error: "Firma inválida" }, 401);
      if (tipo !== "payment" || !/^\d+$/.test(id)) return responder({ ok: true });
      // Se consulta el pago de verdad: el contenido del aviso no se toma en cuenta.
      // Si algo falla se responde 500 y Mercado Pago lo vuelve a intentar.
      await anotar(await mp(`/v1/payments/${id}`));
      return responder({ ok: true });
    }

    // ---------- Panel: ¿ya está lista la conexión? ----------
    if (cuerpo.accion === "estado") return responder({ listo: !!(LLAVE && FIRMA) });

    // ---------- Página del cliente (con el enlace secreto de su cita o pedido) ----------
    if (!LLAVE || !FIRMA) return responder({ error: "El pago con tarjeta todavía no está activo." }, 503);
    if (!UUID.test(cuerpo.token || "")) return responder({ error: "Enlace inválido" }, 400);
    const { data: g, error } = await sb.rpc("_pago_de", { p_token: cuerpo.token });
    if (error) throw new Error(error.message);
    if (!g?.id) return responder({ error: "No encontramos ese pago." }, 404);

    // Al volver de Mercado Pago: preguntar ahí mismo, por si el aviso tarda
    if (cuerpo.accion === "revisar") {
      if (g.estado !== "pagado" && g.mp_url) {
        const r = await mp(`/v1/payments/search?sort=date_created&criteria=desc&external_reference=${PREFIJO}${g.id}`);
        // deno-lint-ignore no-explicit-any
        const bueno = (r.results || []).find((p: any) => p.status === "approved");
        if (bueno) await anotar(bueno);
      }
      const { data } = await sb.from("pagos").select("estado").eq("id", g.id).single();
      return responder({ estado: data?.estado });
    }

    if (cuerpo.accion === "crear") {
      if (g.estado !== "pendiente" || Date.parse(g.vence_en) < Date.now()) return responder({ error: "Este pago ya no está pendiente. Actualiza la página." }, 409);
      const { data: cfg } = await sb.from("cobros_config").select("tarjeta").eq("sucursal_id", g.sucursal_id).maybeSingle();
      if (!cfg?.tarjeta) return responder({ error: "El pago con tarjeta no está activo." }, 409);
      if (g.mp_url) return responder({ url: g.mp_url });   // el mismo cobro: evita pagar dos veces
      const vuelta = `${SITIO}/${g.cita_id ? `cita.html?c=${cuerpo.token}` : `tienda.html?p=${cuerpo.token}`}&pago=vuelta`;
      const pref = await mp("/checkout/preferences", {
        method: "POST",
        body: JSON.stringify({
          items: [{ id: String(g.id), title: `${g.tipo === "anticipo" ? "Anticipo: " : ""}${g.concepto}`, quantity: 1, currency_id: "MXN", unit_price: Number(g.monto) }],
          external_reference: `${PREFIJO}${g.id}`,
          back_urls: { success: vuelta, failure: vuelta, pending: vuelta }, auto_return: "approved",
          notification_url: `${Deno.env.get("SUPABASE_URL")}/functions/v1/pagos?source_news=webhooks`,
          expires: true, expiration_date_to: new Date(g.vence_en).toISOString(),
          binary_mode: true,   // aprobado o rechazado, sin quedar «en proceso»
          payment_methods: { excluded_payment_types: [{ id: "ticket" }, { id: "atm" }, { id: "bank_transfer" }] },   // solo lo que se confirma al momento
          statement_descriptor: "SOTANO BARBERO",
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
