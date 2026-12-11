-- =========================================================
--  24 · Sucursales: varias barberías en un solo panel.
--  Pegar todo en Supabase > SQL Editor > Run (después de 23_recomendados.sql).
--  Se puede volver a ejecutar sin problema. Si algo falla, no cambia nada.
--  OJO: si vuelves a ejecutar un archivo anterior (05 a 23), ejecuta
--  después este otra vez, porque aquél regresa funciones a su versión vieja.
--
--  - Todo lo que ya existe queda en la primera sucursal («Principal»).
--  - Cada sucursal tiene SUS servicios y precios, barberos, fila, citas,
--    horario, bloqueos, productos, promos, gastos y corte de caja.
--  - Se COMPARTEN los clientes, los sellos y las recomendaciones (van por
--    teléfono): un corte en cualquiera suma a la misma tarjeta.
--
--  Cómo sabe la base de datos de qué sucursal se trata:
--  - Las páginas mandan la cabecera «x-sucursal» con su número o su nombre corto.
--  - Un barbero SIEMPRE es de la sucursal donde está dado de alta, mande lo
--    que mande. Solo el admin puede cambiar de una a otra.
--  - Al agendar o tomar turno manda el servicio elegido (es de una sucursal).
--  - Sin cabecera (páginas viejas, QR ya impresos) es la principal.
-- =========================================================
begin;

do $$ begin
  if to_regclass('public.recomendaciones') is null or to_regclass('public.telegram_vinculos') is null
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'visitas' and column_name = 'cobro_auto')
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'citas' and column_name = 'retraso_min') then
    raise exception 'Primero ejecuta los archivos 20, 21, 22 y 23 (en ese orden) y luego este.';
  end if;
end $$;

-- ---------- Las sucursales ----------
create table if not exists public.sucursales (
  id         bigint generated always as identity primary key,
  nombre     text not null check (char_length(btrim(nombre)) between 2 and 60),
  slug       text not null unique check (slug ~ '^[a-z][a-z0-9-]{0,39}$'),   -- va en los enlaces: turno.html?s=centro
  direccion  text check (direccion is null or char_length(direccion) <= 200),
  mapa       text check (mapa is null or (mapa ~ '^https://' and char_length(mapa) <= 500)),
  whatsapp   text check (whatsapp is null or whatsapp ~ '^[0-9]{10,15}$'),
  resenas    text check (resenas is null or (resenas ~ '^https://' and char_length(resenas) <= 500)),
  activa     boolean not null default true,    -- false = los clientes no la ven
  creado_en  timestamptz not null default now()
);
insert into public.sucursales (nombre, slug)
select 'Principal', 'principal' where not exists (select 1 from public.sucursales);

create or replace function public._suc_principal() returns bigint
language sql stable security definer set search_path = public as $$ select min(id) from sucursales $$;

-- Sucursal de esta petición (nunca vacía)
create or replace function public.sucursal_actual() returns bigint
language plpgsql stable security definer set search_path = public as $$
declare
  v_rol text := public.mi_rol();
  v_h   text;
  v_id  bigint;
begin
  if v_rol = 'barbero' then
    select sucursal_id into v_id from barberos where id = public.mi_barbero();
    return coalesce(v_id, public._suc_principal());
  end if;
  v_h := nullif(current_setting('request.headers', true), '')::json ->> 'x-sucursal';
  if v_h ~ '^[0-9]{1,9}$' then
    select id into v_id from sucursales where id = v_h::bigint and (activa or v_rol = 'admin');
  elsif v_h is not null then
    select id into v_id from sucursales where slug = v_h and (activa or v_rol = 'admin');
  end if;
  return coalesce(v_id, public._suc_principal());
end $$;

-- Para las reglas de seguridad: qué filas se ven. Vacío = todas (solo el admin,
-- cuando pide «todas» o en los avisos en vivo, que no llevan cabeceras).
create or replace function public.sucursal_filtro() returns bigint
language plpgsql stable security definer set search_path = public as $$
declare v_h text := nullif(current_setting('request.headers', true), '');
begin
  if public.mi_rol() = 'admin' and (v_h is null or v_h::json ->> 'x-sucursal' = 'todas') then return null; end if;
  return public.sucursal_actual();
end $$;

-- ---------- Cada cosa es de una sucursal ----------
do $$
declare t text;
begin
  foreach t in array array['servicios','barberos','visitas','citas','bloqueos','productos','ventas_productos',
                           'gastos','cortes','horario','horario_especial','promos'] loop
    -- Lo que ya existe queda en la principal (valor fijo: no dispara avisos ni sellos)
    execute format('alter table public.%I add column if not exists sucursal_id bigint not null default %s references public.sucursales(id)',
                   t, public._suc_principal());
    execute format('alter table public.%I alter column sucursal_id set default public.sucursal_actual()', t);
  end loop;
end $$;

-- Lo que antes era único «por día» ahora lo es por sucursal y día
alter table public.visitas drop constraint if exists visitas_fecha_turno_key;
alter table public.visitas drop constraint if exists visitas_turno_unico;
alter table public.visitas add constraint visitas_turno_unico unique (sucursal_id, fecha, turno);
alter table public.cortes drop constraint if exists cortes_pkey;
alter table public.cortes add constraint cortes_pkey primary key (sucursal_id, fecha);
alter table public.horario drop constraint if exists horario_pkey;
alter table public.horario add constraint horario_pkey primary key (sucursal_id, dia);
alter table public.horario_especial drop constraint if exists horario_especial_pkey;
alter table public.horario_especial add constraint horario_especial_pkey primary key (sucursal_id, fecha);
drop index if exists public.promos_una_por_dia;
create unique index promos_una_por_dia on public.promos (sucursal_id, fecha) where estado <> 'rechazada';
create index if not exists citas_sucursal_idx on public.citas (sucursal_id, fecha);

-- Que nada quede revuelto: una cita no puede llevar un barbero o servicio de otra sucursal
create or replace function public._misma_sucursal() returns trigger
language plpgsql security definer set search_path = public as $$
declare n jsonb := to_jsonb(new); v bigint;
begin
  if tg_op = 'UPDATE' and new.sucursal_id is distinct from old.sucursal_id then
    raise exception 'No se puede pasar a otra sucursal';
  end if;
  if tg_op = 'INSERT' and n->>'visita_id' is not null then   -- la venta va en la sucursal de su corte
    select sucursal_id into v from visitas where id = (n->>'visita_id')::bigint;
    new.sucursal_id := coalesce(v, new.sucursal_id);
  end if;
  if n->>'barbero_id' is not null and exists (select 1 from barberos where id = (n->>'barbero_id')::bigint and sucursal_id <> new.sucursal_id) then
    raise exception 'Ese barbero es de otra sucursal';
  end if;
  if n->>'servicio_id' is not null and exists (select 1 from servicios where id = (n->>'servicio_id')::bigint and sucursal_id <> new.sucursal_id) then
    raise exception 'Ese servicio es de otra sucursal';
  end if;
  if n->>'producto_id' is not null and exists (select 1 from productos where id = (n->>'producto_id')::bigint and sucursal_id <> new.sucursal_id) then
    raise exception 'Ese producto es de otra sucursal';
  end if;
  return new;
end $$;

-- ---------- Seguridad: se suma a las reglas que ya había ----------
-- «restrictive» = además de cumplir la regla de siempre, la fila debe ser de tu sucursal.
do $$
declare t text;
begin
  foreach t in array array['servicios','barberos','visitas','citas','bloqueos','productos','ventas_productos',
                           'gastos','cortes','horario','horario_especial','promos'] loop
    execute format('drop trigger if exists misma_sucursal on public.%I', t);
    execute format('create trigger misma_sucursal before insert or update on public.%I
                    for each row execute function public._misma_sucursal()', t);
    execute format('drop policy if exists solo_mi_sucursal on public.%I', t);
    execute format('create policy solo_mi_sucursal on public.%I as restrictive for all to anon, authenticated
                    using ((select public.sucursal_filtro()) is null or sucursal_id = (select public.sucursal_filtro()))
                    with check ((select public.sucursal_filtro()) is null or sucursal_id = (select public.sucursal_filtro()))', t);
  end loop;
  -- Estas son de un barbero: se ven si se ve su barbero
  foreach t in array array['barbero_turno','barbero_turno_dia','fotos_cortes'] loop
    execute format('drop policy if exists solo_mi_sucursal on public.%I', t);
    execute format('create policy solo_mi_sucursal on public.%I as restrictive for all to authenticated
                    using (exists (select 1 from public.barberos b where b.id = barbero_id))
                    with check (exists (select 1 from public.barberos b where b.id = barbero_id))', t);
  end loop;
end $$;

alter table public.sucursales enable row level security;
drop policy if exists sucursales_publicas on public.sucursales;
drop policy if exists sucursales_staff on public.sucursales;
drop policy if exists sucursales_admin on public.sucursales;
create policy sucursales_publicas on public.sucursales for select to anon using (activa);
create policy sucursales_staff on public.sucursales for select to authenticated
  using (activa or (select public.mi_rol()) = 'admin');
-- Se crean con crear_sucursal() y no se borran (se ocultan): así no se pierde su historial
create policy sucursales_admin on public.sucursales for update to authenticated
  using ((select public.mi_rol()) = 'admin') with check ((select public.mi_rol()) = 'admin');

create or replace function public._proteger_sucursal() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not new.activa and new.id = public._suc_principal() then raise exception 'La sucursal principal no se puede ocultar'; end if;
  return new;
end $$;
drop trigger if exists proteger_sucursal on public.sucursales;
create trigger proteger_sucursal before update on public.sucursales
  for each row execute function public._proteger_sucursal();

-- ---------- Admin: abrir una sucursal ----------
-- Empieza con el horario de la sucursal que se está viendo y, si se pide, con una
-- COPIA de sus servicios y productos (existencias en 0). Después cada una cambia lo suyo.
-- El panel la abre con p_activa = false: los clientes no la ven hasta que esté lista.
create or replace function public.crear_sucursal(
  p_nombre text, p_direccion text default null, p_whatsapp text default null, p_mapa text default null, p_copiar boolean default true,
  p_activa boolean default true
) returns json
language plpgsql security definer set search_path = public as $$
declare
  v_de   bigint := public.sucursal_actual();
  v_base text;
  v_slug text;
  i      int := 1;
  s      sucursales;
begin
  if public.mi_rol() is distinct from 'admin' then raise exception 'Solo el administrador puede abrir sucursales'; end if;
  p_nombre := btrim(coalesce(p_nombre, ''));
  if char_length(p_nombre) < 2 or char_length(p_nombre) > 60 then raise exception 'Escribe el nombre (2 a 60 letras)'; end if;
  perform pg_advisory_xact_lock(hashtext('crear-sucursal'));
  if exists (select 1 from sucursales where lower(nombre) = lower(p_nombre)) then raise exception 'Ya hay una sucursal con ese nombre'; end if;
  v_base := btrim(left(regexp_replace(translate(lower(p_nombre), 'áéíóúüñ', 'aeiouun'), '[^a-z0-9]+', '-', 'g'), 30), '-');
  if v_base !~ '^[a-z]' then v_base := btrim('sucursal-' || v_base, '-'); end if;   -- «2» → «sucursal-2»
  v_slug := v_base;
  while exists (select 1 from sucursales where slug = v_slug) loop i := i + 1; v_slug := v_base || '-' || i; end loop;

  insert into sucursales (nombre, slug, activa, direccion, whatsapp, mapa)
  values (p_nombre, v_slug, p_activa, nullif(btrim(p_direccion), ''),
          nullif(regexp_replace(coalesce(p_whatsapp, ''), '[^0-9]', '', 'g'), ''), nullif(btrim(p_mapa), ''))
  returning * into s;
  insert into horario (sucursal_id, dia, abierto, abre, cierra)
  select s.id, dia, abierto, abre, cierra from horario where sucursal_id = v_de;
  if p_copiar then
    insert into servicios (sucursal_id, nombre, precio, activo, orden, duracion_min)
    select s.id, nombre, precio, activo, orden, duracion_min from servicios where sucursal_id = v_de and activo order by orden, id;
    insert into productos (sucursal_id, nombre, precio, costo, existencias, minimo)
    select s.id, nombre, precio, costo, 0, minimo from productos where sucursal_id = v_de and activo order by id;
  end if;
  return row_to_json(s);
end $$;

-- =========================================================
--  Las reglas de siempre, ahora por sucursal
-- =========================================================
drop function if exists public._minutos_espera(date,int);
drop function if exists public._barberos_hoy();
drop function if exists public._horario_dia(date);
drop function if exists public._bloqueado(bigint,date,int,int);
drop function if exists public._cita_cabe(date,time,int,bigint,bigint);
drop function if exists public._espera(date,bigint);
drop function if exists public._abierto_hoy();

create or replace function public._barberos_hoy(p_suc bigint) returns int
language sql stable security definer set search_path = public as $$
  select greatest(1, count(*))::int from barberos where activo and sucursal_id = p_suc
$$;

create or replace function public._horario_dia(p_fecha date, p_suc bigint) returns horario
language plpgsql stable security definer set search_path = public as $$
declare
  h  horario;
  e  horario_especial;
begin
  select * into h from horario where sucursal_id = p_suc and dia = extract(dow from p_fecha)::int;
  select * into e from horario_especial where sucursal_id = p_suc and fecha = p_fecha;
  if found then
    h.dia := extract(dow from p_fecha)::int;
    h.abierto := e.abierto;
    if e.abierto then h.abre := e.abre; h.cierra := e.cierra; end if;
  end if;
  return h;
end $$;

-- p_barbero vacío = bloqueo de toda esa sucursal
create or replace function public._bloqueado(p_barbero bigint, p_fecha date, p_ini int, p_fin int, p_suc bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from bloqueos b
    where b.sucursal_id = p_suc and p_fecha between b.fecha_ini and b.fecha_fin
      and b.barbero_id is not distinct from p_barbero
      and (b.hora_ini is null or (public._min(b.hora_ini) < p_fin and public._min(b.hora_fin) > p_ini))
  )
$$;

-- p_suc vacío = la de la cita que se mueve, la del barbero o la actual
create or replace function public._cita_cabe(
  p_fecha date, p_hora time, p_dur int, p_barbero bigint, p_excluir bigint default null, p_suc bigint default null
) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  v_suc bigint := coalesce(p_suc, (select sucursal_id from citas where id = p_excluir),
                           (select sucursal_id from barberos where id = p_barbero), public.sucursal_actual());
  h    horario := public._horario_dia(p_fecha, v_suc);
  ini  int := public._min(p_hora);
  fin  int := public._min(p_hora) + p_dur;
  activos int;
  libres  int;
  encimadas int;
begin
  if p_fecha < hoy_local() or p_fecha > hoy_local() + 30 then return false; end if;
  if (p_fecha + p_hora) < ahora_local() + interval '15 minutes' then return false; end if;
  if h.abierto is not true then return false; end if;
  if ini < public._min(h.abre) or fin > public._min(h.cierra) then return false; end if;

  if public._bloqueado(null, p_fecha, ini, fin, v_suc) then return false; end if;

  if p_barbero is not null then
    if not exists (select 1 from barberos where id = p_barbero and activo and sucursal_id = v_suc) then return false; end if;
    if public._bloqueado(p_barbero, p_fecha, ini, fin, v_suc) then return false; end if;
    if public._fuera_turno(p_barbero, p_fecha, ini, fin) then return false; end if;
    if exists (
      select 1 from citas c
      where c.fecha = p_fecha and c.barbero_id = p_barbero and c.estado in ('agendada','llego')
        and c.id is distinct from p_excluir
        and public._min(c.hora) < fin and public._min(c.hora) + c.duracion_min > ini
    ) then return false; end if;
  end if;

  select count(*) into activos from barberos where activo and sucursal_id = v_suc;
  select count(*) into libres from barberos b
   where b.activo and b.sucursal_id = v_suc and not public._bloqueado(b.id, p_fecha, ini, fin, v_suc)
     and not public._fuera_turno(b.id, p_fecha, ini, fin);
  if activos = 0 then libres := 1; end if;
  if libres = 0 then return false; end if;

  select count(*) into encimadas from citas c
  where c.sucursal_id = v_suc and c.fecha = p_fecha and c.estado in ('agendada','llego')
    and c.id is distinct from p_excluir
    and public._min(c.hora) < fin and public._min(c.hora) + c.duracion_min > ini;
  return encimadas < libres;
end $$;

create or replace function public._espera(p_fecha date, p_visita bigint, p_suc bigint) returns int
language plpgsql stable security definer set search_path = public as $$
declare
  v      visitas;
  n      int := public._barberos_hoy(p_suc);
  base   numeric;
  extra  numeric;
begin
  if p_visita is not null then select * into v from visitas where id = p_visita; end if;

  select coalesce(sum(case when w.estado = 'espera' and (p_visita is null or (w.id <> v.id and public._va_antes(w, v)))
                           then coalesce(s.duracion_min, 30) end), 0)
       + coalesce(sum(case when w.estado = 'atendiendo' then coalesce(s.duracion_min, 30) end), 0) / 2.0
    into base
  from visitas w left join servicios s on s.id = w.servicio_id
  where w.fecha = p_fecha and w.sucursal_id = p_suc;

  if p_visita is not null and v.hora_cita is not null then return ceil(base / n)::int; end if;

  select coalesce(sum(c.duracion_min), 0) into extra
  from citas c
  where c.sucursal_id = p_suc and c.fecha = p_fecha and c.estado = 'agendada'
    and (c.fecha + c.hora) >= ahora_local() - interval '15 minutes'
    and (c.fecha + c.hora) <  ahora_local() + make_interval(mins => ceil(base / n)::int + 30);

  return ceil((base + extra) / n)::int;
end $$;

create or replace function public._abierto_hoy(p_suc bigint) returns json
language plpgsql stable security definer set search_path = public as $$
declare
  ahora  timestamp := ahora_local();
  h      horario := public._horario_dia(ahora_local()::date, p_suc);
  t      int := public._min(ahora_local()::time);
  bl     bloqueos;
  d      int;
  f      date;
  sig    horario;
  sig_f  date;
  sig_h  time;
begin
  select * into bl from bloqueos b
   where b.sucursal_id = p_suc and b.barbero_id is null and ahora::date between b.fecha_ini and b.fecha_fin
     and (b.hora_ini is null or (t >= public._min(b.hora_ini) and t < public._min(b.hora_fin)))
   order by b.hora_ini nulls first limit 1;

  for d in 0..45 loop
    f := ahora::date + d;
    sig := public._horario_dia(f, p_suc);
    continue when sig.abierto is not true;
    continue when exists (select 1 from bloqueos b where b.sucursal_id = p_suc and b.barbero_id is null and b.hora_ini is null
                           and f between b.fecha_ini and b.fecha_fin);
    if d = 0 then
      if ahora::time < sig.abre then sig_h := sig.abre;
      elsif bl.id is not null and bl.hora_fin is not null and bl.hora_fin < sig.cierra then sig_h := bl.hora_fin;
      else continue;
      end if;
    else
      sig_h := sig.abre;
    end if;
    sig_f := f; exit;
  end loop;

  return json_build_object(
    'abierto', coalesce(h.abierto and ahora::time >= h.abre and ahora::time < h.cierra, false) and bl.id is null,
    'abre',    to_char(ahora::date + h.abre, 'HH24:MI'),
    'cierra',  to_char(ahora::date + h.cierra, 'HH24:MI'),
    'motivo',  bl.motivo,
    'proxima_fecha', sig_f,
    'proxima_hora',  to_char(sig_f + sig_h, 'HH24:MI')
  );
end $$;

-- ---------- Lo que consultan los clientes ----------
create or replace function public.dias_cerrados(p_desde date, p_hasta date) returns json
language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(distinct d::date order by d::date), '[]'::json)
  from bloqueos b, generate_series(greatest(b.fecha_ini, p_desde), least(b.fecha_fin, p_hasta, p_desde + 60), interval '1 day') d
  where b.sucursal_id = public.sucursal_actual() and b.barbero_id is null and b.hora_ini is null
    and b.fecha_fin >= p_desde and b.fecha_ini <= p_hasta
$$;

create or replace function public.calendario_publico(p_desde date, p_hasta date) returns json
language sql stable security definer set search_path = public as $$
  with su as materialized (select public.sucursal_actual() as id)
  select coalesce(json_agg(json_build_object(
           'fecha',   d.f,
           'abierto', coalesce(h.abierto, false) and not exists (
                        select 1 from bloqueos b where b.sucursal_id = su.id and b.barbero_id is null and b.hora_ini is null
                          and d.f between b.fecha_ini and b.fecha_fin),
           'abre',    to_char(d.f + h.abre, 'HH24:MI'),
           'cierra',  to_char(d.f + h.cierra, 'HH24:MI'),
           'especial', exists (select 1 from horario_especial e where e.sucursal_id = su.id and e.fecha = d.f)
         ) order by d.f), '[]'::json)
  from su
  cross join (select g::date as f from generate_series(p_desde, least(p_hasta, p_desde + 62), interval '1 day') g) d
  cross join lateral (select * from public._horario_dia(d.f, su.id)) h
$$;

create or replace function public.horarios_disponibles(
  p_fecha date, p_servicio_id bigint, p_barbero_id bigint default null
) returns json
language plpgsql stable security definer set search_path = public as $$
declare
  h   horario;
  sv  servicios;
begin
  select * into sv from servicios where id = p_servicio_id and activo;
  if not found then return '[]'::json; end if;
  h := public._horario_dia(p_fecha, sv.sucursal_id);
  if h.abierto is not true then return '[]'::json; end if;
  return coalesce((
    select json_agg(to_char(g.ts, 'HH24:MI') order by g.ts)
    from generate_series(p_fecha + h.abre, p_fecha + h.cierra - make_interval(mins => sv.duracion_min), interval '30 minutes') g(ts)
    where public._cita_cabe(p_fecha, g.ts::time, sv.duracion_min, p_barbero_id, null, sv.sucursal_id)
  ), '[]'::json);
end $$;

create or replace function public.cola_publica() returns json
language plpgsql stable security definer set search_path = public as $$
declare
  v_suc   bigint := public.sucursal_actual();
  est     json := public._abierto_hoy(v_suc);
  v_min   int  := public._espera(hoy_local(), null, v_suc);
  v_cierra time := (public._horario_dia(hoy_local(), v_suc)).cierra;
begin
  return json_build_object(
    'esperando', (select count(*) from visitas where sucursal_id = v_suc and fecha = hoy_local() and estado = 'espera'),
    'minutos',   v_min,
    'abierto',   (est->>'abierto')::boolean,
    'acepta',    (est->>'abierto')::boolean and ahora_local()::time + make_interval(mins => v_min + 30) <= v_cierra,
    'abre',      est->>'abre',
    'cierra',    est->>'cierra',
    'motivo',    est->>'motivo',
    'proxima_fecha', est->>'proxima_fecha',
    'proxima_hora',  est->>'proxima_hora'
  );
end $$;

create or replace function public.barberos_publicos() returns json
language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(json_build_object(
           'id', b.id, 'nombre', b.nombre,
           'turno', case when b.usa_turno then (
             select coalesce(json_agg(json_build_object('dia', t.dia, 'entra', to_char(t.entra, 'HH24:MI'), 'sale', to_char(t.sale, 'HH24:MI')) order by t.dia), '[]'::json)
             from barbero_turno t where t.barbero_id = b.id) end
         ) order by b.nombre), '[]'::json)
  from barberos b where b.activo and b.sucursal_id = public.sucursal_actual()
$$;

create or replace function public.fotos_publicas() returns json
language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(x order by x.creado_en desc), '[]'::json) from (
    select f.id, f.ruta, f.descripcion, f.barbero_id, b.nombre as barbero, f.creado_en
      from fotos_cortes f join barberos b on b.id = f.barbero_id
     where f.visible and b.activo and b.sucursal_id = public.sucursal_actual()
     order by f.creado_en desc
     limit 120
  ) x
$$;

create or replace function public.promos_publicas() returns json
language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(json_build_object(
           'fecha', fecha, 'hora_ini', to_char(hora_ini, 'HH24:MI'), 'hora_fin', to_char(hora_fin, 'HH24:MI'),
           'tipo', tipo, 'valor', valor, 'texto', texto) order by fecha), '[]'::json)
    from promos
   where sucursal_id = public.sucursal_actual()
     and estado = 'aceptada' and fecha between public.hoy_local() and public.hoy_local() + 14
$$;

-- ---------- La fila ----------
-- La sucursal es la del servicio elegido
create or replace function public.registrar_visita(
  p_nombre text, p_telefono text, p_servicio_id bigint
) returns int
language plpgsql security definer set search_path = public as $$
declare
  v_turno int;
  v_suc   bigint;
  v_hoy   date := public.hoy_local();
begin
  p_nombre := btrim(p_nombre);
  p_telefono := nullif(regexp_replace(coalesce(p_telefono,''), '[^0-9+]', '', 'g'), '');
  if p_nombre is null or char_length(p_nombre) < 2 or char_length(p_nombre) > 80 then
    raise exception 'Nombre inválido';
  end if;
  select s.sucursal_id into v_suc from servicios s join sucursales u on u.id = s.sucursal_id
   where s.id = p_servicio_id and s.activo and (u.activa or public.mi_rol() is not null);
  if v_suc is null then raise exception 'Servicio inválido'; end if;

  perform pg_advisory_xact_lock(hashtext('turno-' || v_suc || '-' || v_hoy::text));
  select coalesce(max(turno), 0) + 1 into v_turno from visitas where sucursal_id = v_suc and fecha = v_hoy;

  insert into visitas (sucursal_id, fecha, turno, cliente_nombre, telefono, servicio_id)
  values (v_suc, v_hoy, v_turno, p_nombre, left(p_telefono, 20), p_servicio_id);
  return v_turno;
end $$;

create or replace function public._pasar_a_fila(p_id bigint) returns visitas
language plpgsql security definer set search_path = public as $$
declare
  c citas;
  v_turno int;
  v visitas;
begin
  select * into c from citas where id = p_id for update;
  if not found then raise exception 'La cita no existe'; end if;
  if c.estado <> 'agendada' then raise exception 'La cita ya no está pendiente'; end if;
  if c.fecha <> hoy_local() then raise exception 'La cita no es de hoy'; end if;

  v_turno := public.registrar_visita(c.cliente_nombre, c.telefono, c.servicio_id);
  update visitas set barbero_id = c.barbero_id, hora_cita = c.hora
   where sucursal_id = c.sucursal_id and fecha = hoy_local() and turno = v_turno
  returning * into v;
  update citas set estado = 'llego', visita_id = v.id where id = c.id;
  return v;
end $$;

create or replace function public.llegada_cita(p_id bigint) returns int
language plpgsql security definer set search_path = public as $$
begin
  if public.mi_rol() is null then raise exception 'Sin permiso'; end if;
  if public.mi_rol() <> 'admin' and not exists (select 1 from citas where id = p_id and sucursal_id = public.sucursal_actual()) then
    raise exception 'La cita no existe';
  end if;
  return (public._pasar_a_fila(p_id)).turno;
end $$;

create or replace function public._puede_llegar(c citas) returns boolean
language sql stable security definer set search_path = public as $$
  select c.estado = 'agendada' and c.fecha = hoy_local()
     and ahora_local() >= (c.fecha + c.hora) - interval '45 minutes'
     and ahora_local() <= (c.fecha + c.hora) + interval '30 minutes'
     and (public._abierto_hoy(c.sucursal_id)->>'abierto')::boolean
$$;

create or replace function public.llegue_cita(p_token uuid) returns json
language plpgsql security definer set search_path = public as $$
declare
  c citas;
  v visitas;
begin
  select * into c from citas where token = p_token;
  if not found then raise exception 'La cita no existe'; end if;
  if c.estado = 'llego' then
    select * into v from visitas where id = c.visita_id;
    return json_build_object('turno', v.turno, 'token', v.token, 'fecha', v.fecha, 'repetido', true);
  end if;
  if c.estado <> 'agendada' then raise exception 'La cita ya no está pendiente'; end if;
  if c.fecha <> hoy_local() then raise exception 'La cita no es de hoy'; end if;
  if ahora_local() < (c.fecha + c.hora) - interval '45 minutes' then raise exception 'Todavía es temprano'; end if;
  if ahora_local() > (c.fecha + c.hora) + interval '30 minutes' then raise exception 'Ya pasó tu hora'; end if;
  if not (public._abierto_hoy(c.sucursal_id)->>'abierto')::boolean then raise exception 'Cerrado'; end if;
  v := public._pasar_a_fila(c.id);
  return json_build_object('turno', v.turno, 'token', v.token, 'fecha', v.fecha);
end $$;

create or replace function public.registrar_turno(
  p_nombre text, p_telefono text, p_servicio_id bigint
) returns json
language plpgsql security definer set search_path = public as $$
declare
  tel   text := nullif(regexp_replace(coalesce(p_telefono, ''), '[^0-9+]', '', 'g'), '');
  v_suc bigint;
  ya    visitas;
  cit   citas;
  v     visitas;
  est   json;
  h     horario;
  dur   int;
  v_turno int;
  v_token uuid;
begin
  select sucursal_id, coalesce(duracion_min, 30) into v_suc, dur from servicios where id = p_servicio_id and activo;
  v_suc := coalesce(v_suc, public.sucursal_actual());
  h := public._horario_dia(hoy_local(), v_suc);

  if tel is not null then
    select * into ya from visitas
     where sucursal_id = v_suc and fecha = hoy_local() and telefono = left(tel, 20) and estado in ('espera','atendiendo')
     order by turno desc limit 1;
    if found then return json_build_object('turno', ya.turno, 'token', ya.token, 'repetido', true); end if;

    select * into cit from citas c
     where c.sucursal_id = v_suc and c.telefono = regexp_replace(tel, '[^0-9]', '', 'g') and public._puede_llegar(c)
     order by c.hora limit 1;
    if found then
      v := public._pasar_a_fila(cit.id);
      return json_build_object('turno', v.turno, 'token', v.token, 'de_cita', true, 'hora_cita', to_char(cit.fecha + cit.hora, 'HH24:MI'));
    end if;
  end if;

  est := public._abierto_hoy(v_suc);
  if not (est->>'abierto')::boolean then raise exception 'Cerrado'; end if;
  if ahora_local()::time + make_interval(mins => public._espera(hoy_local(), null, v_suc) + coalesce(dur, 30)) > h.cierra then
    raise exception 'Ya no alcanza el tiempo hoy';
  end if;

  v_turno := public.registrar_visita(p_nombre, p_telefono, p_servicio_id);
  select token into v_token from visitas where sucursal_id = v_suc and fecha = hoy_local() and turno = v_turno;
  return json_build_object('turno', v_turno, 'token', v_token);
end $$;

-- Datos de la sucursal que ve el cliente en su turno y en su cita
create or replace function public._suc_json(p_suc bigint) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object('id', id, 'nombre', nombre, 'slug', slug, 'direccion', direccion, 'mapa', mapa,
                           'whatsapp', whatsapp, 'resenas', resenas) from sucursales where id = p_suc
$$;

create or replace function public.estado_turno(p_token uuid) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'turno',     v.turno,
    'fecha',     v.fecha,
    'es_hoy',    v.fecha = hoy_local(),
    'estado',    v.estado,
    'nombre',    split_part(v.cliente_nombre, ' ', 1),
    'servicio',  s.nombre,
    'precio',    s.precio,
    'barbero',   b.nombre,
    'de_cita',   v.hora_cita is not null,
    'antes',     (select count(*) from visitas w
                   where w.sucursal_id = v.sucursal_id and w.fecha = v.fecha and w.estado = 'espera' and w.id <> v.id and public._va_antes(w, v)),
    'minutos',   case when v.estado = 'espera' then public._espera(v.fecha, v.id, v.sucursal_id) end,
    'sucursal',  public._suc_json(v.sucursal_id)
  )
  from visitas v
  left join servicios s on s.id = v.servicio_id
  left join barberos  b on b.id = v.barbero_id
  where v.token = p_token
$$;

-- ---------- Citas ----------
-- Los límites (2 pendientes, 1 por día) son por teléfono en TODAS las sucursales
create or replace function public.agendar_cita(
  p_nombre text, p_telefono text, p_servicio_id bigint, p_barbero_id bigint, p_fecha date, p_hora time
) returns json
language plpgsql security definer set search_path = public as $$
declare
  dur int;
  v_suc bigint;
  tel text := regexp_replace(coalesce(p_telefono, ''), '[^0-9]', '', 'g');
  r   citas;
begin
  p_nombre := btrim(coalesce(p_nombre, ''));
  if char_length(p_nombre) < 2 or char_length(p_nombre) > 80 then raise exception 'Nombre inválido'; end if;
  if char_length(tel) < 10 or char_length(tel) > 20 then raise exception 'Teléfono inválido'; end if;
  select s.duracion_min, s.sucursal_id into dur, v_suc from servicios s join sucursales u on u.id = s.sucursal_id
   where s.id = p_servicio_id and s.activo and u.activa;
  if dur is null then raise exception 'Servicio inválido'; end if;
  if extract(minute from p_hora)::int % 30 <> 0 or extract(second from p_hora) <> 0 then
    raise exception 'Hora inválida';
  end if;

  perform pg_advisory_xact_lock(hashtext('cita-tel-' || tel));
  perform pg_advisory_xact_lock(hashtext('cita-' || p_fecha::text));

  if (select count(*) from citas where telefono = tel and estado = 'agendada'
        and (fecha + hora) >= ahora_local()) >= 2 then
    raise exception 'Ya tienes 2 citas agendadas';
  end if;
  if exists (select 1 from citas where telefono = tel and estado = 'agendada' and fecha = p_fecha) then
    raise exception 'Ya tienes una cita ese día';
  end if;
  if not public._cita_cabe(p_fecha, p_hora, dur, p_barbero_id, null, v_suc) then
    raise exception 'Ese horario ya no está disponible';
  end if;

  insert into citas (sucursal_id, fecha, hora, duracion_min, cliente_nombre, telefono, servicio_id, barbero_id)
  values (v_suc, p_fecha, p_hora, dur, p_nombre, tel, p_servicio_id, p_barbero_id)
  returning * into r;
  return json_build_object('token', r.token, 'fecha', r.fecha, 'hora', to_char(r.fecha + r.hora, 'HH24:MI'));
end $$;

create or replace function public.agendar_cita_staff(
  p_nombre text, p_telefono text, p_servicio_id bigint, p_barbero_id bigint,
  p_fecha date, p_hora time, p_forzar boolean default false
) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  dur int;
  v_suc bigint;
  tel text := regexp_replace(coalesce(p_telefono, ''), '[^0-9]', '', 'g');
  v_id bigint;
begin
  if public.mi_rol() is null then raise exception 'Sin permiso'; end if;
  if p_forzar and public.mi_rol() <> 'admin' then raise exception 'Solo el admin puede forzar una cita'; end if;
  p_nombre := btrim(coalesce(p_nombre, ''));
  if char_length(p_nombre) < 2 or char_length(p_nombre) > 80 then raise exception 'Nombre inválido'; end if;
  if char_length(tel) < 10 or char_length(tel) > 20 then raise exception 'Teléfono inválido'; end if;
  select duracion_min, sucursal_id into dur, v_suc from servicios where id = p_servicio_id and activo;
  if dur is null or (public.mi_rol() <> 'admin' and v_suc <> public.sucursal_actual()) then raise exception 'Servicio inválido'; end if;

  perform pg_advisory_xact_lock(hashtext('cita-' || p_fecha::text));
  if not p_forzar and not public._cita_cabe(p_fecha, p_hora, dur, p_barbero_id, null, v_suc) then
    raise exception 'Ese horario no está disponible';
  end if;

  insert into citas (sucursal_id, fecha, hora, duracion_min, cliente_nombre, telefono, servicio_id, barbero_id)
  values (v_suc, p_fecha, p_hora, dur, p_nombre, tel, p_servicio_id, p_barbero_id)
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.tg_agendar_cita(
  p_nombre text, p_telefono text, p_servicio_id bigint, p_barbero_id bigint,
  p_fecha date, p_hora time
) returns json
language plpgsql security definer set search_path = public as $$
declare
  dur int;
  v_suc bigint;
  tel text := regexp_replace(coalesce(p_telefono, ''), '[^0-9]', '', 'g');
  c citas;
begin
  p_nombre := btrim(coalesce(p_nombre, ''));
  if char_length(p_nombre) < 2 or char_length(p_nombre) > 80 then raise exception 'Nombre inválido'; end if;
  if char_length(tel) < 10 or char_length(tel) > 20 then raise exception 'Teléfono inválido (necesito 10 dígitos)'; end if;
  select duracion_min, sucursal_id into dur, v_suc from servicios where id = p_servicio_id and activo;
  if dur is null then raise exception 'Servicio inválido'; end if;
  if p_fecha < public.hoy_local() then raise exception 'Esa fecha ya pasó'; end if;

  perform pg_advisory_xact_lock(hashtext('cita-' || p_fecha::text));
  if not public._cita_cabe(p_fecha, p_hora, dur, p_barbero_id, null, v_suc) then
    raise exception 'Ese horario no está disponible';
  end if;

  insert into citas (sucursal_id, fecha, hora, duracion_min, cliente_nombre, telefono, servicio_id, barbero_id)
  values (v_suc, p_fecha, p_hora, dur, p_nombre, tel, p_servicio_id, p_barbero_id)
  returning * into c;
  return json_build_object('id', c.id, 'token', c.token);
end $$;

create or replace function public.mover_cita(
  p_id bigint, p_fecha date, p_hora time, p_barbero_id bigint, p_forzar boolean default false
) returns boolean
language plpgsql security definer set search_path = public as $$
declare c citas;
begin
  if public.mi_rol() is null then raise exception 'Sin permiso'; end if;
  if p_forzar and public.mi_rol() <> 'admin' then raise exception 'Solo el admin puede forzar una cita'; end if;
  perform pg_advisory_xact_lock(hashtext('cita-' || p_fecha::text));
  select * into c from citas where id = p_id for update;
  if not found or (public.mi_rol() <> 'admin' and c.sucursal_id <> public.sucursal_actual()) then raise exception 'La cita no existe'; end if;
  if c.estado <> 'agendada' then raise exception 'Solo se mueven citas pendientes'; end if;
  if not p_forzar and not public._cita_cabe(p_fecha, p_hora, c.duracion_min, p_barbero_id, p_id, c.sucursal_id) then
    raise exception 'Ese horario no está disponible';
  end if;
  update citas set fecha = p_fecha, hora = p_hora, barbero_id = p_barbero_id where id = p_id;
  return true;
end $$;

create or replace function public.citas_en_bloqueo(
  p_fecha_ini date, p_fecha_fin date, p_hora_ini time, p_hora_fin time, p_barbero bigint
) returns json
language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(json_build_object('id', c.id, 'fecha', c.fecha, 'hora', to_char(c.fecha + c.hora, 'HH24:MI'),
                                             'nombre', c.cliente_nombre, 'telefono', c.telefono) order by c.fecha, c.hora), '[]'::json)
  from citas c
  where public.mi_rol() is not null and c.sucursal_id = public.sucursal_actual()
    and c.estado = 'agendada' and c.fecha between p_fecha_ini and p_fecha_fin
    and (p_barbero is null or c.barbero_id = p_barbero)
    and (p_hora_ini is null or (public._min(c.hora) < public._min(p_hora_fin)
                                and public._min(c.hora) + c.duracion_min > public._min(p_hora_ini)))
$$;

create or replace function public.estado_cita(p_token uuid) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'fecha',    c.fecha,
    'hora',     to_char(c.fecha + c.hora, 'HH24:MI'),
    'duracion', c.duracion_min,
    'estado',   case when c.estado = 'agendada' and (c.fecha + c.hora) < ahora_local() - interval '2 hours'
                     then 'no_vino' else c.estado end,
    'nombre',   split_part(c.cliente_nombre, ' ', 1),
    'servicio', s.nombre,
    'precio',   s.precio,
    'barbero',  b.nombre,
    'cancelable', c.estado = 'agendada' and (c.fecha + c.hora) > ahora_local(),
    'pasada',   (c.fecha + c.hora) < ahora_local() - interval '2 hours',
    'puede_llegar', public._puede_llegar(c),
    'llegar_desde', to_char((c.fecha + c.hora) - interval '45 minutes', 'HH24:MI'),
    'turno',    v.turno,
    'turno_token', v.token,
    'turno_estado', v.estado,
    'confirmada', c.confirmada_en is not null,
    'aviso_celular', c.aviso_celular,
    'retraso_min', case when c.estado = 'agendada' and c.fecha = (ahora_local())::date
                        and c.retraso_en > now() - interval '3 hours' then c.retraso_min end,
    'sucursal', public._suc_json(c.sucursal_id)
  )
  from citas c
  join servicios s on s.id = c.servicio_id
  left join barberos b on b.id = c.barbero_id
  left join visitas v on v.id = c.visita_id
  where c.token = p_token
$$;

-- ---------- Quién trabaja en unas fechas: solo toca a los barberos de esta sucursal ----------
create or replace function public.guardar_turno_dias(p_fechas date[], p_turnos json) returns boolean
language plpgsql security definer set search_path = public as $$
declare d json; f date; v_suc bigint := public.sucursal_actual();
begin
  if public.mi_rol() is distinct from 'admin' then raise exception 'Solo el administrador puede cambiar turnos'; end if;
  if coalesce(array_length(p_fechas, 1), 0) = 0 or array_length(p_fechas, 1) > 62 then raise exception 'Elige de 1 a 62 días'; end if;
  delete from barbero_turno_dia where fecha = any(p_fechas) and barbero_id in (select id from barberos where sucursal_id = v_suc);
  if p_turnos is null then return true; end if;
  for d in select * from json_array_elements(p_turnos) loop
    if not exists (select 1 from barberos where id = (d->>'barbero_id')::bigint and sucursal_id = v_suc) then
      raise exception 'Ese barbero es de otra sucursal';
    end if;
    if (d->>'trabaja')::boolean and (d->>'sale')::time <= (d->>'entra')::time then
      raise exception 'La hora de salida debe ser después de la de entrada';
    end if;
    foreach f in array p_fechas loop
      insert into barbero_turno_dia (barbero_id, fecha, trabaja, entra, sale)
      values ((d->>'barbero_id')::bigint, f, (d->>'trabaja')::boolean,
              case when (d->>'trabaja')::boolean then (d->>'entra')::time end,
              case when (d->>'trabaja')::boolean then (d->>'sale')::time end);
    end loop;
  end loop;
  return true;
end $$;

-- ---------- Clientes: compartidos ----------
-- El admin ve la historia completa de cada cliente (todas las sucursales);
-- un barbero, lo mismo que antes: lo de hoy en su sucursal y lo suyo.
create or replace function public._visitas_clientes() returns setof visitas
language sql stable security definer set search_path = public as $$
  select * from visitas
   where public.mi_rol() = 'admin'
      or (public.mi_rol() = 'barbero' and sucursal_id = public.sucursal_actual()
          and (fecha = public.hoy_local() or barbero_id = public.mi_barbero()))
$$;
create or replace view public.clientes_resumen with (security_invoker = true) as
select
  coalesce(telefono, 'nombre:' || lower(btrim(cliente_nombre)))          as clave,
  (array_agg(cliente_nombre order by creado_en desc))[1]                 as nombre,
  max(telefono)                                                          as telefono,
  count(*) filter (where estado = 'cobrado')                             as visitas,
  coalesce(sum(monto + propina) filter (where estado = 'cobrado'), 0)    as gastado,
  min(fecha)                                                             as primera_visita,
  max(fecha)                                                             as ultima_visita,
  count(*) filter (where estado = 'cobrado' and not canje_lealtad and coalesce(monto, 0) > 0) as pagados,
  count(*) filter (where estado = 'cobrado' and canje_lealtad)           as canjes
from public._visitas_clientes()
where estado <> 'cancelado'
group by 1;
revoke all on public.clientes_resumen from anon;
grant select on public.clientes_resumen to authenticated;

-- ---------- Promos en días flojos, por sucursal ----------
create or replace function public._proponer_promos_de(p_suc bigint) returns int
language plpgsql security definer set search_path = public as $$
declare
  hoy      date := public.hoy_local();
  prom     numeric;
  total    int;
  r        record;
  v_f      date;
  h        horario;
  nuevas   int := 0;
  ids      bigint[] := '{}';
  v_id     bigint;
  v_url    text; v_sec text;
  dias_txt text[] := array['domingos','lunes','martes','miércoles','jueves','viernes','sábados'];
begin
  create temp table if not exists _conteo (f date, dow int, n int, man int, tar int) on commit drop;
  delete from _conteo where true;
  insert into _conteo
  select d::date, extract(dow from d)::int,
         (select count(*) from visitas v where v.sucursal_id = p_suc and v.fecha = d::date and v.estado = 'cobrado'),
         (select count(*) from visitas v where v.sucursal_id = p_suc and v.fecha = d::date and v.estado = 'cobrado'
                   and extract(hour from v.creado_en at time zone 'America/Mexico_City') < 14),
         (select count(*) from visitas v where v.sucursal_id = p_suc and v.fecha = d::date and v.estado = 'cobrado'
                   and extract(hour from v.creado_en at time zone 'America/Mexico_City') >= 14)
    from generate_series(hoy - 56, hoy - 1, interval '1 day') d
   where coalesce((public._horario_dia(d::date, p_suc)).abierto, false);

  select avg(n), sum(n) into prom, total from _conteo;
  if coalesce(total, 0) < 30 or (select count(distinct f) from _conteo) < 20 then return 0; end if;

  for r in
    select dow, avg(n) as p, avg(man) as pm, avg(tar) as pt, count(*) as dias
      from _conteo group by dow
     having count(*) >= 3 and avg(n) <= prom * 0.7
     order by avg(n)
  loop
    v_f := hoy + 1 + ((r.dow - extract(dow from hoy + 1)::int + 7) % 7);
    if v_f > hoy + 7 then continue; end if;
    if exists (select 1 from promos where sucursal_id = p_suc and fecha = v_f) then continue; end if;
    h := public._horario_dia(v_f, p_suc);
    if h.abierto is not true then continue; end if;
    insert into promos (sucursal_id, fecha, hora_ini, hora_fin, motivo)
    values (p_suc, v_f,
            case when h.abre >= '14:00' or h.cierra <= '14:00' then null when r.pm <= r.pt then h.abre else '14:00' end,
            case when h.abre >= '14:00' or h.cierra <= '14:00' then null when r.pm <= r.pt then '14:00' else h.cierra end,
            format('Los %s vienen %s%% menos clientes que el promedio (%s contra %s al día).',
                   dias_txt[r.dow + 1], round((1 - r.p / prom) * 100), round(r.p, 1), round(prom, 1)))
    returning id into v_id;
    ids := ids || v_id; nuevas := nuevas + 1;
    exit when nuevas >= 2;
  end loop;

  if nuevas > 0 then
    begin
      select valor into v_url from privado.ajustes where clave = 'avisos_url';
      select valor into v_sec from privado.ajustes where clave = 'avisos_secreto';
      if v_url is not null and v_sec is not null then
        perform net.http_post(url := v_url,
          body := jsonb_build_object('tipo', 'promo', 'promos', to_jsonb(ids)),
          headers := jsonb_build_object('Content-Type', 'application/json', 'x-avisos-secreto', v_sec));
      end if;
    exception when others then null;
    end;
  end if;
  return nuevas;
end $$;

-- La que corre sola cada mañana: todas las sucursales activas
create or replace function public._proponer_promos() returns int
language sql security definer set search_path = public as $$
  select coalesce(sum(public._proponer_promos_de(id)), 0)::int from sucursales where activa
$$;
create or replace function public.proponer_promos() returns int
language plpgsql security definer set search_path = public as $$
begin
  if public.mi_rol() is distinct from 'admin' then raise exception 'Solo el administrador'; end if;
  return public._proponer_promos_de(public.sucursal_actual());
end $$;

-- ---------- La fila camina sola, en cada sucursal abierta ----------
create or replace function public._automatizar_fila() returns void
language plpgsql security definer set search_path = public as $$
declare
  hoy   date := (ahora_local())::date;
  t     int  := public._min(ahora_local()::time);
  su    record;
  b     record;
  sig   bigint;
begin
  update visitas v
     set estado = 'cobrado', cobro_auto = true,
         monto = coalesce(v.monto, s.precio, 0), propina = coalesce(v.propina, 0),
         metodo_pago = coalesce(v.metodo_pago, 'efectivo')
    from servicios s
   where s.id = v.servicio_id and v.estado = 'atendiendo' and v.fecha = hoy
     and v.atendido_en is not null and v.barbero_id is not null
     and v.atendido_en + make_interval(mins => coalesce(s.duracion_min, 30) + 15) < now();

  for su in select id from sucursales where activa order by id loop
    continue when not coalesce((public._abierto_hoy(su.id) ->> 'abierto')::boolean, false);
    continue when public._bloqueado(null, hoy, t, t + 1, su.id);
    for b in select id from barberos where activo and sucursal_id = su.id order by id loop
      continue when exists (select 1 from visitas where fecha = hoy and estado = 'atendiendo' and barbero_id = b.id);
      continue when public._fuera_turno(b.id, hoy, t, t + 1);
      continue when public._bloqueado(b.id, hoy, t, t + 1, su.id);
      select id into sig from visitas
       where sucursal_id = su.id and fecha = hoy and estado = 'espera' and (barbero_id = b.id or barbero_id is null)
       order by (hora_cita is null), hora_cita, (barbero_id is null), turno
       limit 1;
      continue when sig is null;
      update visitas set estado = 'atendiendo', barbero_id = b.id where id = sig and estado = 'espera';
    end loop;
  end loop;
exception when others then
  raise notice 'automatizar_fila: %', sqlerrm;
end $$;

-- ---------- Asistente de Telegram: qué sucursal está viendo el admin ----------
alter table public.telegram_vinculos add column if not exists sucursal_id bigint references public.sucursales(id) on delete set null;

-- ---------- Tiempo real ----------
do $$ begin
  alter publication supabase_realtime add table public.sucursales;
exception when duplicate_object then null; when undefined_object then null; end $$;

-- ---------- Permisos ----------
revoke all on function public._suc_principal() from public, anon, authenticated;
revoke all on function public._suc_json(bigint) from public, anon, authenticated;
revoke all on function public._misma_sucursal() from public, anon, authenticated;
revoke all on function public._proteger_sucursal() from public, anon, authenticated;
revoke all on function public._barberos_hoy(bigint) from public, anon, authenticated;
revoke all on function public._horario_dia(date,bigint) from public, anon, authenticated;
revoke all on function public._bloqueado(bigint,date,int,int,bigint) from public, anon, authenticated;
revoke all on function public._cita_cabe(date,time,int,bigint,bigint,bigint) from public, anon, authenticated;
revoke all on function public._espera(date,bigint,bigint) from public, anon, authenticated;
revoke all on function public._abierto_hoy(bigint) from public, anon, authenticated;
revoke all on function public._proponer_promos_de(bigint) from public, anon, authenticated;
revoke all on function public._visitas_clientes() from public, anon;
revoke all on function public.crear_sucursal(text,text,text,text,boolean,boolean) from public, anon;
grant execute on function public._visitas_clientes() to authenticated;   -- la usa clientes_resumen; ella misma revisa el rol
grant execute on function public.crear_sucursal(text,text,text,text,boolean,boolean) to authenticated;
grant execute on function public.sucursal_actual() to anon, authenticated;
grant execute on function public.sucursal_filtro() to anon, authenticated;
do $$ begin
  grant execute on function public.sucursal_actual() to service_role;
  grant execute on function public._cita_cabe(date,time,int,bigint,bigint,bigint) to service_role;
exception when undefined_object then null; end $$;

commit;

-- Para que la página vea los cambios de inmediato
notify pgrst, 'reload schema';

-- Revisa el resultado: debe aparecer la sucursal principal
select id, nombre, slug, activa from public.sucursales order by id;
