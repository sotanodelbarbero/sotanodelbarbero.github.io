-- =========================================================
--  29 · Negocios: varias barberías DISTINTAS en la misma base de datos.
--  Pegar todo en Supabase > SQL Editor > Run (después de 28_estabilidad.sql).
--  Se puede volver a ejecutar sin problema. Si algo falla, no cambia nada.
--  OJO: si vuelves a ejecutar un archivo anterior (05 a 28), ejecuta
--  después este otra vez, porque aquél regresa funciones a su versión vieja.
--
--  Antes: una barbería con varias sucursales (24).
--  Ahora: muchas barberías (negocios), cada una con sus sucursales.
--  - Todo lo que ya existe queda en el primer negocio.
--  - Cada negocio tiene SUS clientes, sellos, recomendaciones, personal y
--    administradores. Un admin solo ve y cambia lo de su barbería.
--  - Dentro de un negocio todo sigue igual que en 24 (las sucursales comparten
--    clientes y sellos).
--
--  Cómo sabe la base de datos de qué barbería se trata:
--  - El personal (admin y barberos): por su cuenta. Siempre es la suya.
--  - Las páginas de clientes mandan la cabecera «x-negocio» con el nombre
--    corto de la barbería (el de su enlace: tudominio.com/sotano).
--  - Sin cabecera (páginas viejas, QR ya impresos) es el primer negocio.
--
--  Además hay una GUARDIA en cada tabla: si alguien con sesión intenta
--  cambiar algo de otra barbería (por cualquier camino), se rechaza.
-- =========================================================
begin;

do $$ begin
  if to_regclass('public.checadas') is null or to_regclass('public.pagos') is null or to_regclass('public.sucursales') is null then
    raise exception 'Primero ejecuta los archivos hasta el 28 (en orden) y luego este.';
  end if;
end $$;

-- Cambia un pedacito de una función que ya existe (el texto debe aparecer una sola vez).
-- Si el cambio ya está hecho, no hace nada: así este archivo se puede volver a ejecutar.
create or replace function public._parchar(p_fn regprocedure, p_viejo text, p_nuevo text) returns void
language plpgsql set search_path = public as $$
declare d text := pg_get_functiondef(p_fn); n int;
begin
  if position(p_nuevo in d) > 0 then return; end if;
  n := (length(d) - length(replace(d, p_viejo, ''))) / length(p_viejo);
  if n <> 1 then raise exception 'No se pudo actualizar %: el texto a cambiar aparece % veces', p_fn, n; end if;
  execute replace(d, p_viejo, p_nuevo);
end $$;
revoke all on function public._parchar(regprocedure, text, text) from public, anon, authenticated;

-- ---------- Los negocios ----------
create table if not exists public.negocios (
  id         bigint generated always as identity primary key,
  nombre     text not null check (char_length(btrim(nombre)) between 2 and 60),
  slug       text not null unique check (slug ~ '^[a-z][a-z0-9-]{1,39}$'),   -- va en el enlace: tudominio.com/sotano
  activo     boolean not null default true,     -- false = suspendido (nadie lo ve)
  creado_por uuid,
  creado_en  timestamptz not null default now()
);
insert into public.negocios (nombre, slug)
select 'Mi barbería', 'principal' where not exists (select 1 from public.negocios);

-- Lo que ven los clientes en todas las páginas (lo cambia el admin en Ajustes › Tu barbería)
alter table public.negocios add column if not exists corto     text;   -- para la barra y la portada: «Sótano»
alter table public.negocios add column if not exists logo      text;   -- dirección https de la imagen
alter table public.negocios add column if not exists instagram text;
alter table public.negocios add column if not exists whatsapp  text;   -- el de la barbería; cada sucursal puede tener el suyo
alter table public.negocios drop constraint if exists negocios_datos_ok;
alter table public.negocios add constraint negocios_datos_ok check (
  (corto is null or char_length(btrim(corto)) between 1 and 16)
  and (logo is null or (logo ~ '^https://' and char_length(logo) <= 500))
  and (instagram is null or (instagram ~ '^https://(www\.)?instagram\.com/' and char_length(instagram) <= 200))
  and (whatsapp is null or whatsapp ~ '^[0-9]{10,15}$'));

create or replace function public._neg_principal() returns bigint
language sql stable security definer set search_path = public as $$ select min(id) from negocios $$;

-- Cada sucursal es de un negocio
alter table public.sucursales add column if not exists negocio_id bigint references public.negocios(id);
update public.sucursales set negocio_id = public._neg_principal() where negocio_id is null;
alter table public.sucursales alter column negocio_id set not null;
alter table public.sucursales drop constraint if exists sucursales_slug_key;
alter table public.sucursales drop constraint if exists sucursales_slug_negocio;
alter table public.sucursales add constraint sucursales_slug_negocio unique (negocio_id, slug);

-- Cada cuenta del personal es de un negocio. Sin negocio no tiene permisos.
alter table public.perfiles add column if not exists negocio_id bigint references public.negocios(id);
update public.perfiles set negocio_id = public._neg_principal() where negocio_id is null;
create index if not exists perfiles_negocio_idx on public.perfiles (negocio_id);

-- ---------- Quién soy y de qué barbería es esta petición ----------
create or replace function public.mi_rol() returns text
language sql stable security definer set search_path = public as $$
  select rol from perfiles where user_id = auth.uid() and negocio_id is not null
$$;
create or replace function public.mi_barbero() returns bigint
language sql stable security definer set search_path = public as $$
  select barbero_id from perfiles where user_id = auth.uid() and negocio_id is not null
$$;
create or replace function public.mi_negocio() returns bigint
language sql stable security definer set search_path = public as $$
  select negocio_id from perfiles where user_id = auth.uid() and rol is not null
$$;

-- Negocio de esta petición: el del personal; si no, el de la cabecera x-negocio.
-- Una cabecera con un negocio que no existe (o suspendido) = ninguno: no se ve nada.
create or replace function public.negocio_actual() returns bigint
language plpgsql stable security definer set search_path = public as $$
declare v bigint := public.mi_negocio(); h json; v_h text;
begin
  if v is not null then return v; end if;
  h := nullif(current_setting('request.headers', true), '')::json;
  v_h := lower(h ->> 'x-negocio');
  if v_h is not null then
    select id into v from negocios where slug = v_h and activo;
    return v;
  end if;
  v_h := h ->> 'x-sucursal';
  if v_h ~ '^[0-9]{1,9}$' then
    select s.negocio_id into v from sucursales s join negocios n on n.id = s.negocio_id where s.id = v_h::bigint and n.activo;
    if v is not null then return v; end if;
  end if;
  select id into v from negocios where id = public._neg_principal() and activo;
  return v;
end $$;

create or replace function public._suc_principal(p_neg bigint) returns bigint
language sql stable security definer set search_path = public as $$ select min(id) from sucursales where negocio_id = p_neg $$;
create or replace function public._suc_principal() returns bigint
language sql stable security definer set search_path = public as $$ select public._suc_principal(public.negocio_actual()) $$;

-- Todas las sucursales del mismo negocio que esta
create or replace function public._hermanas(p_suc bigint) returns bigint[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(s.id), '{}') from sucursales s where s.negocio_id = (select negocio_id from sucursales where id = p_suc)
$$;

-- Sucursal de esta petición (siempre del negocio de la petición; vacía solo si no hay negocio)
create or replace function public.sucursal_actual() returns bigint
language plpgsql stable security definer set search_path = public as $$
declare
  v_rol text := public.mi_rol();
  v_neg bigint;
  v_h   text;
  v_id  bigint;
begin
  if v_rol = 'barbero' then
    select sucursal_id into v_id from barberos where id = public.mi_barbero();
    if v_id is not null then return v_id; end if;
  end if;
  v_neg := public.negocio_actual();
  if v_neg is null then return null; end if;
  v_h := nullif(current_setting('request.headers', true), '')::json ->> 'x-sucursal';
  if v_h ~ '^[0-9]{1,9}$' then
    select id into v_id from sucursales where id = v_h::bigint and negocio_id = v_neg and (activa or v_rol = 'admin');
  elsif v_h is not null then
    select id into v_id from sucursales where slug = v_h and negocio_id = v_neg and (activa or v_rol = 'admin');
  end if;
  return coalesce(v_id, public._suc_principal(v_neg));
end $$;

-- Para las reglas de seguridad: qué sucursales se ven en esta petición.
-- El admin, cuando pide «todas» o en los avisos en vivo (sin cabeceras), ve todas
-- las de SU negocio; los demás, solo la sucursal de la petición.
create or replace function public.sucursales_visibles() returns bigint[]
language plpgsql stable security definer set search_path = public as $$
declare v_h text := nullif(current_setting('request.headers', true), '');
begin
  if public.mi_rol() = 'admin' and (v_h is null or v_h::json ->> 'x-sucursal' = 'todas') then
    return array(select id from sucursales where negocio_id = public.mi_negocio());
  end if;
  return array[public.sucursal_actual()];
end $$;

alter table public.sucursales alter column negocio_id set default public.negocio_actual();

-- ---------- Seguridad: cada fila solo se ve en su negocio ----------
do $$
declare t text;
begin
  for t in select c.table_name from information_schema.columns c
             join information_schema.tables x on x.table_schema = c.table_schema and x.table_name = c.table_name and x.table_type = 'BASE TABLE'
            where c.table_schema = 'public' and c.column_name = 'sucursal_id' order by 1 loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists solo_mi_sucursal on public.%I', t);
    execute format('create policy solo_mi_sucursal on public.%I as restrictive for all to anon, authenticated
                    using (sucursal_id = any ((select public.sucursales_visibles())::bigint[]))
                    with check (sucursal_id = any ((select public.sucursales_visibles())::bigint[]))', t);
  end loop;
end $$;

-- Sucursales: se ven las del negocio de la petición
drop policy if exists sucursales_publicas on public.sucursales;
drop policy if exists sucursales_staff on public.sucursales;
drop policy if exists sucursales_admin on public.sucursales;
create policy sucursales_publicas on public.sucursales for select to anon
  using (activa and negocio_id = (select public.negocio_actual()));
create policy sucursales_staff on public.sucursales for select to authenticated
  using (negocio_id = (select public.negocio_actual()) and (activa or (select public.mi_rol()) = 'admin'));
create policy sucursales_admin on public.sucursales for update to authenticated
  using ((select public.mi_rol()) = 'admin' and negocio_id = (select public.mi_negocio()))
  with check ((select public.mi_rol()) = 'admin' and negocio_id = (select public.mi_negocio()));

create or replace function public._proteger_sucursal() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.negocio_id is distinct from old.negocio_id then raise exception 'Una sucursal no se puede pasar a otra barbería'; end if;
  if not new.activa and new.id = public._suc_principal(new.negocio_id) then raise exception 'La sucursal principal no se puede ocultar'; end if;
  return new;
end $$;

-- Negocios: se ve el de la petición; su admin le cambia el nombre
alter table public.negocios enable row level security;
drop policy if exists negocios_leer on public.negocios;
drop policy if exists negocios_admin on public.negocios;
create policy negocios_leer on public.negocios for select to anon, authenticated
  using (id = (select public.negocio_actual()));
create policy negocios_admin on public.negocios for update to authenticated
  using ((select public.mi_rol()) = 'admin' and id = (select public.mi_negocio()))
  with check ((select public.mi_rol()) = 'admin' and id = (select public.mi_negocio()));

create or replace function public._proteger_negocio() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- El enlace y la suspensión no los cambia el admin (romperían los QR y enlaces que ya repartió)
  if auth.uid() is not null and (new.slug is distinct from old.slug or new.activo is distinct from old.activo
                                 or new.creado_por is distinct from old.creado_por) then
    raise exception 'Eso no se puede cambiar desde el panel';
  end if;
  return new;
end $$;
drop trigger if exists proteger_negocio on public.negocios;
create trigger proteger_negocio before update on public.negocios
  for each row execute function public._proteger_negocio();

-- Perfiles: el admin ve y cambia solo a su personal
drop policy if exists perfiles_leer on public.perfiles;
drop policy if exists perfiles_admin on public.perfiles;
create policy perfiles_leer on public.perfiles for select to authenticated
  using (user_id = auth.uid() or ((select public.mi_rol()) = 'admin' and negocio_id = (select public.mi_negocio())));
create policy perfiles_admin on public.perfiles for update to authenticated
  using ((select public.mi_rol()) = 'admin' and negocio_id = (select public.mi_negocio()))
  with check ((select public.mi_rol()) = 'admin' and negocio_id = (select public.mi_negocio()));

-- Un perfil ligado a un barbero es del negocio de ese barbero; nadie se cambia de barbería solo
create or replace function public._perfil_negocio() returns trigger
language plpgsql security definer set search_path = public as $$
declare v bigint;
begin
  if new.barbero_id is not null then
    select s.negocio_id into v from barberos b join sucursales s on s.id = b.sucursal_id where b.id = new.barbero_id;
    if new.negocio_id is null then new.negocio_id := v;
    elsif new.negocio_id is distinct from v then raise exception 'Ese barbero es de otra barbería';
    end if;
  end if;
  -- Dar permisos a mano (SQL Editor) mientras solo hay una barbería: es de esa
  if new.rol is not null and new.negocio_id is null and (select count(*) from negocios) = 1 then
    new.negocio_id := public._neg_principal();
  end if;
  if tg_op = 'UPDATE' and old.negocio_id is not null and new.negocio_id is distinct from old.negocio_id and auth.uid() is not null then
    raise exception 'Una cuenta no se puede pasar a otra barbería';
  end if;
  return new;
end $$;
drop trigger if exists perfil_negocio on public.perfiles;
create trigger perfil_negocio before insert or update on public.perfiles
  for each row execute function public._perfil_negocio();
alter table public.perfiles drop constraint if exists perfiles_rol_con_negocio;
alter table public.perfiles add constraint perfiles_rol_con_negocio check (rol is null or negocio_id is not null);

-- «Debe quedar al menos un administrador» ahora es por barbería
select public._parchar('public._proteger_admin()',
  'where rol = ''admin'' and user_id <> old.user_id',
  'where rol = ''admin'' and user_id <> old.user_id and negocio_id is not distinct from old.negocio_id');

-- ---------- Lo que antes era de toda la base de datos ahora es de cada negocio ----------
-- Tarjeta de lealtad: una por negocio (su id es el del negocio)
drop policy if exists lealtad_staff_leer on public.lealtad;
drop policy if exists lealtad_admin on public.lealtad;
alter table public.lealtad drop constraint if exists lealtad_id_check;
alter table public.lealtad alter column id drop default;
alter table public.lealtad alter column id type bigint;
update public.lealtad set id = public._neg_principal() where id = 1 and not exists (select 1 from public.negocios where id = 1);
alter table public.lealtad drop constraint if exists lealtad_negocio_fk;
alter table public.lealtad add constraint lealtad_negocio_fk foreign key (id) references public.negocios(id);
insert into public.lealtad (id) select id from public.negocios on conflict (id) do nothing;
create policy lealtad_staff_leer on public.lealtad for select to authenticated
  using ((select public.mi_rol()) is not null and id = (select public.mi_negocio()));
create policy lealtad_admin on public.lealtad for update to authenticated
  using ((select public.mi_rol()) = 'admin' and id = (select public.mi_negocio()))
  with check ((select public.mi_rol()) = 'admin' and id = (select public.mi_negocio()));

-- Recomendaciones
alter table public.recomendaciones add column if not exists negocio_id bigint references public.negocios(id);
update public.recomendaciones r set negocio_id = coalesce(
  (select s.negocio_id from visitas v join sucursales s on s.id = v.sucursal_id where v.id = r.visita_id), public._neg_principal())
 where negocio_id is null;
alter table public.recomendaciones alter column negocio_id set not null;
alter table public.recomendaciones drop constraint if exists recomendaciones_tel_nuevo_key;
alter table public.recomendaciones drop constraint if exists recomendaciones_negocio_tel;
alter table public.recomendaciones add constraint recomendaciones_negocio_tel unique (negocio_id, tel_nuevo);
drop policy if exists recomendaciones_staff on public.recomendaciones;
create policy recomendaciones_staff on public.recomendaciones for select to authenticated
  using ((select public.mi_rol()) is not null and negocio_id = (select public.mi_negocio()));

-- Códigos de amigo
alter table public.codigos_amigo add column if not exists negocio_id bigint references public.negocios(id);
update public.codigos_amigo set negocio_id = public._neg_principal() where negocio_id is null;
alter table public.codigos_amigo alter column negocio_id set not null;
alter table public.codigos_amigo drop constraint if exists codigos_amigo_tel_key;
alter table public.codigos_amigo drop constraint if exists codigos_amigo_negocio_tel;
alter table public.codigos_amigo add constraint codigos_amigo_negocio_tel unique (negocio_id, tel);

-- A quién ya se le escribió «te extrañamos»
alter table public.regreso_contactos add column if not exists negocio_id bigint references public.negocios(id);
update public.regreso_contactos set negocio_id = public._neg_principal() where negocio_id is null;
alter table public.regreso_contactos alter column negocio_id set not null;
alter table public.regreso_contactos alter column negocio_id set default public.mi_negocio();
alter table public.regreso_contactos drop constraint if exists regreso_contactos_pkey;
alter table public.regreso_contactos add constraint regreso_contactos_pkey primary key (negocio_id, tel);
drop policy if exists regreso_staff on public.regreso_contactos;
create policy regreso_staff on public.regreso_contactos for all to authenticated
  using ((select public.mi_rol()) is not null and negocio_id = (select public.mi_negocio()))
  with check ((select public.mi_rol()) is not null and negocio_id = (select public.mi_negocio()));

-- ---------- La guardia ----------
-- Pase por donde pase (una función del panel, una regla vieja, un error nuestro),
-- quien tiene sesión no puede crear, cambiar ni borrar filas de otra barbería.
-- Sin sesión (clientes con su enlace, tareas automáticas) no aplica: ahí manda
-- la sucursal de la petición o el enlace secreto de la cita.
create or replace function public._guardia_negocio() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_mio bigint; v_neg bigint; r jsonb; modo text := tg_argv[0];
begin
  if auth.uid() is null then return coalesce(new, old); end if;
  v_mio := public.mi_negocio();
  if v_mio is null then return coalesce(new, old); end if;   -- cliente con cuenta, sin barbería
  foreach r in array array[case when tg_op <> 'INSERT' then to_jsonb(old) end, case when tg_op <> 'DELETE' then to_jsonb(new) end] loop
    continue when r is null;
    v_neg := case modo
      when 'suc'     then (select negocio_id from sucursales where id = (r ->> 'sucursal_id')::bigint)
      when 'barbero' then (select s.negocio_id from barberos b join sucursales s on s.id = b.sucursal_id where b.id = (r ->> 'barbero_id')::bigint)
      when 'neg'     then (r ->> 'negocio_id')::bigint
      when 'id'      then (r ->> 'id')::bigint
      when 'pedido'  then (select s.negocio_id from pedidos p join sucursales s on s.id = p.sucursal_id where p.id = (r ->> 'pedido_id')::bigint)
      when 'cita'    then (select s.negocio_id from citas c join sucursales s on s.id = c.sucursal_id where c.id = (r ->> 'cita_id')::bigint)
    end;
    continue when v_neg is null;   -- fila incompleta: que la rechacen sus propias reglas
    if v_neg <> v_mio then
      raise exception 'Eso es de otra barbería' using errcode = '42501';
    end if;
  end loop;
  return coalesce(new, old);
end $$;

do $$
declare t text; m text;
begin
  for t, m in
    select c.table_name, 'suc' from information_schema.columns c
      join information_schema.tables x on x.table_schema = c.table_schema and x.table_name = c.table_name and x.table_type = 'BASE TABLE'
     where c.table_schema = 'public' and c.column_name = 'sucursal_id'
    union all select * from (values ('barbero_turno', 'barbero'), ('barbero_turno_dia', 'barbero'), ('fotos_cortes', 'barbero'),
      ('recomendaciones', 'neg'), ('codigos_amigo', 'neg'), ('regreso_contactos', 'neg'), ('sucursales', 'neg'),
      ('lealtad', 'id'), ('negocios', 'id'), ('pedido_items', 'pedido'), ('cita_push', 'cita')) v(t, m)
  loop
    execute format('drop trigger if exists zz_guardia_negocio on public.%I', t);
    execute format('create trigger zz_guardia_negocio before insert or update or delete on public.%I
                    for each row execute function public._guardia_negocio(%L)', t, m);
  end loop;
end $$;

-- ---------- Clientes, sellos y recomendaciones: solo los de cada negocio ----------
create or replace function public._neg_de_token(p_token uuid) returns bigint
language sql stable security definer set search_path = public as $$
  select negocio_id from sucursales where id = coalesce(
    (select sucursal_id from visitas where token = p_token),
    (select sucursal_id from citas where token = p_token))
$$;

create or replace function public._sellos(p_tel text, p_neg bigint) returns json
language sql stable security definer set search_path = public as $$
  with l as (select * from lealtad where id = p_neg),
       x as (select count(*) filter (where not canje_lealtad and coalesce(monto, 0) > 0) as pagados,
                    count(*) filter (where canje_lealtad) as canjes
               from visitas where estado = 'cobrado' and _tel10(telefono) = _tel10(p_tel)
                and sucursal_id in (select id from sucursales where negocio_id = p_neg)),
       b as (select count(*) as bonos from recomendaciones
              where negocio_id = p_neg and (tel_nuevo = _tel10(p_tel) or tel_recomienda = _tel10(p_tel)))
  select case when l.activa and _tel10(p_tel) is not null then json_build_object(
    'cada', l.cada, 'premio', l.premio, 'pagados', x.pagados, 'canjes', x.canjes, 'bonos', b.bonos,
    'progreso', greatest(x.pagados + b.bonos - x.canjes * l.cada, 0),
    'toca', x.pagados + b.bonos - x.canjes * l.cada >= l.cada) end
  from l, x, b
$$;
create or replace function public._sellos(p_tel text) returns json
language sql stable security definer set search_path = public as $$ select public._sellos(p_tel, public.negocio_actual()) $$;

create or replace function public._nombre_de_tel(p_tel text, p_neg bigint) returns text
language sql stable security definer set search_path = public as $$
  select split_part(cliente_nombre, ' ', 1) from (
    select cliente_nombre, creado_en from visitas where _tel10(telefono) = p_tel and sucursal_id in (select id from sucursales where negocio_id = p_neg)
    union all select cliente_nombre, creado_en from citas where _tel10(telefono) = p_tel and sucursal_id in (select id from sucursales where negocio_id = p_neg)
  ) t order by creado_en desc limit 1
$$;
create or replace function public._nombre_de_tel(p_tel text) returns text
language sql stable security definer set search_path = public as $$ select public._nombre_de_tel(p_tel, public.negocio_actual()) $$;

create or replace function public.sellos_telefono(p_tel text) returns json
language plpgsql stable security definer set search_path = public as $$
begin
  if public.mi_rol() is null then raise exception 'Solo el personal'; end if;
  return public._sellos(p_tel, public.mi_negocio());
end $$;

create or replace function public.mis_sellos(p_token uuid) returns json
language sql stable security definer set search_path = public as $$
  select public._sellos(coalesce(
    (select telefono from visitas where token = p_token),
    (select telefono from citas where token = p_token)), public._neg_de_token(p_token))
$$;

create or replace function public.mis_novedades(p_token uuid) returns json
language sql stable security definer set search_path = public as $$
  with t as (select public._tel_de_token(p_token) as tel, public._neg_de_token(p_token) as neg)
  select json_build_object(
    'sellos', public._sellos(t.tel, t.neg),
    'amigos', coalesce((
      select json_agg(json_build_object(
               'id', r.id,
               'tipo', case when r.tel_recomienda = t.tel then 'recomendaste' else 'te_recomendaron' end,
               'amigo', case when r.tel_recomienda = t.tel then r.nombre_nuevo else r.nombre_recomienda end,
               'fecha', r.creado_en) order by r.creado_en desc)
      from (select * from recomendaciones where negocio_id = t.neg and (tel_recomienda = t.tel or tel_nuevo = t.tel)
             order by creado_en desc limit 5) r), '[]'::json))
  from t where t.tel is not null
$$;

create or replace function public.mi_codigo_amigo(p_token uuid) returns json
language plpgsql security definer set search_path = public as $$
declare v_tel text := public._tel_de_token(p_token); v_neg bigint := public._neg_de_token(p_token); v_cod text;
begin
  if v_tel is null or v_neg is null then raise exception 'Sin teléfono'; end if;
  select codigo into v_cod from codigos_amigo where tel = v_tel and negocio_id = v_neg;
  while v_cod is null loop
    v_cod := upper(substr(translate(md5(random()::text || clock_timestamp()::text), '01', ''), 1, 6));
    if char_length(v_cod) < 6 or exists (select 1 from codigos_amigo where codigo = v_cod) then v_cod := null; continue; end if;
    insert into codigos_amigo (codigo, tel, negocio_id) values (v_cod, v_tel, v_neg);
  end loop;
  return json_build_object('codigo', v_cod, 'nombre', public._nombre_de_tel(v_tel, v_neg));
end $$;

create or replace function public.quien_recomienda(p_codigo text) returns text
language sql stable security definer set search_path = public as $$
  select public._nombre_de_tel(tel, negocio_id) from codigos_amigo
   where codigo = upper(btrim(p_codigo)) and negocio_id = public.negocio_actual()
$$;

create or replace function public.poner_recomendador(p_token uuid, p_ref text) returns json
language plpgsql security definer set search_path = public as $$
declare
  v_tel text := public._tel_de_token(p_token);
  v_neg bigint := public._neg_de_token(p_token);
  v_sucs bigint[];
  v_ref text;
begin
  if v_tel is null or v_neg is null then raise exception 'Necesitas poner tu teléfono'; end if;
  v_sucs := array(select id from sucursales where negocio_id = v_neg);
  select tel into v_ref from codigos_amigo where codigo = upper(btrim(coalesce(p_ref, ''))) and negocio_id = v_neg;
  v_ref := coalesce(v_ref, public._tel10(p_ref));
  if v_ref is null then raise exception 'Escribe el teléfono de quien te recomendó'; end if;
  if v_ref = v_tel then raise exception 'No te puedes recomendar a ti mismo'; end if;
  if exists (select 1 from visitas where estado = 'cobrado' and _tel10(telefono) = v_tel and sucursal_id = any(v_sucs))
     or exists (select 1 from recomendaciones where tel_nuevo = v_tel and negocio_id = v_neg) then
    raise exception 'La recomendación es solo para clientes nuevos';
  end if;
  if not exists (select 1 from visitas where estado = 'cobrado' and _tel10(telefono) = v_ref and sucursal_id = any(v_sucs)) then
    raise exception 'No encontramos a quien te recomendó como cliente';
  end if;
  update visitas set recomendado_por = v_ref where token = p_token;
  update citas   set recomendado_por = v_ref where token = p_token;
  return json_build_object('ok', true);
end $$;

create or replace function public._bono_amigo() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_ref text; v_tel text; v_id bigint; v_neg bigint; v_sucs bigint[];
begin
  if new.estado <> 'cobrado' or old.estado = 'cobrado' then return null; end if;
  v_ref := coalesce(new.recomendado_por, (select recomendado_por from citas where visita_id = new.id and recomendado_por is not null limit 1));
  v_tel := public._tel10(new.telefono);
  if v_ref is null or v_tel is null or v_ref = v_tel then return null; end if;
  select negocio_id into v_neg from sucursales where id = new.sucursal_id;
  v_sucs := array(select id from sucursales where negocio_id = v_neg);
  if exists (select 1 from visitas where id <> new.id and estado = 'cobrado' and _tel10(telefono) = v_tel and sucursal_id = any(v_sucs)) then return null; end if;
  if exists (select 1 from recomendaciones where tel_nuevo = v_tel and negocio_id = v_neg) then return null; end if;
  if not exists (select 1 from visitas where id <> new.id and estado = 'cobrado' and _tel10(telefono) = v_ref and sucursal_id = any(v_sucs)) then return null; end if;
  insert into recomendaciones (negocio_id, tel_nuevo, tel_recomienda, nombre_nuevo, nombre_recomienda, visita_id)
  values (v_neg, v_tel, v_ref, split_part(new.cliente_nombre, ' ', 1), public._nombre_de_tel(v_ref, v_neg), new.id)
  on conflict (negocio_id, tel_nuevo) do nothing
  returning id into v_id;
  if v_id is not null then
    begin
      perform public._tg_llamar(jsonb_build_object('tipo', 'amigo', 'id', v_id));   -- aviso por Telegram (si está instalado)
    exception when others then null;
    end;
  end if;
  return null;
end $$;

-- Clientes del panel: el admin ve los de todas SUS sucursales
select public._parchar('public.checar(text, double precision, double precision, double precision)',
  'pídele a Alejandro que la corrija', 'pídele al administrador que la corrija');

select public._parchar('public._visitas_clientes()',
  'where public.mi_rol() = ''admin''',
  'where (public.mi_rol() = ''admin'' and sucursal_id in (select s.id from sucursales s where s.negocio_id = public.mi_negocio()))');

-- Límites por teléfono (citas y pedidos): cuentan solo en este negocio
select public._parchar('public.agendar_cita(text, text, bigint, bigint, date, time)',
  'and (fecha + hora) >= ahora_local()) >= 2',
  'and (fecha + hora) >= ahora_local() and sucursal_id = any(public._hermanas(v_suc))) >= 2');
select public._parchar('public.agendar_cita(text, text, bigint, bigint, date, time)',
  'where telefono = tel and estado = ''agendada'' and fecha = p_fecha)',
  'where telefono = tel and estado = ''agendada'' and fecha = p_fecha and sucursal_id = any(public._hermanas(v_suc)))');
select public._parchar('public.crear_pedido(text, text, json, boolean, text)',
  'from pedidos where telefono = tel and estado in (''nuevo'',''listo''))',
  'from pedidos where telefono = tel and estado in (''nuevo'',''listo'') and sucursal_id = any(public._hermanas(v_suc)))');

-- Cerrar citas vencidas (lo pide el panel): solo las de su barbería
select public._parchar('public.cerrar_citas_vencidas()',
  'where estado = ''agendada'' and (fecha + hora) < ahora_local() - interval ''2 hours''',
  'where estado = ''agendada'' and (fecha + hora) < ahora_local() - interval ''2 hours''
     and sucursal_id in (select s.id from sucursales s where s.negocio_id = public.mi_negocio())');

-- Abrir sucursal: el nombre y el enlace no se repiten dentro del negocio
select public._parchar('public.crear_sucursal(text, text, text, text, boolean, boolean)',
  'where lower(nombre) = lower(p_nombre))',
  'where lower(nombre) = lower(p_nombre) and negocio_id = public.mi_negocio())');
select public._parchar('public.crear_sucursal(text, text, text, text, boolean, boolean)',
  'where slug = v_slug)',
  'where slug = v_slug and negocio_id = public.mi_negocio())');

-- ---------- Abrir una barbería nueva (registro) ----------
-- El enlace de una barbería a partir de lo que escribió: «Barbería Ñandú» → «barberia-nandu»
create or replace function public._slug_de(p_txt text) returns text
language plpgsql immutable set search_path = public as $$
declare v text := btrim(left(regexp_replace(translate(lower(btrim(coalesce(p_txt, ''))), 'áéíóúüñ', 'aeiouun'), '[^a-z0-9]+', '-', 'g'), 30), '-');
begin
  if v !~ '^[a-z]' then v := btrim('barberia-' || v, '-'); end if;
  if char_length(v) < 2 then v := 'barberia'; end if;
  -- Nombres que usa la página misma
  if v in ('www', 'app', 'api', 'panel', 'admin', 'registro', 'entrar', 'ayuda', 'soporte', 'precios', 'privacidad',
           'terminos', 'blog', 'static', 'assets', 'img', 'principal', 'negocio', 'barberia', 'cuenta') then
    v := v || '-1';
  end if;
  return v;
end $$;

-- Para la página de registro: cómo quedaría el enlace y si está libre
create or replace function public.enlace_libre(p_txt text) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object('slug', s, 'libre', not exists (select 1 from negocios where slug = s))
  from (select public._slug_de(left(p_txt, 80)) as s) x
$$;

-- Lo llama una cuenta recién creada que todavía no es de ninguna barbería.
-- Queda como su administrador, con una sucursal «Principal», horario y servicios de ejemplo.
create or replace function public.crear_negocio(p_nombre text, p_slug text default null) returns json
language plpgsql security definer set search_path = public as $$
declare
  v_base text; v_slug text; i int := 1; n negocios; v_suc bigint;
begin
  if auth.uid() is null then raise exception 'Primero crea tu cuenta'; end if;
  perform pg_advisory_xact_lock(hashtext('crear-negocio'));
  if exists (select 1 from perfiles where user_id = auth.uid() and negocio_id is not null) then
    raise exception 'Tu cuenta ya es de una barbería';
  end if;
  p_nombre := btrim(coalesce(p_nombre, ''));
  if char_length(p_nombre) < 2 or char_length(p_nombre) > 60 then raise exception 'Escribe el nombre (2 a 60 letras)'; end if;
  v_base := public._slug_de(coalesce(nullif(btrim(p_slug), ''), p_nombre));
  v_slug := v_base;
  if nullif(btrim(p_slug), '') is not null and exists (select 1 from negocios where slug = v_slug) then
    raise exception 'Ese enlace ya lo usa otra barbería';
  end if;
  while exists (select 1 from negocios where slug = v_slug) loop i := i + 1; v_slug := v_base || '-' || i; end loop;

  insert into negocios (nombre, slug, creado_por) values (p_nombre, v_slug, auth.uid()) returning * into n;
  insert into sucursales (negocio_id, nombre, slug) values (n.id, 'Principal', 'principal') returning id into v_suc;
  insert into horario (sucursal_id, dia, abierto)
  values (v_suc, 0, false), (v_suc, 1, true), (v_suc, 2, true), (v_suc, 3, true), (v_suc, 4, true), (v_suc, 5, true), (v_suc, 6, true);
  insert into servicios (sucursal_id, nombre, precio, orden)
  values (v_suc, 'Corte', 150, 1), (v_suc, 'Corte + barba', 220, 2), (v_suc, 'Barba', 100, 3);
  insert into lealtad (id) values (n.id) on conflict (id) do nothing;
  insert into perfiles (user_id, email) select id, email from auth.users where id = auth.uid() on conflict (user_id) do nothing;
  update perfiles set negocio_id = n.id, rol = 'admin', barbero_id = null where user_id = auth.uid();
  return json_build_object('id', n.id, 'nombre', n.nombre, 'slug', n.slug, 'sucursal_id', v_suc);
end $$;

-- ---------- Permisos ----------
revoke all on function public._neg_principal() from public, anon, authenticated;
revoke all on function public._suc_principal(bigint) from public, anon, authenticated;
revoke all on function public._suc_principal() from public, anon, authenticated;
revoke all on function public._hermanas(bigint) from public, anon, authenticated;
revoke all on function public._neg_de_token(uuid) from public, anon, authenticated;
revoke all on function public._sellos(text, bigint) from public, anon, authenticated;
revoke all on function public._sellos(text) from public, anon, authenticated;
revoke all on function public._nombre_de_tel(text, bigint) from public, anon, authenticated;
revoke all on function public._nombre_de_tel(text) from public, anon, authenticated;
revoke all on function public._guardia_negocio() from public, anon, authenticated;
revoke all on function public._perfil_negocio() from public, anon, authenticated;
revoke all on function public._proteger_negocio() from public, anon, authenticated;
revoke all on function public._proteger_sucursal() from public, anon, authenticated;
revoke all on function public.mi_negocio() from public, anon;
revoke all on function public.crear_negocio(text, text) from public, anon;
revoke all on function public._slug_de(text) from public, anon, authenticated;
grant execute on function public.enlace_libre(text) to anon, authenticated;
grant execute on function public.mi_negocio() to authenticated;
grant execute on function public.crear_negocio(text, text) to authenticated;
grant execute on function public.negocio_actual() to anon, authenticated;
grant execute on function public.sucursales_visibles() to anon, authenticated;
grant execute on function public.sucursal_actual() to anon, authenticated;
grant select on public.negocios to anon, authenticated;
do $$ begin
  grant execute on function public.negocio_actual() to service_role;
exception when undefined_object then null; end $$;

commit;
