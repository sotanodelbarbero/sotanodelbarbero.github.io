// =========================================================
//  Función "asistente": el bot de Telegram con IA del equipo.
//
//  - Platica con Alejandro y los barberos: «¿cómo va la fila?», «mete a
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
const SITIO = "https://sotanodelbarbero.github.io";
const PANEL = SITIO + "/panel.html";
const NEGOCIO = "Sótano del Barbero";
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
let cliente: Anthropic | null = null;
const ia = () => (cliente ??= new Anthropic());

// ---------- Utilidades ----------
type Perfil = { user_id: string; chat_id: number; nombre: string; rol: "admin" | "barbero"; barbero_id: number | null };
type Servicio = { id: number; nombre: string; precio: number; duracion_min: number | null; activo: boolean };
type Barbero = { id: number; nombre: string; activo: boolean };
type Catalogo = { servicios: Servicio[]; barberos: Barbero[] };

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
async function catalogo(): Promise<Catalogo> {
  const [{ data: servicios }, { data: barberos }] = await Promise.all([
    sb.from("servicios").select("id,nombre,precio,duracion_min,activo").order("orden").order("id"),
    sb.from("barberos").select("id,nombre,activo").order("id"),
  ]);
  return { servicios: (servicios || []) as Servicio[], barberos: (barberos || []) as Barbero[] };
}
const nomServ = (c: Catalogo, id: number | null) => c.servicios.find((s) => s.id === id)?.nombre || "servicio";
const nomBarb = (c: Catalogo, id: number | null) => (id == null ? null : c.barberos.find((b) => b.id === id)?.nombre || null);

async function quienEs(chatId: number): Promise<Perfil | null> {
  const { data: v } = await sb.from("telegram_vinculos").select("user_id,nombre").eq("chat_id", chatId).maybeSingle();
  if (!v) return null;
  const { data: p } = await sb.from("perfiles").select("rol,barbero_id").eq("user_id", v.user_id).maybeSingle();
  if (!p?.rol) return null;
  return { user_id: v.user_id, chat_id: chatId, nombre: v.nombre || "", rol: p.rol, barbero_id: p.barbero_id };
}
// Todos los conectados, con su rol
async function conectados(): Promise<Perfil[]> {
  const { data: vin } = await sb.from("telegram_vinculos").select("chat_id,user_id,nombre");
  if (!vin?.length) return [];
  const { data: perf } = await sb.from("perfiles").select("user_id,rol,barbero_id").in("user_id", vin.map((x) => x.user_id));
  const pm = new Map((perf || []).map((p) => [p.user_id, p]));
  return vin.filter((x) => pm.get(x.user_id)?.rol).map((x) => ({
    user_id: x.user_id, chat_id: x.chat_id, nombre: x.nombre || "",
    rol: pm.get(x.user_id)!.rol, barbero_id: pm.get(x.user_id)!.barbero_id,
  }));
}
// A quién preguntarle por un cliente: al barbero que lo atiende; si no está conectado, a los admins
function paraBarbero(todos: Perfil[], barberoId: number | null) {
  const suyos = todos.filter((p) => barberoId != null && p.barbero_id === barberoId);
  return suyos.length ? suyos : todos.filter((p) => p.rol === "admin");
}
const puedeVisita = (p: Perfil, v: { barbero_id: number | null }) =>
  p.rol === "admin" || v.barbero_id == null || v.barbero_id === p.barbero_id;

const CAMPOS_V = "id,fecha,turno,cliente_nombre,servicio_id,barbero_id,estado,creado_en,atendido_en,monto,propina,metodo_pago,cobro_auto,cobro_revisado_en";
async function visita(id: number) {
  const { data } = await sb.from("visitas").select(CAMPOS_V).eq("id", id).maybeSingle();
  return data;
}

// ---------- Acciones (las usan la IA y los botones) ----------
async function cobrarVisita(p: Perfil, cat: Catalogo, id: number, metodo: string, monto: number | null, propina: number | null, barberoId: number | null) {
  const v = await visita(id);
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
  const v = await visita(id);
  if (!v) return { error: "No encontré ese turno." };
  if (!puedeVisita(p, v)) return { error: "Ese cliente es de otro barbero." };
  if (v.estado !== "cobrado") return { error: "Ese turno no está cobrado." };
  await sb.from("visitas").update({ cobro_revisado_en: new Date().toISOString() }).eq("id", id);
  return { ok: true, texto: `Listo: ${v.cliente_nombre} (#${v.turno}) quedó en ${peso(v.monto)} ${v.metodo_pago}.` };
}

async function cancelarVisita(p: Perfil, id: number) {
  const v = await visita(id);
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
  const v = await visita(id);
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
  const { data } = await sb.from("citas").select("id,fecha,hora,cliente_nombre,telefono,servicio_id,barbero_id,estado").eq("fecha", fecha).order("hora");
  return (data || []).map((c) => ({
    cita_id: c.id, hora: hhmm(c.hora), cliente: c.cliente_nombre, servicio: nomServ(cat, c.servicio_id),
    barbero: nomBarb(cat, c.barbero_id) || "cualquiera", barbero_id: c.barbero_id, estado: c.estado,
  }));
}

async function resumen(p: Perfil, cat: Catalogo, fecha: string) {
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

function waCita(nombre: string, tel: string, fecha: string, hora: string, serv: string, token: string | null, tipo: "nueva" | "cancelada") {
  const n = tel10(tel); if (!n) return null;
  const msg = tipo === "nueva"
    ? `Hola ${primer(nombre)}, quedó tu cita en ${NEGOCIO} ${cuando(fecha)} a las ${h12(hora)} (${serv}).${token ? `\n\nConfirma o cancela aquí 👉 ${SITIO}/cita.html?c=${token}` : ""}\n\n¡Te esperamos!`
    : `Hola ${primer(nombre)}, una disculpa: tuvimos que cancelar tu cita en ${NEGOCIO} ${cuando(fecha)} a las ${h12(hora)}. ¿Te acomodamos otro horario? Agenda aquí 👉 ${SITIO}/cita.html`;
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
  { name: "cancelar_cita", description: "Cancela una cita agendada. Devuelve un enlace de WhatsApp para avisarle al cliente.", strict: true, input_schema: obj({ cita_id: { type: "integer" } }) },
];

async function ejecutar(nombre: string, e: Record<string, any>, p: Perfil, cat: Catalogo): Promise<Record<string, unknown>> {
  const hoy = ahoraMx().fecha;
  switch (nombre) {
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
      const wa = waCita(e.nombre, e.telefono, e.fecha, e.hora, nomServ(cat, e.servicio_id), data?.token ?? null, "nueva");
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
    case "cancelar_cita": {
      const { data: c } = await sb.from("citas").select("id,fecha,hora,cliente_nombre,telefono,servicio_id,barbero_id,estado").eq("id", e.cita_id).maybeSingle();
      if (!c) return { error: "No encontré esa cita." };
      if (c.estado !== "agendada") return { error: `Esa cita ya está ${c.estado}.` };
      if (p.rol !== "admin" && c.barbero_id != null && c.barbero_id !== p.barbero_id) return { error: "Esa cita es de otro barbero." };
      const { error } = await sb.from("citas").update({ estado: "cancelada" }).eq("id", c.id).eq("estado", "agendada");
      if (error) return { error: error.message };
      return { ok: true, texto: `Cancelé la cita de ${c.cliente_nombre} (${cuando(c.fecha)} ${h12(c.hora)}).`,
               enlace_whatsapp_para_avisar_al_cliente: waCita(c.cliente_nombre, c.telefono, c.fecha, c.hora, nomServ(cat, c.servicio_id), null, "cancelada") };
    }
  }
  return { error: "Herramienta desconocida" };
}

function instrucciones(p: Perfil, cat: Catalogo) {
  const { fecha, hora } = ahoraMx();
  const yo = p.rol === "admin" ? `el administrador${p.barbero_id ? ` (también corta como ${nomBarb(cat, p.barbero_id)}, barbero_id ${p.barbero_id})` : ""}` : `el barbero ${nomBarb(cat, p.barbero_id)} (barbero_id ${p.barbero_id})`;
  return `Eres el asistente de ${NEGOCIO}, una barbería en México. Hablas por Telegram con ${p.nombre || "alguien del equipo"}, que es ${yo}.
Hoy es ${fechaLarga(fecha)} (${fecha}) y son las ${h12(hora)} (hora del centro de México).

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
- Si algo falla, explica en una línea qué pasó y qué hacer.`;
}

async function conversar(p: Perfil, texto: string) {
  const cat = await catalogo();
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
          `¡Listo${nombre ? ", " + primer(nombre) : ""}! 💈 Ya estás conectado al asistente de ${NEGOCIO}${p?.rol === "admin" ? " como administrador" : ""}.`,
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
          "",
          "Atajos: /fila  /hoy  /olvidar",
        ].join("\n"));
      }
      return void enviar(chatId, "Ese enlace ya venció o ya se usó. En el panel toca otra vez «Conectar Telegram».");
    }
  }
  const p = await quienEs(chatId);
  if (!p) return void enviar(chatId, `Hola 👋 Soy el asistente de ${NEGOCIO}. Para usarme, entra al panel y toca «Conectar Telegram»:\n${PANEL}`);

  if (/^\/olvidar/.test(texto)) {
    await sb.from("telegram_mensajes").delete().eq("chat_id", chatId);
    return void enviar(chatId, "Listo, empezamos de cero 🧹");
  }
  if (/^\/fila/.test(texto)) return void enviar(chatId, textoFila(await fila(await catalogo())));
  if (/^\/hoy/.test(texto)) return void enviar(chatId, textoResumen(await resumen(p, await catalogo(), ahoraMx().fecha), true));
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
  const cat = await catalogo();
  let r: { ok?: boolean; error?: string; texto?: string };
  if (accion === "c") r = await cobrarVisita(p, cat, id, METODOS[m] || "efectivo", null, null, null);
  else if (accion === "ok") r = await revisadoVisita(p, id);
  else if (accion === "n") r = await cancelarVisita(p, id);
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
  const [cat, todos, { data }] = await Promise.all([
    catalogo(), conectados(),
    sb.from("visitas").select(CAMPOS_V).eq("fecha", hoy).is("tg_aviso_en", null).in("estado", ["atendiendo", "cobrado"]),
  ]);
  let enviados = 0;
  for (const v of data || []) {
    const s = cat.servicios.find((x) => x.id === v.servicio_id);
    const enSilla = minDesde(v.atendido_en);
    const tarde = v.estado === "atendiendo" && enSilla != null && enSilla > (s?.duracion_min ?? 30) + 8;
    const auto = v.estado === "cobrado" && v.cobro_auto && !v.cobro_revisado_en;
    if (!tarde && !auto) continue;
    // Se marca antes de mandar para que dos vueltas seguidas no pregunten dos veces
    const { data: marcado } = await sb.from("visitas").update({ tg_aviso_en: new Date().toISOString() }).eq("id", v.id).is("tg_aviso_en", null).select("id");
    if (!marcado?.length) continue;
    const quien = `${v.cliente_nombre} (#${v.turno} · ${nomServ(cat, v.servicio_id)})`;
    const [texto, botones] = tarde
      ? [`✂️ ¿Ya terminaste con ${quien}? Lleva ${enSilla} min en la silla. ¿Cómo pagó? (${peso(s?.precio)})`,
         [[{ text: "💵 Efectivo", callback_data: `c:${v.id}:e` }, { text: "💳 Tarjeta", callback_data: `c:${v.id}:t` }, { text: "🏦 Transferencia", callback_data: `c:${v.id}:x` }],
          [{ text: "⏳ Todavía no", callback_data: `w:${v.id}` }, { text: "🚪 Se fue sin cortarse", callback_data: `n:${v.id}` }]]]
      : [`🤖 Cobré solo a ${quien}: ${peso(v.monto)} en efectivo, porque nadie le dio «Cobrar». ¿Estuvo bien?`,
         [[{ text: "✅ Sí, efectivo", callback_data: `ok:${v.id}` }, { text: "💳 Fue tarjeta", callback_data: `c:${v.id}:t` }, { text: "🏦 Transferencia", callback_data: `c:${v.id}:x` }],
          [{ text: "🚪 No se atendió", callback_data: `n:${v.id}` }]]];
    for (const p of paraBarbero(todos, v.barbero_id)) { await enviar(p.chat_id, texto as string, botones as Boton[][]); enviados++; }
  }
  return { enviados };
}

async function avisarCita(citaId: number, evento: string, actor: string | null) {
  const [{ data: c }, cat, todos] = await Promise.all([
    sb.from("citas").select("id,fecha,hora,cliente_nombre,servicio_id,barbero_id,estado").eq("id", citaId).maybeSingle(),
    catalogo(), conectados(),
  ]);
  if (!c) return { enviados: 0 };
  const destino = todos.filter((p) => p.user_id !== actor && (p.rol === "admin" || c.barbero_id == null || p.barbero_id === c.barbero_id));
  const b = nomBarb(cat, c.barbero_id);
  const det = `${c.cliente_nombre} · ${nomServ(cat, c.servicio_id)} · ${cuando(c.fecha)} ${h12(c.hora)}${b ? " con " + b : ""}`;
  const texto = evento === "nueva" ? `📅 Nueva cita: ${det}` : evento === "cancelada" ? `❌ Se canceló la cita: ${det}` : `🔁 Cita movida, ahora: ${det}`;
  for (const p of destino) await enviar(p.chat_id, texto);
  return { enviados: destino.length };
}

async function buenosDias() {
  const hoy = ahoraMx().fecha, [cat, todos] = await Promise.all([catalogo(), conectados()]);
  const citas = (await citasDe(cat, hoy)).filter((c) => c.estado === "agendada");
  let enviados = 0;
  for (const p of todos) {
    const mias = citas.filter((c) => p.rol === "admin" || c.barbero_id == null || c.barbero_id === p.barbero_id);
    if (!mias.length) continue;
    await enviar(p.chat_id, [`☀️ Buenos días${p.nombre ? ", " + primer(p.nombre) : ""}. Hoy hay ${mias.length} ${mias.length === 1 ? "cita" : "citas"}:`,
      ...mias.map((c) => `• ${h12(c.hora)} ${c.cliente} · ${c.servicio}${p.rol === "admin" ? " · " + c.barbero : ""}`)].join("\n"));
    enviados++;
  }
  return { enviados };
}

function textoResumen(r: Awaited<ReturnType<typeof resumen>>, hoyMismo = false) {
  const lineas = [`📊 ${hoyMismo ? "Así va el día" : "Resumen del día"}${r.solo_mis_cortes ? " (tus cortes)" : ""}:`,
    `• ${r.clientes_cobrados} ${r.clientes_cobrados === 1 ? "cliente cobrado" : "clientes cobrados"} · ${peso(r.ventas)}${r.propinas ? ` + ${peso(r.propinas)} de propinas` : ""}`];
  const met = Object.entries(r.por_metodo).map(([k, v]) => `${k} ${peso(v)}`).join(" · ");
  if (met) lineas.push(`• ${met}`);
  if (!r.solo_mis_cortes) for (const [n, x] of Object.entries(r.por_barbero)) lineas.push(`• ${n}: ${x.cortes} · ${peso(x.ventas)}`);
  if (r.en_fila) lineas.push(`• ${r.en_fila} todavía en la fila`);
  if (r.cancelados) lineas.push(`• ${r.cancelados} se fueron sin atenderse`);
  if (r.cobros_automaticos_por_revisar) lineas.push(`• ⚠️ ${r.cobros_automaticos_por_revisar} cobros automáticos por revisar en el panel`);
  return lineas.join("\n");
}

async function resumenNoche() {
  const hoy = ahoraMx().fecha, [cat, todos] = await Promise.all([catalogo(), conectados()]);
  const manana = (await citasDe(cat, sumarDia(hoy, 1))).filter((c) => c.estado === "agendada");
  let enviados = 0;
  for (const p of todos) {
    const r = await resumen(p, cat, hoy);
    if (!r.clientes_cobrados && !r.cobros_automaticos_por_revisar) continue;
    const mias = manana.filter((c) => p.rol === "admin" || c.barbero_id == null || c.barbero_id === p.barbero_id);
    await enviar(p.chat_id, textoResumen(r) + (mias.length ? `\n\n📅 Mañana: ${mias.length} ${mias.length === 1 ? "cita" : "citas"}, la primera a las ${h12(mias[0].hora)}.` : "") + "\n\n¡Buen trabajo hoy! 💈");
    enviados++;
  }
  return { enviados };
}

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
