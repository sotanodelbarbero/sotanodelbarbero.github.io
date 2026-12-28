// Pruebas de 31_planes.sql: 15 días gratis, pagos y quitar el acceso.
// Lo importante: una barbería vencida o suspendida no se ve ni cambia nada, y solo los dueños la renuevan.
// Uso: cd pruebas && npm test   (no toca tu Supabase: corre en una base de datos temporal)
import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs";
import path from "node:path";

const dir = process.argv[2];
const db = new PGlite();
let ok = 0; const fallas = [];
const q = async (sql, p) => (await db.query(sql, p)).rows;
const uno = async (sql, p) => { const r = await q(sql, p); return r[0] ? Object.values(r[0])[0] : undefined; };
const error = async (sql, p) => { try { await q(sql, p); return null; } catch (e) { return e.message; } };
function prueba(nombre, cond, detalle = "") {
  if (cond) { ok++; console.log("  ✔ " + nombre); } else { fallas.push(nombre); console.log("  ✘ " + nombre + "  →  " + (typeof detalle === "string" ? detalle : JSON.stringify(detalle))); }
}
const reloj = (ts) => db.exec(`select set_config('test.ahora', '${ts}', false)`);
// Como si llegara una petición: quién es y qué cabeceras manda la página
async function como(quien, cab = {}) {
  const uid = USUARIOS[quien] || "";
  await db.exec(`reset role; select set_config('test.uid', '${uid}', false);
    select set_config('request.headers', '${JSON.stringify({ host: "x", ...cab }).replace(/'/g, "''")}', false);
    set role ${uid ? "authenticated" : "anon"}`);
}
const dueno = () => db.exec(`reset role; select set_config('test.uid', '', false); select set_config('request.headers', '', false)`);
const USUARIOS = {
  ale: "00000000-0000-0000-0000-00000000000a",    // admin de la primera barbería
  juan: "00000000-0000-0000-0000-00000000000b",   // barbero de la primera
  beto: "00000000-0000-0000-0000-0000000000b0",   // se registra y abre «Barbería Norte»
  nico: "00000000-0000-0000-0000-0000000000b1",   // barbero de Norte
  otro: "00000000-0000-0000-0000-0000000000c0",   // cuenta sin barbería
};

const base = fs.readFileSync(new URL("./pruebas.mjs", import.meta.url), "utf8");
await db.exec(base.match(/Lo que Supabase trae de fábrica ----------\r?\nawait db\.exec\(`([\s\S]*?)`\);/)[1]);
const sql = (f) => db.exec(fs.readFileSync(path.join(dir, f), "utf8"));
for (const f of ["schema.sql", ...fs.readdirSync(dir).filter((f) => /^\d\d_.*\.sql$/.test(f)).sort()]) await sql(f);
await db.exec(`alter table negocios alter column pagado_hasta set default now() + interval '15 days'`);   // aquí las nuevas empiezan con acceso; el pago primero se prueba en planes.mjs
await db.exec(`
  create or replace function public.ahora_local() returns timestamp language sql stable as $$ select current_setting('test.ahora')::timestamp $$;
  create or replace function public.hoy_local() returns date language sql stable as $$ select public.ahora_local()::date $$;
  alter table visitas alter column fecha set default public.hoy_local();
`);
await reloj("2027-03-02 11:00");   // martes
await db.exec(`
  insert into auth.users (id, email) values ('${USUARIOS.ale}', 'ale@x.com'), ('${USUARIOS.beto}', 'beto@x.com'), ('${USUARIOS.otro}', 'otro@x.com');
  update perfiles set rol = 'admin' where email = 'ale@x.com';
`);
await como("beto");
const NORTE = (await uno(`select crear_negocio('Barbería Norte')`)).id;
const NORTE_H = { "x-negocio": "barberia-norte" };

console.log("\nPRUEBA GRATIS");
await dueno();
prueba("La barbería que ya existía queda sin límite", (await uno(`select pagado_hasta from negocios where id = 1`)) === null);
prueba("La nueva tiene 15 días gratis", (await uno(`select round(extract(epoch from pagado_hasta - now()) / 86400)::int from negocios where id = ${NORTE}`)) === 15);
await como("beto");
let plan = await uno(`select mi_plan()`);
prueba("Su panel sabe que está en prueba y cuántos días le quedan", plan.prueba === true && plan.dias === 15 && plan.vigente === true, plan);
prueba("El admin no se da días solo", (await error(`update negocios set pagado_hasta = now() + interval '1 year'`))?.includes("no se puede cambiar"));
prueba("…ni se suspende o reactiva solo", (await error(`update negocios set activo = false`))?.includes("no se puede cambiar"));
await como(null, NORTE_H);
prueba("Sus clientes ven su página", (await uno(`select count(*)::int from negocios`)) === 1 && (await uno(`select count(*)::int from servicios`)) === 3);

console.log("\nSE VENCE");
await dueno();
await db.exec(`update negocios set pagado_hasta = now() - interval '1 minute' where id = ${NORTE}`);
await como(null, NORTE_H);
prueba("Sus clientes ya no ven nada", (await uno(`select count(*)::int from negocios`)) === 0 && (await uno(`select count(*)::int from servicios`)) === 0
  && (await uno(`select negocio_actual()`)) === null);
await como("beto");
plan = await uno(`select mi_plan()`);
prueba("Beto entra y ve que se venció (para pagar)", plan.vigente === false && plan.dias === 0, plan);
prueba("…pero no puede cambiar nada", (await error(`update servicios set precio = 1`))?.includes("no tiene acceso"));
prueba("…ni agregar nada", (await error(`insert into servicios (sucursal_id, nombre, precio) values (2, 'X', 1)`))?.includes("no tiene acceso"));
await como("ale");
prueba("La otra barbería sigue normal", (await error(`update servicios set precio = precio`)) === null);
await como(null);
prueba("Sin enlace se sigue viendo la principal", (await uno(`select negocio_actual()`)) === 1);

console.log("\nLOS DUEÑOS DE LA PLATAFORMA");
await como("beto");
prueba("Un admin de barbería no es dueño", (await uno(`select soy_dueno()`)) === false && !!(await error(`select dueno_negocios()`)));
prueba("…ni se puede hacer dueño solo", !!(await error(`select hacer_dueno('beto@x.com')`)));
prueba("…ni ve los pagos", !!(await error(`select * from plataforma_pagos`)) && !!(await error(`select * from plataforma_duenos`)));
await como(null);
prueba("Sin cuenta tampoco", !!(await error(`select dueno_negocios()`)));
await dueno();
prueba("Con un correo que no existe avisa", (await error(`select hacer_dueno('nadie@x.com')`))?.includes("No hay ninguna cuenta"));
await uno(`select hacer_dueno('OTRO@x.com')`);
await como("otro");
prueba("Desde el SQL Editor se hace dueño", (await uno(`select soy_dueno()`)) === true);
let lista = await uno(`select dueno_negocios()`);
const n = lista.find((x) => x.id === NORTE);
prueba("Ve todas las barberías con su admin y si están vencidas", lista.length === 2 && n.admin === "beto@x.com" && n.vigente === false && n.pagos === 0, lista);

console.log("\nPAGAR");
await uno(`select dueno_pago(${NORTE}, 30, 299, 'Transferencia')`);
await dueno();
prueba("Pagar 30 días se cuenta desde hoy (no desde que se venció)", (await uno(`select round(extract(epoch from pagado_hasta - now()) / 86400)::int from negocios where id = ${NORTE}`)) === 30);
await como("otro");
await uno(`select dueno_pago(${NORTE}, 30, 299)`);
await dueno();
prueba("Pagar antes de vencer suma a los días que le quedan", (await uno(`select round(extract(epoch from pagado_hasta - now()) / 86400)::int from negocios where id = ${NORTE}`)) === 60);
await como("otro");
prueba("Queda el historial de pagos", (await uno(`select dueno_pagos(${NORTE})`)).length === 2 && (await uno(`select dueno_negocios()`)).find((x) => x.id === NORTE).cobrado == 598);
prueba("No acepta días raros", !!(await error(`select dueno_pago(${NORTE}, 0, 1)`)) && !!(await error(`select dueno_pago(${NORTE}, 5, -1)`)));
await como(null, NORTE_H);
prueba("Sus clientes la vuelven a ver", (await uno(`select count(*)::int from servicios`)) === 3);
await como("beto");
plan = await uno(`select mi_plan()`);
prueba("Ya no dice «prueba»", plan.prueba === false && plan.vigente === true && plan.dias === 60, plan);
prueba("Beto vuelve a poder trabajar", (await error(`update servicios set precio = precio`)) === null);

await dueno();
await uno(`select hacer_dueno('ale@x.com')`);
await como("ale");
prueba("Un dueño que también es admin de una barbería registra pagos de otras", (await error(`select dueno_pago(${NORTE}, 1, 0)`)) === null);
prueba("…pero sigue sin poder cambiar otras cosas de ellas", !!(await error(`update servicios set precio = 1 where sucursal_id = 2`)) || (await uno(`select count(*)::int from servicios where sucursal_id = 2 and precio = 1`)) === 0);
await dueno();
await db.exec(`delete from plataforma_duenos where user_id = '${USUARIOS.ale}'`);
await como("beto");
prueba("…y la barbería recibe su día", (await uno(`select mi_plan()`)).dias === 61);

console.log("\nQUITAR EL ACCESO");
await como("otro");
await uno(`select dueno_acceso(${NORTE}, false)`);
await como(null, NORTE_H);
prueba("Suspendida: sus clientes no la ven", (await uno(`select count(*)::int from servicios`)) === 0);
await como("beto");
prueba("…y su personal no cambia nada", (await error(`update servicios set precio = precio`))?.includes("no tiene acceso"));
prueba("…pero sabe que está suspendida", (await uno(`select mi_plan()`)).activo === false);
await como("otro");
await uno(`select dueno_acceso(${NORTE}, true)`);
await como(null, NORTE_H);
prueba("Devolver el acceso la regresa con todo", (await uno(`select count(*)::int from servicios`)) === 3);
await como("otro");
await uno(`select dueno_sin_limite(${NORTE}, true)`);
await como("beto");
prueba("Se puede dejar sin límite", (await uno(`select mi_plan()`)).dias === null && (await uno(`select mi_plan()`)).vigente === true);

console.log("\nCÓMO NOS PAGAN");
await como("otro");
const aj = await uno(`select dueno_guardar_ajustes(349, 'Transferencia a BBVA 1234', 'https://mpago.la/abc', '+52 222 123 4567')`);
prueba("Los dueños guardan precio, datos y link de pago", aj.precio == 349 && aj.whatsapp === "522221234567" && aj.link_pago === "https://mpago.la/abc", aj);
prueba("El link debe ser https", !!(await error(`select dueno_guardar_ajustes(1, null, 'http://x', null)`)));
await como("beto");
plan = await uno(`select mi_plan()`);
prueba("La barbería ve cómo pagar en su panel", plan.precio == 349 && plan.link_pago === "https://mpago.la/abc" && plan.datos_pago.includes("BBVA"), plan);
prueba("…pero no puede cambiarlo", !!(await error(`select dueno_guardar_ajustes(1, null, null, null)`)));

console.log("\nPRIMERO SE PAGA (35_pago_primero.sql)");
await dueno();
await sql("35_pago_primero.sql"); await sql("31_planes.sql"); await sql("33_mensualidad.sql"); await sql("35_pago_primero.sql");
USUARIOS.eva = "00000000-0000-0000-0000-0000000000e0"; USUARIOS.leo = "00000000-0000-0000-0000-0000000000e1";
await db.exec(`insert into auth.users (id, email) values ('${USUARIOS.eva}', 'eva@x.com'), ('${USUARIOS.leo}', 'leo@x.com')`);
await como(null); prueba("El precio se ve antes de crear la cuenta", (await uno(`select precio_plan()`)) == 349);
const viejas = async () => JSON.stringify(await q(`select id, pagado_hasta, activo from negocios where id <= ${NORTE} order by id`)); await dueno(); const v0 = await viejas();
await como("eva"); const EVA = await uno(`select crear_negocio('Eva Barber')`); plan = await uno(`select mi_plan()`);
prueba("Quien crea su cuenta no tiene acceso y sabe que falta pagar", plan.vigente === false && plan.nuevo === true && plan.activo === true, plan);
prueba("…no puede usar el panel", (await error(`update servicios set precio = 1`))?.includes("no tiene acceso"));
await db.exec(`update negocios set pagado_hasta = now() + interval '1 year' where id = ${EVA.id}`).catch(() => {});
prueba("…ni darse días solo", (await uno(`select mi_plan()`)).vigente === false);
await como(null, { "x-negocio": EVA.slug }); prueba("…y sus clientes no ven su página", (await uno(`select count(*)::int from servicios`)) === 0);
await dueno(); prueba("Las que ya existían siguen igual", (await viejas()) === v0);
await como("otro"); await uno(`select dueno_pago(${EVA.id}, 30, 349, null)`); await como("eva"); plan = await uno(`select mi_plan()`);
prueba("Al pagar, entra", plan.vigente === true && plan.nuevo === false && plan.dias === 30 && !(await error(`update servicios set precio = 180`)), plan);
await como("leo"); const LEO = await uno(`select crear_negocio('Leo Cortes')`);
await como("otro"); await uno(`select dueno_sin_limite(${LEO.id}, true)`); await como("leo"); plan = await uno(`select mi_plan()`);
prueba("El dueño la puede dejar entrar sin pagar", plan.vigente === true && plan.nuevo === false, plan);
await como("otro"); await uno(`select dueno_sin_limite(${LEO.id}, false)`); await uno(`select dueno_pago(${LEO.id}, 7, 0, 'Días gratis')`); await como("leo"); plan = await uno(`select mi_plan()`);
prueba("…o darle días gratis", plan.vigente === true && plan.dias === 7, plan);
await dueno(); await db.exec(`delete from plataforma_pagos where negocio_id in (${EVA.id}, ${LEO.id})`);

console.log("\nREVISIÓN GENERAL");
await dueno();
try { await sql("31_planes.sql"); prueba("31_planes.sql se puede volver a ejecutar", true); }
catch (e) { prueba("31_planes.sql se puede volver a ejecutar", false, e.message); }
prueba("…sin perder pagos ni dueños", (await uno(`select count(*)::int from plataforma_pagos`)) === 3 && (await uno(`select count(*)::int from plataforma_duenos`)) === 1);
const exp = await q(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
  and p.proname in ('hacer_dueno', '_neg_vigente', '_solo_dueno')
  and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`);
prueba("Las funciones internas no se pueden llamar desde la página", exp.length === 0, exp);

console.log(`\n${ok} pasaron, ${fallas.length} fallaron`);
if (fallas.length) process.exit(1);
