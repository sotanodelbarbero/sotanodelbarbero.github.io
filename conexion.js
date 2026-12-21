// Límite para las consultas de Supabase. No se reintentan escrituras: una respuesta
// perdida no significa que el servidor no haya guardado el cobro, turno o pedido.
window.conexion = async (url, opciones = {}) => {
  const control = new AbortController();
  const origen = opciones.signal || (typeof Request !== "undefined" && url instanceof Request ? url.signal : null);
  const cancelar = () => control.abort(origen.reason);
  if (origen?.aborted) cancelar();
  else origen?.addEventListener("abort", cancelar, { once: true });
  // Subir fotos y las funciones (Mercado Pago, Google, Telegram) pueden tardar más con internet lento
  const espera = /\/(storage|functions)\/v1\//.test(String(url?.url || url)) ? 90000 : 20000;
  const limite = setTimeout(() => control.abort(), espera);
  try {
    return await fetch(url, { ...opciones, signal: control.signal });
  } finally {
    clearTimeout(limite);
    origen?.removeEventListener("abort", cancelar);
  }
};
