// Pruebas de 27_checador.sql: entrada y salida, turnos, retardos, faltas y correcciones.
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
const ADMIN = "00000000-0000-0000-0000-00000000000a", JUAN = "00000000-0000-0000-0000-00000000000b", PEDRO = "00000000-0000-0000-0000-00000000000c";
async function como(quien) {
  const uid = { admin: ADMIN, juan: JUAN, pedro: PEDRO }[quien] || "";
  await db.exec(`reset role; select set_config('test.uid', '${uid}', false); set role ${uid ? "authenticated" : "anon"}`);
}
const dueno = () => db.exec(`reset role; select set_config('test.uid', '', false)`);

const base = fs.readFileSync(new URL("./pruebas.mjs", import.meta.url), "utf8");
await db.exec(base.match(/Lo que Supabase trae de fábrica ----------\r?\nawait db\.exec\(`([\s\S]*?)`\);/)[1]);
const sql = (f) => db.exec(fs.readFileSync(path.join(dir, f), "utf8"));
for (const f of ["schema.sql", ...fs.readdirSync(dir).filter((f) => /^\d\d_.*\.sql$/.test(f)).sort()]) await sql(f);
await sql("27_checador.sql"); prueba("27_checador.sql se puede volver a ejecutar", true);
await sql("29_negocios.sql");
await db.exec(`
  create or replace function public.ahora_local() returns timestamp language sql stable as $$ select current_setting('test.ahora')::timestamp $$;
  create or replace function public.hoy_local() returns date language sql stable as $$ select public.ahora_local()::date $$;
`);
await reloj("2027-03-02 09:55");   // martes
// 1 Juan (horario de la barbería), 2 Pedro (martes y miércoles de 2 a 8), 3 sin cuenta, 4 el dueño, que también corta
await db.exec(`
  insert into barberos (nombre) values ('Juan'), ('Pedro'), ('Sin cuenta'), ('Alejandro');
  insert into auth.users (id, email) values ('${ADMIN}', 'alejandro@x.com'), ('${JUAN}', 'juan@x.com'), ('${PEDRO}', 'pedro@x.com');
  update perfiles set rol = 'admin', barbero_id = 4 where email = 'alejandro@x.com';
  update perfiles set rol = 'barbero', barbero_id = 1 where email = 'juan@x.com';
  update perfiles set rol = 'barbero', barbero_id = 2 where email = 'pedro@x.com';
  update horario set abierto = dia <> 0, abre = '10:00', cierra = '20:00';
  update barberos set checa_desde = '2027-01-01';
  update barberos set usa_turno = true where id = 2;
  insert into barbero_turno (barbero_id, dia, entra, sale) values (2, 2, '14:00', '20:00'), (2, 3, '14:00', '20:00');
`);
const rep = async (d, h = d) => { await como("admin"); return uno(`select reporte_asistencia($1, $2)`, [d, h]); };
const de = (r, b, f) => r.find((x) => x.barbero_id === b && x.fecha === f);
const AQUI = [19.0437, -98.1981];   // el local

console.log("\nAPAGADO");
await como("juan");
prueba("Sin encender, el panel no muestra nada", (await uno(`select mi_checador()`)).activo === false && /apagado/.test(await error(`select checar('entrada')`)));
prueba("Un barbero no puede encenderlo ni ver el reporte", !!(await error(`insert into checador_config (activo) values (true)`)) && !!(await error(`select reporte_asistencia('2027-03-01', '2027-03-02')`)));
await como("admin");
prueba("Alejandro lo enciende con la ubicación del local", !(await error(`insert into checador_config (activo, lat, lon) values (true, $1, $2)`, AQUI)));
await como(null);
prueba("Un cliente no puede nada", !!(await error(`select mi_checador()`)) && !!(await error(`select checar('entrada')`)) && (await q(`select * from checadas`)).length === 0);

console.log("\nCHECAR");
await como("juan");
let m = await uno(`select mi_checador()`);
prueba("Juan ve su turno de hoy, sin la ubicación del local", m.trabaja && m.entra === "10:00:00" && m.sale === "20:00:00" && m.ubicacion === true && !("lat" in m), m);
prueba("No puede checar salida sin entrada", /Primero checa/.test(await error(`select checar('salida')`)));
m = await uno(`select checar('entrada', $1, $2, 20)`, [AQUI[0] + 0.0005, AQUI[1]]);   // unos 55 m
prueba("En el local queda bien", m.entrada && m.entrada_rev === "ok", m);
prueba("No se checa dos veces", /Ya habías/.test(await error(`select checar('entrada')`)));
prueba("Un barbero no edita sus checadas", (await q(`update checadas set entrada = null returning id`)).length === 0
  && !!(await error(`insert into checadas (sucursal_id, barbero_id, fecha) values (1, 1, '2027-03-01')`))
  && /administrador/.test(await error(`select corregir_checada(1::bigint, '2027-03-02'::date, '10:00'::time)`)));
let r = await rep("2027-03-02");
prueba("Pedro entra a las 2: todavía no va tarde", de(r, 2, "2027-03-02")?.estado === "pendiente" && de(r, 1, "2027-03-02")?.estado === "puntual", r);
prueba("No salen el que no tiene cuenta ni el administrador", r.length === 2, r);
await reloj("2027-03-02 14:11"); r = await rep("2027-03-02");
prueba("A los 11 minutos ya va tarde", de(r, 2, "2027-03-02").estado === "tarde");
await reloj("2027-03-02 14:25");
await como("pedro");
await uno(`select checar('entrada', $1, $2, 30)`, [AQUI[0] + 0.05, AQUI[1]]);   // unos 5.5 km
prueba("Cada barbero solo ve lo suyo", (await q(`select barbero_id from checadas`)).every((x) => x.barbero_id === 2));
r = await rep("2027-03-02"); let p = de(r, 2, "2027-03-02");
prueba("Llegó 25 min tarde y lejos: se guarda y queda por revisar", p.estado === "retardo" && p.retardo_min === 25 && p.entrada_rev === "lejos" && p.entrada_metros > 5000 && p.entrada_metros < 6000 && p.por_revisar, p);
prueba("No se guardan coordenadas del barbero", !(await q(`select column_name from information_schema.columns where table_name = 'checadas' and column_name in ('lat','lon')`)).length);
await uno(`select aprobar_checada($1)`, [p.id]);
prueba("Alejandro dice «está bien»", de(await rep("2027-03-02"), 2, "2027-03-02").por_revisar === false);
await reloj("2027-03-02 20:05"); await como("juan"); await uno(`select checar('salida')`);
r = await rep("2027-03-02"); let j = de(r, 1, "2027-03-02");
prueba("Salida sin GPS: se guarda por revisar y cuenta sus horas", j.salida_rev === "sin_ubicacion" && j.por_revisar && j.minutos === 610 && j.antes_min === 0, j);

console.log("\nTOLERANCIA, FALTAS Y PERMISOS");
await reloj("2027-03-03 10:10"); await como("juan"); await uno(`select checar('entrada', $1, $2, 5000)`, [AQUI[0] + 0.02, AQUI[1]]);
r = await rep("2027-03-03"); j = de(r, 1, "2027-03-03");
prueba("10 minutos justos no es retardo; un GPS muy impreciso no se toma como lejos", j.estado === "puntual" && j.entrada_rev === "sin_ubicacion", j);
await reloj("2027-03-03 17:00"); await como("juan"); await uno(`select checar('salida', $1, $2, 10)`, AQUI);
prueba("Se fue 3 horas antes", de(await rep("2027-03-03"), 1, "2027-03-03").antes_min === 180);
await reloj("2027-03-04 09:00"); r = await rep("2027-03-02", "2027-03-04");
prueba("Pedro faltó el miércoles; el jueves no le toca", de(r, 2, "2027-03-03")?.estado === "falta" && !de(r, 2, "2027-03-04"), r);
prueba("El día sin salida se nota", de(r, 2, "2027-03-02").sin_salida === true);
await dueno();
prueba("La tarea de la noche guarda la falta una sola vez", (await uno(`select _cerrar_asistencia()`)) === 1 && (await uno(`select _cerrar_asistencia()`)) === 0);
await q(`delete from barbero_turno where barbero_id = 2`);
prueba("Cambiar el turno no borra la falta pasada", de(await rep("2027-03-03"), 2, "2027-03-03")?.estado === "falta");
await dueno();
await db.exec(`
  insert into bloqueos (sucursal_id, fecha_ini, fecha_fin, barbero_id, motivo) values (1, '2027-03-04', '2027-03-04', 1, 'Vacaciones');
  insert into bloqueos (sucursal_id, fecha_ini, fecha_fin, hora_ini, hora_fin, barbero_id, motivo) values (1, '2027-03-05', '2027-03-05', '09:00', '12:00', 1, 'Doctor');
  insert into horario_especial (sucursal_id, fecha, abierto) values (1, '2027-03-06', false);`);
await reloj("2027-03-08 09:00"); r = await rep("2027-03-04", "2027-03-07");
prueba("Vacaciones, festivo y domingo no son falta; el día sin checar sí", !de(r, 1, "2027-03-04") && !de(r, 1, "2027-03-06") && !de(r, 1, "2027-03-07") && de(r, 1, "2027-03-05")?.estado === "falta", r);
prueba("Con permiso en la mañana, entra al terminar el permiso", de(r, 1, "2027-03-05")?.debe_entrar === "12:00:00", r);
prueba("Antes de encenderlo no hay faltas", (await rep("2027-02-01", "2027-03-01")).length === 0);

console.log("\nCORRECCIONES");
await como("admin");
prueba("La salida no puede ir antes de la entrada", /después/.test(await error(`select corregir_checada(1::bigint, '2027-03-05'::date, '12:00'::time, '11:00'::time)`)));
prueba("Ni se corrige un día que no llega", /todavía no llega/.test(await error(`select corregir_checada(1::bigint, '2027-03-20'::date, '12:00'::time)`)));
await uno(`select corregir_checada(1::bigint, '2027-03-05'::date, '12:05'::time, '20:00'::time, false, 'Se le olvidó')`);
j = de(await rep("2027-03-05"), 1, "2027-03-05");
prueba("Alejandro captura una checada olvidada", j.estado === "puntual" && j.minutos === 475 && j.corregida && j.nota === "Se le olvidó" && !j.por_revisar, j);
await uno(`select corregir_checada(2::bigint, '2027-03-03'::date, null, null, true, 'Enfermo')`);
prueba("Y justifica una falta", de(await rep("2027-03-03"), 2, "2027-03-03").estado === "justificada");
const antes = await uno(`select entrada::text from checadas where barbero_id = 1 and fecha = '2027-03-03'`);
await uno(`select corregir_checada(1::bigint, '2027-03-03'::date, '10:10'::time, '18:00'::time)`);
j = de(await rep("2027-03-03"), 1, "2027-03-03");
prueba("Corregir solo la salida no toca la entrada", (await uno(`select entrada::text from checadas where barbero_id = 1 and fecha = '2027-03-03'`)) === antes && j.entrada_rev === "sin_ubicacion" && j.salida_rev === null && j.minutos === 470, j);
const cam = await q(`select antes->>'salida' as antes, por from checadas_cambios order by id desc limit 1`);
prueba("Queda guardado cómo estaba y quién lo cambió", !!cam[0].antes && cam[0].por === ADMIN, cam);
await como("juan");
prueba("Los barberos no ven los cambios ni los ajustes", (await q(`select * from checadas_cambios`)).length === 0 && (await q(`select * from checador_config`)).length === 0);

console.log("\nSUCURSALES");
await como("admin");
const s2 = (await uno(`select crear_sucursal('Centro')`)).id;
await db.exec(`select set_config('request.headers', '{"x-sucursal":"${s2}"}', false)`);
prueba("La otra sucursal no ve estas checadas y empieza apagada", (await rep("2027-03-01", "2027-03-08")).length === 0 && (await q(`select * from checador_config`)).length === 0 && (await q(`select * from checadas`)).length === 0);
await db.exec(`select set_config('request.headers', '', false)`);
await como("admin"); await q(`update checador_config set activo = false`); await como("juan");
prueba("Se puede apagar", (await uno(`select mi_checador()`)).activo === false);

console.log(`\n${ok} pasaron, ${fallas.length} fallaron`);
if (fallas.length) { console.log("Fallaron:\n - " + fallas.join("\n - ")); process.exit(1); }
