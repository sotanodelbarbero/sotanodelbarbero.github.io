// =========================================================
//  Función "avisos": manda notificaciones al celular de los barberos.
//
//  La llama la base de datos cuando se agenda, cancela o mueve una cita
//  (ver supabase/15_notificaciones.sql), cada 10 minutos para los
//  recordatorios a clientes (16_recordatorios.sql), cuando hay una promo
//  propuesta para un día flojo (18_promos.sql, aviso al administrador), y el panel para
//  «Activar avisos», «Probar» y los avisos de retraso a clientes (20_retrasos.sql),
//  y cada 5 minutos el «¿Ya terminaste?» a los barberos (21_automatico.sql).
//  También avisa al administrador de pedidos, pagos y opiniones (26_en_linea.sql).
//
//  Cómo instalarla (una sola vez, después de ejecutar 15_notificaciones.sql):
//  Supabase → Edge Functions → Deploy a new function → Via Editor,
//  nombre: avisos, pega este archivo completo y dale Deploy. DESPUÉS, en
//  la función → pestaña Details, apaga «Verify JWT with legacy secret»
//  (o «Enforce JWT verification») y guarda: la función revisa por su
//  cuenta quién la llama.
//
//  No hay que configurar llaves: la primera vez crea sus propias llaves de
//  notificación y las guarda en la base de datos (en el esquema privado).
// =========================================================
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const responder = (cuerpo, estado = 200) =>
  new Response(JSON.stringify(cuerpo), { status: estado, headers: { ...CORS, "Content-Type": "application/json" } });
const ZONA = "America/Mexico_City";

// ---- WEBPUSH:INICIO ---- (Web Push estándar con WebCrypto: RFC 8291 y RFC 8292)
const te = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const desdeB64u = (s) => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const unir = (...partes) => {
  const out = new Uint8Array(partes.reduce((a, p) => a + p.length, 0));
  let i = 0; for (const p of partes) { out.set(p, i); i += p.length; }
  return out;
};
async function hmac(llave, datos) {
  const k = await crypto.subtle.importKey("raw", llave, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, datos));
}

// Llaves VAPID (las que identifican a la barbería ante Google, Apple y Mozilla)
async function crearVapid() {
  const par = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", par.privateKey);
  return JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d });
}
const vapidPublica = (jwk) => b64u(unir(new Uint8Array([4]), desdeB64u(jwk.x), desdeB64u(jwk.y)));

async function firmaVapid(jwk, endpoint, contacto) {
  const llave = await crypto.subtle.importKey("jwk", { ...jwk, ext: true }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const cab = b64u(te.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const cuerpo = b64u(te.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contacto })));
  const firma = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, llave, te.encode(cab + "." + cuerpo));
  return `vapid t=${cab}.${cuerpo}.${b64u(firma)}, k=${vapidPublica(jwk)}`;
}

// Cifra el mensaje para un celular (aes128gcm, RFC 8291). opciones.sal / opciones.efimera solo para pruebas.
async function cifrar(mensaje, p256dh, authSecreto, opciones = {}) {
  const uaPub = desdeB64u(p256dh), auth = desdeB64u(authSecreto);
  const efimera = opciones.efimera || await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPub = new Uint8Array(await crypto.subtle.exportKey("raw", efimera.publicKey));
  const uaLlave = await crypto.subtle.importKey("raw", uaPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const compartido = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaLlave }, efimera.privateKey, 256));
  const sal = opciones.sal || crypto.getRandomValues(new Uint8Array(16));

  const prkClave = await hmac(auth, compartido);
  const ikm = (await hmac(prkClave, unir(te.encode("WebPush: info\0"), uaPub, asPub, new Uint8Array([1])))).slice(0, 32);
  const prk = await hmac(sal, ikm);
  const cek = (await hmac(prk, unir(te.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, unir(te.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);

  const llaveAes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const texto = unir(typeof mensaje === "string" ? te.encode(mensaje) : mensaje, new Uint8Array([2]));
  const cifrado = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, llaveAes, texto));
  const rs = new Uint8Array([0, 0, 16, 0]);   // 4096
  return unir(sal, rs, new Uint8Array([asPub.length]), asPub, cifrado);
}

// Manda un aviso. Devuelve el código HTTP del servicio de notificaciones (201 = enviado; 404/410 = ya no existe)
async function enviarPush(sus, mensaje, jwk, contacto) {
  const cuerpo = await cifrar(JSON.stringify(mensaje), sus.p256dh, sus.auth);
  const r = await fetch(sus.endpoint, {
    method: "POST",
    headers: {
      Authorization: await firmaVapid(jwk, sus.endpoint, contacto),
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: "86400",
      Urgency: "high",
    },
    body: cuerpo,
  });
  await r.body?.cancel();
  return r.status;
}
// ---- WEBPUSH:FIN ----

const fechaBonita = (f, h) => {
  const d = new Date(`${f}T12:00:00Z`);
  const dia = d.toLocaleDateString("es-MX", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  return `${dia} ${String(h || "").slice(0, 5)}`.trim();
};
const hoyLocal = () => new Intl.DateTimeFormat("en-CA", { timeZone: ZONA }).format(new Date());
const cuando = (f, h) => {
  const hoy = hoyLocal();
  const manana = new Date(Date.parse(hoy + "T12:00:00Z") + 864e5).toISOString().slice(0, 10);
  const hh = String(h || "").slice(0, 5);
  return f === hoy ? `hoy ${hh}` : f === manana ? `mañana ${hh}` : fechaBonita(f, h);
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return responder({ error: "Método no permitido" }, 405);

  try {
    const sb = createClient(Deno.env.get("SUPABASE_URL"), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const cuerpo = await req.json().catch(() => ({}));

    // Llaves VAPID: se crean solas la primera vez
    const { data: guardada, error: eV } = await sb.rpc("ajuste_privado", { p_clave: "vapid_jwk" });
    if (eV) return responder({ error: "Falta ejecutar 15_notificaciones.sql en Supabase." }, 500);
    let jwkTexto = guardada;
    if (!jwkTexto) {
      const { data, error } = await sb.rpc("crear_ajuste_privado", { p_clave: "vapid_jwk", p_valor: await crearVapid() });
      if (error) return responder({ error: "No se pudieron crear las llaves: " + error.message }, 500);
      jwkTexto = data;
    }
    const jwk = JSON.parse(jwkTexto);

    // La página, las barberías y sus sucursales (32_funciones.sql)
    const { data: app, error: eA } = await sb.rpc("datos_funciones");
    if (eA || !app?.sitio) return responder({ error: "Falta ejecutar 32_funciones.sql en Supabase." }, 500);
    const contacto = app.sitio, PANEL = app.sitio + "/panel.html", sucs = app.sucursales;
    const negocioDe = (sucId) => app.negocios.find((n) => n.id === sucs.find((s) => s.id === sucId)?.negocio_id);
    // La cita se abre en la página de SU barbería
    const urlCita = (c) => `${app.sitio}/${negocioDe(c.sucursal_id)?.slug}/cita.html?c=${c.token}`;
    // El personal de una barbería: a nadie de otra le llega un aviso que no es suyo
    const personalDe = async (sucId) => {
      const n = negocioDe(sucId);
      if (!n) return [];
      const { data } = await sb.from("perfiles").select("user_id,rol,barbero_id").eq("negocio_id", n.id).not("rol", "is", null);
      return data || [];
    };
    const adminsDe = async (sucId) => (await personalDe(sucId)).filter((p) => p.rol === "admin").map((p) => p.user_id);
    const celularesDe = async (usuarios) =>
      usuarios.length ? (await sb.from("push_suscripciones").select("*").in("user_id", usuarios)).data || [] : [];
    const nombresDe = async (tabla, ids, campos = "id,nombre") => {
      const unicos = [...new Set(ids.filter((x) => x != null))];
      return unicos.length ? (await sb.from(tabla).select(campos).in("id", unicos)).data || [] : [];
    };

    // Con una sola sucursal no se menciona; con varias, el aviso dice cuál
    const enSuc = (id) => {
      const s = sucs.find((x) => x.id === id);
      return s && sucs.filter((x) => x.negocio_id === s.negocio_id).length > 1 ? ` · ${s.nombre}` : "";
    };
    const panelDe = (id, extra = "") => PANEL + (id ? `?suc=${id}${extra ? "&" + extra : ""}` : extra ? "?" + extra : "");

    // Manda a una lista de suscripciones y borra las que ya no existen
    async function mandar(subs, mensaje, tabla = "push_suscripciones") {
      let enviados = 0, fallidos = 0;
      await Promise.all(subs.map(async (s) => {
        try {
          const st = await enviarPush(s, mensaje, jwk, contacto);
          if (st >= 200 && st < 300) enviados++;
          else {
            fallidos++;
            if (st === 404 || st === 410) await sb.from(tabla).delete().eq("id", s.id);
            else console.log("aviso rechazado", st, new URL(s.endpoint).host);
          }
        } catch (e) { fallidos++; console.log("aviso falló", String(e)); }
      }));
      return { enviados, fallidos };
    }

    // ---------- Llamada de la base de datos (una cita cambió) ----------
    const secreto = req.headers.get("x-avisos-secreto");
    if (secreto) {
      const { data: bueno } = await sb.rpc("ajuste_privado", { p_clave: "avisos_secreto" });
      if (!bueno || secreto !== bueno) return responder({ error: "No autorizado" }, 401);

      // ----- Recordatorios a clientes: ~24 h antes y 2 h antes de su cita -----
      if (cuerpo.tipo === "recordatorios") {
        const hoy = hoyLocal(), pasado = new Date(Date.parse(hoy + "T12:00:00Z") + 2 * 864e5).toISOString().slice(0, 10);
        const { data: lista, error: eL } = await sb.from("citas")
          .select("*,cita_push(*)")
          .eq("estado", "agendada").eq("aviso_celular", true).gte("fecha", hoy).lte("fecha", pasado);
        if (eL) return responder({ error: eL.message }, 500);
        const [servs, barbs] = await Promise.all([
          nombresDe("servicios", (lista || []).map((c) => c.servicio_id)), nombresDe("barberos", (lista || []).map((c) => c.barbero_id)),
        ]);
        let enviados = 0, fallidos = 0, revisadas = 0;
        for (const c of lista || []) {
          const subs = c.cita_push || [];
          if (!subs.length || !negocioDe(c.sucursal_id)?.vigente) continue;   // sin plan, su página no abre
          // México no cambia de horario desde 2022: la hora de la cita es UTC−6
          const faltan = (Date.parse(`${c.fecha}T${String(c.hora).slice(0, 5)}:00-06:00`) - Date.now()) / 60000;
          if (faltan <= 0) continue;
          const serv = servs?.find((x) => x.id === c.servicio_id)?.nombre || "tu servicio";
          const con = barbs?.find((x) => x.id === c.barbero_id)?.nombre;
          const url = urlCita(c);
          let mensaje = null, marca = null;
          if (!c.aviso2_en && faltan <= 130) {
            mensaje = { title: `Tu cita es a las ${String(c.hora).slice(0, 5)}`, body: `${serv}${con ? " con " + con : ""}${enSuc(c.sucursal_id)}. Te esperamos; si ya no puedes venir, cancélala aquí.`, tag: `recordatorio-${c.id}`, url };
            marca = { aviso2_en: new Date().toISOString(), aviso24_en: c.aviso24_en || new Date().toISOString() };
          } else if (!c.aviso24_en && faltan > 130 && faltan <= 24 * 60 + 10) {
            mensaje = { title: `Recordatorio: ${cuando(c.fecha, c.hora)}`, body: `Tienes cita para ${serv}${con ? " con " + con : ""}${enSuc(c.sucursal_id)}. Toca para confirmar tu asistencia o cancelar.`, tag: `recordatorio-${c.id}`, url };
            marca = { aviso24_en: new Date().toISOString() };
          }
          if (!mensaje) continue;
          revisadas++;
          const r = await mandar(subs, mensaje, "cita_push");
          enviados += r.enviados; fallidos += r.fallidos;
          await sb.from("citas").update(marca).eq("id", c.id);   // aunque falle, no se reintenta cada 10 minutos
        }
        return responder({ ok: true, revisadas, enviados, fallidos });
      }

      // ----- «¿Ya terminaste?»: cliente que lleva en la silla más de lo que dura su servicio + 10 min -----
      if (cuerpo.tipo === "pendientes") {
        const { data: lista, error: eL } = await sb.from("visitas")
          .select("*")
          .eq("estado", "atendiendo").eq("fecha", hoyLocal()).is("aviso_cobro_en", null).not("atendido_en", "is", null);
        if (eL) return responder({ error: eL.message.includes("aviso_cobro_en") ? "Falta ejecutar 21_automatico.sql en Supabase." : eL.message }, 500);
        const servs = await nombresDe("servicios", (lista || []).map((v) => v.servicio_id), "id,nombre,duracion_min");
        let enviados = 0, fallidos = 0, revisadas = 0;
        for (const v of lista || []) {
          const s = servs?.find((x) => x.id === v.servicio_id);
          const min = Math.round((Date.now() - Date.parse(v.atendido_en)) / 60000);
          if (min < (s?.duracion_min || 30) + 10) continue;
          // Al barbero de ese cliente; si no tiene cuenta (o no hay barbero), a los administradores
          const perfiles = await personalDe(v.sucursal_id);
          let usuarios = perfiles.filter((p) => v.barbero_id != null && p.barbero_id === v.barbero_id).map((p) => p.user_id);
          if (!usuarios.length) usuarios = perfiles.filter((p) => p.rol === "admin").map((p) => p.user_id);
          await sb.from("visitas").update({ aviso_cobro_en: new Date().toISOString() }).eq("id", v.id);   // una sola vez
          revisadas++;
          if (!usuarios.length) continue;
          const r = await mandar(await celularesDe(usuarios), {
            title: `¿Ya terminaste con ${String(v.cliente_nombre).split(" ")[0]}?`,
            body: `Lleva ${min} min en la silla (${s?.nombre || "servicio"}). En 5 min se cobra solo, en efectivo y sin propina. Si pagó con tarjeta o dejó propina, toca para cobrarle bien.`,
            tag: `cobro-${v.id}`, url: `${panelDe(v.sucursal_id, `cobrar=${v.id}`)}#hoy`,
          });
          enviados += r.enviados; fallidos += r.fallidos;
        }
        return responder({ ok: true, revisadas, enviados, fallidos });
      }

      // ----- Promo propuesta para un día flojo: aviso a los administradores -----
      if (cuerpo.tipo === "promo") {
        const ids = (cuerpo.promos || []).map(Number).filter(Boolean);
        const { data: lista } = await sb.from("promos").select("*").in("id", ids.length ? ids : [0]).eq("estado", "propuesta");
        if (!lista?.length) return responder({ ok: true, nada: "sin propuestas" });
        let total = { enviados: 0, fallidos: 0 };
        for (const pr of lista) {
          if (!negocioDe(pr.sucursal_id)?.vigente) continue;
          const desc = pr.tipo === "porcentaje" ? `${Number(pr.valor)}% de descuento` : `$${Number(pr.valor)} de descuento`;
          const horas = pr.hora_ini ? ` de ${String(pr.hora_ini).slice(0, 5)} a ${String(pr.hora_fin).slice(0, 5)}` : " todo el día";
          const r = await mandar(await celularesDe(await adminsDe(pr.sucursal_id)), {
            title: `💡 Día flojo: ${fechaBonita(pr.fecha, "")}${enSuc(pr.sucursal_id)}`,
            body: `Propuesta: ${desc} ${pr.texto}${horas}. ${pr.motivo || ""} Toca para aceptarla o cambiarla.`.trim(),
            tag: `promo-${pr.id}`, url: `${panelDe(pr.sucursal_id)}#inicio`,
          });
          total.enviados += r.enviados; total.fallidos += r.fallidos;
        }
        return responder({ ok: true, ...total });
      }

      // ----- Pedidos, pagos y opiniones de la página (26_en_linea.sql): a los administradores -----
      if (cuerpo.tipo === "sitio") {
        const TABLA = { pedido: "pedidos", transferencia: "pagos", pago: "pagos", opinion: "opiniones" }[cuerpo.que];
        if (!TABLA) return responder({ ok: true, nada: "aviso desconocido" });
        const { data: x } = await sb.from(TABLA).select("*").eq("id", Number(cuerpo.id)).maybeSingle();
        const usuarios = x ? await adminsDe(x.sucursal_id) : [];
        if (!x || !usuarios.length) return responder({ ok: true, nada: "sin datos o sin administradores" });
        const $$ = (n) => "$" + Number(n).toLocaleString("es-MX");
        const [title, body, tab] = {
          pedido: () => [`Pedido nuevo de ${$$(x.total)}`, `${x.cliente_nombre}, pedido ${x.id}`, "productos"],
          transferencia: () => [`Revisa una transferencia de ${$$(x.monto)}`, `${x.cliente_nombre}: ${x.concepto}${x.referencia ? `. Referencia ${x.referencia}` : ""}`, "sitio"],
          pago: () => [`Pagaron ${$$(x.monto)} con tarjeta`, `${x.cliente_nombre}: ${x.concepto}${x.nota ? `. ${x.nota}` : ""}`, "sitio"],
          opinion: () => [`Opinión nueva: ${x.estrellas} de 5 estrellas`, `${x.nombre}${x.comentario ? `: ${x.comentario.slice(0, 120)}` : ""}`, "sitio"],
        }[cuerpo.que]();
        const r = await mandar(await celularesDe(usuarios), { title: title + enSuc(x.sucursal_id), body, tag: `${cuerpo.que}-${x.id}`, url: `${panelDe(x.sucursal_id)}#${tab}` });
        return responder({ ok: true, ...r });
      }

      const { data: c } = await sb.from("citas").select("*").eq("id", Number(cuerpo.cita)).maybeSingle();
      if (!c) return responder({ ok: true, nada: "cita no encontrada" });
      const [perfiles, { data: serv }] = await Promise.all([
        personalDe(c.sucursal_id),
        sb.from("servicios").select("nombre").eq("id", c.servicio_id).maybeSingle(),
      ]);
      const barberos = await nombresDe("barberos", [c.barbero_id, cuerpo.antes?.barbero_id, ...perfiles.map((p) => p.barbero_id)], "id,nombre,sucursal_id");
      const nomBarbero = (id) => barberos?.find((b) => b.id === id)?.nombre || "cualquier barbero";
      // A quién: el barbero de la cita; si es «cualquiera», todo el equipo de ESA sucursal (y los
      // administradores). Nunca a quien hizo el cambio.
      const deAqui = (p) => p.rol === "admin" || (barberos?.find((b) => b.id === p.barbero_id)?.sucursal_id ?? c.sucursal_id) === c.sucursal_id;
      const usuariosDe = (barberoId) => perfiles
        .filter((p) => (barberoId == null ? deAqui(p) : p.barbero_id === barberoId) && p.user_id !== cuerpo.actor)
        .map((p) => p.user_id);
      const detalle = `${c.cliente_nombre} · ${serv?.nombre || "Servicio"} (${c.duracion_min} min)${enSuc(c.sucursal_id)}`;
      const url = `${panelDe(c.sucursal_id)}#citas`;
      const envios = [];   // [usuarios, mensaje]

      if (cuerpo.tipo === "nueva") {
        envios.push([usuariosDe(c.barbero_id), {
          title: `Nueva cita · ${cuando(c.fecha, c.hora)}`,
          body: detalle + (c.barbero_id == null ? " · cualquier barbero" : ""), tag: `cita-${c.id}`, url }]);
      } else if (cuerpo.tipo === "cancelada") {
        envios.push([usuariosDe(c.barbero_id), {
          title: `Cita cancelada · ${cuando(c.fecha, c.hora)}`,
          body: detalle, tag: `cita-${c.id}`, url }]);
      } else if (cuerpo.tipo === "movida") {
        const a = cuerpo.antes || {};
        const antesBarbero = a.barbero_id ?? null;
        const cambioBarbero = antesBarbero !== (c.barbero_id ?? null);
        const antesTxt = cuando(a.fecha, a.hora);
        if (cambioBarbero) {
          envios.push([usuariosDe(c.barbero_id), {
            title: c.barbero_id == null ? `Cita para cualquier barbero · ${cuando(c.fecha, c.hora)}` : `Te pasaron una cita · ${cuando(c.fecha, c.hora)}`,
            body: detalle, tag: `cita-${c.id}`, url }]);
          if (antesBarbero != null) {
            const ya = new Set(envios[0][0]);
            envios.push([usuariosDe(antesBarbero).filter((u) => !ya.has(u)), {
              title: `Ya no es tuya: cita de ${antesTxt}`,
              body: `${c.cliente_nombre} pasó con ${nomBarbero(c.barbero_id)}`, tag: `cita-${c.id}`, url }]);
          }
        } else {
          envios.push([usuariosDe(c.barbero_id), {
            title: `Cita movida · ahora ${cuando(c.fecha, c.hora)}`,
            body: `${detalle} · antes ${antesTxt}`, tag: `cita-${c.id}`, url }]);
        }
      }

      let total = { enviados: 0, fallidos: 0 };
      for (const [usuarios, mensaje] of envios) {
        if (!usuarios.length) continue;
        const r = await mandar(await celularesDe(usuarios), mensaje);
        total.enviados += r.enviados; total.fallidos += r.fallidos;
      }
      return responder({ ok: true, ...total });
    }

    // La llave pública de avisos (para que el celular del cliente se suscriba). Es pública por diseño.
    if (cuerpo.accion === "clave_publica") return responder({ clave: vapidPublica(jwk) });

    // ---------- Llamada del panel (alguien del equipo con sesión) ----------
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: sesion } = await sb.auth.getUser(token);
    const yo = sesion?.user;
    if (!yo) return responder({ error: "Tu sesión expiró. Vuelve a entrar al panel." }, 401);
    const { data: perfil } = await sb.from("perfiles").select("rol,barbero_id,negocio_id").eq("user_id", yo.id).maybeSingle();
    if (!perfil?.rol || !perfil.negocio_id) return responder({ error: "Solo el personal puede activar avisos." }, 403);

    if (cuerpo.accion === "clave") return responder({ clave: vapidPublica(jwk) });

    if (cuerpo.accion === "prueba") {
      let q = sb.from("push_suscripciones").select("*").eq("user_id", yo.id);
      if (cuerpo.endpoint) q = q.eq("endpoint", cuerpo.endpoint);
      const { data: subs } = await q;
      if (!subs?.length) return responder({ error: "Este celular no tiene los avisos activados." }, 400);
      const r = await mandar(subs, { title: "¡Avisos activados! ✂️", body: "Así te llegará cada cita nueva, cancelada o movida.", tag: "prueba", url: PANEL });
      return responder(r);
    }
    // ----- Retraso por culpa de la barbería: aviso al celular de los clientes de esas citas -----
    // cuerpo.citas = [{ id, minutos }]. Solo citas de hoy, todavía apartadas. Para no molestar,
    // a una misma cita solo se le vuelve a avisar si el retraso creció 10 minutos o más.
    if (cuerpo.accion === "retraso") {
      const pedidas = (Array.isArray(cuerpo.citas) ? cuerpo.citas : []).slice(0, 30)
        .map((x) => ({ id: Number(x?.id), minutos: Math.round(Number(x?.minutos)) }))
        .filter((x) => x.id > 0 && x.minutos >= 5 && x.minutos <= 240);
      if (!pedidas.length) return responder({ ok: true, enviados: 0, avisadas: 0 });
      const { data: lista, error: eL } = await sb.from("citas")
        .select("id,fecha,hora,token,barbero_id,sucursal_id,estado,retraso_min,cita_push(*)")
        .in("id", pedidas.map((x) => x.id)).eq("fecha", hoyLocal()).eq("estado", "agendada");
      if (eL) return responder({ error: eL.message.includes("retraso_min") ? "Falta ejecutar 20_retrasos.sql en Supabase." : eL.message }, 500);
      let enviados = 0, fallidos = 0, avisadas = 0;
      for (const c of lista || []) {
        if (negocioDe(c.sucursal_id)?.id !== perfil.negocio_id) continue;   // cita de otra barbería
        // Un barbero solo avisa de sus citas (o de las de «cualquier barbero»)
        if (perfil.rol !== "admin" && c.barbero_id != null && c.barbero_id !== perfil.barbero_id) continue;
        const min = pedidas.find((x) => x.id === c.id).minutos;
        if (c.retraso_min != null && min < c.retraso_min + 10) continue;
        const hh = String(c.hora).slice(0, 5), [h, m] = hh.split(":").map(Number), t = h * 60 + m + min;
        const nueva = `${String(Math.floor(t / 60) % 24).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
        await sb.from("citas").update({ retraso_min: min, retraso_en: new Date().toISOString() }).eq("id", c.id);
        avisadas++;
        const subs = c.cita_push || [];
        if (!subs.length) continue;
        const r = await mandar(subs, {
          title: `Vamos unos ${min} min atrasados 🙏`,
          body: `Una disculpa: tu cita de las ${hh} empezaría cerca de las ${nueva}. Si prefieres otro horario, toca aquí.`,
          tag: `retraso-${c.id}`, url: urlCita(c),
        }, "cita_push");
        enviados += r.enviados; fallidos += r.fallidos;
      }
      return responder({ ok: true, avisadas, enviados, fallidos });
    }
    return responder({ error: "Acción desconocida" }, 400);
  } catch (e) {
    return responder({ error: String(e?.message || e) }, 500);
  }
});
