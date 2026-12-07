-- =========================================================
--  23 · Trae a un amigo: un sello para cada uno
--
--  - El cliente comparte su enlace («cita.html?amigo=CÓDIGO») o el amigo
--    escribe el teléfono de quien lo recomendó al tomar turno o agendar.
--  - Cuando al amigo le cobran su PRIMER corte, los dos ganan +1 sello.
--  - Reglas: el amigo nunca había venido con ese teléfono, quien recomienda
--    ya vino al menos una vez, nadie se recomienda a sí mismo y cada amigo
--    da el bono una sola vez.
--  - La página del cliente le avisa (una sola vez, sin estorbar) cuando gana.
--
--  Ejecútalo DESPUÉS de 17_regreso_lealtad.sql (y de 22_telegram.sql si usas
--  el asistente). Se puede ejecutar varias veces.
-- =========================================================

alter table public.visitas add column if not exists recomendado_por text;   -- teléfono (10 dígitos) de quien lo recomendó
alter table public.citas   add column if not exists recomendado_por text;

-- Código corto para compartir (así el enlace no lleva el teléfono)
create table if not exists public.codigos_amigo (
  codigo    text primary key,
  tel       text not null unique,
  creado_en timestamptz not null default now()
);
-- Cada recomendación que ya dio su bono
create table if not exists public.recomendaciones (
  id                bigint generated always as identity primary key,
  tel_nuevo         text not null unique,
  tel_recomienda    text not null,
  nombre_nuevo      text,
  nombre_recomienda text,
  visita_id         bigint references public.visitas(id) on delete set null,
  creado_en         timestamptz not null default now()
);
create index if not exists recomendaciones_quien_idx on public.recomendaciones (tel_recomienda);

alter table public.codigos_amigo   enable row level security;
alter table public.recomendaciones enable row level security;
drop policy if exists recomendaciones_staff on public.recomendaciones;
create policy recomendaciones_staff on public.recomendaciones for select to authenticated
  using ((select public.mi_rol()) is not null);

-- ---------- Sellos: ahora cuentan también los bonos por recomendación ----------
create or replace function public._sellos(p_tel text) returns json
language sql stable security definer set search_path = public as $$
  with l as (select * from lealtad where id = 1),
       x as (select count(*) filter (where not canje_lealtad and coalesce(monto, 0) > 0) as pagados,
                    count(*) filter (where canje_lealtad) as canjes
               from visitas where estado = 'cobrado' and _tel10(telefono) = _tel10(p_tel)),
       b as (select count(*) as bonos from recomendaciones
              where tel_nuevo = _tel10(p_tel) or tel_recomienda = _tel10(p_tel))
  select case when l.activa and _tel10(p_tel) is not null then json_build_object(
    'cada', l.cada, 'premio', l.premio, 'pagados', x.pagados, 'canjes', x.canjes, 'bonos', b.bonos,
    'progreso', greatest(x.pagados + b.bonos - x.canjes * l.cada, 0),
    'toca', x.pagados + b.bonos - x.canjes * l.cada >= l.cada) end
  from l, x, b
$$;
revoke all on function public._sellos(text) from public, anon, authenticated;

-- Teléfono del cliente a partir del enlace de su turno o cita
create or replace function public._tel_de_token(p_token uuid) returns text
language sql stable security definer set search_path = public as $$
  select public._tel10(coalesce(
    (select telefono from visitas where token = p_token),
    (select telefono from citas where token = p_token)))
$$;
revoke all on function public._tel_de_token(uuid) from public, anon, authenticated;

-- Nombre (solo el primero) con el que más recientemente vino un teléfono
create or replace function public._nombre_de_tel(p_tel text) returns text
language sql stable security definer set search_path = public as $$
  select split_part(cliente_nombre, ' ', 1) from (
    select cliente_nombre, creado_en from visitas where _tel10(telefono) = p_tel
    union all select cliente_nombre, creado_en from citas where _tel10(telefono) = p_tel
  ) t order by creado_en desc limit 1
$$;
revoke all on function public._nombre_de_tel(text) from public, anon, authenticated;

-- ---------- Cliente: mi código para recomendar ----------
create or replace function public.mi_codigo_amigo(p_token uuid) returns json
language plpgsql security definer set search_path = public as $$
declare v_tel text := public._tel_de_token(p_token); v_cod text;
begin
  if v_tel is null then raise exception 'Sin teléfono'; end if;
  select codigo into v_cod from codigos_amigo where tel = v_tel;
  while v_cod is null loop
    v_cod := upper(substr(translate(md5(random()::text || clock_timestamp()::text), '01', ''), 1, 6));
    if char_length(v_cod) < 6 or exists (select 1 from codigos_amigo where codigo = v_cod) then v_cod := null; continue; end if;
    insert into codigos_amigo (codigo, tel) values (v_cod, v_tel);
  end loop;
  return json_build_object('codigo', v_cod, 'nombre', public._nombre_de_tel(v_tel));
end $$;
revoke all on function public.mi_codigo_amigo(uuid) from public;
grant execute on function public.mi_codigo_amigo(uuid) to anon, authenticated;

-- ---------- Amigo: ¿quién me recomendó? (solo el primer nombre) ----------
create or replace function public.quien_recomienda(p_codigo text) returns text
language sql stable security definer set search_path = public as $$
  select public._nombre_de_tel(tel) from codigos_amigo where codigo = upper(btrim(p_codigo))
$$;
revoke all on function public.quien_recomienda(text) from public;
grant execute on function public.quien_recomienda(text) to anon, authenticated;

-- ---------- Amigo: anotar quién lo recomendó (con el enlace de su turno o cita) ----------
create or replace function public.poner_recomendador(p_token uuid, p_ref text) returns json
language plpgsql security definer set search_path = public as $$
declare
  v_tel text := public._tel_de_token(p_token);
  v_ref text;
begin
  if v_tel is null then raise exception 'Necesitas poner tu teléfono'; end if;
  select tel into v_ref from codigos_amigo where codigo = upper(btrim(coalesce(p_ref, '')));
  v_ref := coalesce(v_ref, public._tel10(p_ref));
  if v_ref is null then raise exception 'Escribe el teléfono de quien te recomendó'; end if;
  if v_ref = v_tel then raise exception 'No te puedes recomendar a ti mismo'; end if;
  if exists (select 1 from visitas where estado = 'cobrado' and _tel10(telefono) = v_tel)
     or exists (select 1 from recomendaciones where tel_nuevo = v_tel) then
    raise exception 'La recomendación es solo para clientes nuevos';
  end if;
  if not exists (select 1 from visitas where estado = 'cobrado' and _tel10(telefono) = v_ref) then
    raise exception 'No encontramos a quien te recomendó como cliente';
  end if;
  update visitas set recomendado_por = v_ref where token = p_token;
  update citas   set recomendado_por = v_ref where token = p_token;
  return json_build_object('ok', true);
end $$;
revoke all on function public.poner_recomendador(uuid, text) from public;
grant execute on function public.poner_recomendador(uuid, text) to anon, authenticated;

-- ---------- Al cobrar el primer corte del amigo: +1 sello para cada uno ----------
create or replace function public._bono_amigo() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_ref text; v_tel text; v_id bigint;
begin
  if new.estado <> 'cobrado' or old.estado = 'cobrado' then return null; end if;
  v_ref := coalesce(new.recomendado_por, (select recomendado_por from citas where visita_id = new.id and recomendado_por is not null limit 1));
  v_tel := public._tel10(new.telefono);
  if v_ref is null or v_tel is null or v_ref = v_tel then return null; end if;
  if exists (select 1 from visitas where id <> new.id and estado = 'cobrado' and _tel10(telefono) = v_tel) then return null; end if;
  if exists (select 1 from recomendaciones where tel_nuevo = v_tel) then return null; end if;
  if not exists (select 1 from visitas where id <> new.id and estado = 'cobrado' and _tel10(telefono) = v_ref) then return null; end if;
  insert into recomendaciones (tel_nuevo, tel_recomienda, nombre_nuevo, nombre_recomienda, visita_id)
  values (v_tel, v_ref, split_part(new.cliente_nombre, ' ', 1), public._nombre_de_tel(v_ref), new.id)
  on conflict (tel_nuevo) do nothing
  returning id into v_id;
  if v_id is not null then
    begin
      perform public._tg_llamar(jsonb_build_object('tipo', 'amigo', 'id', v_id));   -- aviso por Telegram (si está instalado)
    exception when others then null;
    end;
  end if;
  return null;
end $$;
revoke all on function public._bono_amigo() from public, anon, authenticated;
drop trigger if exists bono_amigo on public.visitas;
create trigger bono_amigo after update of estado on public.visitas
  for each row execute function public._bono_amigo();

-- ---------- Cliente: novedades para avisarle en la página ----------
create or replace function public.mis_novedades(p_token uuid) returns json
language sql stable security definer set search_path = public as $$
  with t as (select public._tel_de_token(p_token) as tel)
  select json_build_object(
    'sellos', public._sellos(t.tel),
    'amigos', coalesce((
      select json_agg(json_build_object(
               'id', r.id,
               'tipo', case when r.tel_recomienda = t.tel then 'recomendaste' else 'te_recomendaron' end,
               'amigo', case when r.tel_recomienda = t.tel then r.nombre_nuevo else r.nombre_recomienda end,
               'fecha', r.creado_en) order by r.creado_en desc)
      from (select * from recomendaciones where tel_recomienda = t.tel or tel_nuevo = t.tel
             order by creado_en desc limit 5) r), '[]'::json))
  from t where t.tel is not null
$$;
revoke all on function public.mis_novedades(uuid) from public;
grant execute on function public.mis_novedades(uuid) to anon, authenticated;

-- Cuando el cliente con cita llega y pasa a la fila, su turno también dice quién lo recomendó
create or replace function public._copiar_recomendado() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.visita_id is not null and new.recomendado_por is not null and new.visita_id is distinct from old.visita_id then
    update visitas set recomendado_por = new.recomendado_por where id = new.visita_id and recomendado_por is null;
  end if;
  return null;
end $$;
revoke all on function public._copiar_recomendado() from public, anon, authenticated;
drop trigger if exists copiar_recomendado on public.citas;
create trigger copiar_recomendado after update of visita_id on public.citas
  for each row execute function public._copiar_recomendado();
