// =========================================================
//  Servidor de la página en Cloudflare (ver wrangler.jsonc).
//  Los archivos (styles.css, config.js…) los entrega Cloudflare directo.
//  Aquí llegan las páginas .html y lo que no es un archivo:
//  - http:// y www.     → https://softwareparabarberos.uk (la sesión se guarda por dirección)
//  - /sotano            → /sotano/
//  - /sotano/cita.html  → la misma cita.html; negocio.js ve en la dirección de qué barbería es
//  - /                  → el registro (mientras no haya página de ventas)
// =========================================================
const SLUG = /^[a-z][a-z0-9-]{1,39}$/;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method !== "GET" && req.method !== "HEAD") return new Response("Método no permitido", { status: 405 });
    const local = /^(localhost|127\.0\.0\.1)$/.test(url.hostname);
    if (url.hostname.startsWith("www.") || (url.protocol === "http:" && !local)) {
      url.hostname = url.hostname.replace(/^www\./, "");
      if (!local) url.protocol = "https:";
      return Response.redirect(url.href, 301);
    }

    const archivo = (ruta) => env.ASSETS.fetch(new Request(new URL("/" + ruta, url), { method: req.method, headers: req.headers }));
    const partes = url.pathname.split("/").filter(Boolean);

    if (!partes.length) {
      if (url.searchParams.has("n")) return archivo("index.html");
      return Response.redirect(new URL("/registro.html", url).href, 302);
    }
    if (partes.length === 1 && /\.html$/.test(partes[0])) {
      const r = await archivo(partes[0]);
      if (r.status !== 404) return r;
    }
    if (SLUG.test(partes[0]) && partes.length <= 2) {
      // Con la diagonal al final, los estilos y enlaces de la página se buscan dentro de /sotano/
      if (partes.length === 1 && !url.pathname.endsWith("/")) { url.pathname += "/"; return Response.redirect(url.href, 301); }
      const r = await archivo(partes[1] || "index.html");
      if (r.status !== 404) return r;
    }
    const no = await archivo("404.html");
    return new Response(no.body, { status: 404, headers: no.headers });
  },
};
