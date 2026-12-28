-- =========================================================
--  34 · Eliminar barberías y cuentas desde dueno.html.
--  Pegar todo en Supabase > SQL Editor > Run (después de 33_mensualidad.sql).
--  Se puede volver a ejecutar sin problema. Ejecutarlo NO elimina nada:
--  solo instala los botones.
--
--  - Solo los dueños de la plataforma pueden, y hay que escribir el nombre de
--    la barbería. No se puede deshacer.
--  - Se borra todo lo de esa barbería (citas, ventas, personal, fotos) y las
--    cuentas de su gente. Nada de otra barbería se toca.
--  - De los pagos que hizo queda un resumen, para que cuadren tus cuentas.
--  - No se puede eliminar la primera barbería (el sistema la usa de base), ni
--    una donde esté un dueño, ni una con un pago con tarjeta en revisión.
-- =========================================================
begin;

do $$ begin
  if to_regclass('public.plataforma_cobros') is null then
    raise exception 'Primero ejecuta 33_mensualidad.sql y luego este.';
  end if;
end $$;

-- ---------- Lo que queda de una barbería eliminada ----------
create table if not exists public.plataforma_bajas (
  id            bigint generated always as identity primary key,
  nombre        text not null,
  cobrado       numeric(12,2) not null default 0,
  pagos         jsonb not null default '[]',
  creado_en     timestamptz,                      -- desde cuándo estaba
  eliminado_por uuid,
  eliminado_en  timestamptz not null default now()
);
alter table public.plataforma_bajas enable row level security;
revoke all on public.plataforma_bajas from anon, authenticated;

-- La guardia deja pasar a un dueño solo mientras corre dueno_eliminar. Desde la página nadie puede poner esa marca.
select public._parchar('public._guardia_negocio()',
  'if tg_table_name = ''negocios'' and public.soy_dueno() then return coalesce(new, old); end if;',
  'if tg_table_name = ''negocios'' and public.soy_dueno() then return coalesce(new, old); end if;
  if current_setting(''barberia.eliminando'', true) = ''si'' and public.soy_dueno() then return coalesce(new, old); end if;');

-- Por qué no se puede eliminar (vacío = sí se puede)
create or replace function public._no_eliminar(p_neg bigint) returns text
language sql stable security definer set search_path = public as $$
  select case
    when p_neg = public._neg_principal() then 'Es la primera barbería y el sistema la usa de base.'
    when exists (select 1 from perfiles p join plataforma_duenos d on d.user_id = p.user_id where p.negocio_id = p_neg) then 'Aquí está la cuenta de un dueño del sistema.'
    when exists (select 1 from plataforma_cobros where negocio_id = p_neg and estado = 'pendiente' and not prueba) then 'Tiene un pago con tarjeta en revisión.'
  end
$$;

-- Borra cuentas de acceso. Lo que registraron en otra parte se queda, sin su nombre.
create or replace function public._borrar_cuentas(p_users uuid[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from plataforma_duenos where user_id = any(p_users)) then raise exception 'La cuenta de un dueño del sistema no se puede eliminar'; end if;
  update bloqueos set creado_por = null where creado_por = any(p_users);
  update gastos set creado_por = null where creado_por = any(p_users);
  update ventas_productos set creado_por = null where creado_por = any(p_users);
  update cortes set cerrado_por = null where cerrado_por = any(p_users);
  update visitas set cobrado_por = null where cobrado_por = any(p_users);
  delete from telegram_mensajes where chat_id in (select chat_id from telegram_vinculos where user_id = any(p_users));
  delete from auth.users where id = any(p_users);   -- se lleva su perfil, avisos, Google y Telegram
end $$;

-- ---------- Para dueno.html ----------
create or replace function public.dueno_detalle(p_neg bigint) returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._solo_dueno();
  return json_build_object(
    'no_eliminar', public._no_eliminar(p_neg),
    'citas', (select count(*) from citas c join sucursales s on s.id = c.sucursal_id where s.negocio_id = p_neg),
    'visitas', (select count(*) from visitas v join sucursales s on s.id = v.sucursal_id where s.negocio_id = p_neg),
    'cuentas', coalesce((select json_agg(json_build_object('id', u.id, 'correo', u.email, 'rol', p.rol, 'barbero', b.nombre, 'ultima', u.last_sign_in_at,
                  'dueno', exists (select 1 from plataforma_duenos d where d.user_id = u.id),
                  'unico', p.rol = 'admin' and not exists (select 1 from perfiles o where o.negocio_id = p_neg and o.rol = 'admin' and o.user_id <> p.user_id)) order by p.rol, u.email)
                from perfiles p join auth.users u on u.id = p.user_id left join barberos b on b.id = p.barbero_id where p.negocio_id = p_neg), '[]'::json));
end $$;

create or replace function public.dueno_bajas() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._solo_dueno();
  return json_build_object('cuantas', (select count(*) from plataforma_bajas), 'cobrado', (select coalesce(sum(cobrado), 0) from plataforma_bajas));
end $$;

-- Una sola cuenta. La barbería debe quedarse con un administrador.
create or replace function public.dueno_cuenta_eliminar(p_user uuid) returns json
language plpgsql security definer set search_path = public as $$
declare v perfiles;
begin
  perform public._solo_dueno();
  select * into v from perfiles where user_id = p_user;
  if v.user_id is null then raise exception 'Esa cuenta ya no existe'; end if;
  perform 1 from negocios where id = v.negocio_id for update;
  if v.rol = 'admin' and not exists (select 1 from perfiles where negocio_id = v.negocio_id and rol = 'admin' and user_id <> p_user) then
    raise exception 'Es el único administrador. Elimina la barbería completa o agrega otro administrador antes.';
  end if;
  perform set_config('barberia.eliminando', 'si', true);
  perform public._borrar_cuentas(array[p_user]);
  perform set_config('barberia.eliminando', '', true);
  return json_build_object('ok', true);
end $$;

-- La barbería completa. Todo o nada: si algo falla, no se borra nada. Devuelve sus fotos para que la página las quite.
create or replace function public.dueno_eliminar(p_neg bigint, p_nombre text) returns json
language plpgsql security definer set search_path = public as $$
declare n negocios; v_no text; v_suc bigint[]; v_citas bigint[]; v_users uuid[]; v_fotos json;
begin
  perform public._solo_dueno();
  select * into n from negocios where id = p_neg for update;
  if n.id is null then raise exception 'Esa barbería ya no existe'; end if;
  if lower(btrim(coalesce(p_nombre, ''))) <> lower(btrim(n.nombre)) then raise exception 'El nombre no coincide'; end if;
  v_no := public._no_eliminar(p_neg);
  if v_no is not null then raise exception 'No se puede eliminar. %', v_no; end if;

  select coalesce(array_agg(id), '{}') into v_suc from sucursales where negocio_id = p_neg;
  select coalesce(array_agg(id), '{}') into v_citas from citas where sucursal_id = any(v_suc);
  select coalesce(array_agg(user_id), '{}') into v_users from perfiles where negocio_id = p_neg;
  select json_build_object(
    'cortes', coalesce((select json_agg(f.ruta) from fotos_cortes f join barberos b on b.id = f.barbero_id where b.sucursal_id = any(v_suc)), '[]'::json),
    'sitio', coalesce((select json_agg(r) from (
        select ruta r from galeria where sucursal_id = any(v_suc)
        union all select foto from productos where sucursal_id = any(v_suc) and foto is not null
        union all select split_part(n.logo, '/object/public/sitio/', 2) where n.logo like '%/object/public/sitio/%') x), '[]'::json)) into v_fotos;

  insert into plataforma_bajas (nombre, creado_en, eliminado_por, cobrado, pagos)
  select n.nombre, n.creado_en, auth.uid(), coalesce(sum(monto), 0),
         coalesce(jsonb_agg(jsonb_build_object('fecha', creado_en, 'monto', monto, 'dias', dias, 'nota', nota) order by creado_en), '[]')
    from plataforma_pagos where negocio_id = p_neg;

  perform set_config('barberia.eliminando', 'si', true);
  delete from google_vinculos where user_id = any(v_users);
  delete from ventas_productos where sucursal_id = any(v_suc);
  delete from pagos where sucursal_id = any(v_suc);
  delete from pedidos where sucursal_id = any(v_suc);
  delete from opiniones where sucursal_id = any(v_suc);
  delete from recomendaciones where negocio_id = p_neg;
  delete from citas where sucursal_id = any(v_suc);
  delete from visitas where sucursal_id = any(v_suc);
  delete from google_pendientes where cita_id = any(v_citas);
  delete from gastos where sucursal_id = any(v_suc);
  delete from cortes where sucursal_id = any(v_suc);
  delete from bloqueos where sucursal_id = any(v_suc);
  delete from horario where sucursal_id = any(v_suc);
  delete from horario_especial where sucursal_id = any(v_suc);
  delete from promos where sucursal_id = any(v_suc);
  delete from checadas_cambios where sucursal_id = any(v_suc);
  delete from checadas where sucursal_id = any(v_suc);
  delete from checador_config where sucursal_id = any(v_suc);
  delete from cobros_config where sucursal_id = any(v_suc);
  delete from galeria where sucursal_id = any(v_suc);
  delete from pagina_vistas where sucursal_id = any(v_suc);
  delete from productos where sucursal_id = any(v_suc);
  delete from codigos_amigo where negocio_id = p_neg;
  delete from regreso_contactos where negocio_id = p_neg;
  delete from lealtad where id = p_neg;
  perform public._borrar_cuentas(v_users);
  delete from barberos where sucursal_id = any(v_suc);
  delete from servicios where sucursal_id = any(v_suc);
  delete from plataforma_cobros where negocio_id = p_neg;
  delete from plataforma_pagos where negocio_id = p_neg;
  delete from sucursales where negocio_id = p_neg;
  delete from negocios where id = p_neg;
  perform set_config('barberia.eliminando', '', true);
  return json_build_object('ok', true, 'cuentas', cardinality(v_users), 'fotos', v_fotos);
end $$;

-- ---------- Las fotos se quitan desde la página de dueños ----------
drop policy if exists dueno_fotos_leer on storage.objects;
drop policy if exists dueno_fotos_borrar on storage.objects;
create policy dueno_fotos_leer on storage.objects for select to authenticated using (bucket_id in ('cortes', 'sitio') and (select public.soy_dueno()));
create policy dueno_fotos_borrar on storage.objects for delete to authenticated using (bucket_id in ('cortes', 'sitio') and (select public.soy_dueno()));

-- ---------- Permisos ----------
do $$ declare f text; begin
  foreach f in array array['_no_eliminar(bigint)', '_borrar_cuentas(uuid[])', 'dueno_detalle(bigint)', 'dueno_bajas()', 'dueno_cuenta_eliminar(uuid)', 'dueno_eliminar(bigint, text)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
    if f like 'dueno%' then execute 'grant execute on function public.' || f || ' to authenticated'; end if;
  end loop;
end $$;

commit;
notify pgrst, 'reload schema';
select 'listo' as eliminar;
