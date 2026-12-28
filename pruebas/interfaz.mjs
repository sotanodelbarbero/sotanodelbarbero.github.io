// Regresiones de concurrencia con el código real de las páginas y respuestas controladas.
// No usa el proyecto de Supabase ni hace compras o reservas reales.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const raiz = new URL("../", import.meta.url);
const leer = (f) => fs.readFileSync(new URL(f, raiz), "utf8");
let ok = 0;
async function prueba(nombre, fn) { await fn(); ok++; console.log("  ✔ " + nombre); }
const tramo = (texto, inicio, fin) => {
  const a = texto.indexOf(inicio), b = texto.indexOf(fin, a);
  assert.ok(a >= 0 && b > a, `No se encontró el bloque ${inicio}`);
  return texto.slice(a, b);
};
const pendiente = () => { let resolver; const promise = new Promise((r) => { resolver = r; }); return { promise, resolver }; };
const elemento = () => ({ innerHTML: "", textContent: "", disabled: false, isConnected: true,
  classList: { contains: () => false, add() {}, remove() {}, toggle() {} },
  scrollIntoView() {}, hasChildNodes() { return !!this.innerHTML; } });
function entorno(extra = {}) {
  const elementos = new Map(), timers = new Map(); let secuencia = 0;
  return vm.createContext({ console, URL, AbortController, Request, Headers,
    $: (id) => { if (!elementos.has(id)) elementos.set(id, elemento()); return elementos.get(id); },
    document: { hidden: false }, navigator: {},
    setTimeout: (fn) => { const id = ++secuencia; timers.set(id, fn); return id; },
    clearTimeout: (id) => timers.delete(id), timers,
    ...extra });
}
const ejecutar = (c, s) => vm.runInContext(s, c);
const cita = leer("cita.html"), tienda = leer("tienda.html");

await prueba("JavaScript y scripts de todas las páginas tienen sintaxis válida", () => {
  for (const archivo of fs.readdirSync(raiz)) {
    // servidor.js es el módulo de Cloudflare: "export default" no vale en un script normal.
    if (archivo.endsWith(".js")) new vm.Script(archivo === "servidor.js" ? leer(archivo).replace("export default", "const modulo =") : leer(archivo), { filename: archivo });
    if (!archivo.endsWith(".html")) continue;
    let i = 0;
    for (const [, atributos, cuerpo] of leer(archivo).matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      const src = atributos.match(/\bsrc="([^"]+)"/i)?.[1];
      if (src && !/^https?:/.test(src)) assert.ok(fs.existsSync(new URL(src, raiz)), `${archivo}: falta ${src}`);
      if (!src && !/application\/ld\+json/i.test(atributos)) new vm.Script(cuerpo, { filename: `${archivo}:script${++i}` });
    }
  }
});

await prueba("El servidor de Cloudflare lleva cada dirección a su página", async () => {
  const servidor = (await import(new URL("servidor.js", raiz))).default;
  const env = { ASSETS: { fetch: async (r) => { const f = new URL(r.url).pathname.slice(1); return new Response(f, { status: fs.existsSync(new URL(f, raiz)) ? 200 : 404 }); } } };
  const ir = async (u) => { const r = await servidor.fetch(new Request(u), env); return [r.status, r.headers.get("location") || await r.text()]; };
  const D = "https://softwareparabarberos.uk";
  assert.deepEqual(await ir("http://softwareparabarberos.uk/panel.html?a=1"), [301, D + "/panel.html?a=1"]);
  assert.deepEqual(await ir("http://www.softwareparabarberos.uk/sotano/cita.html"), [301, D + "/sotano/cita.html"]);
  assert.deepEqual(await ir(D + "/panel.html"), [200, "panel.html"]);
  assert.deepEqual(await ir(D + "/nada.html"), [404, "404.html"]);
  assert.deepEqual(await ir(D + "/"), [302, D + "/registro.html"]);
  assert.deepEqual(await ir(D + "/sotano"), [301, D + "/sotano/"]);
  assert.deepEqual(await ir(D + "/sotano/"), [200, "index.html"]);
  assert.deepEqual(await ir(D + "/sotano/cita.html"), [200, "cita.html"]);
});

const horas = tramo(cita, "    let pedido = 0;", '    $("horas").addEventListener');
function entornoHoras() {
  const espera = pendiente();
  const c = entorno({ db: { rpc: () => espera.promise }, diasCal: {},
    hora12: (x) => x, pintarMes() {}, cambio() {} });
  ejecutar(c, 'const sel = { servicio: 1, barbero: 1, fecha: "2027-03-02", hora: null }; let mesVista;');
  ejecutar(c, horas);
  return { c, espera };
}
await prueba("Cambiar de selección invalida los horarios que lleguen tarde", async () => {
  const { c, espera } = entornoHoras();
  const vieja = ejecutar(c, "cargarHoras()");
  await ejecutar(c, "sel.fecha = null; cargarHoras()");
  espera.resolver({ data: ["10:00"] }); await vieja;
  assert.match(c.$("horas").innerHTML, /No hay días abiertos/);
});
await prueba("Buscar otro día no altera el nuevo barbero o servicio elegido", async () => {
  const { c, espera } = entornoHoras();
  c.diasCal = { siguiente: { abierto: true, fecha: "2027-03-03" } };
  const vieja = ejecutar(c, "buscarSiguiente()");
  await ejecutar(c, "sel.servicio = null; cargarHoras()");
  espera.resolver({ data: ["10:00"] }); await vieja;
  assert.equal(ejecutar(c, "sel.fecha"), "2027-03-02");
});
await prueba("Un fallo al buscar horarios permite volver a intentarlo", async () => {
  const { c, espera } = entornoHoras();
  c.diasCal = { siguiente: { abierto: true, fecha: "2027-03-03" } };
  const busqueda = ejecutar(c, "buscarSiguiente()");
  espera.resolver({ error: { message: "sin conexión" } }); await busqueda;
  assert.equal(c.$("btnSiguiente").disabled, false);
});
await prueba("Actualizar en vivo respeta la hora que el cliente acaba de elegir", async () => {
  const { c, espera } = entornoHoras();
  ejecutar(c, 'sel.hora = "10:00"');
  const consulta = ejecutar(c, "cargarHoras(true)");
  assert.equal(ejecutar(c, "sel.hora"), "10:00");
  ejecutar(c, 'sel.hora = "11:00"');
  espera.resolver({ data: ["10:00", "11:00"] }); await consulta;
  assert.equal(ejecutar(c, "sel.hora"), "11:00");
});
await prueba("Una respuesta antigua no borra ni reemplaza la cita recién abierta", async () => {
  const espera = pendiente(); let guardados = 0;
  const c = entorno({ leer: () => ({ token: "nueva" }), guardar: () => guardados++,
    SUC: { listo: Promise.resolve() }, db: { rpc: () => espera.promise },
    EnLinea: { pagoDe: async () => null }, irAlFormulario: () => { throw Error("Respuesta obsoleta aplicada"); } });
  ejecutar(c, tramo(cita, "    let consultaCita = 0;", "      guardar(\"cita\", { token: c.token, fecha: data.fecha") + "\n}");
  const vieja = ejecutar(c, "verCita()");
  await Promise.resolve();
  ejecutar(c, "++consultaCita");
  espera.resolver({ data: null }); await vieja;
  assert.equal(guardados, 0);
});
await prueba("Los pedidos con pago pendiente se vuelven a consultar", async () => {
  const datos = { numero: 1, estado: "nuevo", nombre: "Ana", items: [{ inicia: null, cantidad: 1, precio: 10, nombre: "Pomada" }], total: 10 };
  let llamadas = 0;
  const c = entorno({ rpc: async () => { llamadas++; return { data: datos }; },
    EnLinea: { pagoDe: async () => ({ estado: "pendiente" }), pago() {} }, SUC: { fijar() {} },
    cfg: {}, esc: String, peso: String, numWa: () => "", guardar() {}, leer: () => [], history: {} });
  ejecutar(c, tramo(tienda, "    const ESTADOS =", "    async function inicio()"));
  await ejecutar(c, 'verPedido("token")');
  c.$("elRef").value = "FOLIO 123";
  const [id, revisar] = [...c.timers][0]; c.timers.delete(id); await revisar();
  assert.equal(llamadas, 1, "no se repinta mientras escribe su folio");
  c.$("elRef").value = "";
  await [...c.timers.values()][0]();
  assert.equal(llamadas, 2);
});
await prueba("Volver a la tienda descarta la respuesta de un pedido en vuelo", async () => {
  const espera = pendiente();
  const c = entorno({ rpc: () => espera.promise, EnLinea: { pagoDe: async () => null } });
  ejecutar(c, tramo(tienda, "    const ESTADOS =", "    async function inicio()"));
  const vieja = ejecutar(c, 'verPedido("token")');
  ejecutar(c, "++consultaPedido");
  espera.resolver({ data: null }); await vieja;
  assert.equal(c.timers.size, 0);
});
await prueba("Al cerrar un día en vivo se descarta la hora que estaba seleccionada", async () => {
  const c = entorno({ db: { rpc: async () => ({ data: [{ fecha: "2027-03-03", abierto: true }] }) },
    hoyISO: () => "2027-03-02", sumarDias: () => "2027-04-01", pintarMes() {}, resumen() {}, cargarHoras() {} });
  ejecutar(c, 'let listo = true, diasCal = {}, mesVista; const sel = { fecha: "2027-03-02", hora: "10:00", servicio: null };');
  ejecutar(c, tramo(cita, "    async function refrescarEnVivo()", "    const enVivo ="));
  await ejecutar(c, "refrescarEnVivo()");
  assert.equal(ejecutar(c, "sel.fecha"), "2027-03-03");
  assert.equal(ejecutar(c, "sel.hora"), null);
});

await prueba("«Cómo llegar» usa el punto exacto y, si no hay, la dirección", () => {
  const de = (cfg) => { const c = vm.createContext({ window: { BARBERIA: cfg }, encodeURIComponent }); ejecutar(c, leer("llegar.js")); return c.window.Llegar; };
  const panel = entorno(); ejecutar(panel, tramo(leer("panel.html"), "  const puntoDe = (x)", "  // Usa los campos de camposPunto()"));
  const mapa = ejecutar(panel, "mapaDe({ lat: 19.04331234567, lon: -98.1981 })");
  assert.equal(JSON.stringify(ejecutar(panel, `puntoDe({ mapa: ${JSON.stringify(mapa)} })`)), '{"lat":19.043312,"lon":-98.1981}');
  const p = de({ direccion: "Calle 1", mapa });
  assert.equal(p.punto(), "19.043312,-98.1981"); assert.equal(p.google(), "https://www.google.com/maps/dir/?api=1&destination=19.043312%2C-98.1981");
  assert.match(p.waze(), /ll=19\.043312%2C-98\.1981/); assert.match(p.mapa("19.1,-98.2"), /saddr=19\.1%2C-98\.2&daddr=19\.043312%2C-98\.1981/);
  const d = de({ direccion: "Calle 1 & 2" }); assert.match(d.google(), /destination=Calle%201%20%26%202$/); assert.match(d.waze(), /q=Calle%201%20%26%202$/);
  const viejo = de({ direccion: "", mapa: "https://maps.app.goo.gl/x" }); assert.equal(viejo.google(), "https://maps.app.goo.gl/x"); assert.equal(viejo.waze(), "");
  assert.equal(de({}).hay(), false);
});

await prueba("El checador entiende coordenadas y enlaces largos de Google Maps", () => {
  const c = entorno(); ejecutar(c, tramo(leer("panel.html"), "  function coordsDe(txt) {", "  let mapaListo = null;"));
  const de = (s) => JSON.stringify(ejecutar(c, `coordsDe(${JSON.stringify(s)})`));
  assert.equal(de("19.0437, -98.1981"), '{"lat":19.0437,"lon":-98.1981}');
  assert.equal(de("https://www.google.com/maps/place/Zocalo/@19.0433,-98.1980,17z/data=!3m1!4b1!4m6!8m2!3d19.04381!4d-98.19821"), '{"lat":19.04381,"lon":-98.19821}');
  assert.equal(de("https://www.google.com/maps/@19.0433,-98.1980,17z"), '{"lat":19.0433,"lon":-98.198}');
  assert.equal(de("Av. 5 de Mayo 12, Centro, Puebla"), "null");
  assert.equal(de("https://maps.app.goo.gl/abc"), "null");
});
await prueba("Una conexión bloqueada se cancela y libera su temporizador", async () => {
  const c = entorno({ window: {}, fetch: (url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  }) });
  ejecutar(c, leer("conexion.js"));
  const consulta = c.window.conexion("https://ejemplo.invalid");
  const fallo = assert.rejects(consulta, { name: "AbortError" });
  [...c.timers.values()][0](); await fallo;
  assert.equal(c.timers.size, 0);
});
await prueba("Subir fotos y usar funciones tiene más tiempo que una consulta", async () => {
  const esperas = [];
  const c = entorno({ window: {}, fetch: async () => ({}), setTimeout: (fn, ms) => { esperas.push(ms); return 1; } });
  ejecutar(c, leer("conexion.js"));
  for (const r of ["rest/v1/citas", "storage/v1/object/cortes/a.jpg", "functions/v1/pagos"]) await c.window.conexion("https://ejemplo.invalid/" + r);
  assert.deepEqual(esperas, [20000, 90000, 90000]);
});
await prueba("Se conserva la cancelación solicitada por quien hace la consulta", async () => {
  const control = new AbortController(); let recibida;
  const c = entorno({ window: {}, fetch: async (url, { signal }) => {
    recibida = signal; control.abort(); signal.throwIfAborted();
  } });
  ejecutar(c, leer("conexion.js"));
  await assert.rejects(c.window.conexion("https://ejemplo.invalid", { signal: control.signal }), { name: "AbortError" });
  assert.equal(recibida.aborted, true);
  assert.equal(c.timers.size, 0);
});

function entornoEnLinea(rpc) {
  const c = entorno({ window: {}, navigator: { webdriver: true }, SUC: { cliente: () => ({ rpc }) },
    document: { hidden: false, createElement: elemento, head: { appendChild() {} } } });
  ejecutar(c, leer("enlinea.js"));
  return c;
}
await prueba("Una consulta fallida de opinión puede intentarse de nuevo", async () => {
  let llamadas = 0;
  const c = entornoEnLinea(async () => { llamadas++; return { error: { message: "sin conexión" } }; });
  const cont = elemento();
  await c.window.EnLinea.opinion(cont, "token");
  await c.window.EnLinea.opinion(cont, "token");
  assert.equal(llamadas, 2);
});
await prueba("Un pago consultado antes de cambiar de pantalla no reactiva la pantalla anterior", async () => {
  const espera = pendiente(); let cambios = 0;
  const c = entornoEnLinea(() => espera.promise);
  const cont = elemento();
  c.window.EnLinea.pago(cont, "viejo", { estado: "por_confirmar" }, { alCambiar: () => cambios++ });
  const consulta = [...c.timers.values()][0]();
  c.window.EnLinea.pago(cont, null, null);
  espera.resolver({ data: { estado: "pagado" } }); await consulta;
  assert.equal(cambios, 0);
  assert.equal(cont.innerHTML, "");
  assert.equal(c.timers.size, 0);
});

console.log(`\n${ok} pasaron, 0 fallaron`);
