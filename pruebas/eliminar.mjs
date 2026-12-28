// Pruebas de 34_eliminar.sql: los dueños eliminan barberías y cuentas.
// Lo importante: se va TODO lo de esa barbería, no se toca nada de las demás, y nadie más puede hacerlo.
// Uso: cd pruebas && npm test   (no toca tu Supabase: corre en una base de datos temporal)
import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs";
import path from "node:path";

const dir = process.argv[2], db = new PGlite();
let ok = 0; const fallas = [];
const q = async (sql, p) => (await db.query(sql, p)).rows;
const uno = async (sql, p) => { const r = await q(sql, p); return r[0] ? Object.values(r[0])[0] : undefined; };
const error = async (sql, p) => { try { await q(sql, p); return null; } catch (e) { return e.message; } };
const prueba = (n, c, d = "") => { if (c) { ok++; console.log("  ✔ " + n); } else { fallas.push(n); console.log("  ✘ " + n + "  →  " + (typeof d === "string" ? d : JSON.stringify(d))); } };
const U = Object.fromEntries(["jefe", "beto", "nico", "ana", "vero", "sam", "cliente"].map((n, i) => [n, `00000000-0000-0000-0000-0000000000a${i}`]));
const como = (n) => db.exec(`reset role; select set_config('test.uid', '${U[n] || ""}', false); select set_config('request.headers', '{"host":"x"}', false); set role ${U[n] ? "authenticated" : "anon"}`);
const libre = () => db.exec(`reset role; select set_config('test.uid', '', false); select set_config('request.headers', '', false)`);

const base = fs.readFileSync(new URL("./pruebas.mjs", import.meta.url), "utf8");
await db.exec(base.match(/Lo que Supabase trae de fábrica ----------\r?\nawait db\.exec\(`([\s\S]*?)`\);/)[1]);
const sql = (f) => db.exec(fs.readFileSync(path.join(dir, f), "utf8"));
for (const f of ["schema.sql", ...fs.readdirSync(dir).filter((f) => /^\d\d_.*\.sql$/.test(f)).sort()]) await sql(f);
await db.exec(`alter table negocios alter column pagado_hasta set default now() + interval '15 days'`);   // aquí las nuevas empiezan con acceso; el pago primero se prueba en planes.mjs

await db.exec(`alter table auth.users add column last_sign_in_at timestamptz`);
await db.exec(`insert into auth.users (id, email) values ${Object.entries(U).map(([n, id]) => `('${id}', '${n}@x.com')`).join(",")}; select hacer_dueno('jefe@x.com')`);
const abrir = async (quien, nombre) => { await como(quien); const n = await uno(`select crear_negocio('${nombre}')`); await libre(); return n; };
const JEFE = await abrir("jefe", "La del Jefe"), NORTE = await abrir("beto", "Barbería Norte"), SUR = await abrir("vero", "Sur");

// Llena una barbería con una fila en cada tabla que se puede (sin disparar reglas: solo interesa que haya de todo)
const llenar = async (n, barbero, tel) => {
  const s = n.sucursal_id, b = await uno(`insert into barberos (nombre, sucursal_id) values ('B${n.id}', ${s}) returning id`);
  await db.exec(`update perfiles set rol = 'barbero', negocio_id = ${n.id}, barbero_id = ${b} where user_id = '${U[barbero]}'`);
  const sv = await uno(`select min(id) from servicios where sucursal_id = ${s}`), admin = await uno(`select user_id from perfiles where negocio_id = ${n.id} and rol = 'admin'`);
  await db.exec(`set session_replication_role = replica`);
  const v = await uno(`insert into visitas (sucursal_id, turno, cliente_nombre, servicio_id, barbero_id, estado, monto, cobrado_por) values (${s}, 1, 'Cli', ${sv}, ${b}, 'cobrado', 100, '${admin}') returning id`);
  const c = await uno(`insert into citas (sucursal_id, fecha, hora, duracion_min, cliente_nombre, telefono, servicio_id, barbero_id, visita_id) values (${s}, current_date + 1, '12:00', 30, 'Cli', '${tel}', ${sv}, ${b}, ${v}) returning id`);
  const p = await uno(`insert into productos (sucursal_id, nombre, precio, existencias, foto) values (${s}, 'Cera', 50, 5, 'pro/${n.id}.jpg') returning id`);
  const filas = {
    ventas_productos: `(sucursal_id, producto_id, cantidad, precio_unit, metodo_pago, visita_id, barbero_id, creado_por) values (${s}, ${p}, 1, 50, 'efectivo', ${v}, ${b}, '${admin}')`,
    gastos: `(sucursal_id, concepto, monto, creado_por) values (${s}, 'Luz', 10, '${admin}')`,
    galeria: `(sucursal_id, ruta) values (${s}, 'gal/${n.id}.jpg')`,
    fotos_cortes: `(barbero_id, ruta) values (${b}, '${b}/x.jpg')`,
    opiniones: `(sucursal_id, visita_id, nombre, estrellas) values (${s}, ${v}, 'Ana', 5)`,
    google_pendientes: `(cita_id) values (${c})`,
    telegram_vinculos: `(chat_id, user_id, nombre, sucursal_id) values (${n.id}, '${admin}', 'x', ${s})`,
    telegram_mensajes: `(chat_id, rol, texto) values (${n.id}, 'user', 'hola')`,
    google_vinculos: `(user_id, refresh_token, calendario_id) values ('${admin}', 'r', 'c')`,
    push_suscripciones: `(user_id, endpoint, p256dh, auth) values ('${admin}', 'https://p.test/${n.id}', 'clave-larga-1', 'clave-larga-2')`,
    cita_push: `(cita_id, endpoint, p256dh, auth) values (${c}, 'https://p.test/c${n.id}', 'clave-larga-1', 'clave-larga-2')`,
    bloqueos: `(sucursal_id, barbero_id, fecha_ini, fecha_fin, creado_por) values (${s}, ${b}, current_date, current_date, '${admin}')`,
    plataforma_pagos: `(negocio_id, monto, dias, nota, hasta) values (${n.id}, 299, 30, 'Transferencia', now())`,
    plataforma_cobros: `(id, negocio_id, user_id, meses, monto, estado) values (gen_random_uuid(), ${n.id}, '${admin}', 1, 299, 'pagado')`,
  };
  const no = [];
  for (const [t, f] of Object.entries(filas)) if (f) { const e = await error(`insert into ${t} ${f}`); if (e) no.push(t + ": " + e); }
  // Las demás: se rellena lo obligatorio a la fuerza, según el tipo de cada columna
  const val = (k) => k.column_name === "sucursal_id" ? s : k.column_name === "negocio_id" ? n.id : k.column_name === "barbero_id" ? b : k.column_name === "telefono" || k.column_name === "tel" ? `'${tel}'`
    : k.data_type === "uuid" ? "gen_random_uuid()" : /int|numeric/.test(k.data_type) ? 1 : k.data_type === "boolean" ? "true" : k.data_type === "date" ? "current_date" : /timestamp/.test(k.data_type) ? "now()" : /^time/.test(k.data_type) ? "'10:00'" : /json/.test(k.data_type) ? "'[]'" : `'x${n.id}'`;
  const quedan = (await q(`select distinct table_name t from information_schema.columns where table_schema = 'public' and column_name in ('sucursal_id', 'negocio_id') and table_name <> 'perfiles' order by 1`)).map((x) => x.t).filter((t) => !filas[t]);
  for (const t of quedan) {
    if (await uno(`select count(*)::int from ${t} where ${await uno(`select column_name from information_schema.columns where table_name = '${t}' and column_name in ('sucursal_id','negocio_id') limit 1`)} = ${["codigos_amigo", "regreso_contactos", "recomendaciones", "sucursales"].includes(t) ? n.id : s}`)) continue;
    const ks = await q(`select column_name, data_type from information_schema.columns where table_schema = 'public' and table_name = '${t}' and is_identity = 'NO' and (column_name in ('sucursal_id', 'negocio_id') or (is_nullable = 'NO' and column_default is null))`);
    for (const k of (await q(`select conname from pg_constraint where conrelid = 'public.${t}'::regclass and contype = 'c'`))) await db.exec(`alter table ${t} drop constraint "${k.conname}"`);
    const ch = t === "checadas_cambios" ? await uno(`select max(id) from checadas where sucursal_id = ${s}`) : null;
    const e = await error(`insert into ${t} (${ks.map((k) => k.column_name)}) values (${ks.map((k) => (k.column_name === "checada_id" ? ch : val(k)))})`); if (e) no.push(t + ": " + e);
  }
  await db.exec(`set session_replication_role = origin`);
  return { no, b, c };
};
const lN = await llenar(NORTE, "nico", "5511111111"), lS = await llenar(SUR, "sam", "5522222222");
prueba("Las dos barberías de prueba tienen de todo", !lN.no.length && !lS.no.length, [...lN.no, ...lS.no]);
await db.exec(`update perfiles set rol = 'admin', negocio_id = ${NORTE.id} where user_id = '${U.ana}'; update negocios set logo = 'https://p.supabase.co/storage/v1/object/public/sitio/logo/n.png' where id = ${NORTE.id}`);

// Una foto de toda la base de datos: cada tabla con sus filas
const foto = async () => { const r = {}; for (const { t } of await q(`select schemaname || '.' || tablename t from pg_tables where schemaname in ('public', 'privado') or (schemaname = 'auth' and tablename = 'users')`)) r[t] = (await q(`select to_jsonb(x)::text j from ${t} x`)).map((x) => x.j).sort(); return r; };
const nombre = `select dueno_eliminar(${NORTE.id}, 'Barbería Norte')`;

console.log("\nQUIÉN PUEDE");
const antes = await foto();
for (const n of ["beto", "nico", "vero", "cliente", null]) { await como(n); prueba(`${n || "Alguien sin sesión"} no puede eliminar`, !!(await error(nombre)) && !!(await error(`select dueno_cuenta_eliminar('${U.nico}')`)) && !!(await error(`select dueno_detalle(${NORTE.id})`)) && !!(await error(`select dueno_bajas()`))); }
await como("vero"); await q(`select set_config('barberia.eliminando', 'si', false)`);
await error(`delete from barberos where id = ${lN.b}`); await error(`delete from negocios where id = ${NORTE.id}`);
await q(`select set_config('barberia.eliminando', '', false)`);
prueba("Ni las funciones internas", !!(await error(`select _borrar_cuentas(array['${U.nico}']::uuid[])`)));
await libre(); prueba("…y no se movió nada, ni poniendo la marca a mano", JSON.stringify(await foto()) === JSON.stringify(antes));

console.log("\nFRENOS");
await como("jefe");
prueba("Hay que escribir el nombre", (await error(`select dueno_eliminar(${NORTE.id}, 'Norte')`))?.includes("no coincide") && !!(await error(`select dueno_eliminar(${NORTE.id}, null)`)));
prueba("No se elimina la primera barbería", (await error(`select dueno_eliminar(1, (select 'Mi barbería'))`))?.includes("primera"), await error(`select dueno_eliminar(1, 'Mi barbería')`) || "");
prueba("Ni donde está un dueño", (await error(`select dueno_eliminar(${JEFE.id}, 'La del Jefe')`))?.includes("dueño"));
await libre(); const pend = await uno(`insert into plataforma_cobros (id, negocio_id, user_id, meses, monto) values (gen_random_uuid(), ${NORTE.id}, '${U.beto}', 1, 299) returning id`);
await como("jefe"); prueba("Ni con un pago en revisión", (await error(nombre))?.includes("revisión")); await libre(); await db.exec(`delete from plataforma_cobros where id = '${pend}'`); await como("jefe");
let d = await uno(`select dueno_detalle(${NORTE.id})`);
prueba("El detalle dice qué se va a borrar", d.no_eliminar === null && d.citas === 1 && d.visitas === 1 && d.cuentas.length === 3 && d.cuentas.find((x) => x.correo === "nico@x.com")?.barbero === `B${NORTE.id}`, d);
prueba("…y por qué no se puede", (await uno(`select dueno_detalle(${JEFE.id})`)).no_eliminar?.includes("dueño"));

console.log("\nUNA CUENTA");
prueba("El único administrador no se elimina solo", (await error(`select dueno_cuenta_eliminar('${U.vero}')`))?.includes("único"));
prueba("Un dueño tampoco", !!(await error(`select dueno_cuenta_eliminar('${U.jefe}')`)));
await q(`select dueno_cuenta_eliminar('${U.beto}')`); await libre();
prueba("Se elimina la cuenta y la barbería sigue igual", (await uno(`select count(*)::int from auth.users where email = 'beto@x.com'`)) === 0 && (await uno(`select count(*)::int from perfiles where negocio_id = ${NORTE.id}`)) === 2 && (await uno(`select monto::int from visitas where sucursal_id = ${NORTE.sucursal_id}`)) === 100);
prueba("…sus ventas quedan, sin su nombre", (await uno(`select cobrado_por from visitas where sucursal_id = ${NORTE.sucursal_id}`)) === null);

console.log("\nLA BARBERÍA COMPLETA");
const a2 = await foto(); await como("jefe"); const r = await uno(`select dueno_eliminar(${NORTE.id}, '  barbería norte ')`); await libre(); const de = await foto();
prueba("Devuelve sus fotos para quitarlas", r.cuentas === 2 && r.fotos.cortes.join() === `${lN.b}/x.jpg` && r.fotos.sitio.sort().join() === `gal/${NORTE.id}.jpg,logo/n.png,pro/${NORTE.id}.jpg`, r);
const deNorte = (j) => { const x = JSON.parse(j); return x.negocio_id === NORTE.id || x.sucursal_id === NORTE.sucursal_id || x.barbero_id === lN.b || x.cita_id === lN.c || [U.nico, U.ana].includes(x.user_id || x.id) || x.chat_id === NORTE.id || x.nombre === "Barbería Norte"; };
prueba("No queda nada de ella", Object.entries(de).every(([t, f]) => t === "public.plataforma_bajas" || !f.some(deNorte)), Object.entries(de).filter(([t, f]) => t !== "public.plataforma_bajas" && f.some(deNorte)).map(([t]) => t));
const mal = []; for (const t of Object.keys(a2)) { if (t === "public.plataforma_bajas") continue; const s = new Set(a2[t]); for (const f of de[t]) if (!s.has(f)) mal.push(t + " cambió"); const q2 = new Set(de[t]); for (const f of a2[t]) if (!q2.has(f) && JSON.parse(f).negocio_id === SUR.id || (!q2.has(f) && JSON.parse(f).sucursal_id === SUR.sucursal_id)) mal.push(t + " perdió"); }
prueba("Nada de las demás cambió", mal.length === 0 && de["public.visitas"].length === 1 && de["auth.users"].length === a2["auth.users"].length - 2, mal);
await como("jefe"); const bj = await uno(`select dueno_bajas()`); await libre();
prueba("Queda el resumen de lo que pagó", bj.cuantas === 1 && Number(bj.cobrado) === 299 && (await uno(`select pagos->0->>'nota' from plataforma_bajas`)) === "Transferencia", bj);
await como("vero"); prueba("Otra barbería no ve ese resumen", !!(await error(`select * from plataforma_bajas`)));
await como("jefe"); prueba("Eliminar dos veces solo avisa", (await error(nombre))?.includes("ya no existe"));
prueba("Al terminar, la guardia vuelve a cuidar a las demás", !!(await error(`insert into gastos (sucursal_id, concepto, monto) values (${SUR.sucursal_id}, 'x', 1)`)));
await libre(); let e = null; for (const f of ["31_planes.sql", "33_mensualidad.sql", "34_eliminar.sql"]) { try { await sql(f); } catch (x) { e = f + ": " + x.message; } }
prueba("Se puede volver a ejecutar", e === null, e || ""); await como("cliente"); prueba("El nombre y el enlace quedan libres", !!(await uno(`select crear_negocio('Barbería Norte')`)));

console.log(`\n${ok} pasaron, ${fallas.length} fallaron`);
if (fallas.length) process.exit(1);
