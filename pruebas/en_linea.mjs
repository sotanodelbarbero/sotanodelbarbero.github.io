// Pruebas de 26_en_linea.sql: anticipos, tienda, opiniones, galería y visitas.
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
const ADMIN = "00000000-0000-0000-0000-00000000000a", JUAN = "00000000-0000-0000-0000-00000000000b";
async function como(quien) {
  const uid = { admin: ADMIN, juan: JUAN }[quien] || "";
  await db.exec(`reset role; select set_config('test.uid', '${uid}', false); set role ${uid ? "authenticated" : "anon"}`);
}
const dueno = () => db.exec(`reset role; select set_config('test.uid', '', false)`);

const base = fs.readFileSync(new URL("./pruebas.mjs", import.meta.url), "utf8");
await db.exec(base.match(/Lo que Supabase trae de fábrica ----------\r?\nawait db\.exec\(`([\s\S]*?)`\);/)[1]);
const sql = (f) => db.exec(fs.readFileSync(path.join(dir, f), "utf8"));
for (const f of ["schema.sql", ...fs.readdirSync(dir).filter((f) => /^\d\d_.*\.sql$/.test(f)).sort()]) await sql(f);
await sql("26_en_linea.sql"); prueba("26_en_linea.sql se puede volver a ejecutar", true);
await sql("28_estabilidad.sql");
await sql("28_estabilidad.sql"); prueba("28_estabilidad.sql se puede volver a ejecutar", true);
await sql("29_negocios.sql");
await db.exec(`
  select set_config('test.ahora', '2027-01-04 09:00', false);   -- los barberos guardan desde qué día checan
  create or replace function public.ahora_local() returns timestamp language sql stable as $$ select current_setting('test.ahora')::timestamp $$;
  create or replace function public.hoy_local() returns date language sql stable as $$ select public.ahora_local()::date $$;
  alter table visitas alter column fecha set default public.hoy_local();
  insert into barberos (nombre) values ('Juan'), ('Pedro');
  insert into auth.users (id, email) values ('${ADMIN}', 'alejandro@x.com'), ('${JUAN}', 'juan@x.com');
  update perfiles set rol = 'admin' where email = 'alejandro@x.com';
  update perfiles set rol = 'barbero', barbero_id = 1 where email = 'juan@x.com';
`);
await reloj("2027-03-02 09:00");   // martes
const CORTE = await uno(`select id from servicios where nombre = 'Corte'`);
const PRECIO = Number(await uno(`select precio from servicios where id = $1`, [CORTE]));
const agendar = (tel, fecha, hora, b = null) => uno(`select agendar_cita('Ana López', $1, $2, $3, $4, $5)`, [tel, CORTE, b, fecha, hora]);
const pago = (token) => uno(`select pago_publico($1)`, [token]);

console.log("\nSIN ENCENDER NADA");
await como(null);
const c0 = await agendar("5511111110", "2027-03-03", "11:00", 1);
prueba("Agendar sigue igual y no pide pago", (await pago(c0.token)) === null);
prueba("La tienda está cerrada", (await uno(`select tienda_publica()`)).activa === false && /cerrada/.test(await error(`select crear_pedido('Ana', '5511111110', '[{"id":1,"cantidad":1}]')`)));

console.log("\nANTICIPOS");
await como("juan");
prueba("Un barbero no puede cambiar los cobros", !!(await error(`insert into cobros_config (modo, tarjeta) values ('total', true)`)));
await como("admin");
prueba("No se puede pedir anticipo sin una forma de pago", !!(await error(`insert into cobros_config (modo) values ('anticipo')`)));
prueba("Ni transferencia sin CLABE", !!(await error(`insert into cobros_config (transferencia) values (true)`)));
prueba("Alejandro pide 50 % con tarjeta o transferencia", !(await error(`insert into cobros_config (modo, tarjeta, transferencia, titular, clabe) values ('anticipo', true, true, 'Alejandro', '012345678901234567')`)));
await como(null);
const c1 = await agendar("5511111111", "2027-03-03", "12:00", 1);
let p1 = await pago(c1.token);
prueba("La cita nueva pide la mitad y muestra la cuenta", p1?.estado === "pendiente" && Number(p1.monto) === Math.ceil(PRECIO / 2) && p1.tipo === "anticipo" && p1.cuenta.clabe === "012345678901234567", p1);
prueba("El cliente no lee la tabla de pagos ni la configuración", (await q(`select * from pagos`)).length === 0 && (await q(`select * from cobros_config`)).length === 0);
prueba("El cliente no puede marcarse como pagado", !!(await error(`select pago_mercadopago($1, 'x', 'approved', 9999)`, [p1.clave])) && !!(await error(`select resolver_pago($1, 'recibido')`, [p1.clave])));
await como("juan");
prueba("Un barbero tampoco", !!(await error(`select resolver_pago($1, 'recibido')`, [p1.clave])) && (await q(`update pagos set estado = 'pagado' returning id`)).length === 0);
await como("admin");
const staff = await uno(`select agendar_cita_staff('Luis', '5522222222', $1, 2, '2027-03-03', '12:00')`, [CORTE]);
prueba("Las citas del panel no piden anticipo", (await uno(`select count(*)::int from pagos where cita_id = $1`, [staff])) === 0);

await dueno();
prueba("Un pago incompleto no cuenta", (await uno(`select pago_mercadopago($1, 'MP1', 'approved', 1)`, [p1.clave])) === false && (await pago(c1.token)).estado === "pendiente");
await uno(`select pago_mercadopago($1, 'MP1', 'approved', $2)`, [p1.clave, p1.monto]);
p1 = await pago(c1.token);
prueba("Mercado Pago aprueba: queda pagado con tarjeta", p1.estado === "pagado" && p1.metodo === "tarjeta", p1);
const avisos = await uno(`select count(*)::int from net.llamadas where body->>'tipo' = 'sitio'`);
await uno(`select pago_mercadopago($1, 'MP1', 'approved', $2)`, [p1.clave, p1.monto]);
prueba("El mismo aviso dos veces no hace nada", (await uno(`select count(*)::int from net.llamadas where body->>'tipo' = 'sitio'`)) === avisos && (await uno(`select nota from pagos where id = $1`, [p1.clave])) === null);
await uno(`select pago_mercadopago($1, 'MP2', 'approved', $2)`, [p1.clave, p1.monto]);
prueba("Un segundo pago distinto se señala para devolverlo", /doble/.test(await uno(`select nota from pagos where id = $1`, [p1.clave])));

console.log("\nVENCIMIENTO Y TRANSFERENCIA");
await como(null);
const c2 = await agendar("5511111112", "2027-03-03", "13:00", 1), c3 = await agendar("5511111113", "2027-03-03", "14:00", 1);
prueba("El cliente avisa que transfirió", (await uno(`select avisar_transferencia($1, '987')`, [c3.token])) === true && (await pago(c3.token)).estado === "por_confirmar");
await dueno();
await db.exec(`update pagos set vence_en = now() - interval '1 hour' where estado <> 'pagado'`);
prueba("Vence solo la que no pagó", (await uno(`select _vencer_pagos()`)) === 1);
const est = (t) => uno(`select estado from citas where token = $1`, [t]);
prueba("…y se libera su lugar; la de transferencia y la pagada siguen", (await est(c2.token)) === "cancelada" && (await est(c3.token)) === "agendada" && (await est(c1.token)) === "agendada");
prueba("El pago queda como vencido, no como cancelado", (await pago(c2.token)).estado === "vencido");
await uno(`select pago_mercadopago($1, 'MP3', 'approved', 9999)`, [(await pago(c2.token)).clave]);
prueba("Si el pago llega tarde y el lugar sigue libre, se recupera la cita", (await est(c2.token)) === "agendada" && (await pago(c2.token)).estado === "pagado");
await como("admin");
await uno(`select resolver_pago($1, 'no_llego')`, [(await pago(c3.token)).clave]);
prueba("«No llegó» le vuelve a dar tiempo", (await pago(c3.token)).estado === "pendiente" && Date.parse((await pago(c3.token)).vence_en) > Date.now());
await uno(`select resolver_pago($1, 'recibido')`, [(await pago(c3.token)).clave]);
prueba("Alejandro confirma la transferencia", (await pago(c3.token)).estado === "pagado" && (await pago(c3.token)).metodo === "transferencia");
await como(null);
const c4 = await agendar("5511111114", "2027-03-03", "15:00", 1);
await uno(`select cancelar_cita($1)`, [c4.token]);
prueba("Cancelar sin haber pagado cancela el cobro", (await pago(c4.token)).estado === "cancelado");
await uno(`select cancelar_cita($1)`, [c3.token]);
prueba("Cancelar ya pagado deja el pago a la vista para devolverlo", (await pago(c3.token)).estado === "pagado");

console.log("\nLA CAJA CUADRA");
await reloj("2027-03-03 12:00");
await como("admin");
const idC1 = await uno(`select id from citas where token = $1`, [c1.token]);
await uno(`select llegada_cita($1)`, [idC1]);
const v1 = await uno(`select visita_id from citas where id = $1`, [idC1]);
await como("juan");
await q(`update visitas set estado = 'cobrado', barbero_id = 1, monto = $1, metodo_pago = 'efectivo', anticipo = 0 where id = $2`, [PRECIO, v1]);
const vis = (await q(`select anticipo::float, anticipo_metodo, monto::float from visitas where id = $1`, [v1]))[0];
prueba("Al cobrar se guarda lo que ya había pagado en línea", vis.anticipo === Number(p1.monto) && vis.anticipo_metodo === "tarjeta" && vis.monto === PRECIO, vis);
await como("admin");
prueba("Un pago ya usado en un cobro no se marca devuelto (descuadraría la caja)", /ya se usó/.test(await error(`select resolver_pago($1, 'devuelto')`, [p1.clave])));
await uno(`select resolver_pago($1, 'devuelto')`, [(await pago(c3.token)).clave]);
prueba("El de una cita cancelada sí", (await pago(c3.token)).estado === "devuelto");

console.log("\nOPINIONES");
await como(null);
prueba("Sin haber terminado no puede opinar", !!(await error(`select dejar_opinion($1, 5, 'x')`, [c2.token])));
prueba("Después de su corte sí", (await uno(`select dejar_opinion($1, 5, 'Excelente')`, [c1.token])) === true);
prueba("Seis estrellas no", !!(await error(`select dejar_opinion($1, 6)`, [c1.token])));
await uno(`select dejar_opinion($1, 4, 'Muy bien')`, [c1.token]);
let op = await uno(`select opiniones_publicas()`);
prueba("Puede corregirla y no se duplica; solo sale su primer nombre", op.total === 1 && Number(op.promedio) === 4 && op.lista[0].nombre === "Ana" && op.lista[0].barbero === "Juan", op);
await como("juan");
prueba("Un barbero no puede ocultarla", !!(await error(`select moderar_opinion(1, false, null)`)));
await como("admin");
await uno(`select moderar_opinion(1, true, '¡Gracias!')`);
await como(null);
prueba("La respuesta de la barbería se ve", (await uno(`select opiniones_publicas()`)).lista[0].respuesta === "¡Gracias!");

console.log("\nTIENDA Y CURSOS");
await como("admin");
await db.exec(`update cobros_config set tienda = true; update productos set existencias = 5, en_linea = true, activo = true where nombre = 'Pomada';
  insert into productos (nombre, precio, existencias, tipo, en_linea, inicia) values ('Curso de fade', 1500, 1, 'curso', true, '2027-04-10'), ('Curso viejo', 1000, 5, 'curso', true, '2027-01-10')`);
const POM = await uno(`select id from productos where nombre = 'Pomada'`), CUR = await uno(`select id from productos where nombre = 'Curso de fade'`);
await como(null);
const t = await uno(`select tienda_publica()`);
prueba("Se ve lo publicado, sin costo y sin cursos que ya pasaron", t.productos.length === 2 && !("costo" in t.productos[0]), t.productos);
prueba("El cliente no lee la tabla de productos", (await q(`select * from productos`)).length === 0);
const pedir = (tel, items, pagar = false) => uno(`select crear_pedido('Beto Ruiz', $1, $2, $3)`, [tel, JSON.stringify(items), pagar]);
const d1 = await pedir("5533333331", [{ id: POM, cantidad: 2 }, { id: POM, cantidad: 1 }]);
prueba("Pide 3 pomadas para pagar al recoger; el precio lo pone la base de datos", Number((await uno(`select estado_pedido($1)`, [d1.token])).total) === 540 && (await pago(d1.token)) === null);
prueba("Quedan apartadas: solo hay 2 más", (await uno(`select tienda_publica()`)).productos.find((x) => x.id === POM).disponible === 2);
prueba("No se puede pedir más de lo que hay", /suficiente/.test(await error(`select crear_pedido('Eva', '5533333332', $1)`, [JSON.stringify([{ id: POM, cantidad: 3 }])])));
prueba("Ni cantidades negativas", !!(await error(`select crear_pedido('Eva', '5533333332', $1)`, [JSON.stringify([{ id: POM, cantidad: -1 }])])));
const d2 = await pedir("5533333333", [{ id: CUR, cantidad: 1 }], true);
prueba("El curso pagado en línea pide el total", Number((await pago(d2.token)).monto) === 1500);
prueba("El curso ya no tiene lugares", !!(await error(`select crear_pedido('Eva', '5533333332', $1)`, [JSON.stringify([{ id: CUR, cantidad: 1 }])])));
prueba("Un cliente no puede marcar pedidos", !!(await error(`select mover_pedido($1, 'entregado', 'efectivo')`, [d1.numero])));
await dueno();
await uno(`select pago_mercadopago($1, 'MP9', 'approved', 1500)`, [(await pago(d2.token)).clave]);
await como("juan");
prueba("Sin decir cómo pagó no se entrega", !!(await error(`select mover_pedido($1, 'entregado')`, [d1.numero])));
await uno(`select mover_pedido($1, 'listo')`, [d1.numero]);
await uno(`select mover_pedido($1, 'entregado', 'efectivo')`, [d1.numero]);
await uno(`select mover_pedido($1, 'entregado', 'efectivo')`, [d2.numero]);
prueba("No se entrega dos veces", !!(await error(`select mover_pedido($1, 'entregado', 'efectivo')`, [d1.numero])));
await dueno();
prueba("Al entregar baja el inventario", (await uno(`select existencias from productos where id = $1`, [POM])) === 2 && (await uno(`select existencias from productos where id = $1`, [CUR])) === 0);
const vp = await q(`select producto_id, metodo_pago, cantidad from ventas_productos order by id`);
prueba("La venta entra a la caja; la pagada en línea, como tarjeta y no como efectivo", vp.length === 2 && vp[0].metodo_pago === "efectivo" && vp[0].cantidad === 3 && vp[1].metodo_pago === "tarjeta", vp);

console.log("\nPAGOS TARDÍOS SIN SOBREVENTA");
await como("admin");
await q(`update productos set existencias = 1 where id = $1`, [CUR]);
await como(null);
const tardio = await pedir("5544444441", [{ id: CUR, cantidad: 1 }], true);
await dueno();
await q(`update pagos set vence_en = now() - interval '1 hour' where pedido_id = $1`, [tardio.numero]);
await uno(`select _vencer_pagos()`);
await como(null);
const reemplazo = await pedir("5544444442", [{ id: CUR, cantidad: 1 }]);
await dueno();
await uno(`select pago_mercadopago($1, 'MP-TARDIO', 'approved', 1500)`, [(await pago(tardio.token)).clave]);
prueba("Un pago tardío se registra sin reactivar un curso que ya se llenó", (await pago(tardio.token)).estado === "pagado"
  && (await uno(`select estado from pedidos where id = $1`, [tardio.numero])) === "cancelado"
  && /devuelve/.test(await uno(`select nota from pagos where pedido_id = $1`, [tardio.numero])));
prueba("Solo queda reservado el lugar del segundo cliente", (await uno(`select sum(i.cantidad)::int from pedido_items i join pedidos d on d.id = i.pedido_id where i.producto_id = $1 and d.estado in ('nuevo','listo')`, [CUR])) === 1);
await como("admin");
await uno(`select mover_pedido($1, 'cancelado')`, [reemplazo.numero]);
await como(null);
const recuperable = await pedir("5544444443", [{ id: CUR, cantidad: 1 }], true);
await dueno();
await q(`update pagos set vence_en = now() - interval '1 hour' where pedido_id = $1`, [recuperable.numero]);
await uno(`select _vencer_pagos()`);
await uno(`select pago_mercadopago($1, 'MP-RECUPERABLE', 'approved', 1500)`, [(await pago(recuperable.token)).clave]);
prueba("Un pago tardío sí recupera el pedido cuando queda disponibilidad", (await uno(`select estado from pedidos where id = $1`, [recuperable.numero])) === "nuevo");

console.log("\nGALERÍA Y VISITAS");
await como("juan");
prueba("Un barbero no sube a la galería", !!(await error(`insert into galeria (ruta) values ('1/x.jpg')`)) && !!(await error(`insert into storage.objects (bucket_id, name) values ('sitio', '1/x.jpg')`)));
await como("admin");
prueba("Alejandro sí", !(await error(`insert into storage.objects (bucket_id, name) values ('sitio', '1/x.jpg')`)));
for (let i = 0; i < 10; i++) await q(`insert into galeria (ruta) values ($1)`, [`1/${i}.jpg`]);
prueba("La foto 11 no cabe", /10 fotos/.test(await error(`insert into galeria (ruta) values ('1/11.jpg')`)));
await como(null);
prueba("El cliente ve las 10", (await uno(`select galeria_publica()`)).length === 10);
const A = "11111111-1111-4111-8111-111111111111", B = "22222222-2222-4222-8222-222222222222";
for (const [pag, v] of [["inicio", A], ["inicio", A], ["cita", A], ["inicio", B], ["otra", B]]) await q(`select registrar_vista($1, $2)`, [pag, v]);
prueba("Un cliente no ve las estadísticas", !!(await error(`select visitas_resumen()`)));
await como("admin");
const r = await uno(`select visitas_resumen()`);
prueba("Cuenta personas, no recargas", r.hoy === 2 && r.vistas === 4 && r.paginas.inicio === 2 && r.dias.length === 14, r);

console.log(`\n${ok} pasaron, ${fallas.length} fallaron`);
if (fallas.length) { console.log("Fallaron:\n - " + fallas.join("\n - ")); process.exit(1); }
