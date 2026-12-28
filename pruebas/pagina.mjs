// Pruebas de 36_pagina.sql y pagina.js: el diseño de la página de cada barbería.
// Uso: cd pruebas && npm test   (no toca tu Supabase: corre en una base de datos temporal)
import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const dir = process.argv[2], db = new PGlite();
let ok = 0; const fallas = [];
const q = async (sql, p) => (await db.query(sql, p)).rows;
const uno = async (sql, p) => { const r = await q(sql, p); return r[0] ? Object.values(r[0])[0] : undefined; };
const error = async (sql, p) => { try { await q(sql, p); return null; } catch (e) { return e.message; } };
const prueba = (n, c, d = "") => { if (c) { ok++; console.log("  ✔ " + n); } else { fallas.push(n); console.log("  ✘ " + n + "  →  " + (typeof d === "string" ? d : JSON.stringify(d))); } };
const U = Object.fromEntries(["jefe", "beto", "vero", "nico"].map((n, i) => [n, `00000000-0000-0000-0000-0000000000a${i}`]));
const como = (n, slug) => db.exec(`reset role; select set_config('test.uid', '${U[n] || ""}', false); select set_config('request.headers', '${JSON.stringify(slug ? { "x-negocio": slug } : { host: "x" })}', false); set role ${U[n] ? "authenticated" : "anon"}`);
const libre = () => db.exec(`reset role; select set_config('test.uid', '', false); select set_config('request.headers', '', false)`);

const base = fs.readFileSync(new URL("./pruebas.mjs", import.meta.url), "utf8");
await db.exec(base.match(/Lo que Supabase trae de fábrica ----------\r?\nawait db\.exec\(`([\s\S]*?)`\);/)[1]);
const sql = (f) => db.exec(fs.readFileSync(path.join(dir, f), "utf8"));
for (const f of ["schema.sql", ...fs.readdirSync(dir).filter((f) => /^\d\d_.*\.sql$/.test(f)).sort()]) await sql(f);
await sql("36_pagina.sql"); prueba("El archivo se puede ejecutar dos veces", true);
await db.exec(`alter table negocios alter column pagado_hasta set default now() + interval '15 days'`);
await db.exec(`insert into auth.users (id, email) values ${Object.entries(U).map(([n, id]) => `('${id}', '${n}@x.com')`).join(",")}; select hacer_dueno('jefe@x.com')`);
const abrir = async (quien, nombre) => { await como(quien); const n = await uno(`select crear_negocio('${nombre}')`); await libre(); return n; };
await abrir("jefe", "La del Jefe"); const A = await abrir("beto", "Norte"), B = await abrir("vero", "Sur");
const slug = (n) => uno(`select slug from negocios where id = ${n.id}`), sA = await slug(A), sB = await slug(B);
const bA = await uno(`insert into barberos (nombre, sucursal_id) values ('Nico', ${A.sucursal_id}) returning id`), bB = await uno(`insert into barberos (nombre, sucursal_id) values ('Otro', ${B.sucursal_id}) returning id`);
await db.exec(`update perfiles set rol = 'barbero', negocio_id = ${A.id}, barbero_id = ${bA} where user_id = '${U.nico}'`);
const guardar = (id, p) => q(`update negocios set pagina = $1 where id = $2 returning id`, [JSON.stringify(p), id]);
const falla = (p) => error(`update negocios set pagina = $1 where id = ${A.id}`, [JSON.stringify(p)]);

console.log("\n— Guardar el diseño");
const P = { estilo: "navaja", color: "#cb9a5a", lema: "Hola", fotoPortada: `${A.sucursal_id}/pagina/123-ab.jpg`, facebook: "https://www.facebook.com/norte", tiktok: "https://www.tiktok.com/@norte" };
await como("beto"); prueba("El admin guarda el de su barbería", (await guardar(A.id, P)).length === 1);
prueba("No puede cambiar el de otra", (await guardar(B.id, P)).length === 0);
await como("nico"); prueba("Un barbero no lo cambia", (await guardar(A.id, { estilo: "cartel" })).length === 0);
await como(null, sA); prueba("El cliente lo ve en su página", (await uno(`select pagina ->> 'lema' from negocios`)) === "Hola");
prueba("El cliente no lo cambia", !!(await error(`update negocios set pagina = '{}'`)) || (await uno(`select pagina ->> 'lema' from negocios`)) === "Hola");
await como(null, sB); prueba("La otra barbería sigue como siempre", (await uno(`select pagina from negocios`)) === null);

console.log("\n— No acepta cosas raras");
await como("beto");
for (const [n, p] of [["un color que no es color", { color: "red;}body{display:none" }], ["una foto de otro sitio", { fotoPortada: "https://malo.com/a.jpg" }], ["una foto fuera de su carpeta", { fotoNosotros: "../secreto.jpg" }],
  ["un enlace javascript:", { facebook: "javascript:alert(1)" }], ["un enlace que no es de TikTok", { tiktok: "https://tiktok.com.malo.com/@a" }], ["un texto larguísimo", { nosotros: "a".repeat(701) }], ["demasiado contenido", { lema: "a".repeat(7000) }], ["una lista", [1]]])
  prueba("Rechaza " + n, /negocios_pagina_ok/.test((await falla(p)) || ""), await falla(p));
prueba("Vacío se puede (página de siempre)", (await error(`update negocios set pagina = null where id = ${A.id}`)) === null); await guardar(A.id, P);

console.log("\n— Fotos: cada quien en su carpeta");
const sube = (b, n) => error(`insert into storage.objects (bucket_id, name) values ('${b}', '${n}')`);
const borra = async (b, n) => (await q(`delete from storage.objects where bucket_id = '${b}' and name = '${n}' returning id`)).length;
await como("vero"); prueba("Vero sube a su sucursal", !(await sube("sitio", `${B.sucursal_id}/pagina/1-a.jpg`))); prueba("Vero sube su logo", !(await sube("sitio", `n${B.id}/logo/1.png`))); prueba("Vero sube fotos de cortes de su barbero", !(await sube("cortes", `${bB}/1.jpg`)));
await como("beto");
prueba("Beto no sube a la sucursal de Vero", !!(await sube("sitio", `${B.sucursal_id}/pagina/2-a.jpg`))); prueba("Ni a su logo", !!(await sube("sitio", `n${B.id}/logo/2.png`))); prueba("Ni a los cortes de sus barberos", !!(await sube("cortes", `${bB}/2.jpg`)));
prueba("Beto no borra nada de Vero", (await borra("sitio", `${B.sucursal_id}/pagina/1-a.jpg`)) + (await borra("sitio", `n${B.id}/logo/1.png`)) + (await borra("cortes", `${bB}/1.jpg`)) === 0);
prueba("Beto sube a la suya y la borra", !(await sube("sitio", `${A.sucursal_id}/pagina/1-a.jpg`)) && (await borra("sitio", `${A.sucursal_id}/pagina/1-a.jpg`)) === 1);
await como("nico"); prueba("Un barbero sube a su carpeta de cortes", !(await sube("cortes", `${bA}/1.jpg`))); prueba("Pero no a la página", !!(await sube("sitio", `${A.sucursal_id}/pagina/3-a.jpg`)));
await como(null, sA); prueba("Sin cuenta no se sube nada", !!(await sube("sitio", `${A.sucursal_id}/pagina/4-a.jpg`)));

console.log("\n— Al eliminar la barbería");
await como("jefe"); const r = await uno(`select dueno_eliminar(${A.id}, 'Norte')`);
prueba("Sus fotos de la página también se quitan", r.fotos.sitio.includes(P.fotoPortada), r); await libre();

console.log("\n— pagina.js");
const elem = () => ({ style: { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } }, dataset: {} });
const raiz = elem(), ctx = vm.createContext({ console, location: { pathname: "/panel.html", search: "" }, CustomEvent: class {}, matchMedia: () => ({ matches: false, addEventListener() {} }),
  document: { documentElement: raiz, readyState: "complete", querySelectorAll: () => [], getElementById: () => null, createElement: () => ({}), head: { append() {} }, dispatchEvent() {} } }); ctx.window = ctx;
vm.runInContext(fs.readFileSync(new URL("../pagina.js", import.meta.url), "utf8"), ctx); const G = ctx.Pagina;
const malo = G.limpiar({ estilo: "constructor", color: "#FFF", orden: ["tienda", "x", "tienda"], ocultas: ["x", "como"], fotoPortada: "http://a", facebook: "javascript:1", lema: 5 });
prueba("Limpia lo que no conoce", malo.estilo === "limpio" && malo.color === "" && malo.orden[0] === "tienda" && malo.orden.length === Object.keys(G.SECCIONES).length && String(malo.ocultas) === "como" && !malo.fotoPortada && !malo.facebook && malo.lema === "", malo);
await db.exec(`reset role`);
prueba("Lo que guarda el panel siempre pasa en la base de datos", (await uno(`select _pagina_ok($1)`, [JSON.stringify(G.limpiar({ ...P, nosotros: "ñ\"".repeat(400), lema: "x".repeat(900), aviso: "a".repeat(900), invTexto: "b".repeat(900) }))])) === true);
const sinLeer = [];
for (const fondo of Object.keys(G.FONDOS).filter((f) => f !== "auto")) for (const color of ["#cb9a5a", "#d8342a", "#7a1f24", "#1f4fd1", "#f2efe8", "#000000", "#ffffff", "#ffff00", "#808080", "#1f7a4d"]) {
  G.aplicar({ fondo, color }); const s = raiz.style, c = G.contraste;
  for (const [n, a, b, min] of [["botón", s["--accent-ink"], s["--accent"], 4.5], ["enlace", s["--tint"], s["--bg"], 4.5], ["enlace en tarjeta", s["--tint"], s["--surface"], 4.5], ["texto suave", s["--muted"], s["--bg"], 4.5], ["texto suave 2", s["--muted"], s["--surface"], 4.5]]) if (c(a, b) < min) sinLeer.push(`${fondo} ${color} ${n} ${c(a, b).toFixed(2)}`);
}
prueba("Con cualquier fondo y color, todo se lee", !sinLeer.length, sinLeer);
G.aplicar(null); prueba("Sin diseño no cambia ningún color", !Object.keys(raiz.style).some((k) => k.startsWith("--")));

console.log(`\n${ok} pruebas bien, ${fallas.length} mal`); if (fallas.length) process.exit(1);
