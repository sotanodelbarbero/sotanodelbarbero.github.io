// =========================================================
//  Función "calendario": pone las citas en el Google Calendar de cada quien.
//
//  - El panel la usa para conectar, desconectar y saber cómo va.
//  - Google regresa aquí cuando la persona acepta.
//  - La base de datos la llama cuando una cita cambia (25_google_calendar.sql).
//
//  Solo pide permiso para crear y manejar SU PROPIO calendario («Citas …»):
//  no puede ver los demás calendarios ni los eventos personales de nadie.
//
//  Cómo instalarla: ver «Google Calendar» en LEEME.md. En corto:
//  Edge Functions → Deploy a new function → nombre: calendario → pegar → Deploy,
//  apagar «Verify JWT with legacy secret» y poner los secretos
//  GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET.
// =========================================================
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};
const responder = (cuerpo: unknown, estado = 200) =>
  new Response(JSON.stringify(cuerpo), { status: estado, headers: { ...CORS, "Content-Type": "application/json" } });

const ZONA = "America/Mexico_City";
const URL_SB = Deno.env.get("SUPABASE_URL")!;
const MI_URL = URL_SB + "/functions/v1/calendario";   // esta misma va en Google como «URI de redireccionamiento»
const CLIENTE = (Deno.env.get("GOOGLE_CLIENT_ID") || "").trim();
const SECRETO = (Deno.env.get("GOOGLE_CLIENT_SECRET") || "").trim();
const PERMISO = "https://www.googleapis.com/auth/calendar.app.created";
const API = "https://www.googleapis.com/calendar/v3/calendars";

const sb = createClient(URL_SB, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

type Vinculo = { user_id: string; correo: string | null; refresh_token: string; calendario_id: string; todas: boolean; error: string | null };
type Persona = Vinculo & { rol: string; barbero_id: number | null; negocio_id: number; sucursal_id: number | null };
type Sucursal = { id: number; nombre: string; direccion: string | null; negocio_id: number };
// La página, las barberías y sus sucursales (32_funciones.sql)
type App = { sitio: string; negocios: { id: number; nombre: string }[]; sucursales: Sucursal[] };
async function leerApp(): Promise<App> {
  const { data, error } = await sb.rpc("datos_funciones");
  if (error || !data?.sitio) throw new Error("Falta ejecutar 32_funciones.sql en Supabase.");
  return data;
}
type Cita = {
  id: number; fecha: string; hora: string; duracion_min: number; cliente_nombre: string; estado: string;
  servicio_id: number; barbero_id: number | null; sucursal_id: number;
};

// ---------- Google ----------
// La persona quitó el permiso (o borró el calendario): reintentar no sirve, tiene que volver a conectar
class Reconectar extends Error {}

async function pedirToken(datos: Record<string, string>) {
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENTE, client_secret: SECRETO, ...datos }),
  });
  const j = await r.json().catch(() => ({}));
  if (j.error === "invalid_grant") throw new Reconectar("invalid_grant");
  if (!r.ok) throw new Error(`Google no dio el acceso: ${j.error || r.status}`);
  return j as { access_token: string; expires_in: number; refresh_token?: string; scope?: string; id_token?: string };
}
const accesos = new Map<string, { token: string; vence: number }>();
async function acceso(refresh: string) {
  const ya = accesos.get(refresh);
  if (ya && ya.vence > Date.now()) return ya.token;
  const t = await pedirToken({ grant_type: "refresh_token", refresh_token: refresh });
  accesos.set(refresh, { token: t.access_token, vence: Date.now() + (t.expires_in - 120) * 1000 });
  return t.access_token;
}
async function google(token: string, metodo: string, ruta: string, cuerpo?: unknown) {
  const r = await fetch(API + ruta, {
    method: metodo, headers: { Authorization: `Bearer ${token}`, ...(cuerpo ? { "Content-Type": "application/json" } : {}) },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const datos = await r.json().catch(() => null);
  return { estado: r.status, ok: r.ok, datos };
}
const calendario = (v: { calendario_id: string }) => "/" + encodeURIComponent(v.calendario_id);

// Quita el calendario de Google y el permiso. Si algo falla no importa: la persona también puede hacerlo desde su cuenta.
async function soltarGoogle(v: Vinculo) {
  try { await google(await acceso(v.refresh_token), "DELETE", calendario(v)); } catch (e) { console.log("no se borró el calendario", String(e)); }
  try { await fetch("https://oauth2.googleapis.com/revoke", { method: "POST", body: new URLSearchParams({ token: v.refresh_token }) }); } catch { /* ya no servía */ }
  accesos.delete(v.refresh_token);
}

// ---------- Citas → eventos ----------
async function personas(): Promise<Persona[]> {
  const { data: vin, error } = await sb.from("google_vinculos").select("*").is("error", null);
  if (error) throw new Error(error.message);
  if (!vin?.length) return [];
  const p = await sb.from("perfiles").select("user_id,rol,barbero_id,negocio_id").in("user_id", vin.map((v) => v.user_id));
  if (p.error) throw new Error(p.error.message);
  const b = await sb.from("barberos").select("id,sucursal_id").in("id", p.data!.map((x) => x.barbero_id).filter((x) => x != null));
  if (b.error) throw new Error(b.error.message);
  return vin.flatMap((v) => {
    const pf = p.data!.find((x) => x.user_id === v.user_id);
    if (!pf?.rol || !pf.negocio_id) return [];
    return [{ ...v, rol: pf.rol, barbero_id: pf.barbero_id, negocio_id: pf.negocio_id, sucursal_id: b.data!.find((x) => x.id === pf.barbero_id)?.sucursal_id ?? null }];
  });
}
// El admin: todas (o solo las suyas, si así lo eligió). El barbero: las suyas y las de «cualquiera» de su sucursal.
const leToca = (p: Persona, c: Cita) =>
  (p.rol === "admin" && p.todas) || (p.barbero_id != null && (c.barbero_id == null ? c.sucursal_id === p.sucursal_id : c.barbero_id === p.barbero_id));

type Nombres = { app: App; servicios: Map<number, string>; barberos: Map<number, string>; sucursales: Map<number, Sucursal> };
async function nombres(lista: Cita[]): Promise<Nombres> {
  const [app, s, b] = await Promise.all([
    leerApp(),
    sb.from("servicios").select("id,nombre").in("id", lista.map((c) => c.servicio_id)),
    sb.from("barberos").select("id,nombre").in("id", lista.map((c) => c.barbero_id).filter((x) => x != null)),
  ]);
  return {
    app,
    servicios: new Map((s.data || []).map((x) => [x.id, x.nombre])),
    barberos: new Map((b.data || []).map((x) => [x.id, x.nombre])),
    sucursales: new Map(app.sucursales.map((x) => [x.id, x])),
  };
}
function evento(c: Cita, p: Persona, n: Nombres) {
  const ini = new Date(`${c.fecha}T${c.hora.slice(0, 5)}:00Z`);   // «Z» solo para sumar minutos; la zona va aparte
  const local = (d: Date) => ({ dateTime: d.toISOString().slice(0, 19), timeZone: ZONA });
  const suc = n.sucursales.get(c.sucursal_id), varias = n.app.sucursales.filter((x) => x.negocio_id === suc?.negocio_id).length > 1;
  const con = c.barbero_id == null ? "cualquier barbero" : c.barbero_id === p.barbero_id ? "" : n.barberos.get(c.barbero_id) || "";
  return {
    status: "confirmed",
    summary: [`✂️ ${c.cliente_nombre}`, n.servicios.get(c.servicio_id), con].filter(Boolean).join(" · "),
    // Sin el teléfono del cliente: ese se queda en el panel
    description: `${varias && suc ? `Sucursal ${suc.nombre}\n` : ""}Ver, mover o cancelar en el panel:\n${n.app.sitio}/panel.html?suc=${c.sucursal_id}#citas\n\nLos cambios se hacen en el panel; lo que muevas aquí no cambia la cita.`,
    location: suc?.direccion || (varias ? suc?.nombre : "") || "",
    start: local(ini), end: local(new Date(ini.getTime() + c.duracion_min * 60000)),
    reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 60 }, { method: "popup", minutes: 10 }] },
  };
}
async function pasar(c: Cita | null, id: number, p: Persona, n: Nombres) {
  if (c && n.sucursales.get(c.sucursal_id)?.negocio_id !== p.negocio_id) return;   // cita de otra barbería: nunca va a su calendario
  const token = await acceso(p.refresh_token), eventos = calendario(p) + "/events", suyo = `${eventos}/cita${id}`;
  if (!c || c.estado === "cancelada" || !leToca(p, c)) {
    const r = await google(token, "DELETE", suyo);
    if (r.ok || r.estado === 404 || r.estado === 410) return;   // ya no estaba
    throw new Error("Google " + r.estado);
  }
  const ev = evento(c, p, n);
  // Primero se actualiza (también revive uno borrado); si no existía, se crea
  let r = await google(token, "PUT", suyo, ev);
  if (r.estado === 404 || r.estado === 410) {
    r = await google(token, "POST", eventos, { ...ev, id: `cita${id}` });
    if (r.estado === 404) throw new Reconectar("borró el calendario");
  }
  if (!r.ok) throw new Error(`Google ${r.estado}: ${r.datos?.error?.message || ""}`);
}

async function procesar() {
  let citas = 0, fallas = 0;
  const limite = Date.now() + 90_000;
  while (Date.now() < limite) {
    const { data: lote, error } = await sb.rpc("google_tomar", { p_max: 20 });
    if (error) throw new Error(error.message);
    if (!lote?.length) break;
    const ids = lote.map((x: { cita_id: number }) => x.cita_id);
    const { data: lista, error: eC } = await sb.from("citas").select("*").in("id", ids);
    if (eC) throw new Error(eC.message);
    const [gente, n] = await Promise.all([personas(), nombres((lista || []) as Cita[])]);
    const malas = new Set<number>();
    // Cada persona en paralelo; sus citas una por una, para no pasarse del límite de Google
    await Promise.all(gente.map(async (p) => {
      for (const id of ids) {
        try { await pasar((lista || []).find((c) => c.id === id) || null, id, p, n); }
        catch (e) {
          if (e instanceof Reconectar) {
            await sb.from("google_vinculos").update({ error: "reconectar" }).eq("user_id", p.user_id).eq("refresh_token", p.refresh_token);
            return;   // a los demás sí les llega
          }
          console.error("cita", id, String(e)); malas.add(id);
        }
      }
    }));
    for (const x of lote) await sb.rpc("google_soltar", { p_cita: x.cita_id, p_v: x.v, p_ok: !malas.has(x.cita_id) });
    citas += ids.length; fallas += malas.size;
  }
  return { ok: true, citas, fallas };
}
const enSegundoPlano = async (p: Promise<unknown>) => {
  const seguro = p.catch((e) => console.error(e));
  if (typeof EdgeRuntime !== "undefined" && EdgeRuntime?.waitUntil) EdgeRuntime.waitUntil(seguro); else await seguro;
};
async function repasarFuturas(negocio: number) {
  const { error } = await sb.rpc("google_encolar_futuras", { p_neg: negocio });
  if (error) throw new Error(error.message);
  await enSegundoPlano(procesar());
}

// ---------- Google regresa aquí cuando la persona acepta (o no) ----------
async function alRegresar(u: URL) {
  const app = await leerApp();
  const volver = (r: string) => new Response(null, { status: 302, headers: { Location: `${app.sitio}/panel.html?google=${r}#ajustes` } });
  const codigo = u.searchParams.get("state") || "", code = u.searchParams.get("code");
  // Un solo uso: se borra al leerlo
  const { data: k } = await sb.from("google_codigos").delete().eq("codigo", codigo).select("user_id,expira").maybeSingle();
  if (!k || new Date(k.expira) < new Date()) return volver("vencido");
  if (!code) return volver("cancelado");
  try {
    const t = await pedirToken({ grant_type: "authorization_code", code, redirect_uri: MI_URL });
    if (!t.scope?.split(" ").includes(PERMISO) || !t.refresh_token) return volver("permiso");   // dejó la casilla sin marcar
    const { data: pf } = await sb.from("perfiles").select("rol,negocio_id").eq("user_id", k.user_id).maybeSingle();
    const negocio = app.negocios.find((x) => x.id === pf?.negocio_id);
    if (!pf?.rol || !negocio) return volver("error");
    let correo: string | null = null;
    try { correo = JSON.parse(atob(t.id_token!.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).email || null; } catch { /* solo es para mostrarlo */ }

    // Si ya tenía calendario y sigue ahí, se usa el mismo
    const { data: antes } = await sb.from("google_vinculos").select("*").eq("user_id", k.user_id).maybeSingle();
    let cal: string | null = null;
    if (antes && (await google(t.access_token, "GET", calendario(antes))).ok) cal = antes.calendario_id;
    else if (antes && antes.correo !== correo) await soltarGoogle(antes as Vinculo);   // cambió de cuenta: se limpia la anterior
    if (!cal) {
      const r = await google(t.access_token, "POST", "", { summary: `Citas ${negocio.nombre}`, description: "Se llena solo con las citas de la barbería.", timeZone: ZONA });
      if (!r.ok) throw new Error(`No se creó el calendario: ${r.estado} ${r.datos?.error?.message || ""}`);
      cal = r.datos.id as string;
    }
    const { error } = await sb.from("google_vinculos").upsert({ user_id: k.user_id, correo, refresh_token: t.refresh_token, calendario_id: cal, error: null });
    if (error) throw new Error(error.message);
    await repasarFuturas(negocio.id);
    return volver("listo");
  } catch (e) {
    console.error(e);
    return volver("error");
  }
}

// ---------- Entrada ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    if (req.method === "GET") return await alRegresar(new URL(req.url));

    // La base de datos: hay citas por pasar
    const secreto = req.headers.get("x-avisos-secreto");
    if (secreto) {
      const { data: bueno } = await sb.rpc("ajuste_privado", { p_clave: "avisos_secreto" });
      if (!bueno || secreto !== bueno) return responder({ error: "No autorizado" }, 401);
      if (!CLIENTE || !SECRETO) return responder({ ok: false, error: "Faltan GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET" });
      await enSegundoPlano(procesar());   // se contesta rápido: la base de datos no espera más de 5 segundos
      return responder({ ok: true });
    }

    // El panel (sesión del personal)
    const { data: sesion } = await sb.auth.getUser((req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, ""));
    const yo = sesion?.user;
    if (!yo) return responder({ error: "Inicia sesión de nuevo." }, 401);
    const { data: perfil } = await sb.from("perfiles").select("rol,negocio_id").eq("user_id", yo.id).maybeSingle();
    if (!perfil?.rol || !perfil.negocio_id) return responder({ error: "Sin permiso" }, 403);
    const b = await req.json().catch(() => ({}));
    const { data: v, error: eV } = await sb.from("google_vinculos").select("*").eq("user_id", yo.id).maybeSingle();
    if (eV) return responder({ error: "Falta ejecutar 25_google_calendar.sql en Supabase." }, 400);

    if (b.accion === "estado")
      return responder({ listo: !!(CLIENTE && SECRETO), conectado: !!v && !v.error, reconectar: !!v?.error, correo: v?.correo || null, todas: v?.todas ?? true });
    if (b.accion === "conectar") {
      if (!CLIENTE || !SECRETO) return responder({ error: "Falta poner GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET en Supabase. Ver LEEME." }, 400);
      const codigo = [...crypto.getRandomValues(new Uint8Array(24))].map((x) => x.toString(16).padStart(2, "0")).join("");
      const { error } = await sb.from("google_codigos").insert({ codigo, user_id: yo.id });
      if (error) return responder({ error: error.message }, 400);
      return responder({ url: "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
        client_id: CLIENTE, redirect_uri: MI_URL, response_type: "code", scope: `openid email ${PERMISO}`,
        access_type: "offline", prompt: "consent select_account", state: codigo,   // siempre elegir la cuenta, y que Google dé el permiso duradero
      }) });
    }
    if (b.accion === "todas") {
      if (perfil.rol !== "admin" || !v) return responder({ error: "Sin permiso" }, 403);
      const { error } = await sb.from("google_vinculos").update({ todas: !!b.valor }).eq("user_id", yo.id);
      if (error) return responder({ error: error.message }, 400);
      await repasarFuturas(perfil.negocio_id);
      return responder({ ok: true });
    }
    if (b.accion === "desconectar") {
      if (v) {
        await sb.from("google_vinculos").delete().eq("user_id", yo.id);
        await soltarGoogle(v as Vinculo);
      }
      return responder({ ok: true });
    }
    return responder({ error: "Acción desconocida" }, 400);
  } catch (e) {
    console.error(e);
    return responder({ error: String((e as Error)?.message || e) }, 500);
  }
});
