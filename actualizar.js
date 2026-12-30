// Cuando se publica un cambio en la página, avisa con un botón "Actualizar" a quien la tiene abierta.
// Compara lo que este navegador cargó con lo que hay publicado ahora. Nunca recarga por su cuenta.
(() => {
  const CADA = 5 * 60000, MINIMO = 30000;
  const archivos = () => [location.href.split("#")[0], ...[...document.querySelectorAll('script[src], link[rel="stylesheet"][href]')]
    .map((x) => x.src || x.href).filter((u) => new URL(u).origin === location.origin)];
  // Cloudflare le agrega su código de estadísticas a la página al abrirla: eso no es un cambio nuestro
  const limpio = (t) => t.replace(/<!--[^>]*Cloudflare[^>]*-->|<script[^>]*cloudflareinsights[^>]*>\s*<\/script>/gi, "").replace(/\s+/g, " ");
  const leer = async (u, cache) => { const r = await fetch(u, { cache }); if (!r.ok) throw new Error(r.status); return limpio(await r.text()); };
  let base = null, ultima = 0, ocupado = false;

  // force-cache: la copia guardada, que es la que está abierta, aunque sea vieja
  const cargado = async () => new Map(await Promise.all([...new Set(archivos())].map(async (u) => [u, await leer(u, "force-cache")])));

  async function revisar() {
    if (ocupado || document.hidden || !navigator.onLine || document.getElementById("hayCambios") || Date.now() - ultima < MINIMO) return;
    ocupado = true; ultima = Date.now();
    try {
      base ||= await cargado();
      const ahora = new Map(await Promise.all([...base.keys()].map(async (u) => [u, await leer(u, "no-cache")])));
      if ([...ahora].some(([u, t]) => t !== base.get(u))) avisar(ahora);
    } catch {} finally { ocupado = false; }   // sin internet o a medio publicar: se intenta después
  }

  function avisar(ahora) {
    const d = document.createElement("div");
    d.id = "hayCambios"; d.setAttribute("role", "status");
    d.innerHTML = `<style>
      #hayCambios { position: fixed; z-index: 1200; top: calc(12px + env(safe-area-inset-top)); left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: 8px;
        box-sizing: border-box; width: max-content; max-width: calc(100vw - 24px); padding: 8px 8px 8px 16px; border-radius: 12px; border: 1px solid #cb9a5a; background: #171512; color: #f2ede4;
        font: 400 15px/1.3 system-ui, sans-serif; box-shadow: 0 10px 30px rgba(0,0,0,.45); }
      #hayCambios button { all: unset; box-sizing: border-box; cursor: pointer; min-height: 44px; display: inline-flex; align-items: center; justify-content: center; border-radius: 8px; font: inherit; }
      #hayCambios .si { padding: 0 16px; background: #cb9a5a; color: #0b0a09; font-weight: 600; }
      #hayCambios .no { width: 44px; font-size: 22px; color: #b9b2a6; }
      #hayCambios button:focus-visible { outline: 2px solid #e8c896; outline-offset: 2px; }
      @media print { #hayCambios { display: none; } }
    </style><span>Hay una versión nueva</span><button type="button" class="si">Actualizar</button><button type="button" class="no" aria-label="Ahora no">×</button>`;
    d.querySelector(".si").onclick = (e) => { e.currentTarget.textContent = "Actualizando…"; location.reload(); };
    d.querySelector(".no").onclick = () => { base = ahora; d.remove(); };   // vuelve a salir con el siguiente cambio
    document.body.append(d);
  }

  addEventListener("load", () => setTimeout(revisar, 4000));
  setInterval(revisar, CADA);
  document.addEventListener("visibilitychange", revisar);
  addEventListener("online", revisar);
})();
