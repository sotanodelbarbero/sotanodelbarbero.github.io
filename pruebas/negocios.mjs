// Pruebas de 29_negocios.sql: dos barberías DISTINTAS en la misma base de datos.
// Lo importante: ninguna puede ver ni cambiar lo de la otra, por ningún camino.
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

// ---------- La primera barbería, como ya existe hoy ----------
await db.exec(`
  insert into barberos (nombre) values ('Juan');
  insert into auth.users (id, email) values ('${USUARIOS.ale}', 'ale@x.com'), ('${USUARIOS.juan}', 'juan@x.com'),
    ('${USUARIOS.beto}', 'beto@x.com'), ('${USUARIOS.nico}', 'nico@x.com'), ('${USUARIOS.otro}', 'otro@x.com');
  update perfiles set rol = 'admin' where email = 'ale@x.com';
  update perfiles set rol = 'barbero', barbero_id = 1 where email = 'juan@x.com';
`);

console.log("\nLO QUE YA EXISTÍA");
prueba("Todo queda en el primer negocio", (await uno(`select count(*)::int from sucursales where negocio_id <> 1`)) === 0
  && (await uno(`select count(*)::int from perfiles where rol is not null and negocio_id is distinct from 1`)) === 0);
prueba("Las cuentas nuevas no son de ninguna barbería", (await uno(`select negocio_id from perfiles where email = 'beto@x.com'`)) === null);
prueba("Dar permisos a mano funciona mientras solo hay una barbería", (await uno(`select negocio_id from perfiles where email = 'juan@x.com'`)) === 1);

console.log("\nREGISTRO: ABRIR UNA BARBERÍA NUEVA");
await como(null);
prueba("Sin cuenta no se puede", !!(await error(`select crear_negocio('Barbería Norte')`)));
await como("ale");
prueba("Quien ya tiene barbería no abre otra", (await error(`select crear_negocio('Otra')`))?.includes("ya es de una barbería"));
await como("beto");
prueba("Beto todavía no es personal de nadie", (await uno(`select mi_rol()`)) === null && (await uno(`select mi_negocio()`)) === null);
const NORTE = await uno(`select crear_negocio('Barbería Norte')`);
prueba("Beto abre «Barbería Norte» con su enlace", NORTE.slug === "barberia-norte" && NORTE.id === 2, NORTE);
prueba("…y queda como su administrador", (await uno(`select mi_rol()`)) === "admin" && (await uno(`select mi_negocio()`)) === 2);
prueba("Empieza con sucursal, horario, servicios y tarjeta de lealtad", (await uno(`select count(*)::int from servicios`)) === 3
  && (await uno(`select count(*)::int from horario`)) === 7 && (await uno(`select count(*)::int from lealtad`)) === 1, await q(`select * from servicios`));
prueba("No abre una segunda", (await error(`select crear_negocio('Norte 2')`))?.includes("ya es de una barbería"));
await como(null);
prueba("La página de registro sabe si un enlace está libre", JSON.stringify(await uno(`select enlace_libre('Barbería Norte')`)) === '{"slug":"barberia-norte","libre":false}'
  && (await uno(`select enlace_libre('  Ñandú  Cortes!! ')`)).slug === "nandu-cortes" && (await uno(`select enlace_libre('Panel')`)).slug === "panel-1"
  && (await uno(`select enlace_libre('Ñandú Cortes')`)).libre === true && (await uno(`select enlace_libre('123')`)).slug === "barberia-123");
await como("otro");
prueba("No se repite un enlace que ya existe", (await error(`select crear_negocio('Copia', 'barberia-norte')`))?.includes("ya lo usa"));
prueba("Un nombre que usa la página no se puede usar de enlace", (await uno(`select crear_negocio('Panel')`)).slug === "panel-1");
await dueno(); await db.exec(`set session_replication_role = replica; update perfiles set negocio_id = null, rol = null where email = 'otro@x.com'; delete from lealtad where id = 3;
  delete from horario where sucursal_id = 3; delete from servicios where sucursal_id = 3; delete from sucursales where id = 3; delete from negocios where id = 3; set session_replication_role = origin`);
prueba("Dar permisos a mano YA NO funciona con dos barberías (hay que decir de cuál)",
  (await error(`update perfiles set rol = 'admin' where email = 'otro@x.com'`))?.includes("perfiles_rol_con_negocio"));

// Datos de Norte: un barbero con cuenta, otra sucursal y clientes
await como("beto");
await db.exec(`insert into barberos (nombre) values ('Nico')`);
const NICO = await uno(`select id from barberos where nombre = 'Nico'`);
await dueno();
await db.exec(`update perfiles set rol = 'barbero', barbero_id = ${NICO} where email = 'nico@x.com'`);
prueba("La cuenta de un barbero queda en la barbería de ese barbero", (await uno(`select negocio_id from perfiles where email = 'nico@x.com'`)) === 2);
const CORTE1 = await uno(`select id from servicios where sucursal_id = 1 and nombre = 'Corte'`);
const CORTE2 = await uno(`select id from servicios where sucursal_id = 2 and nombre = 'Corte'`);

console.log("\nCLIENTES: CADA PÁGINA ES DE SU BARBERÍA");
await como(null);
prueba("Sin cabecera (páginas y QR viejos) es la primera barbería", (await uno(`select sucursal_actual()`)) === 1
  && (await q(`select id from sucursales`)).map((x) => x.id).join() === "1");
await como(null, { "x-negocio": "barberia-norte" });
prueba("Con «x-negocio» ve solo esa barbería", (await uno(`select sucursal_actual()`)) === 2
  && (await q(`select id from sucursales`)).map((x) => x.id).join() === "2" && (await q(`select id from negocios`)).map((x) => x.id).join() === "2");
prueba("Ve los servicios y barberos de esa barbería", (await q(`select id from servicios`)).every((x) => x.id >= CORTE2)
  && (await uno(`select barberos_publicos()`)).map((b) => b.nombre).join() === "Nico", await uno(`select barberos_publicos()`));
await como(null, { "x-negocio": "barberia-norte", "x-sucursal": "1" });
prueba("Pedir una sucursal de otra barbería no sirve: se queda en la suya", (await uno(`select sucursal_actual()`)) === 2);
await como(null, { "x-negocio": "no-existe" });
prueba("Una barbería que no existe no ve nada", (await uno(`select sucursal_actual()`)) === null && (await q(`select id from sucursales`)).length === 0
  && (await q(`select id from servicios`)).length === 0);
prueba("…ni se registra su visita a la página", !!(await error(`select registrar_vista('inicio', gen_random_uuid())`)));

// La misma clienta (mismo teléfono) va a las dos barberías
await como(null);
await q(`select registrar_turno('Ana', '5511111111', $1)`, [CORTE1]);
await q(`select registrar_turno('Ana', '5511111111', $1)`, [CORTE1]).catch(() => null);
await como(null, { "x-negocio": "barberia-norte" });
await q(`select registrar_turno('Ana Norte', '5511111111', $1)`, [CORTE2]);
await dueno();
await db.exec(`update visitas set estado = 'cobrado', barbero_id = 1, monto = 150, metodo_pago = 'efectivo' where sucursal_id = 1`);
await reloj("2027-03-03 11:00");
await como(null); await q(`select registrar_turno('Ana', '5511111111', $1)`, [CORTE1]);
await dueno(); await db.exec(`update visitas set estado = 'cobrado', barbero_id = 1, monto = 150, metodo_pago = 'efectivo' where sucursal_id = 1`);
const TOK1 = await uno(`select token from visitas where sucursal_id = 1 order by id limit 1`);
const TOK2 = await uno(`select token from visitas where sucursal_id = 2 limit 1`);
prueba("Hay turnos de la misma clienta en las dos", !!TOK1 && !!TOK2);

console.log("\nSELLOS, CLIENTES Y RECOMENDACIONES: CADA BARBERÍA LOS SUYOS");
await como("ale");
const s1 = await uno(`select sellos_telefono('5511111111')`);
await como("beto");
const s2 = await uno(`select sellos_telefono('5511111111')`);
prueba("En la primera lleva 2 sellos; en Norte, 0", s1?.pagados === 2 && s2?.pagados === 0, { s1, s2 });
await como(null);
prueba("Su enlace de Norte le muestra solo los sellos de Norte", (await uno(`select mis_sellos($1)`, [TOK2]))?.pagados === 0
  && (await uno(`select mis_sellos($1)`, [TOK1]))?.pagados === 2);
await como("beto");
prueba("Beto cambia SU tarjeta de lealtad sin tocar la otra", (await q(`update lealtad set cada = 5 returning id`)).map((x) => x.id).join() === "2");
await dueno();
prueba("…la de la primera sigue igual", (await uno(`select cada from lealtad where id = 1`)) === 10);
await como("beto");
const cli = await q(`select telefono, nombre from clientes_resumen`);
prueba("En Clientes, Beto ve solo a los suyos", cli.length === 1 && cli[0].nombre === "Ana Norte", cli);
await como("ale");
prueba("…y Alejandro solo a los suyos", (await q(`select nombre from clientes_resumen`)).every((x) => x.nombre === "Ana"));
await como(null);
const COD1 = (await uno(`select mi_codigo_amigo($1)`, [TOK1])).codigo;
const COD2 = (await uno(`select mi_codigo_amigo($1)`, [TOK2])).codigo;
prueba("La clienta tiene un código de amigo distinto en cada barbería", COD1 && COD2 && COD1 !== COD2);
prueba("El código de una barbería no sirve en la otra", (await uno(`select quien_recomienda($1)`, [COD1])) === "Ana");
await como(null, { "x-negocio": "barberia-norte" });
prueba("…(en Norte no dice de quién es el código de la primera)", (await uno(`select quien_recomienda($1)`, [COD1])) === null
  && (await uno(`select quien_recomienda($1)`, [COD2])) === "Ana");
await como("ale");
prueba("Alejandro marca a quién invitó a regresar", !(await error(`insert into regreso_contactos (tel) values ('5511111111') on conflict (negocio_id, tel) do update set enviado_en = now()`)));
await como("beto");
prueba("Beto no ve esa marca y puede poner la suya (mismo teléfono)", (await q(`select * from regreso_contactos`)).length === 0
  && !(await error(`insert into regreso_contactos (tel) values ('5511111111')`)));

console.log("\nEL PERSONAL SOLO VE SU BARBERÍA");
for (const [quien, neg] of [["ale", 1], ["juan", 1], ["beto", 2], ["nico", 2]]) {
  await como(quien);
  const sucs = (await q(`select negocio_id from sucursales`)).map((x) => x.negocio_id);
  const vis = await uno(`select count(*)::int from visitas where sucursal_id not in (select id from sucursales where negocio_id = ${neg})`);
  const barb = await uno(`select count(*)::int from barberos where sucursal_id not in (select id from sucursales where negocio_id = ${neg})`);
  prueba(`${quien}: solo sucursales, turnos y barberos de su barbería`, sucs.length > 0 && sucs.every((n) => n === neg) && vis === 0 && barb === 0, { sucs, vis, barb });
}
await como("ale", { "x-sucursal": "todas" });
prueba("Alejandro con «todas» ve todas SUS sucursales, no las de otros", (await q(`select distinct sucursal_id from visitas`)).every((x) => x.sucursal_id === 1)
  && (await uno(`select sucursales_visibles()`)).join() === "1");
await como("ale", { "x-sucursal": "2" });
prueba("Alejandro pidiendo la sucursal de Norte se queda en la suya", (await uno(`select sucursal_actual()`)) === 1);
await como("ale");
prueba("Alejandro no ve las cuentas de Norte", (await q(`select email from perfiles`)).every((x) => ["ale@x.com", "juan@x.com"].includes(x.email)));
await como("beto");
prueba("Beto no ve las cuentas de la primera", (await q(`select email from perfiles order by 1`)).map((x) => x.email).join() === "beto@x.com,nico@x.com");
prueba("Beto ve solo su negocio", (await q(`select id from negocios`)).map((x) => x.id).join() === "2");

console.log("\nNADIE CAMBIA LO DE OTRA BARBERÍA");
await dueno();
const VIS1 = await uno(`select id from visitas where sucursal_id = 1 limit 1`);
await db.exec(`insert into opiniones (sucursal_id, visita_id, barbero_id, nombre, estrellas) values (1, ${VIS1}, 1, 'Ana', 5);
  insert into checadas (sucursal_id, barbero_id, fecha) values (1, 1, '2027-03-02');
  insert into citas (sucursal_id, fecha, hora, duracion_min, cliente_nombre, telefono, servicio_id, barbero_id) values (1, '2027-03-05', '12:00', 30, 'Eva', '5522222222', ${CORTE1}, 1)`);
const OP1 = await uno(`select id from opiniones limit 1`), CH1 = await uno(`select id from checadas limit 1`), CITA1 = await uno(`select id from citas where cliente_nombre = 'Eva'`);
await como("beto");
prueba("Directo a la tabla: no cambia servicios de otros", (await q(`update servicios set precio = 1 where id = ${CORTE1} returning id`)).length === 0);
prueba("…ni borra barberos de otros", (await q(`delete from barberos where id = 1 returning id`)).length === 0);
prueba("…ni crea gastos en otra sucursal", !!(await error(`insert into gastos (sucursal_id, concepto, monto) values (1, 'x', 1)`)));
prueba("…ni cambia cuentas de otros", (await q(`update perfiles set rol = 'admin' where email = 'juan@x.com' returning user_id`)).length === 0);
prueba("…ni cambia sucursales de otros", (await q(`update sucursales set nombre = 'Hackeada' where id = 1 returning id`)).length === 0);
prueba("Funciones del panel con un número de otra barbería: moderar opinión", (await error(`select moderar_opinion(${OP1}, false, 'x')`))?.includes("otra barbería"));
prueba("…aprobar checada", (await error(`select aprobar_checada(${CH1})`))?.includes("otra barbería"));
prueba("…corregir checada de un barbero ajeno", (await error(`select corregir_checada(1, '2027-03-02', '10:00', null, false, null)`))?.includes("otra barbería"));
prueba("…cambiar el turno de un barbero ajeno", (await error(`select guardar_turno(1, false, '[]')`))?.includes("otra barbería"));
prueba("…mover una cita ajena", !!(await error(`select mover_cita(${CITA1}, '2027-03-06', '12:00', 1, true)`)));
prueba("…pasar a la fila una cita ajena", !!(await error(`select llegada_cita(${CITA1})`)));
prueba("…agendar en un servicio ajeno", !!(await error(`select agendar_cita_staff('X', '5533333333', ${CORTE1}, 1, '2027-03-05', '15:00', true)`)));
prueba("…cerrar citas vencidas no toca las de otros", (await reloj("2027-03-09 11:00"), await uno(`select cerrar_citas_vencidas()`)) === 0);
await reloj("2027-03-03 11:00");
prueba("Beto no puede ligar su cuenta a un barbero ajeno", (await error(`update perfiles set barbero_id = 1 where email = 'beto@x.com'`))?.includes("otra barbería"));
prueba("Beto le cambia el nombre a su barbería", (await q(`update negocios set nombre = 'Norte Barber' returning nombre`))[0]?.nombre === "Norte Barber");
prueba("…pero no su enlace (rompería sus QR)", (await error(`update negocios set slug = 'otro'`))?.includes("no se puede cambiar"));
prueba("…ni la de otros", (await q(`update negocios set nombre = 'X' where id = 1 returning id`)).length === 0);
prueba("Beto no se puede quitar el admin: es el único de SU barbería", (await error(`update perfiles set rol = 'barbero' where email = 'beto@x.com'`))?.includes("al menos un administrador"));
await dueno();
prueba("Nada de lo de la primera cambió", Number(await uno(`select precio from servicios where id = ${CORTE1}`)) === 150
  && (await uno(`select visible from opiniones where id = ${OP1}`)) === true && (await uno(`select revisada from checadas where id = ${CH1}`)) === false
  && (await uno(`select fecha::text from citas where id = ${CITA1}`)) === "2027-03-05" && (await uno(`select estado from citas where id = ${CITA1}`)) === "agendada"
  && (await uno(`select nombre from sucursales where id = 1`)) !== "Hackeada", await q(`select * from citas where id = ${CITA1}`));
await como("ale");
prueba("Alejandro sí modera su opinión", (await uno(`select moderar_opinion(${OP1}, false, 'Gracias')`)) === true);

console.log("\nNOMBRE, LOGO Y REDES DE CADA BARBERÍA");
await como("beto");
prueba("Beto pone su nombre corto, logo, Instagram y WhatsApp", (await q(`update negocios set corto = 'Norte', logo = 'https://x.supabase.co/storage/v1/object/public/sitio/n2/logo/1.png',
  instagram = 'https://www.instagram.com/norte/', whatsapp = '5512345678' returning id`)).length === 1);
prueba("…no acepta un logo que no sea https", !!(await error(`update negocios set logo = 'javascript:alert(1)'`)));
prueba("…ni un Instagram que no sea de Instagram", !!(await error(`update negocios set instagram = 'https://malo.com/x'`)));
await como(null, { "x-negocio": "barberia-norte" });
const pub = (await q(`select nombre, corto, logo, instagram, whatsapp from negocios`))[0];
prueba("Sus clientes ven su nombre, logo y redes", pub?.corto === "Norte" && pub.logo.endsWith("1.png") && pub.whatsapp === "5512345678", pub);
await como(null);
prueba("…y los de la primera barbería ven los de la primera", (await q(`select corto from negocios`))[0]?.corto === null);
await como("juan");
prueba("Un barbero no cambia los datos de la barbería", (await q(`update negocios set nombre = 'Juanes' returning id`)).length === 0);

console.log("\nSUCURSALES DENTRO DE CADA BARBERÍA");
await como("ale");
const c1 = await uno(`select crear_sucursal('Centro')`);
await como("beto");
const c2 = await uno(`select crear_sucursal('Centro')`);
prueba("Las dos barberías pueden tener una sucursal «Centro» con el mismo enlace", c1.slug === "centro" && c2.slug === "centro" && c2.negocio_id === 2, { c1, c2 });
await como(null, { "x-negocio": "barberia-norte", "x-sucursal": "centro" });
prueba("El enlace ?s=centro de Norte abre el Centro de Norte", (await uno(`select sucursal_actual()`)) === c2.id);
await como(null, { "x-sucursal": "centro" });
prueba("…y sin «x-negocio», el de la primera", (await uno(`select sucursal_actual()`)) === c1.id);

console.log("\nLÍMITES POR TELÉFONO: CUENTAN EN CADA BARBERÍA");
await dueno();
await db.exec(`update barberos set activo = true; update horario set abierto = dia <> 0, abre = '10:00', cierra = '20:00'`);
await como(null);
const e1 = await error(`select agendar_cita('Eva', '5522222222', ${CORTE1}, 1, '2027-03-08', '12:00')`);
await como(null, { "x-negocio": "barberia-norte" });
const e2 = await error(`select agendar_cita('Eva', '5522222222', ${CORTE2}, ${NICO}, '2027-03-08', '12:00')`);
prueba("Eva agenda el mismo día en las dos barberías (antes lo prohibía)", e1 === null && e2 === null, { e1, e2 });
await como("ale");
prueba("Alejandro con la sesión abierta no puede agendar en otra barbería (la guardia lo frena)",
  (await error(`select agendar_cita('Ale', '5544444444', ${CORTE2}, ${NICO}, '2027-03-09', '13:00')`))?.includes("otra barbería"));

console.log("\nREVISIÓN GENERAL");
await dueno();
const sinRls = await q(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`);
prueba("Todas las tablas tienen reglas de seguridad encendidas", sinRls.length === 0, sinRls);
const sinGuardia = await q(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'
  and c.relname not in ('perfiles', 'push_suscripciones', 'telegram_codigos', 'telegram_mensajes', 'google_codigos', 'google_vinculos', 'google_pendientes',
                      'plataforma_duenos', 'plataforma_pagos', 'plataforma_ajustes', 'plataforma_cobros', 'plataforma_bajas')
  and not exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'zz_guardia_negocio')`);
prueba("Todas las tablas de una barbería tienen la guardia", sinGuardia.length === 0, sinGuardia);
const expuestas = await q(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
  and p.proname in ('_neg_principal', '_suc_principal', '_hermanas', '_neg_de_token', '_sellos', '_nombre_de_tel', '_guardia_negocio', '_parchar')
  and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`);
prueba("Las funciones internas no se pueden llamar desde la página", expuestas.length === 0, expuestas);
try { await sql("29_negocios.sql"); prueba("29_negocios.sql se puede volver a ejecutar", true); }
catch (e) { prueba("29_negocios.sql se puede volver a ejecutar", false, e.message); }
prueba("…sin mover nada de lugar", (await uno(`select count(*)::int from sucursales where negocio_id = 2`)) === 2
  && (await uno(`select negocio_id from perfiles where email = 'nico@x.com'`)) === 2 && (await uno(`select cada from lealtad where id = 2`)) === 5);

console.log(`\n${ok} pasaron, ${fallas.length} fallaron`);
if (fallas.length) process.exit(1);
