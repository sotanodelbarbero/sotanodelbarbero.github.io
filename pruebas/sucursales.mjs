// Pruebas de 24_sucursales.sql: una barbería que YA tiene datos, se actualiza y abre otra sucursal.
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
// Como si llegara una petición de la página: quién es y qué sucursal pide (null = sin cabecera x-sucursal)
async function como(quien, suc = null) {
  const uid = { admin: ADMIN, juan: JUAN, luis: LUIS }[quien] || "";
  await db.exec(`reset role; select set_config('test.uid', '${uid}', false);
    select set_config('request.headers', '${JSON.stringify(suc == null ? { host: "x" } : { "x-sucursal": String(suc) }).replace(/'/g, "''")}', false);
    set role ${uid ? "authenticated" : "anon"}`);
}
const dueno = () => db.exec(`reset role; select set_config('test.uid', '', false); select set_config('request.headers', '', false)`);
const ADMIN = "00000000-0000-0000-0000-00000000000a", JUAN = "00000000-0000-0000-0000-00000000000b", LUIS = "00000000-0000-0000-0000-00000000000c";

// Lo que Supabase trae de fábrica: el mismo bloque de pruebas.mjs
const base = fs.readFileSync(new URL("./pruebas.mjs", import.meta.url), "utf8");
await db.exec(base.match(/Lo que Supabase trae de fábrica ----------\r?\nawait db\.exec\(`([\s\S]*?)`\);/)[1]);
const sql = (f) => db.exec(fs.readFileSync(path.join(dir, f), "utf8"));
const archivos = ["schema.sql", ...fs.readdirSync(dir).filter((f) => /^\d\d_.*\.sql$/.test(f)).sort()];
for (const f of archivos.filter((f) => f < "24" || f === "schema.sql")) await sql(f);
await db.exec(`
  create or replace function public.ahora_local() returns timestamp language sql stable as $$ select current_setting('test.ahora')::timestamp $$;
  create or replace function public.hoy_local() returns date language sql stable as $$ select public.ahora_local()::date $$;
  alter table visitas alter column fecha set default public.hoy_local();
`);

// ---------- Una barbería con historia, ANTES de actualizar ----------
await reloj("2026-11-17 11:00");   // martes
await db.exec(`
  insert into barberos (nombre) values ('Juan');
  insert into auth.users (id, email) values ('${ADMIN}', 'alejandro@x.com'), ('${JUAN}', 'juan@x.com'), ('${LUIS}', 'luis@x.com');
  update perfiles set rol = 'admin' where email = 'alejandro@x.com';
  update perfiles set rol = 'barbero', barbero_id = 1 where email = 'juan@x.com';
`);
const CORTE = await uno(`select id from servicios where nombre = 'Corte'`);
await q(`select registrar_turno('Ana', '5511111111', $1)`, [CORTE]);
await db.exec(`update visitas set estado = 'cobrado', barbero_id = 1, monto = 150, metodo_pago = 'efectivo' where turno = 1;
  insert into cortes (fecha, fondo_inicial) values ('2026-11-16', 500);
  insert into horario_especial (fecha, abierto) values ('2026-12-25', false);
  insert into gastos (concepto, monto) values ('Luz', 300)`);
const antes = await uno(`select row_to_json(v) from visitas v where turno = 1`);

console.log("\nACTUALIZAR UNA BARBERÍA CON DATOS");
await sql("24_sucursales.sql");
const despues = await uno(`select row_to_json(v) from visitas v where turno = 1`);
prueba("Lo que ya existía queda en la principal, sin cambiar nada más", despues.sucursal_id === 1 && JSON.stringify({ ...antes, sucursal_id: 1 }) === JSON.stringify(despues), despues);
for (const t of ["servicios", "barberos", "cortes", "gastos", "horario", "horario_especial", "productos"])
  prueba(`${t}: todo en la principal`, (await uno(`select count(*)::int from ${t} where sucursal_id is distinct from 1`)) === 0);
prueba("Nadie recibió avisos por la actualización", (await uno(`select count(*)::int from net.llamadas`)) === 0);

console.log("\nABRIR UNA SUCURSAL");
await como("juan");
prueba("Un barbero no puede abrir sucursales", (await error(`select crear_sucursal('Norte')`))?.includes("administrador"));
await como(null);
prueba("Un visitante tampoco", (await error(`select crear_sucursal('Norte')`))?.includes("permission denied"));
await como("admin");
let s = await uno(`select crear_sucursal('Centro Histórico', 'Av. Juárez 1', '55 1234 5678')`);
const DOS = s.id;
prueba("Alejandro abre «Centro Histórico» con su enlace", s.slug === "centro-historico" && s.whatsapp === "5512345678", s);
const oculta = await uno(`select crear_sucursal('En obra', p_copiar => false, p_activa => false)`);
await como(null, oculta.id);
prueba("Una sucursal que aún no abre no la ve el cliente", (await q(`select 1 from sucursales where id = $1`, [oculta.id])).length === 0 && (await uno(`select sucursal_actual()`)) === 1);
await como("admin", oculta.id);
prueba("…pero Alejandro ya la puede preparar", (await uno(`select sucursal_actual()`)) === oculta.id);
await dueno(); await db.exec(`delete from horario where sucursal_id = ${oculta.id}; delete from sucursales where id = ${oculta.id}`); await como("admin");
prueba("No deja repetir el nombre", (await error(`select crear_sucursal('centro histórico')`))?.includes("Ya hay"));
prueba("No acepta un mapa que no sea https", !!(await error(`select crear_sucursal('Mala', null, null, 'javascript:alert(1)')`)));
prueba("La principal no se puede ocultar", (await error(`update sucursales set activa = false where id = 1`))?.includes("principal"));

await como("admin", DOS);
const serv2 = await q(`select * from servicios order by orden`);
prueba("Trae copia de los 5 servicios y ve solo los suyos", serv2.length === 5 && serv2.every((x) => x.sucursal_id === DOS), serv2);
const CORTE2 = serv2.find((x) => x.nombre === "Corte").id;
prueba("Trae los productos con existencias en 0", (await q(`select * from productos`)).every((x) => x.existencias === 0 && x.sucursal_id === DOS));
prueba("Trae el horario de la semana", (await q(`select * from horario`)).length === 7);
prueba("Empieza sin barberos, sin fila y sin gastos", (await q(`select 1 from barberos`)).length + (await q(`select 1 from visitas`)).length + (await q(`select 1 from gastos`)).length === 0);

await q(`update servicios set precio = 200 where id = $1`, [CORTE2]);
await q(`insert into barberos (nombre) values ('Luis'), ('Memo')`);
const [LUISB, MEMOB] = (await q(`select id from barberos order by id`)).map((x) => x.id);
prueba("Los barberos nuevos quedan en la sucursal que se está viendo", (await uno(`select sucursal_id from barberos where id = $1`, [LUISB])) === DOS);
await q(`update perfiles set rol = 'barbero', barbero_id = $1 where user_id = $2`, [LUISB, LUIS]);
await como("admin", 1);
prueba("Cambiar un precio no toca a la otra sucursal", Number(await uno(`select precio from servicios where id = $1`, [CORTE])) === 150);
prueba("En la principal solo sale Juan", (await q(`select nombre from barberos`)).map((x) => x.nombre).join() === "Juan");
prueba("Panel viejo (sin cabecera) = la principal", await (async () => { await como("admin"); return (await q(`select nombre from barberos`)).length === 1; })());
await como("admin", "todas");
prueba("Con «todas» Alejandro ve los 3 barberos (respaldo y reportes juntos)", (await q(`select 1 from barberos`)).length === 3);

console.log("\nCLIENTES: cada página en su sucursal");
await como(null, DOS);
prueba("Ve los precios de esa sucursal", Number(await uno(`select precio from servicios where nombre = 'Corte'`)) === 200 && (await q(`select 1 from servicios`)).length === 5);
prueba("Ve los barberos de esa sucursal", (await uno(`select barberos_publicos()`)).map((x) => x.nombre).join() === "Luis,Memo");
await como(null, "centro-historico");
prueba("También con el nombre corto del enlace (?s=centro-historico)", (await uno(`select barberos_publicos()`)).length === 2);
prueba("Ve las sucursales", (await q(`select nombre from sucursales`)).length === 2);
prueba("Cabecera inventada → la principal, sin error", await (async () => { for (const h of ["999", "todas", "no-existe", "x' or 1=1", "1; drop", "-1"]) { await como(null, h); if ((await uno(`select barberos_publicos()`)).length !== 1) return false; } return true; })());
await como(null, DOS);
const t2 = await uno(`select registrar_turno('Beto', '5522222222', $1)`, [CORTE2]);
prueba("La fila de la segunda empieza en el turno 1 aunque la otra ya lleve turnos", t2.turno === 1, t2);
const e2 = await uno(`select estado_turno($1)`, [t2.token]);
prueba("Su turno dice en qué sucursal es", e2.sucursal.nombre === "Centro Histórico" && e2.antes === 0, e2);
prueba("La cola es por sucursal", (await uno(`select cola_publica()`)).esperando === 1);
await como(null, 1);
prueba("…la principal sigue sin nadie esperando", (await uno(`select cola_publica()`)).esperando === 0);
prueba("El servicio manda: con la cabecera de otra, el turno queda donde se ofrece el servicio", (await uno(`select registrar_turno('Caro', '5533333333', $1)`, [CORTE2])).turno === 2);
prueba("No se agenda con un barbero de otra sucursal", (await error(`select agendar_cita('Dani', '5544444444', $1, $2, '2026-11-18', '12:00')`, [CORTE, LUISB]))?.includes("no está disponible"));

const c1 = await uno(`select agendar_cita('Dani', '5544444444', $1, null, '2026-11-18', '12:00')`, [CORTE]);
prueba("En la principal (1 barbero) las 12:00 ya no están", !(await uno(`select horarios_disponibles('2026-11-18', $1)`, [CORTE])).includes("12:00"));
prueba("…en la otra sí", (await uno(`select horarios_disponibles('2026-11-18', $1)`, [CORTE2])).includes("12:00"));
prueba("El mismo cliente no aparta en las dos el mismo día", (await error(`select agendar_cita('Dani', '5544444444', $1, null, '2026-11-18', '16:00')`, [CORTE2]))?.includes("ese día"));
prueba("La cita dice su sucursal", (await uno(`select estado_cita($1)`, [c1.token])).sucursal.id === 1);

console.log("\nBARBEROS: encerrados en su sucursal");
await como("luis", 1);   // Luis miente y pide la principal
prueba("Luis pide la principal → sigue viendo solo la suya", (await q(`select distinct sucursal_id from visitas`)).every((x) => x.sucursal_id === DOS) && (await q(`select 1 from servicios where sucursal_id = 1`)).length === 0);
prueba("…ni pidiendo «todas»", await (async () => { await como("luis", "todas"); return (await q(`select 1 from barberos where sucursal_id = 1`)).length === 0; })());
await dueno(); const idC1 = await uno(`select id from citas where token = $1`, [c1.token]);
await como("luis", DOS);
prueba("No ve las citas de la otra", (await q(`select 1 from citas`)).length === 0);
prueba("No puede moverlas", !!(await error(`select mover_cita($1, '2026-11-19', '12:00', null)`, [idC1])));
prueba("No puede marcar que llegaron", !!(await error(`select llegada_cita($1)`, [idC1])));
prueba("No puede agendar en la otra", !!(await error(`select agendar_cita_staff('Eva', '5555555555', $1, null, '2026-11-19', '12:00')`, [CORTE])));
prueba("No puede vender en la otra", !!(await error(`insert into ventas_productos (sucursal_id, producto_id, cantidad, precio_unit, metodo_pago) values (1, 1, 1, 180, 'efectivo')`)));
prueba("Atiende a su cliente", (await q(`update visitas set estado = 'atendiendo', barbero_id = $1 where turno = 1 returning id`, [LUISB])).length === 1);
await como("juan");
prueba("Juan no ve la fila de Luis", (await q(`select cliente_nombre from visitas`)).map((x) => x.cliente_nombre).join() === "Ana");

console.log("\nADMIN: caja, horario y calendario por sucursal");
await como("admin", DOS);
prueba("La cita no admite un barbero de otra sucursal ni forzando", (await error(`select agendar_cita_staff('Eva', '5555555555', $1, 1, '2026-11-19', '12:00', true)`, [CORTE2]))?.includes("otra sucursal"));
await q(`insert into cortes (fecha, fondo_inicial) values ('2026-11-16', 800) on conflict (sucursal_id, fecha) do update set fondo_inicial = excluded.fondo_inicial`);
prueba("Cada sucursal tiene su corte del mismo día", Number(await uno(`select fondo_inicial from cortes where fecha = '2026-11-16'`)) === 800);
await q(`insert into horario_especial (fecha, abierto) values ('2026-11-19', false) on conflict (sucursal_id, fecha) do update set abierto = false`);
await q(`insert into bloqueos (fecha_ini, fecha_fin, motivo) values ('2026-11-20', '2026-11-20', 'Pintura')`);
await q(`update horario set abre = '12:00' where dia = 6`);
await q(`insert into promos (fecha, estado, origen) values ('2026-11-18', 'aceptada', 'manual')`);
prueba("guardar_turno_dias no acepta barberos de otra", !!(await error(`select guardar_turno_dias(array['2026-11-18']::date[], '[{"barbero_id":1,"trabaja":false}]')`)));
await como(null, 1);
const cal = async () => Object.fromEntries((await uno(`select calendario_publico('2026-11-18', '2026-11-21')`)).map((x) => [x.fecha, x]));
let k = await cal();
prueba("Cerrar o bloquear en una no cierra la otra", k["2026-11-19"].abierto && k["2026-11-20"].abierto && k["2026-11-21"].abre === "10:00" && (await uno(`select dias_cerrados('2026-11-18','2026-11-21')`)).length === 0, k);
prueba("La promo solo sale donde es", (await uno(`select promos_publicas()`)).length === 0);
await como(null, DOS); k = await cal();
prueba("…y en la suya sí aplica", !k["2026-11-19"].abierto && !k["2026-11-20"].abierto && k["2026-11-21"].abre === "12:00" && (await uno(`select promos_publicas()`)).length === 1, k);
await como("admin", 1);
prueba("En la principal sigue el fondo de 500", Number(await uno(`select fondo_inicial from cortes where fecha = '2026-11-16'`)) === 500);
await q(`select guardar_turno_dias(array['2026-11-18']::date[], '[{"barbero_id":1,"trabaja":true,"entra":"10:00","sale":"15:00"}]')`);
await como("admin", DOS); await q(`select guardar_turno_dias(array['2026-11-18']::date[], null)`);
await como("admin", 1);
prueba("Restablecer un día en una no borra el turno de la otra", (await q(`select 1 from barbero_turno_dia`)).length === 1);

console.log("\nCLIENTES Y SELLOS: compartidos");
await como("admin", DOS);
const ana = await uno(`select registrar_visita('Ana', '5511111111', $1)`, [CORTE2]);
await q(`update visitas set estado = 'cobrado', barbero_id = $1, monto = 200, metodo_pago = 'tarjeta' where turno = $2`, [LUISB, ana]);
prueba("Ana junta 2 sellos: uno en cada sucursal", (await uno(`select sellos_telefono('5511111111')`)).progreso === 2);
const r = (await q(`select * from clientes_resumen where telefono = '5511111111'`))[0];
prueba("Alejandro ve su historia completa desde cualquiera", Number(r.visitas) === 2 && Number(r.gastado) === 350, r);
await como("juan");
prueba("Juan no ve lo que gastó en la otra", Number((await q(`select * from clientes_resumen where telefono = '5511111111'`))[0].visitas) === 1);
await como(null, 1);
prueba("Un visitante no ve clientes", !!(await error(`select * from clientes_resumen`)) && !!(await error(`select * from _visitas_clientes()`)));

console.log("\nLA FILA CAMINA SOLA");
await dueno(); await q(`update visitas set estado = 'cancelado' where estado in ('espera','atendiendo')`);
await como(null, 1); await q(`select registrar_turno('Uno', '5560000001', $1)`, [CORTE]);
await como(null, DOS); await q(`select registrar_turno('Dos', '5560000002', $1)`, [CORTE2]); await q(`select registrar_turno('Tres', '5560000003', $1)`, [CORTE2]);
await dueno(); await q(`select _automatizar_fila()`);
const silla = Object.fromEntries((await q(`select cliente_nombre, barbero_id, sucursal_id from visitas where estado = 'atendiendo'`)).map((x) => [x.cliente_nombre, x.barbero_id]));
prueba("Cada quien pasa con un barbero de SU sucursal", silla.Uno === 1 && silla.Dos === LUISB && silla.Tres === MEMOB, silla);

console.log("\nOCULTAR UNA SUCURSAL");
await como("admin", DOS); await q(`update sucursales set activa = false where id = $1`, [DOS]);
prueba("Alejandro la sigue viendo en el panel", (await q(`select 1 from barberos`)).length === 2);
await como(null, DOS);
prueba("Los clientes ya no la ven", (await q(`select 1 from sucursales`)).length === 1 && (await uno(`select barberos_publicos()`)).map((x) => x.nombre).join() === "Juan");
prueba("…ni pueden agendar o tomar turno ahí", !!(await error(`select agendar_cita('Fer', '5577777777', $1, null, '2026-11-18', '13:00')`, [CORTE2])) && !!(await error(`select registrar_visita('Fer', null, $1)`, [CORTE2])));

console.log(`\n${ok} pasaron, ${fallas.length} fallaron`);
if (fallas.length) { console.log("Fallaron:\n - " + fallas.join("\n - ")); process.exit(1); }
