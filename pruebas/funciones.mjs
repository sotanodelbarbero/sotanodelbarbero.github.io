// Pruebas de 32_funciones.sql y del código de supabase/functions (avisos, pagos, calendario, asistente).
// Lo importante: con varias barberías, ningún aviso, cita, cuenta ni peso pasa de una a otra.
// Corre el código de verdad contra una base de datos temporal; Mercado Pago, Google y Telegram son de mentiras.
// Uso: cd pruebas && npm test
import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { stripTypeScriptTypes } from "node:module";

const dir = process.argv[2];
const db = new PGlite();
let ok = 0; const fallas = [];
const q = async (sql, p) => (await db.query(sql, p)).rows;
const uno = async (sql, p) => { const r = await q(sql, p); return r[0] ? Object.values(r[0])[0] : undefined; };
const error = async (sql, p) => { try { await q(sql, p); return null; } catch (e) { return e.message; } };
function prueba(nombre, cond, detalle = "") {
  if (cond) { ok++; console.log("  ✔ " + nombre); } else { fallas.push(nombre); console.log("  ✘ " + nombre + "  →  " + (typeof detalle === "string" ? detalle : JSON.stringify(detalle))); }
}
const U = { ale: "00000000-0000-0000-0000-00000000000a", beto: "00000000-0000-0000-0000-0000000000b0", nico: "00000000-0000-0000-0000-0000000000b1", vero: "00000000-0000-0000-0000-0000000000c0" };
async function como(quien, cab = {}) {
  await db.exec(`reset role; select set_config('test.uid', '${U[quien] || ""}', false);
    select set_config('request.headers', '${JSON.stringify({ host: "x", ...cab })}', false); set role ${quien ? "authenticated" : "anon"}`);
}
const dueno = () => db.exec(`reset role; select set_config('test.uid', '', false); select set_config('request.headers', '', false)`);

const base = fs.readFileSync(new URL("./pruebas.mjs", import.meta.url), "utf8");
await db.exec(base.match(/Lo que Supabase trae de fábrica ----------\r?\nawait db\.exec\(`([\s\S]*?)`\);/)[1]);
await db.exec("alter role service_role bypassrls");
const sql = (f) => db.exec(fs.readFileSync(path.join(dir, f), "utf8"));
for (const f of ["schema.sql", ...fs.readdirSync(dir).filter((f) => /^\d\d_.*\.sql$/.test(f)).sort()]) await sql(f);
await db.exec(`alter table negocios alter column pagado_hasta set default now() + interval '15 days'`);   // aquí las nuevas empiezan con acceso; el pago primero se prueba en planes.mjs

// ---------- Tres barberías: la de Ale (con 2 sucursales), Norte (Beto y Nico) y Sur (Vero) ----------
await db.exec(`insert into auth.users (id, email) values ${Object.entries(U).map(([n, id]) => `('${id}', '${n}@x.com')`).join(",")};
  update perfiles set rol = 'admin' where email = 'ale@x.com'; update negocios set nombre = 'Barbería Uno', slug = 'uno' where id = 1;
  insert into barberos (nombre) values ('Alex');`);
await como("beto"); const NORTE = await uno(`select crear_negocio('Barbería Ñandú Norte')`);
await como("vero"); const SUR = await uno(`select crear_negocio('Sur')`);
await dueno();
await db.exec(`insert into barberos (nombre, sucursal_id) values ('Nico', ${NORTE.sucursal_id});
  update perfiles set rol = 'barbero', negocio_id = ${NORTE.id}, barbero_id = (select id from barberos where nombre = 'Nico') where email = 'nico@x.com';`);
await db.exec("update horario set abierto = true, abre = '00:00', cierra = '23:45'");
const servicio = (suc) => uno(`select min(id) from servicios where sucursal_id = $1`, [suc]);
const [S1, SN, SS] = [await servicio(1), await servicio(NORTE.sucursal_id), await servicio(SUR.sucursal_id)];
const mx = (ms = 0) => { const p = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Mexico_City", dateStyle: "short", timeStyle: "short" }).format(new Date(Date.now() + ms)).split(" "); return { fecha: p[0], hora: p[1] }; };
const cita = (suc, srv, nombre, { fecha, hora } = mx(26 * 3600e3), barbero = null) =>
  uno(`insert into citas (sucursal_id, fecha, hora, duracion_min, cliente_nombre, telefono, servicio_id, barbero_id) values ($1,$2,$3,30,$4,'5511112222',$5,$6) returning json_build_object('id', id, 'token', token)`, [suc, fecha, hora, nombre, srv, barbero]);

// ---------- Un Supabase chiquito para las funciones (llave de servidor) ----------
const cuentasNuevas = [];
const TOKENS = new Map(Object.entries(U).map(([n, id]) => ["tok-" + n, id]));
const ident = (s) => '"' + s + '"';
function crearCliente(_u, _k, op = {}) {
  const cab = JSON.stringify(op.global?.headers || { host: "x" });
  const correr = (texto, args) => db.transaction(async (tx) => {
    await tx.query(`select set_config('test.uid', '', true), set_config('request.headers', $1, true)`, [cab]);
    await tx.exec("set local role service_role");
    return (await tx.query(texto, args)).rows;
  });
  const from = (t) => {
    let modo = "select", campos = "*", datos, conflicto, una = null, orden = [], lim = "", regresa = false; const cond = [], args = [];
    const c = {
      select(x = "*") { campos = x; regresa = true; return c; },
      insert(v) { modo = "insert"; datos = v; return c; }, upsert(v, o) { modo = "insert"; datos = v; conflicto = o?.onConflict || "pk"; return c; },
      update(v) { modo = "update"; datos = v; return c; }, delete() { modo = "delete"; return c; },
      in(k, v) { args.push(v.map(String)); cond.push(`t.${ident(k)}::text = any($${args.length}::text[])`); return c; },
      is(k, v) { cond.push(`t.${ident(k)} is ${v}`); return c; }, not(k, _o, v) { cond.push(`t.${ident(k)} is not ${v}`); return c; },
      order(k, o) { orden.push(`t.${ident(k)} ${o?.ascending === false ? "desc" : "asc"}`); return c; }, limit(n) { lim = " limit " + n; return c; },
      maybeSingle() { una = "quiza"; return c; }, single() { una = "si"; return c; },
      then: (si, no) => hacer().then(si, no),
    };
    for (const [m, o] of Object.entries({ eq: "=", neq: "<>", gte: ">=", lte: "<=", lt: "<", gt: ">", ilike: "ilike" }))
      c[m] = (k, v) => { args.push(String(v)); cond.push(o === "ilike" ? `t.${ident(k)}::text ilike $${args.length}` : `t.${ident(k)}::text ${o} $${args.length}`); return c; };
    async function hacer() {
      const w = cond.length ? " where " + cond.join(" and ") : "", push = campos.includes("cita_push(*)");
      const cols = campos.replace(/,?cita_push\(\*\)/, "").split(",").map((x) => (x.trim() === "*" ? "t.*" : "t." + ident(x.trim()))).join(",")
        + (push ? ",(select coalesce(jsonb_agg(to_jsonb(e)),'[]') from cita_push e where e.cita_id = t.id) as cita_push" : "");
      try {
        let texto;
        if (modo === "select") texto = `select ${cols} from ${ident(t)} t${w}${orden.length ? " order by " + orden : ""}${lim}`;
        else if (modo === "delete") texto = `delete from ${ident(t)} t${w} returning ${cols}`;
        else {
          const filas = [datos].flat(), ks = Object.keys(filas[0]); args.push(JSON.stringify(filas)); const n = args.length;
          if (modo === "update") texto = `update ${ident(t)} t set ${ks.map((k) => `${ident(k)} = j.${ident(k)}`)} from json_populate_recordset(null::${ident(t)}, $${n}::json) j${w} returning ${cols}`;
          else {
            const pk = conflicto === "pk" ? (await db.query(`select string_agg(a.attname, ',') k from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey) where i.indrelid = $1::regclass and i.indisprimary`, ["public." + t])).rows[0].k : conflicto;
            texto = `insert into ${ident(t)} as t (${ks.map(ident)}) select ${ks.map(ident)} from json_populate_recordset(null::${ident(t)}, $${n}::json)${pk ? ` on conflict (${pk}) do update set ${ks.map((k) => `${ident(k)} = excluded.${ident(k)}`)}` : ""} returning ${cols}`;
          }
        }
        const f = (await correr(`with q as (${texto}) select to_jsonb(q) j from q`, args)).map((x) => x.j);
        if (una === "si" && f.length !== 1) return { data: null, error: { message: "0 filas", code: "PGRST116" } };
        return { data: una ? f[0] ?? null : modo === "select" || regresa ? f : null, error: null };
      } catch (e) { return { data: null, error: { message: e.message, code: e.code } }; }
    }
    return c;
  };
  return {
    from,
    async rpc(f, a = {}) {
      try {
        const ks = Object.keys(a), conj = (await db.query("select bool_or(proretset) s from pg_proc where proname = $1", [f])).rows[0].s;
        const r = (await correr(`select to_jsonb(x) j from ${ident(f)}(${ks.map((k, i) => `${ident(k)} => $${i + 1}`)}) x`, ks.map((k) => a[k]))).map((x) => x.j);
        return { data: conj ? r : r[0] ?? null, error: null };
      } catch (e) { return { data: null, error: { message: e.message, code: e.code } }; }
    },
    auth: {
      getUser: async (t) => ({ data: { user: TOKENS.has(t) ? { id: TOKENS.get(t), email: t.slice(4) + "@x.com" } : null } }),
      admin: {
        createUser: async ({ email }) => { const id = crypto.randomUUID(); await db.query("insert into auth.users (id, email) values ($1, $2)", [id, email]); return { data: { user: { id } }, error: null }; },
        updateUserById: async (id, v) => { cuentasNuevas.push([id, v]); return { error: null }; },
      },
    },
  };
}

// ---------- Internet de mentiras ----------
const salio = []; let contesta = () => undefined;
const internet = async (url, op = {}) => {
  url = String(url); let cuerpo = null; try { cuerpo = JSON.parse(op.body); } catch { cuerpo = op.body; }
  const x = { url, metodo: op.method || "GET", cuerpo, llave: new Headers(op.headers).get("authorization"), unaVez: new Headers(op.headers).get("idempotency-key") }; salio.push(x);
  const r = contesta(x) ?? {};
  return new Response(JSON.stringify(r), { status: r.__estado || 200 });
};
const ENV = { SUPABASE_URL: "https://proy.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "s", TELEGRAM_TOKEN: "tg", GEMINI_API_KEY: "g", GOOGLE_CLIENT_ID: "gc", GOOGLE_CLIENT_SECRET: "gs" };
const mensajes = [];   // [destino, aviso] de cada notificación, antes de cifrarla
function cargar(nombre) {
  let c = fs.readFileSync(path.join(dir, "functions", nombre, "index.ts"), "utf8").replace(/^import .*$/gm, "");
  if (nombre === "avisos") { const v = c; c = c.replace("const cuerpo = await cifrar(JSON.stringify(mensaje)", "__msj.push([sus.endpoint, mensaje]); const cuerpo = await cifrar(JSON.stringify(mensaje)"); if (c === v) throw new Error("cambió enviarPush"); }
  let manejador;
  new Function("Deno", "createClient", "Anthropic", "fetch", "__msj", "console", stripTypeScriptTypes(c, { mode: "transform" }))(
    { env: { get: (k) => ENV[k] }, serve: (f) => { manejador = f; } }, crearCliente, class {}, internet, mensajes, { ...console, log() {}, error() {} });
  return async (cuerpo, { cab = {}, ruta = "", metodo = "POST" } = {}) => {
    const r = await manejador(new Request(`https://proy.supabase.co/functions/v1/${nombre}${ruta}`, { method: metodo, headers: { "Content-Type": "application/json", ...cab }, ...(metodo === "GET" ? {} : { body: JSON.stringify(cuerpo) }) }));
    return { estado: r.status, a: r.headers.get("location"), ...(await r.json().catch(() => ({}))) };
  };
}
const SECRETO = await uno(`select valor from privado.ajustes where clave = 'avisos_secreto'`);
const interno = { cab: { "x-avisos-secreto": SECRETO } }, sesion = (n) => ({ cab: { Authorization: "Bearer tok-" + n } });
const limpiar = () => { salio.length = 0; mensajes.length = 0; };

console.log("\nDIRECCIONES");
prueba("La base de datos llama a las funciones de este proyecto, no a las del Sótano",
  (await q(`select valor from privado.ajustes where clave like '%\\_url' and clave <> 'sitio_url'`)).every((x) => x.valor.startsWith("https://nkqrdeklzhxyilrsvyes.supabase.co/functions/v1/")));
prueba("poner_sitio acepta el dominio y rechaza lo que no es una dirección", (await error(`select poner_sitio('hola')`)) !== null && !(await error(`select poner_sitio('https://miapp.mx/')`))
  && (await uno(`select datos_funciones()`)).sitio === "https://miapp.mx");
await sql("32_funciones.sql");
prueba("Volver a ejecutar 32 no borra el dominio propio", (await uno(`select datos_funciones()`)).sitio === "https://miapp.mx");
prueba("Nadie se puede llamar «dueno»", (await uno(`select _slug_de('Dueno')`)) === "dueno-1", await uno(`select _slug_de('Dueno')`));
const internas = await q(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
  and p.proname in ('poner_sitio','datos_funciones','_mp_llaves','_mp_listo','pago_mercadopago_de','google_encolar_futuras')
  and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`);
prueba("Las funciones internas no se pueden llamar desde la página", internas.length === 0, internas);

console.log("\nAVISOS AL CELULAR");
const avisos = cargar("avisos");
const ecdh = () => { const e = crypto.createECDH("prime256v1"); return e.generateKeys("base64url"); };
for (const n of Object.keys(U)) await q(`insert into push_suscripciones (user_id, endpoint, p256dh, auth) values ($1, $2, $3, $4)`, [U[n], `https://push.test/${n}`, ecdh(), crypto.randomBytes(16).toString("base64url")]);
const aQuien = () => mensajes.map(([e]) => e.split("/").pop()).sort().join();
const cN = await cita(NORTE.sucursal_id, SN, "Cliente Norte");
await avisos({ tipo: "nueva", cita: cN.id }, interno);
prueba("Una cita de Norte solo le llega a la gente de Norte", aQuien() === "beto,nico", aQuien());
prueba("…y no menciona sucursal, porque Norte solo tiene una", mensajes[0]?.[1].body.includes("Cliente Norte") && !mensajes[0][1].body.includes("Principal"), mensajes[0]?.[1]);
limpiar();
await avisos({ tipo: "nueva", cita: (await cita(1, S1, "Cliente Uno")).id }, interno);
prueba("Una cita de la primera barbería solo le llega a Ale", aQuien() === "ale", aQuien());
limpiar();
const vis = await uno(`insert into visitas (sucursal_id, turno, cliente_nombre, servicio_id, estado, monto) values (${SUR.sucursal_id}, 1, 'Ana', ${SS}, 'cobrado', 100) returning id`);
const opi = await uno(`insert into opiniones (sucursal_id, visita_id, nombre, estrellas) values (${SUR.sucursal_id}, ${vis}, 'Ana', 5) returning id`);
await avisos({ tipo: "sitio", que: "opinion", id: opi }, interno);
prueba("Una opinión de Sur solo le llega a Vero", aQuien() === "vero", aQuien());
limpiar();
const pronto = mx(3 * 3600e3);
const cR = await cita(NORTE.sucursal_id, SN, "Recordar", pronto), cV = await cita(SUR.sucursal_id, SS, "Vencida", pronto);
await db.exec(`update citas set aviso_celular = true where id in (${cR.id}, ${cV.id}); update negocios set pagado_hasta = now() - interval '1 day' where id = ${SUR.id}`);
for (const [c, n] of [[cR, "cli-norte"], [cV, "cli-sur"]]) await q(`insert into cita_push (cita_id, endpoint, p256dh, auth) values ($1, $2, $3, $4)`, [c.id, `https://push.test/${n}`, ecdh(), crypto.randomBytes(16).toString("base64url")]);
await avisos({ tipo: "recordatorios" }, interno);
prueba("El recordatorio abre la página de SU barbería", mensajes.length === 1 && mensajes[0][1].url === `https://miapp.mx/${NORTE.slug}/cita.html?c=${cR.token}`, mensajes);
prueba("A los clientes de una barbería sin plan no se les manda", aQuien() === "cli-norte", aQuien());
await db.exec(`update negocios set pagado_hasta = now() + interval '9 days' where id = ${SUR.id}`);
limpiar();
const hoyN = await cita(NORTE.sucursal_id, SN, "Hoy", { fecha: mx().fecha, hora: "23:50" });
let r = await avisos({ accion: "retraso", citas: [{ id: hoyN.id, minutos: 20 }] }, sesion("ale"));
prueba("Nadie avisa retrasos a los clientes de otra barbería", r.avisadas === 0 && (await uno(`select retraso_min from citas where id = ${hoyN.id}`)) === null, r);
r = await avisos({ accion: "retraso", citas: [{ id: hoyN.id, minutos: 20 }] }, sesion("beto"));
prueba("…y a los de la suya sí", r.avisadas === 1, r);
prueba("Sin la contraseña interna no hace nada", (await avisos({ tipo: "nueva", cita: cN.id }, { cab: { "x-avisos-secreto": "x" } })).estado === 401);

console.log("\nPAGOS: CADA QUIEN SU MERCADO PAGO");
const pagos = cargar("pagos");
const TOK = { beto: "APP_USR-1111111111111111-norte-aaaa", vero: "APP_USR-2222222222222222-sur-bbbb" }, FIR = { beto: "a".repeat(64), vero: "b".repeat(64) };
await como("nico");
prueba("Un barbero no conecta ni ve Mercado Pago", (await error(`select guardar_mercadopago('${TOK.beto}', '${FIR.beto}')`))?.includes("Solo el administrador") && !!(await error(`select mercadopago_estado()`)));
await como("beto");
prueba("Una llave mal copiada se rechaza", (await error(`select guardar_mercadopago('TEST-123', '${FIR.beto}')`))?.includes("Access Token") && (await error(`select guardar_mercadopago('${TOK.beto}', 'corta')`))?.includes("clave secreta"));
for (const n of ["beto", "vero"]) { await como(n); await q(`select guardar_mercadopago($1, $2)`, [TOK[n], FIR[n]]); }
const est = await uno(`select mercadopago_estado()`);
prueba("El panel solo ve que está conectada y cómo termina", est.listo && est.termina === "bbbb" && !JSON.stringify(est).includes("APP_USR"), est);
prueba("Las llaves no se pueden leer desde la página", !!(await error(`select * from privado.mp_llaves`)) && !!(await error(`select _mp_llaves(${NORTE.id})`)));
await dueno();
await db.exec(`insert into cobros_config (sucursal_id, modo, tarjeta) values (1, 'anticipo', true), (${NORTE.sucursal_id}, 'anticipo', true), (${SUR.sucursal_id}, 'anticipo', true)`);
const cobro = async (c, suc) => uno(`insert into pagos (sucursal_id, cita_id, cliente_nombre, concepto, tipo, monto, total, vence_en) values ($1, $2, 'C', 'Corte', 'anticipo', 75, 150, now() + interval '1 hour') returning id`, [suc, c.id]);
const c1 = await cita(1, S1, "Paga Uno", { fecha: mx(50 * 3600e3).fecha, hora: "10:00" }), g1 = await cobro(c1, 1), gN = await cobro(cN, NORTE.sucursal_id), gS = await cobro(cV, SUR.sucursal_id);
contesta = (x) => x.url.endsWith("/checkout/preferences") ? { init_point: "https://www.mercadopago.com.mx/x" } : undefined;
limpiar();
r = await pagos({ accion: "crear", token: cN.token });
prueba("El pago se crea en la cuenta de Norte", r.url && salio[0].llave === "Bearer " + TOK.beto, r);
prueba("…vuelve a la página de Norte y el aviso dice de quién es", salio[0]?.cuerpo.back_urls.success === `https://miapp.mx/${NORTE.slug}/cita.html?c=${cN.token}&pago=vuelta` && salio[0].cuerpo.notification_url.includes(`?neg=${NORTE.id}&`), salio[0]?.cuerpo);
prueba("…y en el estado de cuenta sale su nombre, sin acentos", salio[0]?.cuerpo.statement_descriptor === "BARBERIA NAND", salio[0]?.cuerpo.statement_descriptor);
limpiar();
r = await pagos({ accion: "crear", token: c1.token });
prueba("Sin cuenta conectada no se cobra con la de nadie más", r.estado === 503 && salio.length === 0, r);
const pub = async (t) => (await uno(`select pago_publico($1)`, [t])).tarjeta;
prueba("…y el cliente no ve el botón de tarjeta", (await pub(c1.token)) === false && (await pub(cN.token)) === true);
const aviso = (neg, firma, id = "900") => { const ts = "1700000000"; return pagos({ type: "payment", data: { id } }, { ruta: `?neg=${neg}&data.id=${id}&type=payment`,
  cab: { "x-request-id": "r1", "x-signature": `ts=${ts},v1=${crypto.createHmac("sha256", firma).update(`id:${id};request-id:r1;ts:${ts};`).digest("hex")}` } }); };
const estadoPago = (id) => uno(`select estado from pagos where id = $1`, [id]);
contesta = (x) => x.url.includes("/v1/payments/900") ? { id: 900, status: "approved", currency_id: "MXN", transaction_amount: 75, external_reference: "barberia-" + gN } : undefined;
prueba("Un aviso firmado con la clave de otra barbería se rechaza", (await aviso(NORTE.id, FIR.vero)).estado === 401 && (await estadoPago(gN)) === "pendiente");
prueba("Un aviso sin barbería se rechaza", (await aviso("", FIR.beto)).estado === 401);
await aviso(SUR.id, FIR.vero);
prueba("Sur no puede dar por pagado un cobro de Norte", (await estadoPago(gN)) === "pendiente");
r = await aviso(NORTE.id, FIR.beto);
prueba("El aviso bueno de Norte sí lo marca pagado", r.ok && (await estadoPago(gN)) === "pagado", r);
await como("vero"); await q(`select quitar_mercadopago()`); await dueno();
prueba("Al desconectar se deja de pedir anticipo (nadie podría pagarlo)", (await uno(`select modo from cobros_config where sucursal_id = ${SUR.sucursal_id}`)) === "no");

console.log("\nMENSUALIDAD: LAS BARBERÍAS NOS PAGAN CON TARJETA");
{
  const men = cargar("mensualidad"), yo = (n) => sesion(n), id = () => crypto.randomUUID();
  const LL = { publica: "pk_live_aaaaaaaaaaaaaaaa", secreta: "sk_live_bbbbbbbbbbbbzzzz" }, LP = { publica: "pk_test_aaaaaaaaaaaaaaaa", secreta: "sk_test_bbbbbbbbbbbbyyyy" }, TAR = "ctoken_1234567890";
  await db.exec(`insert into plataforma_duenos values ('${U.ale}') on conflict do nothing; update plataforma_ajustes set precio = 300`);
  const hasta = () => uno(`select pagado_hasta::text from negocios where id = ${NORTE.id}`), diasMas = async (antes) => Math.round((Date.parse(await hasta()) - Date.parse(antes)) / 864e5);
  const pagosDe = () => uno(`select count(*)::int from plataforma_pagos where negocio_id = ${NORTE.id}`);
  const plan = async (n) => { await como(n); const x = await uno(`select mi_plan()`); await dueno(); return x; };
  const pagar = (n, x = {}) => men({ accion: "pagar", id: id(), meses: 1, monto: 300, tarjeta: TAR, ...x }, yo(n));
  const bien = { status: "succeeded" }, mala = (code, decline_code) => ({ __estado: 402, error: { type: "card_error", code, decline_code, payment_intent: {} } });
  let dice = bien, cuenta = { country: "MX", charges_enabled: true }, avisosSt = []; const cobrados = [];
  contesta = (x) => {
    const u = decodeURIComponent(x.url), f = new URLSearchParams(typeof x.cuerpo === "string" ? x.cuerpo : "");
    if (u.endsWith("/v1/account")) return cuenta;
    if (u.includes("/webhook_endpoints")) {
      if (x.metodo === "GET") return { data: avisosSt }; if (x.metodo === "DELETE") { avisosSt = avisosSt.filter((a) => !u.endsWith(a.id)); return {}; }
      const a = { id: "we_" + Math.random().toString(36).slice(2), url: f.get("url"), secret: "whsec_" + Math.random().toString(36).slice(2) }; avisosSt.push(a); return a;
    }
    if (u.endsWith("/payment_intents") && x.metodo === "POST") {
      if (dice.error) dice.error.payment_intent.id = "pi_mala" + Math.random().toString(36).slice(2); if (dice.__estado) return dice; const ya = cobrados.find((p) => p.unaVez === x.unaVez); if (ya) return ya;
      const p = { id: "pi_" + (5000 + cobrados.length), object: "payment_intent", unaVez: x.unaVez, currency: f.get("currency"), amount_received: dice.status === "succeeded" ? Number(f.get("amount")) : 0, amount: Number(f.get("amount")), metadata: { cobro: f.get("metadata[cobro]") }, latest_charge: { refunded: false }, ...dice }; cobrados.push(p); return p;
    }
    if (u.includes("/payment_intents?")) return { data: cobrados };
    const m = u.match(/payment_intents\/(pi_\w+)(\/cancel)?/), p = m && cobrados.find((p) => p.id === m[1]); if (!m) return undefined; if (!p) return { __estado: 404 };
    if (m[2]) { if (p.status !== "requires_action") return { __estado: 400 }; p.status = "canceled"; } return p;
  };
  prueba("Sin cuenta conectada no se ofrece la tarjeta", (await plan("beto")).tarjeta === false && (await pagar("beto")).estado === 503);
  prueba("Solo un dueño conecta la cuenta", (await men({ accion: "conectar", ...LL }, yo("beto"))).estado === 403 && (await men({ accion: "conectar", ...LL })).estado === 401);
  prueba("Avisa si mezcla una clave de prueba con una real", (await men({ accion: "conectar", ...LL, publica: LP.publica }, yo("ale"))).error?.includes("prueba"));
  prueba("…o si pega la clave en el lugar equivocado", (await men({ accion: "conectar", publica: LL.secreta, secreta: LL.publica }, yo("ale"))).error?.includes("pk_"));
  cuenta = { __estado: 401 }; prueba("Revisa la clave con Stripe antes de guardarla", (await men({ accion: "conectar", ...LL }, yo("ale"))).error?.includes("no reconoce"));
  cuenta = { charges_enabled: false }; prueba("Avisa si Stripe todavía no activa la cuenta", (await men({ accion: "conectar", ...LL }, yo("ale"))).error?.includes("activa") && avisosSt.length === 0);
  cuenta = { charges_enabled: true }; r = await men({ accion: "conectar", ...LP }, yo("ale"));
  prueba("Reconoce una cuenta de prueba", r.listo && r.prueba === true, r);
  prueba("…y con ella ninguna barbería puede «pagar»", (await plan("beto")).tarjeta === false && (await pagar("beto")).estado === 503 && cobrados.length === 0);
  const pAle = await uno(`select count(*)::int from plataforma_pagos`);
  r = await pagar("ale"); prueba("…el dueño sí la prueba, sin sumar días ni dinero", r.estado === "pagado" && (await uno(`select count(*)::int from plataforma_pagos`)) === pAle && (await uno(`select pagado_hasta from negocios where id = 1`)) === null, r);
  // Clave limitada (rk_): cobra, pero no puede sacar dinero de la cuenta
  const RK = { ...LL, secreta: "rk_live_cccccccccccckkkk" }, normal = contesta;
  contesta = (x) => x.url.includes("/webhook_endpoints") ? { __estado: 403 } : normal(x);
  prueba("Una clave limitada sin permisos se rechaza y dice cuál crear", (await men({ accion: "conectar", ...RK }, yo("ale"))).error?.includes("confidenciales"));
  contesta = normal; cuenta = { __estado: 403 }; r = await men({ accion: "conectar", ...RK }, yo("ale"));
  prueba("Una clave limitada con permisos queda conectada, aunque no pueda ver la cuenta", r.listo && !r.prueba && r.termina === "kkkk" && (await plan("beto")).tarjeta === true, r);
  prueba("Una clave secreta normal que Stripe no deja usar se rechaza", (await men({ accion: "conectar", ...LL }, yo("ale"))).error?.includes("no reconoce"));
  prueba("Una clave limitada de prueba no se mezcla con una real", (await men({ accion: "conectar", ...LL, secreta: "rk_test_cccccccccccckkkk" }, yo("ale"))).error?.includes("prueba"));
  cuenta = { charges_enabled: true };
  avisosSt.push({ id: "we_ajeno", url: "https://otra.com" }); limpiar(); r = await men({ accion: "conectar", ...LL }, { cab: { ...yo("ale").cab, Origin: "https://miapp.mx" } });
  prueba("Da de alta los avisos de pago y el dominio, y solo quita su aviso viejo", avisosSt.length === 2 && avisosSt.some((a) => a.id === "we_ajeno") && avisosSt.some((a) => a.url === "https://proy.supabase.co/functions/v1/mensualidad") && salio.some((x) => x.url.endsWith("payment_method_domains") && x.cuerpo === "domain_name=miapp.mx"), avisosSt);
  prueba("La cuenta real queda conectada", r.listo && !r.prueba && r.termina === "zzzz" && (await plan("beto")).tarjeta === true, r);
  await como("ale"); const e1 = JSON.stringify(await uno(`select dueno_stripe_estado()`)); const e2 = await error(`select _plat_stripe()`), e3 = await error(`select * from privado.plataforma_stripe`);
  await como("beto"); const e4 = await error(`select dueno_stripe_estado()`), e5 = await error(`select * from plataforma_cobros`), e6 = await error(`select _plat_cobro_anotar('${id()}','1','approved','',300)`); await dueno();
  prueba("Las llaves no se pueden leer, ni nadie se da por pagado solo", !e1.includes("sk_live") && e2 && e3 && e4 && e5 && e6);
  r = await men({ accion: "datos" }, yo("beto")); prueba("La página recibe solo la clave pública", r.publica === LL.publica && !JSON.stringify(r).includes(LL.secreta) && !r.firma, r);
  prueba("Un barbero no puede pagar", (await pagar("nico")).error?.includes("administrador"));
  prueba("El precio lo pone la base de datos", (await pagar("beto", { monto: 1 })).error?.includes("precio cambió") && (await pagar("beto", { meses: 2, monto: 600 })).error?.includes("meses"));

  limpiar(); let antes = await hasta(), n0 = await pagosDe(); const una = id();
  r = await pagar("beto", { id: una, meses: 3, monto: 900 });
  const env = new URLSearchParams(salio.find((x) => x.url.endsWith("/payment_intents"))?.cuerpo);
  prueba("Pago aprobado: suma 90 días y queda anotado", r.estado === "pagado" && (await diasMas(antes)) === 90 && (await pagosDe()) === n0 + 1, r);
  prueba("…cobra lo correcto, en un solo pago", env.get("amount") === "90000" && env.get("currency") === "mxn" && env.get("confirmation_token") === TAR && env.get("metadata[cobro]") === una && env.get("receipt_email") === "beto@x.com", String(env));
  prueba("…en nuestra cuenta", salio.find((x) => x.url.endsWith("/payment_intents")).llave === "Bearer " + LL.secreta);
  const nc = cobrados.length; await pagar("beto", { id: una, meses: 3, monto: 900 });
  const secretoSt = () => avisosSt.find((a) => a.url.includes("mensualidad")).secret;
  const avisar = (p, { firma = secretoSt(), type = "payment_intent.succeeded", object = { object: "payment_intent", id: p.id }, hace = 0 } = {}) => {
    const c = { type, data: { object } }, t = Math.floor(Date.now() / 1000) - hace;
    return men(c, { cab: { "Stripe-Signature": `t=${t},v1=${"0".repeat(64)},v1=${crypto.createHmac("sha256", firma).update(`${t}.${JSON.stringify(c)}`).digest("hex")},v0=abc,destination=we_x` } });
  };
  await avisar(cobrados.at(-1)); await avisar(cobrados.at(-1));
  prueba("Repetir el clic o el aviso no cobra ni suma dos veces", cobrados.length === nc && (await diasMas(antes)) === 90 && (await pagosDe()) === n0 + 1);
  prueba("Un aviso con firma falsa se rechaza", (await avisar(cobrados.at(-1), { firma: "whsec_otra" })).estado === 401 && (await avisar(cobrados.at(-1), { hace: 900 })).estado === 401);

  antes = await hasta(); dice = mala("card_declined", "insufficient_funds"); r = await pagar("beto");
  prueba("Rechazado: dice por qué y no suma días", r.estado === "rechazado" && r.mensaje.includes("saldo") && (await hasta()) === antes, r);
  dice = { status: "requires_action", client_secret: "pi_x_secret_y" }; const conReto = id(); r = await pagar("beto", { id: conReto });
  prueba("Si el banco pide confirmar, manda la pantalla del banco", r.estado === "pendiente" && r.reto === "pi_x_secret_y" && (await hasta()) === antes, r);
  Object.assign(cobrados.at(-1), { status: "succeeded", amount_received: 30000 }); r = await men({ accion: "revisar", id: conReto }, yo("beto"));
  prueba("…y al confirmarse suma los 30 días", r.estado === "pagado" && (await diasMas(antes)) === 30, r);
  antes = await hasta(); const aMedias = id(); await pagar("beto", { id: aMedias }); const pMedias = cobrados.at(-1); dice = mala("card_declined"); r = await pagar("beto");
  prueba("Si deja el banco a medias y paga otra vez, el primero se cancela", pMedias.status === "canceled" && r.estado === "rechazado" && (await men({ accion: "revisar", id: aMedias }, yo("beto"))).estado === "rechazado" && (await hasta()) === antes, r);
  dice = { status: "processing" }; const enProceso = id(); await pagar("beto", { id: enProceso });
  prueba("Mientras un pago está en revisión no deja pagar otra vez", (await pagar("beto")).error?.includes("en revisión"));
  Object.assign(cobrados.at(-1), { status: "requires_payment_method", last_payment_error: { code: "payment_intent_authentication_failure" } }); r = await men({ accion: "revisar", id: enProceso }, yo("beto"));
  prueba("Si no se confirma con el banco, lo dice", r.estado === "rechazado" && r.mensaje.includes("banco"), r);
  prueba("Otra barbería no ve ese pago", (await men({ accion: "revisar", id: conReto }, yo("vero"))).estado === "nada");

  antes = await hasta(); dice = { __estado: 500 }; const perdido = id(); r = await pagar("beto", { id: perdido });
  prueba("Si Stripe no contesta, avisa que no pague otra vez", r.estado === "pendiente" && r.mensaje.includes("No pagues"), r);
  cobrados.push({ id: "pi_7777", status: "succeeded", currency: "mxn", amount_received: 30000, metadata: { cobro: perdido } });
  const k = cobrados.length; dice = bien; r = await pagar("beto");
  prueba("…y si sí había pasado, lo encuentra y no cobra otra vez", r.estado === "pagado" && cobrados.length === k && (await diasMas(antes)) === 30, r);
  dice = { __estado: 500 }; const nunca = id(); await pagar("beto", { id: nunca }); await db.exec(`update plataforma_cobros set creado_en = now() - interval '5 minutes' where id = '${nunca}'`);
  prueba("…y si nunca llegó, deja intentar de nuevo", (await men({ accion: "revisar", id: nunca }, yo("beto"))).estado === "rechazado");

  antes = await hasta(); const dev = cobrados.find((p) => p.metadata.cobro === una); dev.latest_charge.refunded = true; const dv = { type: "charge.refunded", object: { object: "charge", payment_intent: dev.id } }; await avisar(dev, dv); await avisar(dev, dv);
  prueba("Si se devuelve el dinero, se quitan esos días una sola vez", (await diasMas(antes)) === -90 && (await uno(`select monto::int from plataforma_pagos where nota like 'Devuelto%'`)) === 0);
  antes = await hasta(); const cb = cobrados.find((p) => p.metadata.cobro === conReto), dis = (status) => avisar(cb, { type: "charge.dispute.closed", object: { object: "dispute", payment_intent: cb.id, status } });
  await dis("won"); const ganada = await hasta(); await dis("lost"); prueba("Una disputa perdida quita los días; una ganada no", ganada === antes && (await diasMas(antes)) === -30);
  await db.exec(`delete from plataforma_cobros where estado = 'rechazado'; update plataforma_cobros set creado_en = now() - interval '2 hours'`);
  dice = mala("card_declined", "generic_decline"); for (let i = 0; i < 8; i++) await pagar("beto");
  prueba("Después de 8 intentos en una hora hay que esperar", (await pagar("beto")).error?.includes("Demasiados"));
  await db.exec(`update plataforma_cobros set creado_en = now() - interval '2 hours'; update negocios set activo = false where id = ${NORTE.id}`);
  prueba("Una barbería pausada no paga sin hablar antes", (await pagar("beto")).error?.includes("pausada"));
  await db.exec(`update negocios set activo = true, pagado_hasta = now() - interval '3 days' where id = ${NORTE.id}`); dice = bien;
  r = await pagar("beto"); prueba("Una vencida paga y vuelve a tener acceso", r.estado === "pagado" && (await uno(`select _neg_vigente(${NORTE.id})`)) === true, r);
  // Se cambia de cuenta (real y de prueba) con un cobro a medias
  const suelto = async (deprueba) => { const x = id(); await db.exec(`insert into plataforma_cobros (id, negocio_id, user_id, meses, monto, prueba, creado_en) values ('${x}', 1, '${U.ale}', 1, 300, ${deprueba}, now() - interval '1 hour')`); return x; };
  const viejo = await suelto(true); prueba("Un cobro de prueba a medias no estorba con la cuenta real", (await men({ accion: "revisar", id: viejo }, yo("ale"))).estado === "rechazado");
  await men({ accion: "conectar", ...LP }, yo("ale")); const real = await suelto(false);
  prueba("…y uno real no se cancela al poner la cuenta de prueba", (await men({ accion: "revisar", id: real }, yo("ale"))).estado === "pendiente");
  await como("ale"); await q(`select dueno_stripe_quitar()`); await dueno();
  prueba("Al desconectar la cuenta desaparece el botón", (await plan("beto")).tarjeta === false);
  await sql("33_mensualidad.sql"); prueba("Se puede volver a ejecutar 33", (await plan("beto")).tarjeta === false);
}

console.log("\nGOOGLE CALENDAR");
await db.exec(`update negocios set nombre = 'Norte' where id = ${NORTE.id}`);
const calendario = cargar("calendario");
for (const n of ["ale", "vero"]) await q(`insert into google_vinculos (user_id, refresh_token, calendario_id) values ($1, $2, $3)`, [U[n], "rt-" + n, "cal-" + n]);
await q(`insert into google_codigos (codigo, user_id) values ('cod', $1)`, [U.beto]);
await db.exec(`delete from google_pendientes`);
contesta = (x) => x.url.includes("oauth2.googleapis.com/token") ? { access_token: "at-" + (new URLSearchParams(x.cuerpo).get("refresh_token") || "rt-beto"), expires_in: 3600, refresh_token: "rt-beto", scope: "https://www.googleapis.com/auth/calendar.app.created" }
  : x.url.endsWith("/calendars") ? { id: "cal-beto" } : undefined;
limpiar();
r = await calendario(null, { metodo: "GET", ruta: "?state=cod&code=x" });
prueba("Al conectar vuelve al panel de la app", r.estado === 302 && r.a === "https://miapp.mx/panel.html?google=listo#ajustes", r);
prueba("El calendario lleva el nombre de SU barbería", salio.some((x) => x.cuerpo?.summary === "Citas Norte"));
const puestos = () => salio.filter((x) => x.url.includes("/events")).map((x) => x.url.match(/calendars\/([^/]+)/)[1]);
prueba("Solo se pasan sus citas, y solo a su calendario", puestos().length > 0 && puestos().every((x) => x === "cal-beto"), puestos());
limpiar();
await db.exec(`delete from google_pendientes; insert into google_pendientes (cita_id) values (${c1.id})`);
await calendario({ tipo: "citas" }, interno);
prueba("Una cita de otra barbería ni se le consulta a su Google", puestos().join() === "cal-ale", puestos());

console.log("\nASISTENTE DE TELEGRAM");
const asistente = cargar("asistente");
const CHAT = { ale: 101, beto: 102, nico: 103, vero: 104 };
for (const n of Object.keys(CHAT)) await q(`insert into telegram_vinculos (chat_id, user_id, nombre) values ($1, $2, $3)`, [CHAT[n], U[n], n]);
const chats = () => salio.filter((x) => x.url.endsWith("/sendMessage")).map((x) => x.cuerpo.chat_id).sort().join();
const tgSecreto = crypto.createHash("sha256").update("telegram:" + SECRETO).digest("hex");
const telegram = (u) => asistente(u, { cab: { "x-telegram-bot-api-secret-token": tgSecreto } });
contesta = () => ({ ok: true });
limpiar();
await asistente({ tipo: "cita", cita: cN.id, evento: "nueva" }, interno);
prueba("Una cita de Norte solo se avisa a Norte", chats() === "102,103", chats());
limpiar();
await asistente({ tipo: "buenos_dias" }, interno);
const bd = salio.filter((x) => x.url.endsWith("/sendMessage"));
prueba("Los buenos días no llevan citas de otra barbería", bd.some((x) => x.cuerpo.chat_id === 102) && !bd.some((x) => x.cuerpo.chat_id !== 102 && x.cuerpo.chat_id !== 103 && x.cuerpo.text.includes("Hoy ·")), bd.map((x) => x.cuerpo));
// La IA pide una herramienta y aquí se ve qué le contestó el sistema
async function herramienta(quien, name, args = {}) {
  let vio = null, sistema = "";
  contesta = (x) => {
    if (!x.url.includes("generativelanguage")) return { ok: true };
    sistema = x.cuerpo.systemInstruction.parts[0].text;
    const res = x.cuerpo.contents.at(-1).parts[0].functionResponse;
    if (res) { vio = res.response.result; return { candidates: [{ content: { role: "model", parts: [{ text: "listo" }] } }] }; }
    return { candidates: [{ content: { role: "model", parts: [{ functionCall: { name, args } }] } }] };
  };
  await telegram({ message: { chat: { id: CHAT[quien], type: "private" }, text: "hola" } });
  return { r: vio, sistema };
}
let h = await herramienta("beto", "ver_cuentas");
prueba("El bot de Beto se presenta como el de Norte", h.sistema.startsWith("Eres el asistente de Norte,"), h.sistema.slice(0, 80));
prueba("Beto solo ve las cuentas de su barbería", h.r?.cuentas?.map((x) => x.correo).sort().join() === "beto@x.com,nico@x.com", h.r);
h = await herramienta("beto", "cambiar_acceso", { user_id: U.ale, rol: "sin_acceso" });
prueba("Beto no le quita el acceso a Ale", !!h.r?.error && (await uno(`select rol from perfiles where user_id = $1`, [U.ale])) === "admin", h.r);
h = await herramienta("beto", "nueva_contrasena", { user_id: U.ale });
const h2 = await herramienta("beto", "cambiar_correo", { user_id: U.ale, email: "robo@x.com" });
prueba("…ni le cambia la contraseña o el correo", !!h.r?.error && !!h2.r?.error && cuentasNuevas.length === 0, [h.r, h2.r]);
h = await herramienta("beto", "crear_cuenta", { nombre: "Luis", email: "luis@x.com", rol: "barbero", corta: true, comision_pct: 50, barbero_id: null });
prueba("La cuenta que crea queda en su barbería", h.r?.ok && (await uno(`select negocio_id from perfiles where email = 'luis@x.com'`)) === NORTE.id, h.r);
await db.exec(`insert into visitas (sucursal_id, turno, cliente_nombre, telefono, servicio_id, estado, monto) values (1, 77, 'Secreto Uno', '5599998888', ${S1}, 'cobrado', 150)`);
h = await herramienta("beto", "buscar_cliente", { texto: "Secreto" });
prueba("Beto no encuentra clientes de otra barbería", h.r?.clientes?.length === 0, h.r);
h = await herramienta("beto", "horarios_libres", { fecha: mx(48 * 3600e3).fecha, servicio_id: SN, barbero_id: null });
prueba("Los horarios libres son los de su barbería", h.r && !h.r.error, h.r);
h = await herramienta("beto", "agendar_cita", { nombre: "Por Bot", telefono: "5577778888", servicio_id: SN, barbero_id: null, fecha: h.r?.fecha || mx(48 * 3600e3).fecha, hora: "12:00" });
const pb = await uno(`select sucursal_id from citas where cliente_nombre = 'Por Bot'`);
prueba("La cita que agenda el bot queda en su barbería", pb === undefined ? /horario|cerrad|disponible/i.test(h.r?.error || "") : pb === NORTE.sucursal_id, h.r);
h = await herramienta("beto", "agregar_a_fila", { nombre: "Fila Bot", telefono: null, servicio_id: SN });
prueba("Quien mete a la fila queda en su barbería", (await uno(`select sucursal_id from visitas where cliente_nombre = 'Fila Bot'`)) === NORTE.sucursal_id, h.r);
h = await herramienta("beto", "cancelar_cita", { cita_id: c1.id });
prueba("No cancela citas de otra barbería", !!h.r?.error && (await uno(`select estado from citas where id = ${c1.id}`)) === "agendada", h.r);
h = await herramienta("beto", "cancelar_cita", { cita_id: cR.id });
prueba("El WhatsApp para el cliente lleva el nombre y el enlace de Norte", decodeURIComponent(h.r?.enlace_whatsapp_para_avisar_al_cliente || "").includes("tu cita en Norte") && decodeURIComponent(h.r.enlace_whatsapp_para_avisar_al_cliente).includes(`https://miapp.mx/${NORTE.slug}/cita.html`), h.r);
const vU = await uno(`insert into visitas (sucursal_id, turno, cliente_nombre, servicio_id, estado, atendido_en) values (1, 78, 'En silla', ${S1}, 'atendiendo', now()) returning id`);
contesta = () => ({ ok: true });
await telegram({ callback_query: { id: "1", data: `c:${vU}:e`, message: { chat: { id: CHAT.beto }, message_id: 1, text: "x" } } });
prueba("Con un botón tampoco cobra un turno ajeno", (await uno(`select estado from visitas where id = ${vU}`)) === "atendiendo");
await db.exec(`update negocios set activo = false where id = ${NORTE.id}`);
const asistente2 = cargar("asistente"); limpiar();
await asistente2({ message: { chat: { id: CHAT.beto, type: "private" }, text: "/hoy" } }, { cab: { "x-telegram-bot-api-secret-token": tgSecreto } });
prueba("Con el plan vencido el bot solo dice cómo renovar", salio.length === 1 && salio[0].cuerpo.text.includes("Renueva tu plan"), salio.map((x) => x.cuerpo));

console.log(`\n${ok} pasaron, ${fallas.length} fallaron`);
if (fallas.length) process.exit(1);
