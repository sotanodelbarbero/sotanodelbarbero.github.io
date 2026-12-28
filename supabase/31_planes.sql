-- =========================================================
--  31 · Planes: 15 días gratis, pagos y quitar el acceso.
--  Pegar todo en Supabase > SQL Editor > Run (después de 30_permisos_api.sql).
--  Se puede volver a ejecutar sin problema.
--
--  - Cada barbería nueva tiene 15 días gratis (pagado_hasta = hoy + 15), hasta que se ejecute 35_pago_primero.sql.
--  - Las que ya existían quedan SIN LÍMITE (pagado_hasta vacío).
--  - Cuando se vence o la suspenden:
--      · sus clientes ya no ven su página (ni agendan ni toman turno),
--      · su personal puede entrar al panel solo para ver cómo pagar,
--      · nadie de esa barbería puede cambiar nada.
--  - Los DUEÑOS DE LA PLATAFORMA (ustedes) usan dueno.html para ver todas
--    las barberías, registrar pagos, dar días y quitar o devolver el acceso.
--
--  Para volverte dueño, después de crear tu cuenta en el panel, ejecuta
--  (con TU correo):
--      select hacer_dueno('tucorreo@gmail.com');
-- =========================================================
begin;

do $$ begin
  if to_regclass('public.negocios') is null then
    raise exception 'Primero ejecuta los archivos hasta el 30 (en orden) y luego este.';
  end if;
end $$;

-- ---------- Hasta cuándo tiene acceso cada barbería ----------
alter table public.negocios add column if not exists pagado_hasta timestamptz;   -- vacío = sin límite
do $$ begin   -- si ya se ejecutó 35_pago_primero.sql, no se regresan los días gratis
  if to_regprocedure('public.precio_plan()') is null then alter table public.negocios alter column pagado_hasta set default (now() + interval '15 days'); end if;
end $$;

-- ---------- Los dueños de la plataforma ----------
create table if not exists public.plataforma_duenos (
  user_id uuid primary key,
  creado_en timestamptz not null default now()
);
alter table public.plataforma_duenos enable row level security;
revoke all on public.plataforma_duenos from anon, authenticated;

create or replace function public.soy_dueno() returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (select 1 from plataforma_duenos where user_id = auth.uid())
$$;

-- Solo desde el SQL Editor (nadie más la puede llamar)
create or replace function public.hacer_dueno(p_email text) returns text
language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  select id into v from auth.users where lower(email) = lower(btrim(p_email));
  if v is null then raise exception 'No hay ninguna cuenta con ese correo. Primero créala (entra al panel con ese correo).'; end if;
  insert into plataforma_duenos (user_id) values (v) on conflict do nothing;
  return 'listo: ' || p_email || ' ya es dueño';
end $$;

-- ---------- Pagos que nos hacen las barberías ----------
create table if not exists public.plataforma_pagos (
  id         bigint generated always as identity primary key,
  negocio_id bigint not null references public.negocios(id),
  monto      numeric(10,2) not null default 0 check (monto >= 0),
  dias       int not null check (dias between 1 and 800),
  nota       text check (char_length(nota) <= 200),
  hasta      timestamptz not null,
  creado_por uuid,
  creado_en  timestamptz not null default now()
);
alter table public.plataforma_pagos enable row level security;
revoke all on public.plataforma_pagos from anon, authenticated;

-- ---------- Cómo nos pagan (lo ven las barberías en su panel) ----------
create table if not exists public.plataforma_ajustes (
  id           int primary key default 1 check (id = 1),
  precio       numeric(10,2) not null default 299,
  datos_pago   text check (char_length(datos_pago) <= 600),     -- «Transferencia a la cuenta …»
  link_pago    text check (link_pago is null or (link_pago ~ '^https://' and char_length(link_pago) <= 500)),   -- link de Mercado Pago
  whatsapp     text check (whatsapp is null or whatsapp ~ '^[0-9]{10,15}$')
);
insert into public.plataforma_ajustes (id) values (1) on conflict do nothing;
alter table public.plataforma_ajustes enable row level security;
revoke all on public.plataforma_ajustes from anon, authenticated;

-- ---------- ¿Esta barbería tiene acceso ahora? ----------
create or replace function public._neg_vigente(p_neg bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select activo and (pagado_hasta is null or pagado_hasta > now()) from negocios where id = p_neg), false)
$$;

-- Los clientes solo ven barberías con acceso
create or replace function public.negocio_actual() returns bigint
language plpgsql stable security definer set search_path = public as $$
declare v bigint := public.mi_negocio(); h json; v_h text;
begin
  if v is not null then return v; end if;   -- el personal siempre ve la suya (para saber cómo pagar)
  h := nullif(current_setting('request.headers', true), '')::json;
  v_h := lower(h ->> 'x-negocio');
  if v_h is not null then
    select id into v from negocios where slug = v_h;
    return case when public._neg_vigente(v) then v end;
  end if;
  v_h := h ->> 'x-sucursal';
  if v_h ~ '^[0-9]{1,9}$' then
    select s.negocio_id into v from sucursales s where s.id = v_h::bigint;
    if v is not null then return case when public._neg_vigente(v) then v end; end if;
  end if;
  v := public._neg_principal();
  return case when public._neg_vigente(v) then v end;
end $$;

-- Los dueños de la plataforma cambian el plan de cualquier barbería, aunque también sean admin de una
select public._parchar('public._guardia_negocio()',
  'if auth.uid() is null then return coalesce(new, old); end if;',
  'if auth.uid() is null then return coalesce(new, old); end if;
  if tg_table_name = ''negocios'' and public.soy_dueno() then return coalesce(new, old); end if;');

-- El personal de una barbería sin acceso no puede cambiar nada
select public._parchar('public._guardia_negocio()',
  'if v_mio is null then return coalesce(new, old); end if;   -- cliente con cuenta, sin barbería',
  'if v_mio is null then return coalesce(new, old); end if;   -- cliente con cuenta, sin barbería
  if not public._neg_vigente(v_mio) then
    raise exception ''Tu barbería no tiene acceso: renueva tu plan para seguir'' using errcode = ''42501'';
  end if;');

-- El admin no se cambia solo el enlace, la suspensión ni la fecha de pago; los dueños sí
create or replace function public._proteger_negocio() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.soy_dueno()
     and (new.slug is distinct from old.slug or new.activo is distinct from old.activo
          or new.creado_por is distinct from old.creado_por or new.pagado_hasta is distinct from old.pagado_hasta) then
    raise exception 'Eso no se puede cambiar desde el panel';
  end if;
  return new;
end $$;

-- ---------- Para el panel de cada barbería: cómo va su plan ----------
create or replace function public.mi_plan() returns json
language plpgsql stable security definer set search_path = public as $$
declare n negocios; a plataforma_ajustes; v_pagos int;
begin
  select * into n from negocios where id = public.mi_negocio();
  if n.id is null then return null; end if;
  select * into a from plataforma_ajustes where id = 1;
  select count(*) into v_pagos from plataforma_pagos where negocio_id = n.id;
  return json_build_object(
    'activo', n.activo,
    'vigente', public._neg_vigente(n.id),
    'pagado_hasta', n.pagado_hasta,
    'prueba', v_pagos = 0 and n.pagado_hasta is not null,
    'dias', case when n.pagado_hasta is null then null else greatest(0, ceil(extract(epoch from n.pagado_hasta - now()) / 86400))::int end,
    'precio', a.precio, 'datos_pago', a.datos_pago, 'link_pago', a.link_pago, 'whatsapp', a.whatsapp,
    'slug', n.slug, 'nombre', n.nombre);
end $$;

-- ---------- Para dueno.html ----------
create or replace function public._solo_dueno() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.soy_dueno() then raise exception 'Solo los dueños de la plataforma' using errcode = '42501'; end if;
end $$;

create or replace function public.dueno_negocios() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._solo_dueno();
  return coalesce((select json_agg(x order by x.creado_en desc) from (
    select n.id, n.nombre, n.slug, n.activo, n.pagado_hasta, n.creado_en,
           public._neg_vigente(n.id) as vigente,
           (select u.email from perfiles p join auth.users u on u.id = p.user_id
             where p.negocio_id = n.id and p.rol = 'admin' order by p.creado_en limit 1) as admin,
           (select count(*) from perfiles p where p.negocio_id = n.id and p.rol is not null)::int as cuentas,
           (select count(*) from citas c join sucursales s on s.id = c.sucursal_id
             where s.negocio_id = n.id and c.creado_en > now() - interval '30 days')::int as citas_30,
           (select count(*) from plataforma_pagos g where g.negocio_id = n.id)::int as pagos,
           (select coalesce(sum(monto), 0) from plataforma_pagos g where g.negocio_id = n.id) as cobrado
      from negocios n) x), '[]'::json);
end $$;

create or replace function public.dueno_pagos(p_neg bigint) returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._solo_dueno();
  return coalesce((select json_agg(json_build_object('id', id, 'monto', monto, 'dias', dias, 'nota', nota, 'hasta', hasta, 'creado_en', creado_en)
                   order by creado_en desc) from plataforma_pagos where negocio_id = p_neg), '[]'::json);
end $$;

-- Registra un pago (o días de regalo con monto 0): suma los días desde hoy o desde su vencimiento, lo que sea después
create or replace function public.dueno_pago(p_neg bigint, p_dias int, p_monto numeric default 0, p_nota text default null) returns json
language plpgsql security definer set search_path = public as $$
declare v_hasta timestamptz;
begin
  perform public._solo_dueno();
  if p_dias is null or p_dias < 1 or p_dias > 800 then raise exception 'Escribe de 1 a 800 días'; end if;
  if coalesce(p_monto, 0) < 0 then raise exception 'El monto no puede ser negativo'; end if;
  select greatest(now(), coalesce(pagado_hasta, now())) + make_interval(days => p_dias) into v_hasta
    from negocios where id = p_neg for update;
  if v_hasta is null then raise exception 'Esa barbería no existe'; end if;
  update negocios set pagado_hasta = v_hasta, activo = true where id = p_neg;
  insert into plataforma_pagos (negocio_id, monto, dias, nota, hasta, creado_por)
  values (p_neg, coalesce(p_monto, 0), p_dias, nullif(btrim(coalesce(p_nota, '')), ''), v_hasta, auth.uid());
  return json_build_object('pagado_hasta', v_hasta);
end $$;

-- Quitar o devolver el acceso (sin borrar nada)
create or replace function public.dueno_acceso(p_neg bigint, p_activo boolean) returns json
language plpgsql security definer set search_path = public as $$
begin
  perform public._solo_dueno();
  update negocios set activo = coalesce(p_activo, false) where id = p_neg;
  if not found then raise exception 'Esa barbería no existe'; end if;
  return json_build_object('activo', coalesce(p_activo, false));
end $$;

-- Dejar una barbería sin límite (p. ej. la nuestra) o ponerle fecha
create or replace function public.dueno_sin_limite(p_neg bigint, p_sin_limite boolean) returns json
language plpgsql security definer set search_path = public as $$
begin
  perform public._solo_dueno();
  update negocios set pagado_hasta = case when p_sin_limite then null else now() end where id = p_neg;
  if not found then raise exception 'Esa barbería no existe'; end if;
  return json_build_object('ok', true);
end $$;

create or replace function public.dueno_ajustes() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._solo_dueno();
  return (select row_to_json(a) from plataforma_ajustes a where id = 1);
end $$;

create or replace function public.dueno_guardar_ajustes(p_precio numeric, p_datos text, p_link text, p_whatsapp text) returns json
language plpgsql security definer set search_path = public as $$
begin
  perform public._solo_dueno();
  update plataforma_ajustes set precio = coalesce(p_precio, 0),
    datos_pago = nullif(btrim(coalesce(p_datos, '')), ''),
    link_pago = nullif(btrim(coalesce(p_link, '')), ''),
    whatsapp = nullif(regexp_replace(coalesce(p_whatsapp, ''), '[^0-9]', '', 'g'), '')
   where id = 1;
  return public.dueno_ajustes();
end $$;

-- ---------- Permisos ----------
revoke all on function public.hacer_dueno(text) from public, anon, authenticated;
revoke all on function public._neg_vigente(bigint) from public, anon, authenticated;
revoke all on function public._solo_dueno() from public, anon, authenticated;
revoke all on function public.soy_dueno() from public, anon;
revoke all on function public.mi_plan() from public, anon;
revoke all on function public.dueno_negocios() from public, anon;
revoke all on function public.dueno_pagos(bigint) from public, anon;
revoke all on function public.dueno_pago(bigint, int, numeric, text) from public, anon;
revoke all on function public.dueno_acceso(bigint, boolean) from public, anon;
revoke all on function public.dueno_sin_limite(bigint, boolean) from public, anon;
revoke all on function public.dueno_ajustes() from public, anon;
revoke all on function public.dueno_guardar_ajustes(numeric, text, text, text) from public, anon;
grant execute on function public.soy_dueno() to authenticated;
grant execute on function public.mi_plan() to authenticated;
grant execute on function public.dueno_negocios() to authenticated;
grant execute on function public.dueno_pagos(bigint) to authenticated;
grant execute on function public.dueno_pago(bigint, int, numeric, text) to authenticated;
grant execute on function public.dueno_acceso(bigint, boolean) to authenticated;
grant execute on function public.dueno_sin_limite(bigint, boolean) to authenticated;
grant execute on function public.dueno_ajustes() to authenticated;
grant execute on function public.dueno_guardar_ajustes(numeric, text, text, text) to authenticated;
grant execute on function public._neg_vigente(bigint) to service_role;

commit;
notify pgrst, 'reload schema';
select 'listo' as planes;
