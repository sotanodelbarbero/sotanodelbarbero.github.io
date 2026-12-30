// Datos del proyecto de Supabase (Project Settings > API).
// La clave "publishable"/"anon" es pública por diseño: la seguridad la dan las reglas RLS de schema.sql.
//
// El nombre, logo, Instagram y WhatsApp de cada barbería NO van aquí: cada admin
// los pone en su panel (Ajustes › Tu barbería) y negocio.js los carga.
// Lo de abajo solo se usa mientras carga, o si la barbería no lo ha llenado.
window.BARBERIA = {
  app: { nombre: "Software para Barberos", precio: 299 },   // nombre del producto (registro, avisos). Se cambia solo aquí. El precio que se cobra es el de Cobros; este sale mientras responde: que sean iguales.
  negocio: "",            // si este sitio es de UNA sola barbería: su enlace (ej. "sotano"). Vacío = cada una por su enlace.
  nombre: "Barbería",
  logo: "",               // vacío = logo-generico.svg
  instagram: "",
  direccion: "",          // la de cada sucursal se pone en el panel
  mapa: "",
  horario: [],            // ej. [["Lun a Vie", "10:00 – 20:00"], ["Sábado", "9:00 – 18:00"], ["Domingo", "Cerrado"]]
  whatsapp: "",
  resenas: "",            // enlace de Google para dejar reseña (cada sucursal pone el suyo en el panel)
  supabaseUrl: "https://nkqrdeklzhxyilrsvyes.supabase.co",
  supabaseKey: "sb_publishable_RulXfHHEXN0frMpsuudtnA_AtFIKNzP",
};
