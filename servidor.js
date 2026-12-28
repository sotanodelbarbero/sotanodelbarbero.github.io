// =========================================================
//  Servidor de la página en Cloudflare (ver wrangler.jsonc).
//  Los archivos (cita.html, styles.css…) los entrega Cloudflare directo.
//  Aquí solo llega lo que no es un archivo:
//  - /sotano            → /sotano/
//  - /sotano/cita.html  → la misma cita.html; negocio.js ve en la dirección de qué barbería es
//  - /                  → el registro (mientras no haya página de ventas)
// =========================================================
const SLUG = /^[a-z][a-z0-9-]{1,39}$/;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method !== "GET" && req.method !== "HEAD") return new Response("Método no permitido", { status: 405 });
    if (url.hostname.startsWith("www.")) { url.hostname = url.hostname.slice(4); return Response.redirect(url.href, 301); }

    const archivo = (ruta) => env.ASSETS.fetch(new Request(new URL("/" + ruta, url), { method: req.method, headers: req.headers }));
    const partes = url.pathname.split("/").filter(Boolean);

    if (!partes.length) {
      if (url.searchParams.has("n")) return archivo("index.html");
      return Response.redirect(new URL("/registro.html", url).href, 302);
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
