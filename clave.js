// =========================================================
//  «¿Olvidaste tu contraseña?» en panel.html y dueno.html.
//  Va después de conexion.js y ANTES de crear el cliente de Supabase:
//  el enlace del correo trae sus datos en la dirección y Supabase los borra al leerlos.
//
//  1. Pide el correo y Supabase manda un enlace.
//  2. El enlace regresa a esta misma página, ya con sesión, y pide la contraseña nueva.
//  Si el enlace venció o ya se usó, lo dice y deja pedir otro.
// =========================================================
window.CLAVE = (() => {
  const h = new URLSearchParams(location.hash.slice(1));
  let recupera = h.get("type") === "recovery" && !!h.get("access_token");
  const vencido = !!h.get("error_code") || h.get("error") === "access_denied";
  if (vencido) history.replaceState(null, "", location.pathname + location.search);

  // o = { db, form, titulo, sub, correo, ocultar: [..], alListo }
  function montar(o) {
    const { db, form, titulo, sub, correo } = o;
    const original = { titulo: titulo.textContent, sub: sub.textContent };
    const crear = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; };
    const liga = crear('<button type="button" class="clave-liga">Olvidé mi contraseña</button>');
    const pedir = crear(`<form class="clave-form" hidden novalidate>
      <label for="claveCorreo">Correo</label><input id="claveCorreo" type="email" autocomplete="username" placeholder="correo@ejemplo.com">
      <button class="primary big" type="submit">Mandar enlace</button>
      <div class="error" role="alert"></div>
      <button type="button" class="clave-liga" data-volver>Volver a entrar</button></form>`);
    const nueva = crear(`<form class="clave-form" hidden novalidate>
      <input type="email" autocomplete="username" hidden>
      <label for="claveUno">Contraseña nueva</label><input id="claveUno" type="password" autocomplete="new-password">
      <label for="claveDos">Escríbela otra vez</label><input id="claveDos" type="password" autocomplete="new-password">
      <button class="primary big" type="submit">Guardar contraseña</button>
      <div class="error" role="alert"></div></form>`);
    form.append(liga); form.after(pedir, nueva);

    const ver = (cual, t, s) => {
      form.hidden = cual !== form; pedir.hidden = cual !== pedir; nueva.hidden = cual !== nueva;
      titulo.textContent = t; sub.textContent = s;
      (o.ocultar || []).forEach((el) => { el.hidden = cual !== form; });
    };
    const error = (f, t) => { f.querySelector(".error").textContent = t; };
    const verEntrar = () => { ver(form, original.titulo, original.sub); correo.focus(); };
    const verPedir = (aviso = "") => {
      ver(pedir, "Recupera tu contraseña", "Escribe el correo de tu cuenta y te mandamos un enlace para poner una nueva.");
      pedir.querySelectorAll("label, input, .primary").forEach((el) => { el.hidden = false; });
      error(pedir, aviso);
      const c = pedir.querySelector("input"); c.value = correo.value.trim() || c.value; c.focus();
    };
    liga.onclick = () => verPedir();
    pedir.querySelector("[data-volver]").onclick = verEntrar;

    pedir.addEventListener("submit", async (e) => {
      e.preventDefault();
      const c = pedir.querySelector("input"), b = pedir.querySelector(".primary"), quien = c.value.trim();
      error(pedir, "");
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(quien)) { error(pedir, "Escribe tu correo completo."); c.focus(); return; }
      b.disabled = true; b.textContent = "Mandando…";
      let mal = null;
      try { ({ error: mal } = await db.auth.resetPasswordForEmail(quien, { redirectTo: location.origin + location.pathname })); } catch (x) { mal = x; }
      b.disabled = false; b.textContent = "Mandar enlace";
      if (mal) {
        error(pedir, mal.status === 429 ? "Ya pediste uno hace poco. Espera un minuto e inténtalo otra vez."
          : mal.status ? "No se pudo mandar el correo. Inténtalo más tarde o pídele al administrador que te ponga una contraseña nueva." : "No hay conexión. Revisa tu internet e inténtalo otra vez.");
        return;
      }
      // No se dice si la cuenta existe: así nadie averigua qué correos están registrados
      ver(pedir, "Revisa tu correo", `Si ${quien} tiene una cuenta, en unos minutos le llega un enlace. Si no lo ves, busca en correo no deseado.`);
      pedir.querySelectorAll("label, input, .primary").forEach((el) => { el.hidden = true; });
      correo.value = quien;
    });

    nueva.addEventListener("submit", async (e) => {
      e.preventDefault();
      const [, a, b2] = nueva.querySelectorAll("input"), b = nueva.querySelector(".primary");
      error(nueva, "");
      if (a.value.length < 8) { error(nueva, "Usa al menos 8 caracteres."); a.focus(); return; }
      if (a.value !== b2.value) { error(nueva, "Las dos contraseñas no son iguales."); b2.focus(); return; }
      b.disabled = true; b.textContent = "Guardando…";
      let mal = null;
      try { ({ error: mal } = await db.auth.updateUser({ password: a.value })); } catch (x) { mal = x; }
      b.disabled = false; b.textContent = "Guardar contraseña";
      if (mal) {
        if (/session|jwt|expired/i.test(mal.message || "")) { recupera = false; verPedir("Ese enlace ya venció. Pide otro."); return; }
        error(nueva, /same|different/i.test(mal.message || "") ? "Escribe una contraseña distinta a la que tenías."
          : /weak|characters|pwned/i.test(mal.message || "") ? "Esa contraseña es muy fácil. Usa una más larga." : "No se pudo guardar. Revisa tu conexión e inténtalo otra vez.");
        return;
      }
      recupera = false;
      try { await db.auth.signOut({ scope: "others" }); } catch {}   // saca a quien la estuviera usando en otro celular
      a.value = b2.value = ""; ver(form, original.titulo, original.sub);
      o.alListo?.();
    });

    if (vencido) verPedir("Ese enlace ya venció o ya se usó. Pide otro.");
    return {
      // Para iniciar(): ¿hay que poner la contraseña nueva antes de dejar pasar?
      falta: (user) => {
        if (!recupera) return false;
        if (!user) { recupera = false; verPedir("Ese enlace ya venció o ya se usó. Pide otro."); return false; }
        nueva.querySelector("input").value = user.email || "";
        ver(nueva, "Pon tu contraseña nueva", `Es para la cuenta ${user.email}.`);
        nueva.querySelector("#claveUno").focus();
        return true;
      },
    };
  }
  return { montar };
})();
