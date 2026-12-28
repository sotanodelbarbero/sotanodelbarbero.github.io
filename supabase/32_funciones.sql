-- =========================================================
--  32 · Avisos, calendario, Telegram y pagos: cada barbería lo suyo.
--  Pegar todo en Supabase > SQL Editor > Run (después de 31_planes.sql).
--  Se puede volver a ejecutar sin problema. Si algo falla, no cambia nada.
--
--  - Las funciones (avisos, calendario, asistente, pagos) dejan de tener
--    escrito el nombre y la página de una sola barbería: los leen de aquí.
--  - Cada barbería conecta SU cuenta de Mercado Pago desde su panel, y el
--    dinero le llega a ella. Nadie puede leer esas llaves, ni el admin.
--
--  OJO: este archivo es solo para el proyecto de la app.
--  Para cambiar la dirección de la página:  select poner_sitio('https://tudominio.com');
-- =========================================================
begin;

do $$ begin
  if to_regprocedure('public._neg_vigente(bigint)') is null then
    raise exception 'Primero ejecuta 31_planes.sql y luego este.';
  end if;
end $$;

-- ---------- Direcciones ----------
-- La base de datos llama a las funciones de ESTE proyecto (15 traía las de otro)
insert into privado.ajustes (clave, valor)
select f || '_url', 'https://nkqrdeklzhxyilrsvyes.supabase.co/functions/v1/' || f
  from unnest(array['avisos', 'asistente', 'calendario']) f
on conflict (clave) do update set valor = excluded.valor;

-- La página que abren los clientes y el panel (para los enlaces de los avisos)
insert into privado.ajustes (clave, valor) values ('sitio_url', 'https://softwareparabarberos.uk')
on conflict (clave) do update set valor = excluded.valor where ajustes.valor = 'https://barebrias.github.io';   -- la de pruebas

-- Solo desde el SQL Editor
create or replace function public.poner_sitio(p_url text) returns text
language plpgsql security definer set search_path = public as $$
declare v text := rtrim(btrim(coalesce(p_url, '')), '/');
begin
  if v !~ '^https://[a-z0-9.-]+$' then raise exception 'Escribe la dirección completa, por ejemplo https://tudominio.com'; end if;
  insert into privado.ajustes (clave, valor) values ('sitio_url', v) on conflict (clave) do update set valor = excluded.valor;
  return 'listo: ' || v;
end $$;

-- Lo que las funciones necesitan para saber de qué barbería es cada cosa (solo la llave de servidor)
create or replace function public.datos_funciones() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'sitio', (select valor from privado.ajustes where clave = 'sitio_url'),
    'negocios', coalesce((select json_agg(json_build_object('id', id, 'nombre', nombre, 'corto', corto, 'slug', slug,
                                                            'vigente', public._neg_vigente(id)) order by id) from negocios), '[]'::json),
    'sucursales', coalesce((select json_agg(json_build_object('id', id, 'nombre', nombre, 'slug', slug, 'activa', activa,
                                                              'direccion', direccion, 'negocio_id', negocio_id) order by id) from sucursales), '[]'::json))
$$;

-- ---------- Mercado Pago: la cuenta de cada barbería ----------
create table if not exists privado.mp_llaves (
  negocio_id     bigint primary key references public.negocios(id) on delete cascade,
  token          text not null,     -- Access Token de producción
  firma          text not null,     -- clave secreta de Webhooks
  actualizado_en timestamptz not null default now()
);
alter table privado.mp_llaves enable row level security;
revoke all on privado.mp_llaves from public, anon, authenticated;

create or replace function public._mp_listo(p_suc bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from privado.mp_llaves k join sucursales s on s.negocio_id = k.negocio_id where s.id = p_suc)
$$;

-- Para el panel: ¿está conectada? Nunca regresa las llaves, solo cómo termina la que guardó.
create or replace function public.mercadopago_estado() returns json
language plpgsql stable security definer set search_path = public as $$
declare k privado.mp_llaves;
begin
  if public.mi_rol() is distinct from 'admin' then raise exception 'Solo el administrador' using errcode = '42501'; end if;
  select * into k from privado.mp_llaves where negocio_id = public.mi_negocio();
  return json_build_object('listo', k.negocio_id is not null, 'termina', right(k.token, 4), 'negocio_id', public.mi_negocio());
end $$;

create or replace function public.guardar_mercadopago(p_token text, p_firma text) returns json
language plpgsql security definer set search_path = public as $$
declare v_neg bigint := public.mi_negocio(); v_antes text;
begin
  if public.mi_rol() is distinct from 'admin' or v_neg is null then raise exception 'Solo el administrador' using errcode = '42501'; end if;
  if not public._neg_vigente(v_neg) then raise exception 'Tu barbería no tiene acceso: renueva tu plan para seguir' using errcode = '42501'; end if;
  p_token := btrim(coalesce(p_token, '')); p_firma := btrim(coalesce(p_firma, ''));
  if p_token !~ '^APP_USR-[A-Za-z0-9_-]{20,250}$' then raise exception 'Ese Access Token no es válido. Cópialo completo de «Credenciales de producción»; empieza con APP_USR-'; end if;
  if p_firma !~ '^[A-Za-z0-9]{32,128}$' then raise exception 'Esa clave secreta no es válida. Cópiala completa de «Webhooks»'; end if;
  select token into v_antes from privado.mp_llaves where negocio_id = v_neg;
  insert into privado.mp_llaves (negocio_id, token, firma) values (v_neg, p_token, p_firma)
  on conflict (negocio_id) do update set token = excluded.token, firma = excluded.firma, actualizado_en = now();
  -- Cambió de cuenta: los enlaces de cobro que seguían abiertos eran de la anterior
  if v_antes is distinct from p_token then
    update pagos set mp_url = null where estado = 'pendiente' and mp_url is not null
       and sucursal_id in (select id from sucursales where negocio_id = v_neg);
  end if;
  return public.mercadopago_estado();
end $$;

create or replace function public.quitar_mercadopago() returns json
language plpgsql security definer set search_path = public as $$
declare v_neg bigint := public.mi_negocio();
begin
  if public.mi_rol() is distinct from 'admin' or v_neg is null then raise exception 'Solo el administrador' using errcode = '42501'; end if;
  delete from privado.mp_llaves where negocio_id = v_neg;
  -- Sin tarjeta ni transferencia no se puede pedir pago: las citas quedarían imposibles de pagar
  update cobros_config set tarjeta = false, modo = case when transferencia then modo else 'no' end
   where tarjeta and sucursal_id in (select id from sucursales where negocio_id = v_neg);
  update pagos set mp_url = null where estado = 'pendiente' and mp_url is not null
     and sucursal_id in (select id from sucursales where negocio_id = v_neg);
  return public.mercadopago_estado();
end $$;

-- El botón «Pagar con tarjeta» solo sale si esa barbería ya conectó su cuenta
select public._parchar('public.pago_publico(uuid)',
  '''tarjeta'', c.tarjeta,', '''tarjeta'', c.tarjeta and public._mp_listo(g.sucursal_id),');

-- Solo la función «pagos» (llave de servidor)
create or replace function public._mp_llaves(p_neg bigint) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object('token', token, 'firma', firma) from privado.mp_llaves where negocio_id = p_neg
$$;
-- Lo que dice la cuenta de una barbería solo vale para los pagos de esa barbería
create or replace function public.pago_mercadopago_de(p_neg bigint, p_id bigint, p_mp text, p_estado text, p_monto numeric) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if p_neg is null or not exists (select 1 from pagos g join sucursales s on s.id = g.sucursal_id where g.id = p_id and s.negocio_id = p_neg) then
    return false;
  end if;
  return public.pago_mercadopago(p_id, p_mp, p_estado, p_monto);
end $$;

-- ---------- Google Calendar: al conectarse, solo las citas de su barbería ----------
drop function if exists public.google_encolar_futuras();
create or replace function public.google_encolar_futuras(p_neg bigint) returns void
language sql security definer set search_path = public as $$
  insert into google_pendientes (cita_id)
  select c.id from citas c join sucursales s on s.id = c.sucursal_id
   where s.negocio_id = p_neg and c.fecha >= public.hoy_local() and c.estado = 'agendada'
  on conflict (cita_id) do update set v = google_pendientes.v + 1, intentos = 0
$$;

-- «dueno» es una página de la app: ninguna barbería se puede llamar así
select public._parchar('public._slug_de(text)', '''barberia'', ''cuenta'')', '''barberia'', ''cuenta'', ''dueno'')');

-- ---------- Permisos ----------
revoke all on function public.poner_sitio(text) from public, anon, authenticated;
revoke all on function public.datos_funciones() from public, anon, authenticated;
revoke all on function public._mp_listo(bigint) from public, anon, authenticated;
revoke all on function public._mp_llaves(bigint) from public, anon, authenticated;
revoke all on function public.pago_mercadopago_de(bigint, bigint, text, text, numeric) from public, anon, authenticated;
revoke all on function public.google_encolar_futuras(bigint) from public, anon, authenticated;
revoke all on function public.mercadopago_estado() from public, anon;
revoke all on function public.guardar_mercadopago(text, text) from public, anon;
revoke all on function public.quitar_mercadopago() from public, anon;
grant execute on function public.mercadopago_estado() to authenticated;
grant execute on function public.guardar_mercadopago(text, text) to authenticated;
grant execute on function public.quitar_mercadopago() to authenticated;
do $$ begin
  revoke execute on function public.pago_mercadopago(bigint, text, text, numeric) from service_role;
  grant execute on function public.datos_funciones() to service_role;
  grant execute on function public._mp_llaves(bigint) to service_role;
  grant execute on function public.pago_mercadopago_de(bigint, bigint, text, text, numeric) to service_role;
  grant execute on function public.google_encolar_futuras(bigint) to service_role;
  -- Las que usa el bot de Telegram
  grant execute on function public.horarios_disponibles(date, bigint, bigint) to service_role;
  grant execute on function public.registrar_visita(text, text, bigint) to service_role;
  grant execute on function public._pasar_a_fila(bigint) to service_role;
  grant execute on function public.tg_agendar_cita(text, text, bigint, bigint, date, time) to service_role;
exception when undefined_object then null; end $$;

commit;

notify pgrst, 'reload schema';

-- Revisa el resultado: debe decir «listo» y la dirección de tu página
select 'listo' as funciones, (select valor from privado.ajustes where clave = 'sitio_url') as pagina;
