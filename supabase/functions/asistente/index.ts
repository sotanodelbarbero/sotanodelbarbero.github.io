// =========================================================
//  Función "asistente": el bot de Telegram con IA del equipo.
//
//  - Platica con el administrador y los barberos: «¿cómo va la fila?», «mete a
//    Juan a la fila para corte», «cobra al 5 con tarjeta», «¿qué horas
//    tengo libres mañana?», «agenda a Pedro el viernes a las 5».
//  - Pregunta sola cuando alguien lleva rato en la silla («¿ya terminaste?
//    ¿cómo pagó?») con botones, y cuando el sistema cobró solo.
//  - Avisa de citas nuevas, canceladas o movidas; manda el «buenos días»
//    con las citas y el resumen de la noche.
//
//  La llaman: Telegram (cada mensaje), la base de datos (22_telegram.sql)
//  y el panel (botón «Conectar Telegram»).
//
//  Cómo instalarla: ver LEEME.md → «Asistente de Telegram».
//  Secretos que necesita (Edge Functions → Secrets):
//    TELEGRAM_TOKEN     el token que te da @BotFather
//    GEMINI_API_KEY     la llave GRATIS de la IA de Google (aistudio.google.com)
//      o bien ANTHROPIC_API_KEY (Claude, de pago: console.anthropic.com)
//    Sin ninguna llave igual funcionan los avisos, los botones, /fila y /hoy.
// =========================================================
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import Anthropic from "npm:@anthropic-ai/sdk";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const responder = (cuerpo: unknown, estado = 200) =>
  new Response(JSON.stringify(cuerpo), { status: estado, headers: { ...CORS, "Content-Type": "application/json" } });

const ZONA = "America/Mexico_City";
const URL_SB = Deno.env.get("SUPABASE_URL")!;
const MI_URL = URL_SB + "/functions/v1/asistente";
const TG_TOKEN = Deno.env.get("TELEGRAM_TOKEN") || "";
// Modelo de la IA. Para gastar menos se puede poner el secreto ASISTENTE_MODELO = claude-haiku-5-5
const MODELO = Deno.env.get("ASISTENTE_MODELO") || "claude-opus-5-5";
// Gemini (Google): tiene plan gratis. Si está su llave, se usa Gemini en lugar de Claude.
const GEMINI_KEY = Deno.env.get("GEMINI_API_KEY") || "";
const GEMINI_MODELO = Deno.env.get("GEMINI_MODELO") || "gemini-3.5-flash-lite";
const hayIA = () => !!GEMINI_KEY || !!Deno.env.get("ANTHROPIC_API_KEY");
class ErrorGemini extends Error { constructor(public status: number, msg: string) { super(msg); } }

const sb = createClient(URL_SB, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const sbTodo = sb;   // sin separar por sucursal (dentro de las acciones, «sb» ya es solo el de su sucursal)
let cliente: Anthropic | null = null;
const ia = () => (cliente ??= new Anthropic());

// ---------- Utilidades ----------
type Perfil = { user_id: string; chat_id: number; nombre: string; rol: "admin" | "barbero"; barbero_id: number | null; negocio_id: number; sucursal_id: number };
type Negocio = { id: number; nombre: string; slug: string; vigente: boolean };
type Servicio = { id: number; nombre: string; precio: number; duracion_min: number | null; activo: boolean };
type Barbero = { id: number; nombre: string; activo: boolean };
type Sucursal = { id: number; nombre: string; slug: string; activa: boolean; negocio_id: number };
// suc = sucursal de este catálogo (null = todas las de esa barbería). sucursales = solo las de esa barbería
type Catalogo = { servicios: Servicio[]; barberos: Barbero[]; suc: number | null; sucursales: Sucursal[]; negocio: Negocio };

// ---------- Barberías (32_funciones.sql) ----------
// Un solo bot para todas: cada quien ve y cambia únicamente lo de la suya
type App = { sitio: string; negocios: Negocio[]; sucursales: Sucursal[] };
let app: App | null = null, appVence = 0;
async function verApp(): Promise<App> {
  if (app && appVence > Date.now()) return app;
  const { data, error } = await sb.rpc("datos_funciones");
  if (error || !data?.sitio) throw new Error("Falta ejecutar 32_funciones.sql en Supabase.");
  app = data as App; appVence = Date.now() + 30_000;
  return app;
}
const elPanel = async () => (await verApp()).sitio + "/panel.html";
async function negocioDeSuc(suc: number | null): Promise<number | null> {
  return (await verApp()).sucursales.find((s) => s.id === suc)?.negocio_id ?? null;
}

// ---------- Sucursales (24_sucursales.sql) ----------
const POR_SUCURSAL = new Set(["servicios", "barberos", "visitas", "citas", "bloqueos", "productos", "ventas_productos",
  "gastos", "cortes", "horario", "horario_especial", "promos"]);
// El bot entra con la llave de servicio, que se salta las reglas de seguridad: aquí se asegura que todo lo
// que lea o escriba una acción sea de SU sucursal.
const porSuc = new Map<number, typeof sb>();   // para las funciones de la base de datos: con «x-sucursal» saben de qué barbería se trata
function deSuc(suc: number): typeof sb {
  if (suc == null) throw new Error("Falta la sucursal");
  if (!porSuc.has(suc)) porSuc.set(suc, createClient(URL_SB, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false }, global: { headers: { "x-sucursal": String(suc) } } }) as typeof sb);
  const con = (v: any) => (Array.isArray(v) ? v.map((x) => ({ ...x, sucursal_id: suc })) : { ...v, sucursal_id: suc });
  return {
    auth: sbTodo.auth,
    rpc: (f: string, a?: any) => porSuc.get(suc)!.rpc(f, a),
    from: (t: string) => {
      const q: any = sbTodo.from(t);
      if (!POR_SUCURSAL.has(t)) return q;
      return {
        select: (...a: any[]) => q.select(...a).eq("sucursal_id", suc),
        update: (v: any, o?: any) => q.update(v, o).eq("sucursal_id", suc),
        delete: (o?: any) => q.delete(o).eq("sucursal_id", suc),
        insert: (v: any, o?: any) => q.insert(con(v), o),
        upsert: (v: any, o?: any) => q.upsert(con(v), o?.onConflict ? { ...o, onConflict: "sucursal_id," + o.onConflict } : o),
      };
    },
  } as unknown as typeof sb;
}
const abiertas = (l: Sucursal[]) => l.filter((s) => s.activa);
// « · Centro» cuando hay varias; nada cuando hay una sola
const enSuc = (c: Catalogo, id: number | null | undefined = c.suc) =>
  (abiertas(c.sucursales).length > 1 ? ` · ${c.sucursales.find((s) => s.id === id)?.nombre || ""}` : "");

function ahoraMx() {
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: ZONA, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date());
  const g = (t: string) => p.find((x) => x.type === t)!.value;
  return { fecha: `${g("year")}-${g("month")}-${g("day")}`, hora: `${g("hour")}:${g("minute")}` };
}
const sumarDia = (f: string, n: number) => {
  const d = new Date(f + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
};
const hhmm = (t: string) => (t || "").slice(0, 5);
function h12(t: string) {
  const [h, m] = hhmm(t).split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}
const peso = (n: number | null | undefined) => "$" + Number(n || 0).toLocaleString("es-MX", { maximumFractionDigits: 2 });
const minDesde = (iso: string | null) => (iso ? Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000)) : null);
const fechaLarga = (f: string) =>
  new Date(f + "T12:00:00Z").toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
function cuando(f: string) {
  const hoy = ahoraMx().fecha;
  if (f === hoy) return "hoy";
  if (f === sumarDia(hoy, 1)) return "mañana";
  return "el " + fechaLarga(f);
}
const primer = (s: string) => (s || "").trim().split(/\s+/)[0] || s;
const tel10 = (t: string | null) => { const n = (t || "").replace(/\D/g, ""); return n.length >= 10 ? n.slice(-10) : ""; };
const esFecha = (s: unknown) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const METODOS: Record<string, string> = { e: "efectivo", t: "tarjeta", x: "transferencia" };

// ---------- Telegram ----------
async function tg(metodo: string, cuerpo: Record<string, unknown>) {
  try {
    const r = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/${metodo}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cuerpo),
    });
    return await r.json();
  } catch (e) {
    return { ok: false, description: String(e) };
  }
}
type Boton = { text: string; callback_data?: string; url?: string };
const enviar = (chat_id: number, text: string, botones?: Boton[][]) =>
  tg("sendMessage", {
    chat_id, text: text.slice(0, 4000), disable_web_page_preview: true,
    ...(botones ? { reply_markup: { inline_keyboard: botones } } : {}),
  });

// Contraseña que Telegram nos manda en cada mensaje (sale de la contraseña interna de avisos)
let secretoAv: string | null = null;
async function secretoAvisos() {
  if (!secretoAv) { const { data } = await sb.rpc("ajuste_privado", { p_clave: "avisos_secreto" }); secretoAv = data || null; }
  return secretoAv;
}
async function secretoTelegram() {
  const s = await secretoAvisos(); if (!s) return null;
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("telegram:" + s));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------- Datos ----------
async function catalogo(suc: number): Promise<Catalogo> {
  const neg = await negocioDeSuc(suc);
  if (neg == null) throw new Error("Esa sucursal ya no existe");
  return leerCatalogo(neg, suc);
}
const catalogoNegocio = (neg: number) => leerCatalogo(neg, null);   // el de todas sus sucursales
async function leerCatalogo(neg: number, suc: number | null): Promise<Catalogo> {
  const a = await verApp(), sucursales = a.sucursales.filter((s) => s.negocio_id === neg);
  const ids = suc == null ? sucursales.map((s) => s.id) : [suc];
  const [{ data: servicios }, { data: barberos }] = await Promise.all([
    sbTodo.from("servicios").select("id,nombre,precio,duracion_min,activo").in("sucursal_id", ids).order("orden").order("id"),
    sbTodo.from("barberos").select("id,nombre,activo,comision_pct").in("sucursal_id", ids).order("id"),
  ]);
  return { servicios: (servicios || []) as Servicio[], barberos: (barberos || []) as Barbero[], suc, sucursales, negocio: a.negocios.find((n) => n.id === neg)! };
}
const nomServ = (c: Catalogo, id: number | null) => c.servicios.find((s) => s.id === id)?.nombre || "servicio";
const nomBarb = (c: Catalogo, id: number | null) => (id == null ? null : c.barberos.find((b) => b.id === id)?.nombre || null);

// Todos los conectados, con su rol y su sucursal: el barbero, la suya; el admin, la que eligió con /sucursal
async function conectados(chatId?: number): Promise<Perfil[]> {
  let q = sb.from("telegram_vinculos").select("*");
  if (chatId != null) q = q.eq("chat_id", chatId);
  const { data: vin } = await q;
  if (!vin?.length) return [];
  const [{ data: perf }, { sucursales }] = await Promise.all([
    sb.from("perfiles").select("user_id,rol,barbero_id,negocio_id").in("user_id", vin.map((x) => x.user_id)), verApp(),
  ]);
  const { data: barbs } = await sb.from("barberos").select("id,sucursal_id").in("id", (perf || []).map((p) => p.barbero_id).filter((x) => x != null));
  const pm = new Map((perf || []).map((p) => [p.user_id, p]));
  return vin.flatMap((x): Perfil[] => {
    const pf = pm.get(x.user_id), suyas = sucursales.filter((s) => s.negocio_id === pf?.negocio_id);
    if (!pf?.rol || !pf.negocio_id || !suyas.length) return [];
    const elegida = pf.rol === "admin" ? x.sucursal_id : barbs?.find((b) => b.id === pf.barbero_id)?.sucursal_id;
    // La que tenía elegida solo cuenta si es de su barbería
    const suc = suyas.find((s) => s.id === elegida) || suyas[0];
    return [{ user_id: x.user_id, chat_id: x.chat_id, nombre: x.nombre || "", rol: pf.rol, barbero_id: pf.barbero_id, negocio_id: pf.negocio_id, sucursal_id: suc.id }];
  });
}
const vigente = async (neg: number) => !!(await verApp()).negocios.find((n) => n.id === neg)?.vigente;
const quienEs = async (chatId: number): Promise<Perfil | null> => (await conectados(chatId))[0] || null;
// A quién preguntarle por un cliente: al barbero que lo atiende; si no está conectado, a los admins de esa barbería
function paraBarbero(todos: Perfil[], barberoId: number | null) {
  const suyos = todos.filter((p) => barberoId != null && p.barbero_id === barberoId);
  return suyos.length ? suyos : todos.filter((p) => p.rol === "admin");
}
const puedeVisita = (p: Perfil, v: { barbero_id: number | null }) =>
  p.rol === "admin" || v.barbero_id == null || v.barbero_id === p.barbero_id;

const correoValido = (c: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(c);
// Contraseña al azar fácil de dictar (sin 0/O ni 1/l)
function contrasena() {
  const abc = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
  return [...crypto.getRandomValues(new Uint8Array(10))].map((x) => abc[x % abc.length]).join("");
}
// La contraseña va directo por Telegram, sin pasar por la IA ni quedar en el historial
async function mandarContrasena(chatId: number, nombre: string, email: string, password: string, nueva: boolean) {
  await enviar(chatId, `🔑 ${nueva ? `Cuenta de ${nombre}` : "Contraseña nueva"}\nEntra en: ${await elPanel()}\nCorreo: ${email}\nContraseña: ${password}\n\nPásasela en persona o por WhatsApp. Que la cambie en el panel (botón del candado) la primera vez. Te sugiero borrar este mensaje después.`);
}
async function datosCaja(fecha: string, suc: number) {
  const sb = deSuc(suc);
  const [{ data: corte }, { data: vs }, { data: vp }, { data: gs }] = await Promise.all([
    sb.from("cortes").select("fondo_inicial,efectivo_contado,notas,cerrado_en").eq("fecha", fecha).maybeSingle(),
    sb.from("visitas").select("*").eq("fecha", fecha),
    sb.from("ventas_productos").select("cantidad,precio_unit,metodo_pago").eq("fecha", fecha),
    sb.from("gastos").select("concepto,monto").eq("fecha", fecha),
  ]);
  const cob = (vs || []).filter((v) => v.estado === "cobrado");
  // Lo que ya había pagado en la página (26_en_linea.sql) no entró a la caja en efectivo: cuenta con su propio método
  const porMetodo = (m: string) => cob.reduce((a, v) => a + (v.metodo_pago === m ? Number(v.monto || 0) + Number(v.propina || 0) - Number(v.anticipo || 0) : 0) + (v.anticipo_metodo === m ? Number(v.anticipo || 0) : 0), 0)
    + (vp || []).filter((x) => x.metodo_pago === m).reduce((a, x) => a + x.cantidad * Number(x.precio_unit), 0);
  const fondo = Number(corte?.fondo_inicial || 0), efectivo = porMetodo("efectivo"), gastos = (gs || []).reduce((a, g) => a + Number(g.monto), 0);
  const esperado = Math.round((fondo + efectivo - gastos) * 100) / 100;
  const contado = corte?.efectivo_contado == null ? null : Number(corte.efectivo_contado);
  const dif = contado == null ? null : Math.round((contado - esperado) * 100) / 100;
  return {
    fecha, cerrada: !!corte?.cerrado_en, fondo_inicial: fondo, efectivo_cobrado: efectivo, tarjeta: porMetodo("tarjeta"), transferencia: porMetodo("transferencia"),
    gastos, lista_gastos: gs || [], debe_haber_en_caja: esperado, efectivo_contado: contado,
    diferencia: dif == null ? "sin contar" : dif === 0 ? "cuadra" : dif > 0 ? `sobran ${peso(dif)}` : `faltan ${peso(-dif)}`,
    todavia_en_fila: (vs || []).filter((v) => v.estado === "espera" || v.estado === "atendiendo").length,
    cobros_automaticos_por_revisar: cob.filter((v) => v.cobro_auto && !v.cobro_revisado_en).length, notas: corte?.notas || null,
  };
}
const soloAdmin = (p: Perfil) => (p.rol !== "admin" ? { error: "Eso solo lo puede hacer el administrador." } : null);

const CAMPOS_V = "id,fecha,turno,cliente_nombre,servicio_id,barbero_id,estado,creado_en,atendido_en,monto,propina,metodo_pago,cobro_auto,cobro_revisado_en";
async function visita(id: number, suc: number) {
  const { data } = await deSuc(suc).from("visitas").select(CAMPOS_V).eq("id", id).maybeSingle();
  return data;
}

// ---------- Acciones (las usan la IA y los botones) ----------
async function cobrarVisita(p: Perfil, cat: Catalogo, id: number, metodo: string, monto: number | null, propina: number | null, barberoId: number | null) {
  const sb = deSuc(p.sucursal_id);
  const v = await visita(id, p.sucursal_id);
  if (!v) return { error: "No encontré ese turno." };
  if (v.fecha !== ahoraMx().fecha && p.rol !== "admin") return { error: "Solo se cobran turnos de hoy." };
  if (!puedeVisita(p, v)) return { error: "Ese cliente es de otro barbero; que lo cobre él o el admin." };
  if (!["efectivo", "tarjeta", "transferencia"].includes(metodo)) return { error: "Método inválido." };
  const correccion = v.estado === "cobrado";
  if (v.estado === "cancelado") return { error: "Ese turno está cancelado." };
  if (correccion && !(v.cobro_auto && !v.cobro_revisado_en) && p.rol !== "admin")
    return { error: `Ya estaba cobrado (${peso(v.monto)} en ${v.metodo_pago}). Solo el admin corrige cobros.` };
  const s = cat.servicios.find((x) => x.id === v.servicio_id);
  const m = monto ?? (correccion ? v.monto : s?.precio) ?? null;
  if (m == null || !(Number(m) >= 0)) return { error: "No sé el precio; dime el monto." };
  const bid = barberoId ?? v.barbero_id ?? p.barbero_id;
  if (bid == null) return { error: "¿Quién lo atendió? Dime el barbero." };
  if (p.rol !== "admin" && bid !== p.barbero_id) return { error: "Solo puedes cobrar tus propios cortes." };
  const cambios: Record<string, unknown> = {
    estado: "cobrado", monto: Number(m), propina: Number(propina ?? (correccion ? v.propina : 0) ?? 0), metodo_pago: metodo, barbero_id: bid,
  };
  if (correccion) cambios.cobro_revisado_en = new Date().toISOString();
  const { data, error } = await sb.from("visitas").update(cambios).eq("id", id).eq("estado", v.estado).select("id");
  if (error) return { error: "No se pudo guardar: " + error.message };
  if (!data?.length) return { error: "El turno cambió mientras tanto; revisa la fila." };
  if (!correccion) await sb.from("visitas").update({ cobrado_por: p.user_id }).eq("id", id);
  return {
    ok: true, correccion,
    texto: `${correccion ? "Corregido" : "Cobrado"}: ${v.cliente_nombre} (#${v.turno}) ${peso(Number(m))}${Number(cambios.propina) ? ` + ${peso(Number(cambios.propina))} propina` : ""} en ${metodo}.`,
  };
}

async function revisadoVisita(p: Perfil, id: number) {
  const sb = deSuc(p.sucursal_id);
  const v = await visita(id, p.sucursal_id);
  if (!v) return { error: "No encontré ese turno." };
  if (!puedeVisita(p, v)) return { error: "Ese cliente es de otro barbero." };
  if (v.estado !== "cobrado") return { error: "Ese turno no está cobrado." };
  await sb.from("visitas").update({ cobro_revisado_en: new Date().toISOString() }).eq("id", id);
  return { ok: true, texto: `Listo: ${v.cliente_nombre} (#${v.turno}) quedó en ${peso(v.monto)} ${v.metodo_pago}.` };
}

async function cancelarVisita(p: Perfil, id: number) {
  const sb = deSuc(p.sucursal_id);
  const v = await visita(id, p.sucursal_id);
  if (!v) return { error: "No encontré ese turno." };
  if (!puedeVisita(p, v)) return { error: "Ese cliente es de otro barbero." };
  const autoSinRevisar = v.estado === "cobrado" && v.cobro_auto && !v.cobro_revisado_en;
  if (!["espera", "atendiendo"].includes(v.estado) && !autoSinRevisar) return { error: `Ese turno ya está ${v.estado}.` };
  if (v.estado === "cobrado" && p.rol !== "admin" && v.fecha !== ahoraMx().fecha) return { error: "Solo el admin corrige días anteriores." };
  const cambios: Record<string, unknown> = { estado: "cancelado" };
  if (autoSinRevisar) Object.assign(cambios, { monto: null, propina: 0, metodo_pago: null, cobro_revisado_en: new Date().toISOString() });
  const { data, error } = await sb.from("visitas").update(cambios).eq("id", id).eq("estado", v.estado).select("id");
  if (error) return { error: "No se pudo guardar: " + error.message };
  if (!data?.length) return { error: "El turno cambió mientras tanto; revisa la fila." };
  return { ok: true, texto: `Quité a ${v.cliente_nombre} (#${v.turno}) de la fila.` };
}

async function pasarASilla(p: Perfil, cat: Catalogo, id: number, barberoId: number | null) {
  const sb = deSuc(p.sucursal_id);
  const v = await visita(id, p.sucursal_id);
  if (!v) return { error: "No encontré ese turno." };
  if (v.fecha !== ahoraMx().fecha) return { error: "Ese turno no es de hoy." };
  if (v.estado !== "espera") return { error: `Ese cliente ya está ${v.estado === "atendiendo" ? "en la silla" : v.estado}.` };
  if (!puedeVisita(p, v)) return { error: "Ese cliente es de otro barbero." };
  const bid = p.rol === "admin" ? (barberoId ?? v.barbero_id ?? p.barbero_id) : p.barbero_id;
  if (bid == null) return { error: "¿Con qué barbero? Dímelo." };
  const { data: ocupado } = await sb.from("visitas").select("cliente_nombre,turno").eq("fecha", v.fecha).eq("estado", "atendiendo").eq("barbero_id", bid).limit(1);
  if (ocupado?.length) return { error: `${nomBarb(cat, bid)} todavía tiene a ${ocupado[0].cliente_nombre} (#${ocupado[0].turno}) en la silla. Cóbralo primero.` };
  const { data, error } = await sb.from("visitas").update({ estado: "atendiendo", barbero_id: bid }).eq("id", id).eq("estado", "espera").select("id");
  if (error) return { error: "No se pudo guardar: " + error.message };
  if (!data?.length) return { error: "El turno cambió mientras tanto; revisa la fila." };
  return { ok: true, texto: `${v.cliente_nombre} (#${v.turno}) pasó a la silla con ${nomBarb(cat, bid)}.` };
}

async function fila(cat: Catalogo) {
  const sb = deSuc(cat.suc!);
  const hoy = ahoraMx().fecha;
  const { data } = await sb.from("visitas").select(CAMPOS_V).eq("fecha", hoy).order("turno");
  const vs = data || [];
  const activos = vs.filter((v) => v.estado === "espera" || v.estado === "atendiendo").map((v) => ({
    visita_id: v.id, turno: v.turno, cliente: v.cliente_nombre, servicio: nomServ(cat, v.servicio_id),
    barbero: nomBarb(cat, v.barbero_id) || "sin asignar", estado: v.estado === "atendiendo" ? "en la silla" : "esperando",
    minutos: v.estado === "atendiendo" ? minDesde(v.atendido_en) : minDesde(v.creado_en),
  }));
  const porRevisar = vs.filter((v) => v.estado === "cobrado" && v.cobro_auto && !v.cobro_revisado_en)
    .map((v) => ({ visita_id: v.id, turno: v.turno, cliente: v.cliente_nombre, monto: v.monto, metodo: v.metodo_pago }));
  return { fecha: hoy, fila: activos, cobrados_hoy: vs.filter((v) => v.estado === "cobrado").length, cobros_automaticos_por_revisar: porRevisar };
}
function textoFila(f: Awaited<ReturnType<typeof fila>>) {
  if (!f.fila.length) return `La fila está vacía. Hoy van ${f.cobrados_hoy} cobrados.`;
  const silla = f.fila.filter((x) => x.estado === "en la silla"), espera = f.fila.filter((x) => x.estado === "esperando");
  return [
    silla.length ? "✂️ En la silla:\n" + silla.map((x) => `• #${x.turno} ${x.cliente} con ${x.barbero} (${x.minutos} min)`).join("\n") : "",
    espera.length ? "⏳ Esperando:\n" + espera.map((x) => `• #${x.turno} ${x.cliente} · ${x.servicio}${x.barbero !== "sin asignar" ? " · " + x.barbero : ""} (${x.minutos} min)`).join("\n") : "",
    `Cobrados hoy: ${f.cobrados_hoy}${f.cobros_automaticos_por_revisar.length ? ` · ${f.cobros_automaticos_por_revisar.length} automáticos por revisar` : ""}`,
  ].filter(Boolean).join("\n\n");
}

async function citasDe(cat: Catalogo, fecha: string) {
  const sb = deSuc(cat.suc!);
  const { data } = await sb.from("citas").select("id,fecha,hora,cliente_nombre,telefono,servicio_id,barbero_id,estado").eq("fecha", fecha).order("hora");
  return (data || []).map((c) => ({
    cita_id: c.id, hora: hhmm(c.hora), cliente: c.cliente_nombre, servicio: nomServ(cat, c.servicio_id),
    barbero: nomBarb(cat, c.barbero_id) || "cualquiera", barbero_id: c.barbero_id, estado: c.estado,
  }));
}

async function resumen(p: Perfil, cat: Catalogo, fecha: string) {
  const sb = deSuc(cat.suc!);
  let q = sb.from("visitas").select(CAMPOS_V).eq("fecha", fecha);
  if (p.rol !== "admin") q = q.eq("barbero_id", p.barbero_id ?? -1);
  const { data } = await q;
  const vs = data || [], cob = vs.filter((v) => v.estado === "cobrado");
  const suma = (l: typeof cob) => l.reduce((a, v) => a + Number(v.monto || 0), 0);
  const porBarbero: Record<string, { cortes: number; ventas: number; propinas: number }> = {};
  for (const v of cob) {
    const n = nomBarb(cat, v.barbero_id) || "sin barbero";
    porBarbero[n] ??= { cortes: 0, ventas: 0, propinas: 0 };
    porBarbero[n].cortes++; porBarbero[n].ventas += Number(v.monto || 0); porBarbero[n].propinas += Number(v.propina || 0);
  }
  const porMetodo: Record<string, number> = {};
  for (const v of cob) porMetodo[v.metodo_pago || "?"] = (porMetodo[v.metodo_pago || "?"] || 0) + Number(v.monto || 0);
  const citas = (await citasDe(cat, fecha)).filter((c) => p.rol === "admin" || c.barbero_id == null || c.barbero_id === p.barbero_id);
  return {
    fecha, solo_mis_cortes: p.rol !== "admin",
    clientes_cobrados: cob.length, ventas: suma(cob), propinas: cob.reduce((a, v) => a + Number(v.propina || 0), 0),
    por_metodo: porMetodo, por_barbero: porBarbero,
    en_fila: vs.filter((v) => v.estado === "espera" || v.estado === "atendiendo").length,
    cancelados: vs.filter((v) => v.estado === "cancelado").length,
    cobros_automaticos_por_revisar: cob.filter((v) => v.cobro_auto && !v.cobro_revisado_en).length,
    citas: { total: citas.filter((c) => c.estado !== "cancelada").length, no_vinieron: citas.filter((c) => c.estado === "no_vino").length },
  };
}

// Cómo se le dice al cliente: con varias sucursales, también cuál
const paginaCita = (c: Catalogo) => `${app!.sitio}/${c.negocio.slug}/cita.html`;   // un catálogo siempre se lee después de verApp()
const lugar = (c: Catalogo) => c.negocio.nombre + (enSuc(c) ? ` (${enSuc(c).slice(3)})` : "");
function waCita(cat: Catalogo, nombre: string, tel: string, fecha: string, hora: string, serv: string, token: string | null, tipo: "nueva" | "cancelada") {
  const n = tel10(tel); if (!n) return null;
  const pagina = paginaCita(cat);
  const slug = enSuc(cat) ? cat.sucursales.find((x) => x.id === cat.suc)?.slug : "";
  const msg = tipo === "nueva"
    ? `Hola ${primer(nombre)}, quedó tu cita en ${lugar(cat)} ${cuando(fecha)} a las ${h12(hora)} (${serv}).${token ? `\n\nConfirma o cancela aquí 👉 ${pagina}?c=${token}` : ""}\n\n¡Te esperamos!`
    : `Hola ${primer(nombre)}, una disculpa: tuvimos que cancelar tu cita en ${lugar(cat)} ${cuando(fecha)} a las ${h12(hora)}. ¿Te acomodamos otro horario? Agenda aquí 👉 ${pagina}${slug ? "?s=" + slug : ""}`;
  return `https://wa.me/52${n}?text=${encodeURIComponent(msg)}`;
}

// ---------- Herramientas de la IA ----------
const nulo = (t: string, description: string) => ({ anyOf: [{ type: t }, { type: "null" }], description });
const obj = (props: Record<string, unknown>) => ({
  type: "object", properties: props, required: Object.keys(props), additionalProperties: false,
});
const FECHA = { type: "string", description: "Fecha en formato YYYY-MM-DD" };
const HERRAMIENTAS = [
  { name: "ver_fila", description: "Fila de hoy: quién está en la silla, quién espera (con su visita_id y turno) y cobros automáticos por revisar.", strict: true, input_schema: obj({}) },
  { name: "ver_citas", description: "Citas agendadas de un día (con cita_id, hora, cliente, servicio, barbero y estado).", strict: true, input_schema: obj({ fecha: FECHA }) },
  { name: "resumen_dia", description: "Ventas, propinas, clientes cobrados, por barbero y por método de pago de un día. Un barbero solo ve lo suyo.", strict: true, input_schema: obj({ fecha: FECHA }) },
  { name: "horarios_libres", description: "Horas libres para agendar una cita un día, para un servicio y opcionalmente un barbero.", strict: true,
    input_schema: obj({ fecha: FECHA, servicio_id: { type: "integer" }, barbero_id: nulo("integer", "null = cualquier barbero") }) },
  { name: "agregar_a_fila", description: "Mete a un cliente que llegó sin cita a la fila de hoy. Devuelve su turno.", strict: true,
    input_schema: obj({ nombre: { type: "string" }, servicio_id: { type: "integer" }, barbero_id: nulo("integer", "null = el que se desocupe"), telefono: nulo("string", "10 dígitos, si lo dio") }) },
  { name: "pasar_a_silla", description: "Pasa a la silla (empieza a atender) a un cliente que está esperando.", strict: true,
    input_schema: obj({ visita_id: { type: "integer" }, barbero_id: nulo("integer", "Quién lo atiende; null = el que pregunta o el asignado") }) },
  { name: "cobrar", description: "Cobra a un cliente de la fila (en la silla o esperando), o corrige un cobro automático. Si no se dice el monto se usa el precio del servicio.", strict: true,
    input_schema: obj({
      visita_id: { type: "integer" }, metodo: { type: "string", enum: ["efectivo", "tarjeta", "transferencia"] },
      monto: nulo("number", "null = precio del servicio"), propina: nulo("number", "null = 0"), barbero_id: nulo("integer", "null = el asignado"),
    }) },
  { name: "marcar_cobro_bien", description: "Confirma que un cobro automático estuvo bien tal cual.", strict: true, input_schema: obj({ visita_id: { type: "integer" } }) },
  { name: "quitar_de_fila", description: "Quita de la fila a un cliente que se fue sin atenderse (o anula un cobro automático de alguien que no se atendió).", strict: true, input_schema: obj({ visita_id: { type: "integer" } }) },
  { name: "agendar_cita", description: "Agenda una cita. Revisa antes con horarios_libres si no estás seguro de que la hora está libre.", strict: true,
    input_schema: obj({
      nombre: { type: "string" }, telefono: { type: "string", description: "10 dígitos" }, servicio_id: { type: "integer" },
      barbero_id: nulo("integer", "null = cualquiera"), fecha: FECHA, hora: { type: "string", description: "HH:MM en 24 horas" },
    }) },
  { name: "llego_cita", description: "Marca que ya llegó un cliente que tenía cita HOY: lo mete a la fila con su turno (y con su barbero). Busca antes el cita_id con ver_citas.", strict: true, input_schema: obj({ cita_id: { type: "integer" } }) },
  { name: "no_vino_cita", description: "Marca que un cliente con cita no llegó (no vino). Busca antes el cita_id con ver_citas.", strict: true, input_schema: obj({ cita_id: { type: "integer" } }) },
  { name: "mover_cita", description: "Cambia una cita agendada a otro día, hora o barbero (revisa que quepa).", strict: true,
    input_schema: obj({ cita_id: { type: "integer" }, fecha: FECHA, hora: { type: "string", description: "HH:MM en 24 horas" }, barbero_id: nulo("integer", "null = dejar el mismo") }) },
  { name: "buscar_cliente", description: "Busca un cliente por nombre o teléfono: cuántas veces ha venido, cuánto ha gastado, su última visita y sus próximas citas.", strict: true,
    input_schema: obj({ texto: { type: "string", description: "Nombre o teléfono" } }) },
  // Inventario y productos
  { name: "ver_inventario", description: "Productos con precio, costo, existencias y cuáles se están acabando.", strict: true, input_schema: obj({}) },
  { name: "vender_producto", description: "Registra la venta de un producto (pomada, cera, etc.). Descuenta del inventario.", strict: true,
    input_schema: obj({
      producto_id: { type: "integer" }, cantidad: { type: "integer" }, metodo: { type: "string", enum: ["efectivo", "tarjeta", "transferencia"] },
      precio_unit: nulo("number", "null = precio normal"), cliente: nulo("string", "Nombre del cliente si lo dijo"), visita_id: nulo("integer", "Si va junto con el corte de un cliente de la fila de hoy"),
    }) },
  { name: "entrada_inventario", description: "SOLO ADMIN. Suma (o resta, con número negativo) piezas al inventario de un producto, p. ej. cuando llega mercancía.", strict: true,
    input_schema: obj({ producto_id: { type: "integer" }, cantidad: { type: "integer" } }) },
  { name: "guardar_producto", description: "SOLO ADMIN. Crea un producto (producto_id null, con nombre) o cambia sus datos. Lo que venga null no se cambia.", strict: true,
    input_schema: obj({
      producto_id: nulo("integer", "null = producto nuevo"), nombre: nulo("string", ""), precio: nulo("number", ""), costo: nulo("number", "Lo que le cuesta al negocio"),
      minimo: nulo("integer", "Avisar cuando queden estos o menos"), existencias_iniciales: nulo("integer", "Solo para producto nuevo"), activo: nulo("boolean", "false = ya no se vende"),
    }) },
  // Servicios
  { name: "guardar_servicio", description: "SOLO ADMIN. Crea un servicio (servicio_id null, con nombre y precio) o cambia precio, duración, nombre o si está activo. Lo que venga null no se cambia.", strict: true,
    input_schema: obj({ servicio_id: nulo("integer", "null = servicio nuevo"), nombre: nulo("string", ""), precio: nulo("number", ""), duracion_min: nulo("integer", "Minutos"), activo: nulo("boolean", "false = ya no se ofrece") }) },
  // Gastos
  { name: "registrar_gasto", description: "SOLO ADMIN. Anota un gasto del negocio (renta, luz, navajas, etc.).", strict: true,
    input_schema: obj({ concepto: { type: "string" }, monto: { type: "number" }, fecha: nulo("string", "YYYY-MM-DD; null = hoy") }) },
  { name: "ver_gastos", description: "SOLO ADMIN. Gastos entre dos fechas (con gasto_id).", strict: true, input_schema: obj({ desde: FECHA, hasta: FECHA }) },
  { name: "borrar_gasto", description: "SOLO ADMIN. Borra un gasto anotado por error.", strict: true, input_schema: obj({ gasto_id: { type: "integer" } }) },
  // Reportes
  { name: "reporte", description: "SOLO ADMIN. Reporte entre dos fechas: ventas de cortes, propinas, productos (con ganancia), gastos, utilidad y comisión estimada de cada barbero.", strict: true,
    input_schema: obj({ desde: FECHA, hasta: FECHA }) },
  // Horario y bloqueos
  { name: "ver_horario", description: "Horario normal de la semana, días especiales y bloqueos de los próximos 30 días (con bloqueo_id).", strict: true, input_schema: obj({}) },
  { name: "cambiar_horario_semana", description: "SOLO ADMIN. Cambia el horario normal de un día de la semana (0=domingo … 6=sábado).", strict: true,
    input_schema: obj({ dia: { type: "integer", description: "0=domingo, 1=lunes … 6=sábado" }, abierto: { type: "boolean" }, abre: nulo("string", "HH:MM"), cierra: nulo("string", "HH:MM") }) },
  { name: "dia_especial", description: "SOLO ADMIN. Abre o cierra un día específico con otro horario (festivo, vacaciones, etc.).", strict: true,
    input_schema: obj({ fecha: FECHA, abierto: { type: "boolean" }, abre: nulo("string", "HH:MM"), cierra: nulo("string", "HH:MM"), nota: nulo("string", "Motivo corto") }) },
  { name: "quitar_dia_especial", description: "SOLO ADMIN. Ese día vuelve a su horario normal.", strict: true, input_schema: obj({ fecha: FECHA }) },
  { name: "bloquear_horario", description: "Bloquea la agenda (nadie puede agendar ahí): un rato, un día o varios días, de un barbero o de toda la barbería. Un barbero solo bloquea su propia agenda. Avisa qué citas quedan dentro.", strict: true,
    input_schema: obj({
      fecha_ini: FECHA, fecha_fin: nulo("string", "YYYY-MM-DD; null = mismo día"), hora_ini: nulo("string", "HH:MM; null = todo el día"), hora_fin: nulo("string", "HH:MM"),
      barbero_id: nulo("integer", "null = toda la barbería"), motivo: nulo("string", "Motivo corto"),
    }) },
  { name: "quitar_bloqueo", description: "Quita un bloqueo de agenda (busca el bloqueo_id con ver_horario).", strict: true, input_schema: obj({ bloqueo_id: { type: "integer" } }) },
  // Equipo
  { name: "ver_equipo", description: "Barberos con su comisión, si están activos y su turno de la semana.", strict: true, input_schema: obj({}) },
  { name: "guardar_barbero", description: "SOLO ADMIN. Agrega un barbero (barbero_id null, con nombre) o cambia su nombre, comisión o si está activo. Lo que venga null no se cambia.", strict: true,
    input_schema: obj({ barbero_id: nulo("integer", "null = barbero nuevo"), nombre: nulo("string", ""), comision_pct: nulo("number", "Porcentaje 0 a 100"), activo: nulo("boolean", "false = ya no trabaja aquí") }) },
  // Caja
  { name: "ver_caja", description: "SOLO ADMIN. Corte de caja de un día: fondo, efectivo cobrado (cortes + propinas + productos), gastos, cuánto debe haber, lo contado, la diferencia y si ya está cerrada.", strict: true,
    input_schema: obj({ fecha: FECHA }) },
  { name: "fondo_caja", description: "SOLO ADMIN. Guarda el fondo inicial (cambio con el que abre la caja) de un día.", strict: true,
    input_schema: obj({ fecha: FECHA, fondo: { type: "number" } }) },
  { name: "cerrar_caja", description: "SOLO ADMIN. Cierra la caja de un día con el efectivo contado. Pide confirmación antes.", strict: true,
    input_schema: obj({ fecha: FECHA, efectivo_contado: nulo("number", "Lo que contaron en la caja; null si no lo contaron"), notas: nulo("string", "") }) },
  { name: "reabrir_caja", description: "SOLO ADMIN. Reabre la caja de un día ya cerrado.", strict: true, input_schema: obj({ fecha: FECHA }) },
  // Cuentas del panel
  { name: "ver_cuentas", description: "SOLO ADMIN. Cuentas del panel: correo, rol, a qué barbero está ligada y si tiene Telegram conectado (con user_id).", strict: true, input_schema: obj({}) },
  { name: "crear_cuenta", description: "SOLO ADMIN. Crea la cuenta del panel para alguien del equipo. La contraseña la genera el sistema y se la manda a quien escribe en un mensaje aparte (nunca la pidas ni la escribas tú). Pide confirmación antes.", strict: true,
    input_schema: obj({
      nombre: { type: "string" }, email: { type: "string" }, rol: { type: "string", enum: ["barbero", "admin"] },
      barbero_id: nulo("integer", "Barbero que ya existe y aún no tiene cuenta; null = crear barbero nuevo (si corta)"),
      corta: { type: "boolean", description: "false = admin que no corta pelo" }, comision_pct: nulo("number", "Para barbero nuevo; null = 50"),
    }) },
  { name: "nueva_contrasena", description: "SOLO ADMIN. Le pone una contraseña nueva a una cuenta (la genera el sistema y se manda en un mensaje aparte).", strict: true,
    input_schema: obj({ user_id: { type: "string" } }) },
  { name: "cambiar_correo", description: "SOLO ADMIN. Cambia el correo con el que entra una cuenta.", strict: true,
    input_schema: obj({ user_id: { type: "string" }, email: { type: "string" } }) },
  { name: "cambiar_acceso", description: "SOLO ADMIN. Cambia el rol de una cuenta (barbero o admin) o le quita el acceso al panel (rol = sin_acceso). Pide confirmación antes.", strict: true,
    input_schema: obj({ user_id: { type: "string" }, rol: { type: "string", enum: ["barbero", "admin", "sin_acceso"] } }) },
  { name: "usar_sucursal", description: "SOLO ADMIN, cuando hay varias sucursales. Cambia la sucursal con la que trabajan las demás herramientas. fijar=false: solo para contestar este mensaje (p. ej. «¿cuánto vendió Centro?»). fijar=true: se queda en esa hasta nuevo aviso (p. ej. «cámbiate a Centro»).", strict: true,
    input_schema: obj({ sucursal_id: { type: "integer" }, fijar: { type: "boolean" } }) },
  { name: "cancelar_cita", description: "Cancela una cita agendada. Devuelve un enlace de WhatsApp para avisarle al cliente.", strict: true, input_schema: obj({ cita_id: { type: "integer" } }) },
];

// Deja elegida la sucursal del admin para los siguientes mensajes. Regresa el error, si hubo.
async function fijarSucursal(p: Perfil, id: number) {
  const { error } = await sbTodo.from("telegram_vinculos").update({ sucursal_id: id }).eq("chat_id", p.chat_id);
  return error?.message || null;
}

async function ejecutar(nombre: string, e: Record<string, any>, p: Perfil, cat: Catalogo): Promise<Record<string, unknown>> {
  const hoy = ahoraMx().fecha;
  const sb = deSuc(p.sucursal_id);
  // Un servicio o barbero de otra sucursal no se puede usar aquí
  if (p.sucursal_id != null) {
    for (const [campo, tabla] of [["servicio_id", "servicios"], ["barbero_id", "barberos"]] as const) {
      if (e[campo] == null || cat[tabla].some((x) => x.id === e[campo])) continue;
      const { data } = await sb.from(tabla).select("id").eq("id", e[campo]).maybeSingle();
      if (!data) return { error: `Ese ${campo === "servicio_id" ? "servicio" : "barbero"} no es de esta sucursal.` };
    }
  }
  switch (nombre) {
    case "usar_sucursal": {
      const no = soloAdmin(p); if (no) return no;
      const s = cat.sucursales.find((x) => x.id === e.sucursal_id);
      if (!s) return { error: "No encontré esa sucursal." };
      if (e.fijar) { const er = await fijarSucursal(p, s.id); if (er) return { error: er }; }
      p.sucursal_id = s.id;
      Object.assign(cat, await catalogo(s.id));
      return { ok: true, texto: `${e.fijar ? "Ahora trabajas con" : "Para este mensaje uso"} la sucursal ${s.nombre}.`,
               servicios: cat.servicios.filter((x) => x.activo), barberos: cat.barberos.filter((x) => x.activo).map((x) => ({ id: x.id, nombre: x.nombre })) };
    }
    case "ver_fila": return await fila(cat);
    case "ver_citas": if (!esFecha(e.fecha)) return { error: "Fecha inválida" }; return { fecha: e.fecha, citas: await citasDe(cat, e.fecha) };
    case "resumen_dia": if (!esFecha(e.fecha)) return { error: "Fecha inválida" }; return await resumen(p, cat, e.fecha);
    case "horarios_libres": {
      if (!esFecha(e.fecha)) return { error: "Fecha inválida" };
      const { data, error } = await sb.rpc("horarios_disponibles", { p_fecha: e.fecha, p_servicio_id: e.servicio_id, p_barbero_id: e.barbero_id ?? null });
      if (error) return { error: error.message };
      let horas: string[] = data || [];
      if (e.fecha === hoy) { const ya = ahoraMx().hora; horas = horas.filter((h) => h > ya); }
      return { fecha: e.fecha, horas_libres: horas, nota: horas.length ? undefined : "No hay horas libres o ese día está cerrado." };
    }
    case "agregar_a_fila": {
      const { data: turno, error } = await sb.rpc("registrar_visita", { p_nombre: e.nombre, p_telefono: e.telefono ?? null, p_servicio_id: e.servicio_id });
      if (error) return { error: error.message };
      if (e.barbero_id != null) await sb.from("visitas").update({ barbero_id: e.barbero_id }).eq("fecha", hoy).eq("turno", turno);
      return { ok: true, turno, texto: `${e.nombre} quedó en la fila con el turno #${turno}.` };
    }
    case "pasar_a_silla": return await pasarASilla(p, cat, e.visita_id, e.barbero_id ?? null);
    case "cobrar": return await cobrarVisita(p, cat, e.visita_id, e.metodo, e.monto ?? null, e.propina ?? null, e.barbero_id ?? null);
    case "marcar_cobro_bien": return await revisadoVisita(p, e.visita_id);
    case "quitar_de_fila": return await cancelarVisita(p, e.visita_id);
    case "agendar_cita": {
      if (!esFecha(e.fecha) || !/^\d{1,2}:\d{2}$/.test(e.hora || "")) return { error: "Fecha u hora inválida" };
      const { data, error } = await sb.rpc("tg_agendar_cita", {
        p_nombre: e.nombre, p_telefono: e.telefono, p_servicio_id: e.servicio_id, p_barbero_id: e.barbero_id ?? null, p_fecha: e.fecha, p_hora: e.hora,
      });
      if (error) return { error: error.message };
      const wa = waCita(cat, e.nombre, e.telefono, e.fecha, e.hora, nomServ(cat, e.servicio_id), data?.token ?? null, "nueva");
      return { ok: true, cita_id: data?.id, texto: `Cita agendada: ${e.nombre} ${cuando(e.fecha)} a las ${h12(e.hora)}.`, enlace_whatsapp_para_confirmar_al_cliente: wa };
    }
    case "llego_cita": {
      const { data: c } = await sb.from("citas").select("id,cliente_nombre,barbero_id,estado,fecha").eq("id", e.cita_id).maybeSingle();
      if (!c) return { error: "No encontré esa cita." };
      if (c.estado === "llego") return { error: `${c.cliente_nombre} ya estaba marcado como que llegó.` };
      if (p.rol !== "admin" && c.barbero_id != null && c.barbero_id !== p.barbero_id) return { error: "Esa cita es de otro barbero." };
      const { data: v, error } = await sb.rpc("_pasar_a_fila", { p_id: c.id });
      if (error) return { error: error.message };
      return { ok: true, visita_id: v?.id, turno: v?.turno, texto: `${c.cliente_nombre} ya llegó: quedó en la fila con el turno #${v?.turno}.` };
    }
    case "no_vino_cita": {
      const { data: c } = await sb.from("citas").select("id,cliente_nombre,barbero_id,estado,fecha,hora").eq("id", e.cita_id).maybeSingle();
      if (!c) return { error: "No encontré esa cita." };
      if (c.estado !== "agendada") return { error: `Esa cita ya está ${c.estado}.` };
      if (c.fecha > hoy) return { error: "Esa cita todavía no llega a su día." };
      if (p.rol !== "admin" && c.barbero_id != null && c.barbero_id !== p.barbero_id) return { error: "Esa cita es de otro barbero." };
      const { error } = await sb.from("citas").update({ estado: "no_vino" }).eq("id", c.id).eq("estado", "agendada");
      if (error) return { error: error.message };
      return { ok: true, texto: `Marqué que ${c.cliente_nombre} no vino (${h12(c.hora)}).` };
    }
    case "mover_cita": {
      if (!esFecha(e.fecha) || !/^\d{1,2}:\d{2}$/.test(e.hora || "")) return { error: "Fecha u hora inválida" };
      const { data: c } = await sb.from("citas").select("id,fecha,hora,duracion_min,cliente_nombre,telefono,servicio_id,barbero_id,estado,token").eq("id", e.cita_id).maybeSingle();
      if (!c) return { error: "No encontré esa cita." };
      if (c.estado !== "agendada") return { error: "Solo se mueven citas pendientes." };
      if (p.rol !== "admin" && c.barbero_id != null && c.barbero_id !== p.barbero_id) return { error: "Esa cita es de otro barbero." };
      if (e.fecha < hoy) return { error: "Esa fecha ya pasó." };
      const bid = e.barbero_id === undefined || e.barbero_id === null ? c.barbero_id : e.barbero_id;
      const { data: cabe, error: e1 } = await sb.rpc("_cita_cabe", { p_fecha: e.fecha, p_hora: e.hora, p_dur: c.duracion_min, p_barbero: bid, p_excluir: c.id, ...(p.sucursal_id != null ? { p_suc: p.sucursal_id } : {}) });
      if (e1) return { error: e1.message };
      if (!cabe) return { error: "Ese horario no está disponible. Revisa horarios_libres." };
      const { error } = await sb.from("citas").update({ fecha: e.fecha, hora: e.hora, barbero_id: bid }).eq("id", c.id).eq("estado", "agendada");
      if (error) return { error: error.message };
      const n = tel10(c.telefono);
      const wa = n ? `https://wa.me/52${n}?text=${encodeURIComponent(`Hola ${primer(c.cliente_nombre)}, tu cita en ${lugar(cat)} quedó ${cuando(e.fecha)} a las ${h12(e.hora)}.${c.token ? `\n\nConfírmala o cámbiala aquí 👉 ${paginaCita(cat)}?c=${c.token}` : ""}`)}` : null;
      return { ok: true, texto: `Moví la cita de ${c.cliente_nombre} a ${cuando(e.fecha)} ${h12(e.hora)}${bid ? " con " + nomBarb(cat, bid) : ""}.`, enlace_whatsapp_para_avisar_al_cliente: wa };
    }
    case "buscar_cliente": {
      const t = String(e.texto || "").trim(); if (t.length < 2) return { error: "Dame al menos 2 letras o el teléfono." };
      const dig = t.replace(/\D/g, "");
      // Los clientes son de todas las sucursales: el admin ve su historial completo
      const catC = p.rol === "admin" ? await catalogoNegocio(p.negocio_id) : cat;
      let q = sbTodo.from("visitas").select("fecha,cliente_nombre,telefono,servicio_id,barbero_id,estado,monto,propina")
        .in("sucursal_id", p.rol === "admin" ? cat.sucursales.map((s) => s.id) : [p.sucursal_id]).eq("estado", "cobrado").order("fecha", { ascending: false }).limit(300);
      q = dig.length >= 7 ? q.ilike("telefono", `%${dig.slice(-10)}%`) : q.ilike("cliente_nombre", `%${t.replace(/[%_,()]/g, "")}%`);
      const { data: vs } = await q;
      let qc = sb.from("citas").select("id,fecha,hora,cliente_nombre,telefono,servicio_id,barbero_id").eq("estado", "agendada").gte("fecha", hoy).order("fecha").limit(10);
      qc = dig.length >= 7 ? qc.ilike("telefono", `%${dig.slice(-10)}%`) : qc.ilike("cliente_nombre", `%${t.replace(/[%_,()]/g, "")}%`);
      const { data: cs } = await qc;
      const grupos: Record<string, { nombre: string; telefono: string | null; visitas: number; gastado: number; ultima: string; ultimo_servicio: string; barbero: string | null }> = {};
      for (const v of vs || []) {
        const k = tel10(v.telefono) || v.cliente_nombre.toLowerCase();
        if (!grupos[k]) grupos[k] = { nombre: v.cliente_nombre, telefono: tel10(v.telefono) || null, visitas: 0, gastado: 0, ultima: v.fecha, ultimo_servicio: nomServ(catC, v.servicio_id), barbero: nomBarb(catC, v.barbero_id) };
        grupos[k].visitas++; grupos[k].gastado += Number(v.monto || 0) + Number(v.propina || 0);
      }
      return {
        clientes: Object.values(grupos).slice(0, 8),
        proximas_citas: (cs || []).map((c) => ({ cita_id: c.id, cliente: c.cliente_nombre, fecha: c.fecha, hora: hhmm(c.hora), servicio: nomServ(cat, c.servicio_id), barbero: nomBarb(cat, c.barbero_id) })),
        nota: (vs || []).length || (cs || []).length ? undefined : "No encontré a nadie con eso.",
      };
    }
    case "ver_inventario": {
      const { data } = await sb.from("productos").select("id,nombre,precio,costo,existencias,minimo,activo").eq("activo", true).order("nombre");
      const l = (data || []).map((x) => ({ producto_id: x.id, nombre: x.nombre, precio: x.precio, ...(p.rol === "admin" ? { costo: x.costo } : {}), existencias: x.existencias, minimo: x.minimo }));
      return { productos: l, se_estan_acabando: l.filter((x) => x.existencias <= x.minimo).map((x) => `${x.nombre} (quedan ${x.existencias})`) };
    }
    case "vender_producto": {
      const { data: pr } = await sb.from("productos").select("id,nombre,precio,existencias,activo").eq("id", e.producto_id).maybeSingle();
      if (!pr || !pr.activo) return { error: "No encontré ese producto." };
      const cant = Number(e.cantidad); if (!(cant >= 1 && cant <= 999)) return { error: "Cantidad inválida." };
      let fechaV = hoy, bid = p.barbero_id;
      if (e.visita_id != null) {
        const v = await visita(e.visita_id, p.sucursal_id); if (!v) return { error: "No encontré ese turno." };
        fechaV = v.fecha; bid = v.barbero_id ?? bid;
      }
      const precio = e.precio_unit ?? pr.precio;
      if (p.rol !== "admin" && e.precio_unit != null && Number(e.precio_unit) !== Number(pr.precio)) return { error: "Solo el admin cambia el precio de un producto." };
      const { data: nv, error } = await sb.from("ventas_productos").insert({
        fecha: fechaV, visita_id: e.visita_id ?? null, producto_id: pr.id, cantidad: cant, precio_unit: Number(precio),
        metodo_pago: e.metodo, barbero_id: bid, cliente_nombre: e.cliente ? String(e.cliente).slice(0, 80) : null,
      }).select("id").single();
      if (error) return { error: error.message };
      await sb.from("ventas_productos").update({ creado_por: p.user_id }).eq("id", nv.id);
      const quedan = pr.existencias - cant;
      return { ok: true, texto: `Vendido: ${cant} × ${pr.nombre} = ${peso(cant * Number(precio))} en ${e.metodo}. Quedan ${quedan}.`, aviso: quedan <= 0 ? "Ya no quedan, hay que resurtir." : undefined };
    }
    case "entrada_inventario": {
      const no = soloAdmin(p); if (no) return no;
      const n = Number(e.cantidad); if (!n || Math.abs(n) > 10000) return { error: "Cantidad inválida." };
      for (let i = 0; i < 3; i++) {
        const { data: pr } = await sb.from("productos").select("id,nombre,existencias").eq("id", e.producto_id).maybeSingle();
        if (!pr) return { error: "No encontré ese producto." };
        const { data: ok } = await sb.from("productos").update({ existencias: pr.existencias + n }).eq("id", pr.id).eq("existencias", pr.existencias).select("existencias");
        if (ok?.length) return { ok: true, texto: `${pr.nombre}: ${n > 0 ? "+" : ""}${n}. Ahora hay ${ok[0].existencias}.` };
      }
      return { error: "No se pudo guardar, intenta otra vez." };
    }
    case "guardar_producto": {
      const no = soloAdmin(p); if (no) return no;
      const c: Record<string, unknown> = {};
      for (const k of ["nombre", "precio", "costo", "minimo", "activo"]) if (e[k] !== null && e[k] !== undefined) c[k] = typeof e[k] === "string" ? e[k].trim() : e[k];
      if (e.producto_id == null) {
        if (!c.nombre) return { error: "¿Cómo se llama el producto?" };
        if (e.existencias_iniciales != null) c.existencias = e.existencias_iniciales;
        const { data, error } = await sb.from("productos").insert(c).select("id,nombre,precio,existencias").single();
        if (error) return { error: error.message };
        return { ok: true, producto_id: data.id, texto: `Producto nuevo: ${data.nombre} a ${peso(data.precio)} (hay ${data.existencias}).` };
      }
      if (!Object.keys(c).length) return { error: "¿Qué le cambio?" };
      const { data, error } = await sb.from("productos").update(c).eq("id", e.producto_id).select("nombre,precio,costo,minimo,activo");
      if (error) return { error: error.message };
      if (!data?.length) return { error: "No encontré ese producto." };
      return { ok: true, texto: `Listo, ${data[0].nombre} actualizado.`, ahora: data[0] };
    }
    case "guardar_servicio": {
      const no = soloAdmin(p); if (no) return no;
      const c: Record<string, unknown> = {};
      for (const k of ["nombre", "precio", "duracion_min", "activo"]) if (e[k] !== null && e[k] !== undefined) c[k] = typeof e[k] === "string" ? e[k].trim() : e[k];
      if (c.duracion_min != null && !(Number(c.duracion_min) >= 5 && Number(c.duracion_min) <= 240)) return { error: "La duración va de 5 a 240 minutos." };
      if (e.servicio_id == null) {
        if (!c.nombre || c.precio == null) return { error: "Para un servicio nuevo dime nombre y precio." };
        const { data, error } = await sb.from("servicios").insert(c).select("id,nombre,precio").single();
        if (error) return { error: error.message };
        return { ok: true, servicio_id: data.id, texto: `Servicio nuevo: ${data.nombre} a ${peso(data.precio)}.` };
      }
      if (!Object.keys(c).length) return { error: "¿Qué le cambio?" };
      const { data, error } = await sb.from("servicios").update(c).eq("id", e.servicio_id).select("nombre,precio,duracion_min,activo");
      if (error) return { error: error.message };
      if (!data?.length) return { error: "No encontré ese servicio." };
      return { ok: true, texto: `Listo, ${data[0].nombre} actualizado.`, ahora: data[0] };
    }
    case "registrar_gasto": {
      const no = soloAdmin(p); if (no) return no;
      const f = e.fecha && esFecha(e.fecha) ? e.fecha : hoy;
      if (!(Number(e.monto) > 0)) return { error: "El monto debe ser mayor a 0." };
      const { error, data } = await sb.from("gastos").insert({ fecha: f, concepto: String(e.concepto || "").trim().slice(0, 120), monto: Number(e.monto), creado_por: p.user_id }).select("id").single();
      if (error) return { error: error.message };
      return { ok: true, gasto_id: data.id, texto: `Gasto anotado: ${e.concepto} ${peso(e.monto)} (${cuando(f)}).` };
    }
    case "ver_gastos": {
      const no = soloAdmin(p); if (no) return no;
      if (!esFecha(e.desde) || !esFecha(e.hasta)) return { error: "Fechas inválidas" };
      const { data } = await sb.from("gastos").select("id,fecha,concepto,monto").gte("fecha", e.desde).lte("fecha", e.hasta).order("fecha");
      return { gastos: (data || []).map((g) => ({ gasto_id: g.id, fecha: g.fecha, concepto: g.concepto, monto: g.monto })), total: (data || []).reduce((a, g) => a + Number(g.monto), 0) };
    }
    case "borrar_gasto": {
      const no = soloAdmin(p); if (no) return no;
      const { data, error } = await sb.from("gastos").delete().eq("id", e.gasto_id).select("concepto,monto");
      if (error) return { error: error.message };
      if (!data?.length) return { error: "No encontré ese gasto." };
      return { ok: true, texto: `Borré el gasto ${data[0].concepto} ${peso(data[0].monto)}.` };
    }
    case "reporte": {
      const no = soloAdmin(p); if (no) return no;
      if (!esFecha(e.desde) || !esFecha(e.hasta)) return { error: "Fechas inválidas" };
      const [{ data: vs }, { data: vp }, { data: gs }] = await Promise.all([
        sb.from("visitas").select("barbero_id,monto,propina,metodo_pago,comision_pct").eq("estado", "cobrado").gte("fecha", e.desde).lte("fecha", e.hasta).limit(20000),
        sb.from("ventas_productos").select("cantidad,precio_unit,costo_unit,metodo_pago").gte("fecha", e.desde).lte("fecha", e.hasta).limit(20000),
        sb.from("gastos").select("monto").gte("fecha", e.desde).lte("fecha", e.hasta),
      ]);
      const comisionDefecto = new Map(cat.barberos.map((b: any) => [b.id, Number(b.comision_pct ?? 50)]));
      const porBarbero: Record<string, { cortes: number; ventas: number; propinas: number; comision: number }> = {};
      let cortes = 0, propinas = 0; const porMetodo: Record<string, number> = {};
      for (const v of vs || []) {
        const n = nomBarb(cat, v.barbero_id) || "sin barbero", m = Number(v.monto || 0);
        porBarbero[n] ??= { cortes: 0, ventas: 0, propinas: 0, comision: 0 };
        porBarbero[n].cortes++; porBarbero[n].ventas += m; porBarbero[n].propinas += Number(v.propina || 0);
        porBarbero[n].comision += m * Number(v.comision_pct ?? comisionDefecto.get(v.barbero_id) ?? 50) / 100;
        cortes += m; propinas += Number(v.propina || 0); porMetodo[v.metodo_pago || "?"] = (porMetodo[v.metodo_pago || "?"] || 0) + m;
      }
      const prodVenta = (vp || []).reduce((a, x) => a + x.cantidad * Number(x.precio_unit), 0);
      const prodCosto = (vp || []).reduce((a, x) => a + x.cantidad * Number(x.costo_unit || 0), 0);
      const gastos = (gs || []).reduce((a, g) => a + Number(g.monto), 0);
      const comisiones = Object.values(porBarbero).reduce((a, x) => a + x.comision, 0);
      for (const x of Object.values(porBarbero)) x.comision = Math.round(x.comision);
      return {
        desde: e.desde, hasta: e.hasta, clientes_cobrados: (vs || []).length, ventas_cortes: cortes, propinas, por_metodo_cortes: porMetodo,
        productos: { vendidos: (vp || []).reduce((a, x) => a + x.cantidad, 0), ventas: prodVenta, ganancia: prodVenta - prodCosto },
        gastos, comisiones_barberos: Math.round(comisiones), por_barbero: porBarbero,
        utilidad_estimada: Math.round(cortes - comisiones + (prodVenta - prodCosto) - gastos),
        nota: "Utilidad = cortes − comisiones + ganancia de productos − gastos (las propinas son de los barberos).",
      };
    }
    case "ver_horario": {
      const fin = sumarDia(hoy, 30);
      const [{ data: h }, { data: esp }, { data: bl }] = await Promise.all([
        sb.from("horario").select("dia,abierto,abre,cierra").order("dia"),
        sb.from("horario_especial").select("fecha,abierto,abre,cierra,nota").gte("fecha", hoy).lte("fecha", fin).order("fecha"),
        sb.from("bloqueos").select("id,fecha_ini,fecha_fin,hora_ini,hora_fin,barbero_id,motivo").gte("fecha_fin", hoy).lte("fecha_ini", fin).order("fecha_ini"),
      ]);
      const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
      return {
        semana: (h || []).map((d) => ({ dia: d.dia, nombre: DIAS[d.dia], abierto: d.abierto, abre: hhmm(d.abre), cierra: hhmm(d.cierra) })),
        dias_especiales: (esp || []).map((d) => ({ fecha: d.fecha, abierto: d.abierto, abre: d.abre && hhmm(d.abre), cierra: d.cierra && hhmm(d.cierra), nota: d.nota })),
        bloqueos: (bl || []).map((b) => ({ bloqueo_id: b.id, desde: b.fecha_ini, hasta: b.fecha_fin, horas: b.hora_ini ? `${hhmm(b.hora_ini)}-${hhmm(b.hora_fin)}` : "todo el día", de: nomBarb(cat, b.barbero_id) || "toda la barbería", motivo: b.motivo })),
      };
    }
    case "cambiar_horario_semana": {
      const no = soloAdmin(p); if (no) return no;
      const d = Number(e.dia); if (!(d >= 0 && d <= 6)) return { error: "Día inválido (0 = domingo … 6 = sábado)." };
      const c: Record<string, unknown> = { dia: d, abierto: !!e.abierto };
      if (e.abre) c.abre = e.abre; if (e.cierra) c.cierra = e.cierra;
      const { error } = await sb.from("horario").upsert(c);
      if (error) return { error: error.message.includes("check") ? "La hora de cierre debe ser después de la de apertura." : error.message };
      return { ok: true, texto: "Horario de la semana actualizado." };
    }
    case "dia_especial": {
      const no = soloAdmin(p); if (no) return no;
      if (!esFecha(e.fecha)) return { error: "Fecha inválida" };
      if (e.abierto && (!e.abre || !e.cierra)) return { error: "Si abre ese día, dime a qué hora abre y cierra." };
      const { error } = await sb.from("horario_especial").upsert({ fecha: e.fecha, abierto: !!e.abierto, abre: e.abierto ? e.abre : null, cierra: e.abierto ? e.cierra : null, nota: e.nota ? String(e.nota).slice(0, 60) : null });
      if (error) return { error: error.message };
      const { data: af } = await sb.from("citas").select("id,hora,cliente_nombre").eq("fecha", e.fecha).eq("estado", "agendada");
      return { ok: true, texto: `${fechaLarga(e.fecha)}: ${e.abierto ? `abre de ${h12(e.abre)} a ${h12(e.cierra)}` : "cerrado"}.`,
               citas_ese_dia: (af || []).map((c) => ({ cita_id: c.id, hora: hhmm(c.hora), cliente: c.cliente_nombre })) };
    }
    case "quitar_dia_especial": {
      const no = soloAdmin(p); if (no) return no;
      const { error } = await sb.from("horario_especial").delete().eq("fecha", e.fecha);
      if (error) return { error: error.message };
      return { ok: true, texto: `${fechaLarga(e.fecha)} vuelve a su horario normal.` };
    }
    case "bloquear_horario": {
      if (!esFecha(e.fecha_ini)) return { error: "Fecha inválida" };
      const ff = e.fecha_fin && esFecha(e.fecha_fin) ? e.fecha_fin : e.fecha_ini;
      if ((e.hora_ini && !e.hora_fin) || (!e.hora_ini && e.hora_fin)) return { error: "Dime la hora de inicio y la de fin (o ninguna para todo el día)." };
      let bid = e.barbero_id ?? null;
      if (p.rol !== "admin") { if (bid != null && bid !== p.barbero_id) return { error: "Solo puedes bloquear tu propia agenda." }; bid = p.barbero_id; }
      const { error } = await sb.from("bloqueos").insert({ fecha_ini: e.fecha_ini, fecha_fin: ff, hora_ini: e.hora_ini || null, hora_fin: e.hora_fin || null, barbero_id: bid, motivo: e.motivo ? String(e.motivo).slice(0, 80) : null, creado_por: p.user_id });
      if (error) return { error: error.message.includes("check") ? "Revisa las fechas y horas (el fin debe ser después del inicio)." : error.message };
      // Citas pendientes que caen dentro del bloqueo
      const aMinT = (t: string) => { const [h, m] = hhmm(t).split(":").map(Number); return h * 60 + m; };
      let qa = sb.from("citas").select("id,fecha,hora,duracion_min,cliente_nombre,barbero_id").eq("estado", "agendada").gte("fecha", e.fecha_ini).lte("fecha", ff);
      if (bid != null) qa = qa.eq("barbero_id", bid);
      const { data: todasAf } = await qa;
      const af = (todasAf || []).filter((c) => !e.hora_ini || (aMinT(c.hora) < aMinT(e.hora_fin) && aMinT(c.hora) + c.duracion_min > aMinT(e.hora_ini)))
        .map((c) => ({ cita_id: c.id, fecha: c.fecha, hora: hhmm(c.hora), cliente: c.cliente_nombre }));
      return { ok: true, texto: `Bloqueado ${nomBarb(cat, bid) ? "para " + nomBarb(cat, bid) : "para toda la barbería"}: ${ff !== e.fecha_ini ? `del ${fechaLarga(e.fecha_ini)} al ${fechaLarga(ff)}` : fechaLarga(e.fecha_ini)}${e.hora_ini ? ` de ${h12(e.hora_ini)} a ${h12(e.hora_fin)}` : ", todo el día"}.`,
               citas_que_quedan_dentro: af || [], nota: (af || []).length ? "Ofrece moverlas o cancelarlas y avisar al cliente." : undefined };
    }
    case "quitar_bloqueo": {
      const { data: b } = await sb.from("bloqueos").select("id,barbero_id").eq("id", e.bloqueo_id).maybeSingle();
      if (!b) return { error: "No encontré ese bloqueo." };
      if (p.rol !== "admin" && b.barbero_id !== p.barbero_id) return { error: "Solo puedes quitar bloqueos de tu agenda." };
      await sb.from("bloqueos").delete().eq("id", b.id);
      return { ok: true, texto: "Bloqueo quitado." };
    }
    case "ver_equipo": {
      const [{ data: bs }, { data: ts }] = await Promise.all([
        sb.from("barberos").select("id,nombre,activo,comision_pct,usa_turno").order("id"),
        sb.from("barbero_turno").select("barbero_id,dia,entra,sale").in("barbero_id", cat.barberos.map((b) => b.id)).order("dia"),
      ]);
      const DIAS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
      return { barberos: (bs || []).map((b: any) => ({
        barbero_id: b.id, nombre: b.nombre, activo: b.activo, ...(p.rol === "admin" ? { comision_pct: b.comision_pct } : {}),
        turno: b.usa_turno ? (ts || []).filter((t) => t.barbero_id === b.id).map((t) => `${DIAS[t.dia]} ${hhmm(t.entra)}-${hhmm(t.sale)}`) : "el horario de la barbería",
      })) };
    }
    case "guardar_barbero": {
      const no = soloAdmin(p); if (no) return no;
      const c: Record<string, unknown> = {};
      if (e.nombre) c.nombre = String(e.nombre).trim();
      if (e.comision_pct != null) { if (!(e.comision_pct >= 0 && e.comision_pct <= 100)) return { error: "La comisión va de 0 a 100." }; c.comision_pct = e.comision_pct; }
      if (e.activo != null) c.activo = e.activo;
      if (e.barbero_id == null) {
        if (!c.nombre) return { error: "¿Cómo se llama el barbero?" };
        const { data, error } = await sb.from("barberos").insert(c).select("id,nombre").single();
        if (error) return { error: error.message };
        return { ok: true, barbero_id: data.id, texto: `Barbero nuevo: ${data.nombre}. Para que entre al panel, créale su cuenta en Equipo.` };
      }
      if (!Object.keys(c).length) return { error: "¿Qué le cambio?" };
      const { data, error } = await sb.from("barberos").update(c).eq("id", e.barbero_id).select("nombre,comision_pct,activo");
      if (error) return { error: error.message };
      if (!data?.length) return { error: "No encontré ese barbero." };
      return { ok: true, texto: `Listo, ${data[0].nombre} actualizado.`, ahora: data[0] };
    }
    case "ver_caja": {
      const no = soloAdmin(p); if (no) return no;
      if (!esFecha(e.fecha)) return { error: "Fecha inválida" };
      return await datosCaja(e.fecha, p.sucursal_id);
    }
    case "fondo_caja": {
      const no = soloAdmin(p); if (no) return no;
      if (!esFecha(e.fecha) || !(Number(e.fondo) >= 0)) return { error: "Datos inválidos" };
      const { data: ya } = await sb.from("cortes").select("cerrado_en").eq("fecha", e.fecha).maybeSingle();
      if (ya?.cerrado_en) return { error: "Esa caja ya está cerrada; reábrela primero." };
      const { error } = await sb.from("cortes").upsert({ fecha: e.fecha, fondo_inicial: Number(e.fondo) }, { onConflict: "fecha" });
      if (error) return { error: error.message };
      return { ok: true, texto: `Fondo de ${cuando(e.fecha)}: ${peso(e.fondo)}.` };
    }
    case "cerrar_caja": {
      const no = soloAdmin(p); if (no) return no;
      if (!esFecha(e.fecha)) return { error: "Fecha inválida" };
      const antes = await datosCaja(e.fecha, p.sucursal_id);
      if (antes.cerrada) return { error: "Esa caja ya estaba cerrada." };
      const cambios: Record<string, unknown> = { fecha: e.fecha, cerrado_en: new Date().toISOString() };
      if (e.efectivo_contado != null) cambios.efectivo_contado = Number(e.efectivo_contado);
      if (e.notas) cambios.notas = String(e.notas).slice(0, 500);
      const { error } = await sb.from("cortes").upsert(cambios, { onConflict: "fecha" });
      if (error) return { error: error.message };
      await sb.from("cortes").update({ cerrado_por: p.user_id }).eq("fecha", e.fecha);
      const d = await datosCaja(e.fecha, p.sucursal_id);
      return { ok: true, ...d, texto: `Caja de ${cuando(e.fecha)} cerrada.`,
               nota: "Recuérdale que en el panel puede publicar el anuncio de «Ya cerramos» en su Estado de WhatsApp." };
    }
    case "reabrir_caja": {
      const no = soloAdmin(p); if (no) return no;
      const { data, error } = await sb.from("cortes").update({ cerrado_en: null, cerrado_por: null }).eq("fecha", e.fecha).select("fecha");
      if (error) return { error: error.message };
      if (!data?.length) return { error: "Esa caja no estaba cerrada." };
      return { ok: true, texto: `Caja de ${cuando(e.fecha)} reabierta.` };
    }
    case "ver_cuentas": {
      const no = soloAdmin(p); if (no) return no;
      const { data: pf } = await sb.from("perfiles").select("user_id,email,rol,barbero_id").eq("negocio_id", p.negocio_id).order("creado_en");
      const { data: vin } = await sb.from("telegram_vinculos").select("user_id").in("user_id", (pf || []).map((x) => x.user_id));
      const catT = await catalogoNegocio(p.negocio_id);   // las cuentas son de todas las sucursales
      const conTg = new Set((vin || []).map((v) => v.user_id));
      return { cuentas: (pf || []).map((x) => ({
        user_id: x.user_id, correo: x.email, rol: x.rol || "sin acceso (pendiente de aprobar)",
        barbero: nomBarb(catT, x.barbero_id), telegram: conTg.has(x.user_id), es_quien_escribe: x.user_id === p.user_id,
      })) };
    }
    case "crear_cuenta": {
      const no = soloAdmin(p); if (no) return no;
      const nombre = String(e.nombre || "").trim(), email = String(e.email || "").trim().toLowerCase();
      if (nombre.length < 2 || nombre.length > 80) return { error: "Dime el nombre (2 a 80 letras)." };
      if (!correoValido(email)) return { error: "Ese correo no es válido." };
      const rol = e.rol === "admin" ? "admin" : "barbero";
      let barberoId: number | null = e.barbero_id ?? null, barberoNuevo = false;
      if (barberoId) {
        const { data: ya } = await sb.from("perfiles").select("user_id").eq("barbero_id", barberoId).maybeSingle();
        if (ya) return { error: "Ese barbero ya tiene cuenta." };
      } else if (e.corta !== false) {
        const com = e.comision_pct != null ? Math.min(100, Math.max(0, Number(e.comision_pct))) : 50;
        const { data: nb, error: e1 } = await sb.from("barberos").insert({ nombre, comision_pct: com }).select("id").single();
        if (e1) return { error: "No se pudo crear el barbero: " + e1.message };
        barberoId = nb.id; barberoNuevo = true;
      }
      const password = contrasena();
      const { data: creado, error: e2 } = await sb.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { nombre } });
      if (e2) {
        if (barberoNuevo) await sb.from("barberos").delete().eq("id", barberoId);
        return { error: /already|registered|exists/i.test(e2.message) ? "Ese correo ya tiene una cuenta." : e2.message };
      }
      const { error: e3 } = await sb.from("perfiles").upsert({ user_id: creado.user.id, email, rol, barbero_id: barberoId, negocio_id: p.negocio_id }, { onConflict: "user_id" });
      if (e3) return { error: "La cuenta se creó pero no se pudo aprobar: " + e3.message };
      await mandarContrasena(p.chat_id, nombre, email, password, true);
      return { ok: true, texto: `Cuenta creada para ${nombre} (${email}) como ${rol}. Ya te mandé su contraseña en un mensaje aparte.` };
    }
    case "nueva_contrasena": {
      const no = soloAdmin(p); if (no) return no;
      const { data: pf } = await sb.from("perfiles").select("email").eq("user_id", e.user_id).eq("negocio_id", p.negocio_id).maybeSingle();
      if (!pf) return { error: "No encontré esa cuenta." };
      const password = contrasena();
      const { error } = await sb.auth.admin.updateUserById(e.user_id, { password });
      if (error) return { error: error.message };
      await mandarContrasena(p.chat_id, "", pf.email, password, false);
      return { ok: true, texto: `Contraseña nueva para ${pf.email}: te la mandé en un mensaje aparte.` };
    }
    case "cambiar_correo": {
      const no = soloAdmin(p); if (no) return no;
      const email = String(e.email || "").trim().toLowerCase();
      if (!correoValido(email)) return { error: "Ese correo no es válido." };
      const { data: suya } = await sb.from("perfiles").select("user_id").eq("user_id", e.user_id).eq("negocio_id", p.negocio_id).maybeSingle();
      if (!suya) return { error: "No encontré esa cuenta." };
      const { error } = await sb.auth.admin.updateUserById(e.user_id, { email, email_confirm: true });
      if (error) return { error: /already|registered|exists/i.test(error.message) ? "Ese correo ya lo usa otra cuenta." : error.message };
      await sb.from("perfiles").update({ email }).eq("user_id", e.user_id);
      return { ok: true, texto: `Ahora entra con ${email}.` };
    }
    case "cambiar_acceso": {
      const no = soloAdmin(p); if (no) return no;
      if (e.user_id === p.user_id && e.rol !== "admin") return { error: "No te puedes quitar a ti mismo el acceso de admin." };
      const rol = e.rol === "sin_acceso" ? null : e.rol;
      const { data, error } = await sb.from("perfiles").update({ rol }).eq("user_id", e.user_id).eq("negocio_id", p.negocio_id).select("email");
      if (error) return { error: error.message };
      if (!data?.length) return { error: "No encontré esa cuenta." };
      if (!rol) await sb.from("telegram_vinculos").delete().eq("user_id", e.user_id);
      return { ok: true, texto: rol ? `${data[0].email} ahora es ${rol}.` : `${data[0].email} ya no puede entrar al panel (ni usar este bot).` };
    }
    case "cancelar_cita": {
      const { data: c } = await sb.from("citas").select("id,fecha,hora,cliente_nombre,telefono,servicio_id,barbero_id,estado").eq("id", e.cita_id).maybeSingle();
      if (!c) return { error: "No encontré esa cita." };
      if (c.estado !== "agendada") return { error: `Esa cita ya está ${c.estado}.` };
      if (p.rol !== "admin" && c.barbero_id != null && c.barbero_id !== p.barbero_id) return { error: "Esa cita es de otro barbero." };
      const { error } = await sb.from("citas").update({ estado: "cancelada" }).eq("id", c.id).eq("estado", "agendada");
      if (error) return { error: error.message };
      return { ok: true, texto: `Cancelé la cita de ${c.cliente_nombre} (${cuando(c.fecha)} ${h12(c.hora)}).`,
               enlace_whatsapp_para_avisar_al_cliente: waCita(cat, c.cliente_nombre, c.telefono, c.fecha, c.hora, nomServ(cat, c.servicio_id), null, "cancelada") };
    }
  }
  return { error: "Herramienta desconocida" };
}

function instrucciones(p: Perfil, cat: Catalogo) {
  const { fecha, hora } = ahoraMx();
  const yo = p.rol === "admin" ? `el administrador${p.barbero_id ? ` (también corta como ${nomBarb(cat, p.barbero_id)}, barbero_id ${p.barbero_id})` : ""}` : `el barbero ${nomBarb(cat, p.barbero_id)} (barbero_id ${p.barbero_id})`;
  return `Eres el asistente de ${cat.negocio.nombre}, una barbería en México. Hablas por Telegram con ${p.nombre || "alguien del equipo"}, que es ${yo}.
Hoy es ${fechaLarga(fecha)} (${fecha}) y son las ${h12(hora)} (hora del centro de México).
${!enSuc(cat) ? "" : p.rol === "admin" ? `
Hay varias sucursales (id · nombre): ${abiertas(cat.sucursales).map((s) => `${s.id} · ${s.nombre}`).join(", ")}.
Estás trabajando con la sucursal ${enSuc(cat).slice(3)}: todo lo que ves y haces (fila, citas, caja, precios, barberos) es solo de ella. Si hablan de otra, usa primero usar_sucursal. Si piden algo de todas, consulta una por una con usar_sucursal. Al dar cifras o confirmar cambios, di de qué sucursal son.
` : `
Trabaja en la sucursal ${enSuc(cat).slice(3)}; solo ves y cambias lo de esa sucursal.
`}
Servicios (id · nombre · precio · minutos):
${cat.servicios.filter((s) => s.activo).map((s) => `${s.id} · ${s.nombre} · ${peso(s.precio)} · ${s.duracion_min ?? 30}`).join("\n")}
Barberos (id · nombre):
${cat.barberos.filter((b) => b.activo).map((b) => `${b.id} · ${b.nombre}`).join("\n")}

Cómo trabajas:
- Contesta corto y en español mexicano, como un compañero buena onda. Es un chat de celular: nada de tablas ni markdown (no uses **, # ni guiones largos); usa emojis con medida y saltos de línea.
- Usa las herramientas para ver datos reales; nunca inventes turnos, citas ni números.
- "Ya llegó el de las 5" o "ya llegó Memo" (cliente con cita) = llego_cita: busca la cita de hoy con ver_citas. "Ya pasó Juan" = pasar a la silla si ya está en la fila; si no está en la fila pero tiene cita hoy, primero llego_cita y luego pasar_a_silla.
- Para cobrar, pasar a la silla o quitar de la fila necesitas el visita_id: si te dicen un nombre o número de turno, revisa ver_fila primero. Si hay dos clientes que coinciden, pregunta cuál.
- Si no dicen servicio, asume el corte más común (el primero de la lista). Si no dicen método de pago al cobrar, pregunta.
- Antes de agendar o cancelar una cita, si falta un dato (nombre, teléfono, servicio, día u hora) pregúntalo. Al agendar o cancelar, pasa el enlace de WhatsApp que te regresa la herramienta para que le avise al cliente.
- Interpreta "mañana", "el viernes", "a las 5" según la fecha de hoy (las 5 en una barbería casi siempre son 17:00).
- Puedes administrar casi todo: fila, cobros, citas, clientes, inventario y venta de productos, servicios y precios, gastos, reportes, horario, días especiales, bloqueos de agenda y el equipo. Las herramientas marcadas SOLO ADMIN no las uses si quien te escribe es barbero: dile amablemente que eso lo hace el administrador.
- Para cambios de configuración (precios, horarios, comisiones, borrar gastos, desactivar algo) repite en una línea lo que vas a cambiar y hazlo; si la orden es ambigua, pregunta primero.
- Para productos busca primero el producto_id con ver_inventario; para gastos, bloqueos o citas a cambiar, busca su id con la herramienta de ver correspondiente.
- Corte de caja: para cerrar, primero muestra con ver_caja cuánto debe haber, pregunta cuánto contaron (si no lo dijeron) y avisa si queda gente en la fila o cobros automáticos por revisar; luego cierra con su confirmación.
- Cuentas: crear cuentas, cambiar el rol o quitar el acceso solo después de que confirme. Nunca pidas ni escribas contraseñas: el sistema las genera y las manda aparte.
- Para periodos: "esta semana" = del lunes a hoy, "el mes" = del día 1 a hoy, salvo que digan otra cosa.
- Si algo falla, explica en una línea qué pasó y qué hacer.`;
}

async function conversar(p: Perfil, texto: string) {
  const cat = await catalogo(p.sucursal_id);
  const desde = new Date(Date.now() - 6 * 3600e3).toISOString();
  const { data: hist } = await sb.from("telegram_mensajes").select("rol,texto").eq("chat_id", p.chat_id).gte("creado_en", desde).order("id", { ascending: false }).limit(12);
  // Historial en orden, alternando usuario/asistente y empezando por el usuario
  const mensajes: Anthropic.MessageParam[] = [];
  for (const m of (hist || []).reverse()) {
    const ult = mensajes[mensajes.length - 1];
    if (ult && ult.role === m.rol) (ult as { content: string }).content += "\n" + m.texto;
    else if (mensajes.length || m.rol === "user") mensajes.push({ role: m.rol, content: m.texto });
  }
  if (mensajes[mensajes.length - 1]?.role === "user") mensajes.push({ role: "assistant", content: "(sin respuesta)" });
  mensajes.push({ role: "user", content: texto });
  if (GEMINI_KEY) return await conversarGemini(p, cat, mensajes as { role: string; content: string }[]);

  for (let vuelta = 0; vuelta < 8; vuelta++) {
    const r = await ia().messages.create({
      model: MODELO, max_tokens: 16000, system: instrucciones(p, cat),
      tools: HERRAMIENTAS as Anthropic.Tool[], messages: mensajes,
      ...(MODELO.startsWith("claude-opus") ? { output_config: { effort: "low" } } : {}),
    } as Anthropic.MessageCreateParamsNonStreaming);
    if (r.stop_reason === "tool_use") {
      mensajes.push({ role: "assistant", content: r.content });
      const resultados: Anthropic.ToolResultBlockParam[] = [];
      for (const b of r.content) {
        if (b.type !== "tool_use") continue;
        let out: Record<string, unknown>;
        try { out = await ejecutar(b.name, (b.input || {}) as Record<string, unknown>, p, cat); }
        catch (e) { out = { error: String((e as Error)?.message || e) }; }
        resultados.push({ type: "tool_result", tool_use_id: b.id, content: JSON.stringify(out), ...(out.error ? { is_error: true } : {}) });
      }
      mensajes.push({ role: "user", content: resultados });
      continue;
    }
    if (r.stop_reason === "pause_turn") { mensajes.push({ role: "assistant", content: r.content }); continue; }
    if (r.stop_reason === "refusal") return "No puedo ayudar con eso.";
    const txt = r.content.filter((b) => b.type === "text").map((b) => (b as Anthropic.TextBlock).text).join("\n").trim();
    return txt || "Listo ✅";
  }
  return "Me enredé con eso 😅 ¿Me lo dices más corto?";
}

// ---------- Gemini (plan gratis de Google) ----------
// Las herramientas son las mismas; solo se traduce el formato (sin «strict» ni campos que Gemini no entiende)
function esquemaGemini(sch: any): any {
  if (sch?.anyOf) {   // «número o nada» → campo opcional
    const t = sch.anyOf.find((x: any) => x.type !== "null");
    return { ...esquemaGemini(t), ...(sch.description ? { description: sch.description } : {}) };
  }
  if (sch?.type === "object") {
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(sch.properties || {})) props[k] = esquemaGemini(v);
    const req = (sch.required || []).filter((k: string) => !(sch.properties[k] as any)?.anyOf);
    return { type: "object", properties: props, ...(req.length ? { required: req } : {}) };
  }
  const { type, description, enum: en } = sch || {};
  return { type, ...(description ? { description } : {}), ...(en ? { enum: en } : {}) };
}
const HERRAMIENTAS_GEMINI = [{
  functionDeclarations: HERRAMIENTAS.map((h) => ({
    name: h.name, description: h.description,
    ...(Object.keys(h.input_schema.properties).length ? { parameters: esquemaGemini(h.input_schema) } : {}),
  })),
}];

async function conversarGemini(p: Perfil, cat: Catalogo, mensajes: { role: string; content: string }[]) {
  const contents: any[] = mensajes.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
  for (let vuelta = 0; vuelta < 8; vuelta++) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODELO}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_KEY },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: instrucciones(p, cat) }] }, contents, tools: HERRAMIENTAS_GEMINI }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new ErrorGemini(r.status, j?.error?.message || `HTTP ${r.status}`);
    const contenido = j?.candidates?.[0]?.content;
    const partes: any[] = contenido?.parts || [];
    const llamadas = partes.filter((x) => x.functionCall);
    if (llamadas.length) {
      contents.push(contenido);   // se regresa tal cual (incluye las firmas de pensamiento que Gemini exige)
      const respuestas = [];
      for (const { functionCall: fc } of llamadas) {
        let out: Record<string, unknown>;
        try { out = await ejecutar(fc.name, fc.args || {}, p, cat); }
        catch (e) { out = { error: String((e as Error)?.message || e) }; }
        respuestas.push({ functionResponse: { name: fc.name, response: { result: out }, ...(fc.id ? { id: fc.id } : {}) } });
      }
      contents.push({ role: "user", parts: respuestas });
      continue;
    }
    const txt = partes.filter((x) => x.text && !x.thought).map((x) => x.text).join("\n").trim();
    if (!txt && j?.candidates?.[0]?.finishReason === "SAFETY") return "No puedo ayudar con eso.";
    return txt.replace(/\*\*/g, "") || "Listo ✅";
  }
  return "Me enredé con eso 😅 ¿Me lo dices más corto?";
}

// ---------- Mensajes que llegan de Telegram ----------
async function alMensaje(m: any) {
  const chatId: number = m.chat?.id;
  const texto: string = (m.text || "").trim();
  if (!chatId || m.chat?.type !== "private") return;
  if (!texto) return void enviar(chatId, "Por ahora solo entiendo mensajes de texto ✍️");

  // Ligar el chat con la cuenta del panel: /start CODIGO
  const ini = texto.match(/^\/start(?:\s+(\S+))?/);
  if (ini) {
    const codigo = ini[1];
    if (codigo) {
      const { data: c } = await sb.from("telegram_codigos").select("user_id,expira").eq("codigo", codigo).maybeSingle();
      if (c && new Date(c.expira) > new Date()) {
        const nombre = [m.from?.first_name, m.from?.last_name].filter(Boolean).join(" ");
        await sb.from("telegram_vinculos").upsert({ chat_id: chatId, user_id: c.user_id, nombre });
        await sb.from("telegram_codigos").delete().eq("codigo", codigo);
        const p = await quienEs(chatId);
        return void enviar(chatId, [
          `¡Listo${nombre ? ", " + primer(nombre) : ""}! 💈 Ya estás conectado al asistente de ${(await verApp()).negocios.find((n) => n.id === p?.negocio_id)?.nombre || "tu barbería"}${p?.rol === "admin" ? " como administrador" : ""}.`,
          "",
          "Te voy a avisar de citas nuevas o canceladas, te preguntaré cuando alguien lleve rato en la silla y te mando el resumen del día.",
          "",
          "Y me puedes escribir cosas como:",
          "• ¿Cómo va la fila?",
          "• Mete a Juan a la fila para corte",
          "• Ya llegó el de las 5",
          "• Cobra al turno 5 con tarjeta",
          "• ¿Qué horas tengo libres mañana?",
          "• Agenda a Pedro el viernes a las 5, su cel es 2231234567",
          "• ¿Cuánto vendimos hoy?",
          "• Vendí 2 pomadas en efectivo",
          "• Llegaron 10 ceras",
          "• Sube el corte a 180",
          "• Anota gasto de luz 450",
          "• Cierra el 25 de diciembre",
          "• Bloquéame mañana de 2 a 4",
          "• ¿Cuánto ganamos este mes?",
          "• Haz el corte de caja, contamos 2,350",
          "• Crea la cuenta de Luis, luis@gmail.com",
          "",
          "Atajos: /fila  /hoy  /sucursal  /olvidar",
        ].join("\n"));
      }
      return void enviar(chatId, "Ese enlace ya venció o ya se usó. En el panel toca otra vez «Conectar Telegram».");
    }
  }
  const p = await quienEs(chatId);
  if (!p) return void enviar(chatId, `Hola 👋 Soy el asistente de las barberías. Para usarme, entra a tu panel y toca «Conectar Telegram»:\n${await elPanel()}`);
  if (!(await vigente(p.negocio_id))) return void enviar(chatId, `Tu barbería no tiene acceso por ahora. Renueva tu plan en el panel y sigo contigo:\n${await elPanel()}`);

  if (/^\/olvidar/.test(texto)) {
    await sb.from("telegram_mensajes").delete().eq("chat_id", chatId);
    return void enviar(chatId, "Listo, empezamos de cero 🧹");
  }
  if (/^\/sucursal/.test(texto)) {
    const cat = await catalogo(p.sucursal_id), varias = abiertas(cat.sucursales);
    if (varias.length < 2) return void enviar(chatId, "Por ahora hay una sola sucursal. Las nuevas se abren en el panel: Ajustes → Sucursales.");
    if (p.rol !== "admin") return void enviar(chatId, `Estás en la sucursal${enSuc(cat).replace(" ·", "")} 📍`);
    return void enviar(chatId, `Estás viendo: ${enSuc(cat).slice(3)} 📍\n¿Con cuál quieres trabajar?`,
      varias.map((s) => [{ text: (s.id === cat.suc ? "✅ " : "") + s.nombre, callback_data: `s:${s.id}` }]));
  }
  if (/^\/fila/.test(texto)) {
    const cat = await catalogo(p.sucursal_id);
    return void enviar(chatId, (enSuc(cat) ? `📍 ${enSuc(cat).slice(3)}\n` : "") + textoFila(await fila(cat)));
  }
  if (/^\/hoy/.test(texto)) {
    const cat = await catalogo(p.sucursal_id);
    return void enviar(chatId, textoResumen(await resumen(p, cat, ahoraMx().fecha), true, enSuc(cat)));
  }
  if (/^\/start/.test(texto)) return void enviar(chatId, "Aquí estoy 👋 ¿En qué te ayudo?");

  if (!hayIA()) return void enviar(chatId, "Todavía no tengo la IA conectada, así que no entiendo mensajes libres. Usa /fila o /hoy, y los botones de los avisos 👍");
  tg("sendChatAction", { chat_id: chatId, action: "typing" });
  let respuesta: string;
  try {
    respuesta = await conversar(p, texto.slice(0, 2000));
  } catch (e) {
    console.error("IA:", e);
    if (e instanceof ErrorGemini) respuesta = e.status === 429 ? "Llegamos al límite gratis de la IA por ahora; intenta en un rato. Mientras, /fila y /hoy funcionan."
      : e.status === 400 && /key/i.test(e.message) || e.status === 403 ? "La llave de Gemini no es válida. Revísala en Supabase (GEMINI_API_KEY)."
      : `La IA no respondió (${e.status}). Intenta de nuevo en un rato.`;
    else if (e instanceof Anthropic.RateLimitError) respuesta = "Estoy saturado, dame un minuto y me vuelves a escribir 🙏";
    else if (e instanceof Anthropic.AuthenticationError) respuesta = "La llave de la IA no es válida. Revísala en Supabase (ANTHROPIC_API_KEY).";
    else if (e instanceof Anthropic.APIError) respuesta = `La IA no respondió (${e.status ?? "error"}). Intenta de nuevo en un rato. Mientras, /fila y /hoy funcionan.`;
    else respuesta = "Algo falló de mi lado 😕 Intenta de nuevo.";
    return void enviar(chatId, respuesta);
  }
  await sb.from("telegram_mensajes").insert([
    { chat_id: chatId, rol: "user", texto: texto.slice(0, 2000) },
    { chat_id: chatId, rol: "assistant", texto: respuesta.slice(0, 4000) },
  ]);
  await enviar(chatId, respuesta);
}

// Botones (sin IA: rápido y sin costo)
async function alBoton(q: any) {
  const chatId: number = q.message?.chat?.id;
  const [accion, idTxt, m] = String(q.data || "").split(":");
  const id = Number(idTxt);
  const p = chatId ? await quienEs(chatId) : null;
  if (!p) return void tg("answerCallbackQuery", { callback_query_id: q.id, text: "Conéctate desde el panel primero." });
  if (!(await vigente(p.negocio_id))) return void tg("answerCallbackQuery", { callback_query_id: q.id, text: "Tu barbería no tiene acceso: renueva tu plan en el panel." });
  // El admin recibe botones de todas las sucursales: se usa la del turno, no la que tenga elegida
  if (p.rol === "admin" && ["c", "ok", "n"].includes(accion)) {
    const { data: v } = await sbTodo.from("visitas").select("sucursal_id").eq("id", id).maybeSingle();
    if (v && (await negocioDeSuc(v.sucursal_id)) === p.negocio_id) p.sucursal_id = v.sucursal_id;   // nunca la de otra barbería
  }
  const cat = await catalogo(p.sucursal_id);
  let r: { ok?: boolean; error?: string; texto?: string };
  if (accion === "c") r = await cobrarVisita(p, cat, id, METODOS[m] || "efectivo", null, null, null);
  else if (accion === "ok") r = await revisadoVisita(p, id);
  else if (accion === "n") r = await cancelarVisita(p, id);
  else if (accion === "s") {
    const s = abiertas(cat.sucursales).find((x) => x.id === id);
    const er = p.rol !== "admin" ? "Solo el administrador cambia de sucursal." : !s ? "Esa sucursal ya no está abierta." : await fijarSucursal(p, id);
    r = er ? { error: er } : { ok: true, texto: `Ahora trabajas con ${s!.nombre}.` };
  }
  else if (accion === "w") r = { ok: true, texto: "Va 👍 Cuando termines cóbralo en el panel o dime aquí «cobra a … con …». Si nadie lo cobra, el sistema lo cobra solo en efectivo y luego lo corriges." };
  else r = { error: "Botón desconocido." };
  await tg("answerCallbackQuery", { callback_query_id: q.id, text: r.error ? "⚠️ " + r.error.slice(0, 180) : "✅ Hecho" });
  const original = q.message?.text || "";
  await tg("editMessageText", {
    chat_id: chatId, message_id: q.message?.message_id,
    text: `${original}\n\n${r.error ? "⚠️ " + r.error : "✅ " + r.texto}`.slice(0, 4000),
    ...(r.error ? { reply_markup: q.message?.reply_markup } : {}),
  });
}

// ---------- Avisos automáticos (los pide la base de datos) ----------
async function revisar() {
  const hoy = ahoraMx().fecha;
  const [todos, { data }] = await Promise.all([
    conectados(),
    sb.from("visitas").select("*").eq("fecha", hoy).is("tg_aviso_en", null).in("estado", ["atendiendo", "cobrado"]),
  ]);
  let enviados = 0;
  const cats = new Map<number, Catalogo>();
  for (const v of data || []) {
    const neg = await negocioDeSuc(v.sucursal_id);
    const suyos = todos.filter((p) => p.negocio_id === neg);
    if (neg == null || !suyos.length || !(await vigente(neg))) continue;
    if (!cats.has(neg)) cats.set(neg, await catalogoNegocio(neg));
    const cat = cats.get(neg)!;
    const s = cat.servicios.find((x) => x.id === v.servicio_id);
    const enSilla = minDesde(v.atendido_en);
    const tarde = v.estado === "atendiendo" && enSilla != null && enSilla > (s?.duracion_min ?? 30) + 8;
    const auto = v.estado === "cobrado" && v.cobro_auto && !v.cobro_revisado_en;
    if (!tarde && !auto) continue;
    // Se marca antes de mandar para que dos vueltas seguidas no pregunten dos veces
    const { data: marcado } = await sb.from("visitas").update({ tg_aviso_en: new Date().toISOString() }).eq("id", v.id).is("tg_aviso_en", null).select("id");
    if (!marcado?.length) continue;
    const quien = `${v.cliente_nombre} (#${v.turno} · ${nomServ(cat, v.servicio_id)}${enSuc(cat, v.sucursal_id)})`;
    const [texto, botones] = tarde
      ? [`✂️ ¿Ya terminaste con ${quien}? Lleva ${enSilla} min en la silla. ¿Cómo pagó? (${peso(s?.precio)})`,
         [[{ text: "💵 Efectivo", callback_data: `c:${v.id}:e` }, { text: "💳 Tarjeta", callback_data: `c:${v.id}:t` }, { text: "🏦 Transferencia", callback_data: `c:${v.id}:x` }],
          [{ text: "⏳ Todavía no", callback_data: `w:${v.id}` }, { text: "🚪 Se fue sin cortarse", callback_data: `n:${v.id}` }]]]
      : [`🤖 Cobré solo a ${quien}: ${peso(v.monto)} en efectivo, porque nadie le dio «Cobrar». ¿Estuvo bien?`,
         [[{ text: "✅ Sí, efectivo", callback_data: `ok:${v.id}` }, { text: "💳 Fue tarjeta", callback_data: `c:${v.id}:t` }, { text: "🏦 Transferencia", callback_data: `c:${v.id}:x` }],
          [{ text: "🚪 No se atendió", callback_data: `n:${v.id}` }]]];
    for (const p of paraBarbero(suyos, v.barbero_id)) { await enviar(p.chat_id, texto as string, botones as Boton[][]); enviados++; }
  }
  return { enviados };
}

async function avisarCita(citaId: number, evento: string, actor: string | null) {
  const [{ data: c }, todos] = await Promise.all([
    sb.from("citas").select("*").eq("id", citaId).maybeSingle(), conectados(),
  ]);
  const neg = c && await negocioDeSuc(c.sucursal_id);
  if (!neg) return { enviados: 0 };
  const cat = await catalogoNegocio(neg);
  const destino = todos.filter((p) => p.negocio_id === neg && p.user_id !== actor && (p.rol === "admin" || (c.barbero_id == null ? p.sucursal_id === (c.sucursal_id ?? null) : p.barbero_id === c.barbero_id)));
  const b = nomBarb(cat, c.barbero_id);
  const det = `${c.cliente_nombre} · ${nomServ(cat, c.servicio_id)} · ${cuando(c.fecha)} ${h12(c.hora)}${b ? " con " + b : ""}${enSuc(cat, c.sucursal_id)}`;
  const texto = evento === "nueva" ? `📅 Nueva cita: ${det}` : evento === "cancelada" ? `❌ Se canceló la cita: ${det}` : `🔁 Cita movida, ahora: ${det}`;
  for (const p of destino) await enviar(p.chat_id, texto);
  return { enviados: destino.length };
}

// Cada sucursal abierta con la gente a la que le toca su aviso: sus barberos y los administradores
async function porSucursal(hacer: (cat: Catalogo, gente: Perfil[]) => Promise<number>) {
  const [{ sucursales }, todos] = await Promise.all([verApp(), conectados()]);
  let enviados = 0;
  for (const { id, negocio_id } of abiertas(sucursales)) {
    const gente = todos.filter((p) => p.negocio_id === negocio_id && (p.rol === "admin" || p.sucursal_id === id));
    if (!gente.length || !(await vigente(negocio_id))) continue;
    // Si una sucursal falla, las demás reciben su aviso igual
    try { enviados += await hacer(await catalogo(id), gente); }
    catch (e) { console.error("Sucursal", id, e); }
  }
  return { enviados };
}

const buenosDias = () => porSucursal(async (cat, gente) => {
  const hoy = ahoraMx().fecha, sb = deSuc(cat.suc!), aqui = enSuc(cat);
  const citas = (await citasDe(cat, hoy)).filter((c) => c.estado === "agendada");
  const { data: prods } = await sb.from("productos").select("nombre,existencias,minimo").eq("activo", true);
  const bajos = (prods || []).filter((x) => x.existencias <= x.minimo).map((x) => `${x.nombre} (quedan ${x.existencias})`);
  let enviados = 0;
  for (const p of gente) {
    const mias = citas.filter((c) => p.rol === "admin" || c.barbero_id == null || c.barbero_id === p.barbero_id);
    const avisoInv = p.rol === "admin" && bajos.length ? `\n\n📦 Se están acabando: ${bajos.join(", ")}.` : "";
    if (!mias.length && !avisoInv) continue;
    await enviar(p.chat_id, (mias.length
      ? [`☀️ Buenos días${p.nombre ? ", " + primer(p.nombre) : ""}${aqui}. Hoy hay ${mias.length} ${mias.length === 1 ? "cita" : "citas"}:`,
         ...mias.map((c) => `• ${h12(c.hora)} ${c.cliente} · ${c.servicio}${p.rol === "admin" ? " · " + c.barbero : ""}`)].join("\n")
      : `☀️ Buenos días${p.nombre ? ", " + primer(p.nombre) : ""}${aqui}. Hoy todavía no hay citas.`) + avisoInv);
    enviados++;
  }
  return enviados;
});

function textoResumen(r: Awaited<ReturnType<typeof resumen>>, hoyMismo = false, aqui = "") {
  const lineas = [`📊 ${hoyMismo ? "Así va el día" : "Resumen del día"}${aqui}${r.solo_mis_cortes ? " (tus cortes)" : ""}:`,
    `• ${r.clientes_cobrados} ${r.clientes_cobrados === 1 ? "cliente cobrado" : "clientes cobrados"} · ${peso(r.ventas)}${r.propinas ? ` + ${peso(r.propinas)} de propinas` : ""}`];
  const met = Object.entries(r.por_metodo).map(([k, v]) => `${k} ${peso(v)}`).join(" · ");
  if (met) lineas.push(`• ${met}`);
  if (!r.solo_mis_cortes) for (const [n, x] of Object.entries(r.por_barbero)) lineas.push(`• ${n}: ${x.cortes} · ${peso(x.ventas)}`);
  if (r.en_fila) lineas.push(`• ${r.en_fila} todavía en la fila`);
  if (r.cancelados) lineas.push(`• ${r.cancelados} se fueron sin atenderse`);
  if (r.cobros_automaticos_por_revisar) lineas.push(`• ⚠️ ${r.cobros_automaticos_por_revisar} cobros automáticos por revisar en el panel`);
  return lineas.join("\n");
}

const resumenNoche = () => porSucursal(async (cat, gente) => {
  const hoy = ahoraMx().fecha;
  const manana = (await citasDe(cat, sumarDia(hoy, 1))).filter((c) => c.estado === "agendada");
  let enviados = 0;
  for (const p of gente) {
    const r = await resumen(p, cat, hoy);
    if (!r.clientes_cobrados && !r.cobros_automaticos_por_revisar) continue;
    const mias = manana.filter((c) => p.rol === "admin" || c.barbero_id == null || c.barbero_id === p.barbero_id);
    await enviar(p.chat_id, textoResumen(r, false, enSuc(cat)) + (mias.length ? `\n\n📅 Mañana: ${mias.length} ${mias.length === 1 ? "cita" : "citas"}, la primera a las ${h12(mias[0].hora)}.` : "") + "\n\n¡Buen trabajo hoy! 💈");
    enviados++;
  }
  return enviados;
});

// ---------- Entrada ----------
const enSegundoPlano = (p: Promise<unknown>) => {
  const seguro = p.catch((e) => console.error(e));
  if (typeof EdgeRuntime !== "undefined" && EdgeRuntime?.waitUntil) { EdgeRuntime.waitUntil(seguro); return null; }
  return seguro;
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    // 1) Telegram
    const deTelegram = req.headers.get("x-telegram-bot-api-secret-token");
    if (deTelegram !== null) {
      if (deTelegram !== (await secretoTelegram())) return responder({ error: "No autorizado" }, 401);
      const u = await req.json();
      const tarea = u.callback_query ? alBoton(u.callback_query) : u.message ? alMensaje(u.message) : Promise.resolve();
      const espera = enSegundoPlano(tarea);   // se contesta rápido a Telegram para que no repita el mensaje
      if (espera) await espera;
      return responder({ ok: true });
    }

    // 2) La base de datos (cron y avisos de citas)
    const secreto = req.headers.get("x-avisos-secreto");
    if (secreto) {
      if (secreto !== (await secretoAvisos())) return responder({ error: "No autorizado" }, 401);
      if (!TG_TOKEN) return responder({ ok: false, error: "Falta TELEGRAM_TOKEN" });
      const b = await req.json().catch(() => ({}));
      if (b.tipo === "revisar") return responder(await revisar());
      if (b.tipo === "cita") return responder(await avisarCita(Number(b.cita), b.evento, b.actor ?? null));
      if (b.tipo === "buenos_dias") return responder(await buenosDias());
      if (b.tipo === "resumen") return responder(await resumenNoche());
      if (b.tipo === "amigo") {
        const { data: r } = await sb.from("recomendaciones").select("nombre_nuevo,nombre_recomienda,negocio_id").eq("id", Number(b.id)).maybeSingle();
        if (!r) return responder({ enviados: 0 });
        const admins = (await conectados()).filter((p) => p.rol === "admin" && p.negocio_id === r.negocio_id);
        for (const p of admins) await enviar(p.chat_id, `🤝 ${r.nombre_nuevo || "Un cliente nuevo"} vino recomendado por ${r.nombre_recomienda || "otro cliente"}: +1 sello para cada uno.`);
        return responder({ enviados: admins.length });
      }
      return responder({ error: "Tipo desconocido" }, 400);
    }

    // 3) El panel (sesión del personal)
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: sesion } = await sb.auth.getUser(token);
    const yo = sesion?.user;
    if (!yo) return responder({ error: "Inicia sesión de nuevo." }, 401);
    const { data: perfil } = await sb.from("perfiles").select("rol").eq("user_id", yo.id).maybeSingle();
    if (!perfil?.rol) return responder({ error: "Sin permiso" }, 403);
    const b = await req.json().catch(() => ({}));

    if (b.accion === "estado") {
      const { data } = await sb.from("telegram_vinculos").select("chat_id").eq("user_id", yo.id);
      return responder({ conectado: !!data?.length, listo: !!TG_TOKEN, ia: hayIA() });
    }
    if (b.accion === "desconectar") {
      await sb.from("telegram_vinculos").delete().eq("user_id", yo.id);
      return responder({ ok: true });
    }
    if (b.accion === "vincular") {
      if (!TG_TOKEN) return responder({ error: "Falta poner el token del bot (TELEGRAM_TOKEN) en Supabase. Ver LEEME." }, 400);
      const me = await tg("getMe", {});
      if (!me.ok) return responder({ error: "El token del bot no es válido: " + (me.description || "") }, 400);
      // Cada vez se asegura que Telegram mande los mensajes aquí (no pasa nada si ya estaba)
      const wh = await tg("setWebhook", { url: MI_URL, secret_token: await secretoTelegram(), allowed_updates: ["message", "callback_query"], drop_pending_updates: false });
      if (!wh.ok) return responder({ error: "Telegram no aceptó la conexión: " + (wh.description || "") }, 400);
      await tg("setMyCommands", { commands: [
        { command: "fila", description: "Cómo va la fila" },
        { command: "hoy", description: "Cómo va el día (ventas)" },
        { command: "sucursal", description: "Cambiar de sucursal" },
        { command: "olvidar", description: "Empezar la plática de cero" },
      ] });
      const codigo = [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, "0")).join("");
      await sb.from("telegram_codigos").delete().lt("expira", new Date().toISOString());
      const { error } = await sb.from("telegram_codigos").insert({ codigo, user_id: yo.id });
      if (error) return responder({ error: "Falta ejecutar 22_telegram.sql en Supabase." }, 400);
      return responder({ url: `https://t.me/${me.result.username}?start=${codigo}`, bot: me.result.username });
    }
    if (b.accion === "probar") {
      const { data } = await sb.from("telegram_vinculos").select("chat_id").eq("user_id", yo.id);
      for (const v of data || []) await enviar(v.chat_id, "🔔 Prueba desde el panel: ¡aquí te llegan los avisos! 💈");
      return responder({ ok: true, enviados: data?.length || 0 });
    }
    return responder({ error: "Acción desconocida" }, 400);
  } catch (e) {
    console.error(e);
    return responder({ error: String((e as Error)?.message || e) }, 500);
  }
});
