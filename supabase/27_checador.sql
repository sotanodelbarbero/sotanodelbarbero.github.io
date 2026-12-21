-- =========================================================
--  27 · Checador: entrada y salida del equipo.
--  Pegar todo en Supabase > SQL Editor > Run (después de 24_sucursales.sql).
--  Se puede volver a ejecutar sin problema. Si algo falla, no cambia nada.
--
--  Nada cambia para el equipo hasta que Alejandro lo enciende en el panel
--  (Equipo > Asistencia).
--  - Cada barbero checa desde su panel. La hora la pone la base de datos.
--  - Se compara con su turno (12_turnos.sql, 13_turno_dia.sql), el horario
--    de la barbería y los bloqueos (vacaciones, permisos).
--  - Si checa lejos del local o sin ubicación, se guarda igual pero queda
--    marcada para que Alejandro la revise. De la ubicación solo se guarda a
--    cuántos metros estaba, nunca las coordenadas.
--  - Los administradores no checan. Un barbero sin cuenta tampoco puede.
-- =========================================================
begin;

do $$ begin
  if to_regclass('public.sucursales') is null then raise exception 'Primero ejecuta 24_sucursales.sql y luego este.'; end if;
end $$;

-- ---------- Ajustes (una fila por sucursal) ----------
create table if not exists public.checador_config (
  sucursal_id bigint primary key default public.sucursal_actual() references public.sucursales(id),
  activo      boolean not null default false,
  tolerancia  int not null default 10 check (tolerancia between 0 and 60),       -- minutos
  lat         double precision check (lat between -90 and 90),
  lon         double precision check (lon between -180 and 180),
  radio_m     int not null default 150 check (radio_m between 30 and 2000),
  desde       date,                                                              -- antes de este día no hay faltas
  check ((lat is null) = (lon is null))
);
create or replace function public._checador_desde() returns trigger
language plpgsql set search_path = public as $$
begin
  if not new.activo then new.desde := null;
  elsif tg_op = 'INSERT' then new.desde := public.hoy_local();
  elsif not old.activo then new.desde := public.hoy_local();
  else new.desde := old.desde; end if;
  return new;
end $$;
drop trigger if exists checador_desde on public.checador_config;
create trigger checador_desde before insert or update on public.checador_config for each row execute function public._checador_desde();

-- A quien entra a trabajar después no se le cuentan faltas de antes
alter table public.barberos add column if not exists checa_desde date default public.hoy_local();

-- ---------- Un renglón por barbero y día ----------
create table if not exists public.checadas (
  id             bigint generated always as identity primary key,
  sucursal_id    bigint not null references public.sucursales(id),
  barbero_id     bigint not null references public.barberos(id) on delete cascade,
  fecha          date not null,
  -- Su turno de ese día, como estaba entonces (null = no le tocaba)
  debe_entrar    time,
  debe_salir     time,
  tolerancia     int not null default 10,
  entrada        timestamptz,
  salida         timestamptz,
  entrada_rev    text check (entrada_rev in ('ok','lejos','sin_ubicacion')),     -- null = no se pide ubicación
  salida_rev     text check (salida_rev in ('ok','lejos','sin_ubicacion')),
  entrada_metros int,
  salida_metros  int,
  revisada       boolean not null default false,                                 -- Alejandro ya la vio
  justificada    boolean not null default false,
  nota           text check (nota is null or char_length(nota) <= 200),
  corregida_en   timestamptz,
  unique (barbero_id, fecha),
  check (salida is null or (entrada is not null and salida >= entrada))
);
create index if not exists checadas_suc_idx on public.checadas (sucursal_id, fecha);

-- Quién corrigió qué
create table if not exists public.checadas_cambios (
  id          bigint generated always as identity primary key,
  sucursal_id bigint not null references public.sucursales(id),
  checada_id  bigint not null references public.checadas(id) on delete cascade,
  antes       jsonb,
  despues     jsonb not null,
  por         uuid,
  en          timestamptz not null default now()
);
create index if not exists checadas_cambios_idx on public.checadas_cambios (checada_id);

-- ---------- Seguridad: nadie escribe directo en las checadas, solo con las funciones ----------
do $$
declare t text;
begin
  foreach t in array array['checador_config','checadas','checadas_cambios'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists solo_mi_sucursal on public.%I', t);
    execute format('create policy solo_mi_sucursal on public.%I as restrictive for all to anon, authenticated
                    using ((select public.sucursal_filtro()) is null or sucursal_id = (select public.sucursal_filtro()))
                    with check ((select public.sucursal_filtro()) is null or sucursal_id = (select public.sucursal_filtro()))', t);
  end loop;
end $$;
drop policy if exists checador_config_admin on public.checador_config;
create policy checador_config_admin on public.checador_config for all to authenticated
  using ((select public.mi_rol()) = 'admin') with check ((select public.mi_rol()) = 'admin');
drop policy if exists checadas_leer on public.checadas;
create policy checadas_leer on public.checadas for select to authenticated
  using ((select public.mi_rol()) = 'admin' or ((select public.mi_rol()) = 'barbero' and barbero_id = (select public.mi_barbero())));
drop policy if exists checadas_cambios_leer on public.checadas_cambios;
create policy checadas_cambios_leer on public.checadas_cambios for select to authenticated using ((select public.mi_rol()) = 'admin');

-- =========================================================
--  Qué turno le toca a un barbero en una fecha (sin renglón = no trabaja)
-- =========================================================
create or replace function public._turno_de(p_barbero bigint, p_fecha date) returns table (entra time, sale time)
language plpgsql stable security definer set search_path = public as $$
declare b barberos; h horario; d barbero_turno_dia; k record;
begin
  select * into b from barberos x where x.id = p_barbero;
  if not found then return; end if;
  h := public._horario_dia(p_fecha, b.sucursal_id);
  if h.abierto is not true then return; end if;
  select * into d from barbero_turno_dia x where x.barbero_id = p_barbero and x.fecha = p_fecha;
  if found then
    if not d.trabaja then return; end if;
    entra := d.entra; sale := d.sale;
  elsif b.usa_turno then
    select t.entra, t.sale into entra, sale from barbero_turno t where t.barbero_id = p_barbero and t.dia = extract(dow from p_fecha)::int;
    if not found then return; end if;
    entra := greatest(entra, h.abre); sale := least(sale, h.cierra);
  else
    entra := h.abre; sale := h.cierra;
  end if;
  -- Vacaciones o permisos: todo el día, o solo al principio o al final de su turno
  for k in select x.hora_ini, x.hora_fin from bloqueos x
            where (x.barbero_id = p_barbero or (x.barbero_id is null and x.sucursal_id = b.sucursal_id))
              and p_fecha between x.fecha_ini and x.fecha_fin order by x.hora_ini nulls first loop
    if k.hora_ini is null then return; end if;
    if k.hora_ini <= entra and k.hora_fin > entra then entra := k.hora_fin; end if;
  end loop;
  for k in select x.hora_ini, x.hora_fin from bloqueos x
            where (x.barbero_id = p_barbero or (x.barbero_id is null and x.sucursal_id = b.sucursal_id))
              and p_fecha between x.fecha_ini and x.fecha_fin order by x.hora_fin desc loop
    if k.hora_fin >= sale and k.hora_ini < sale then sale := k.hora_ini; end if;
  end loop;
  if entra < sale then return next; end if;
end $$;

-- Checan los barberos activos con cuenta de barbero
create or replace function public._checa(p_barbero bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from barberos b join perfiles p on p.barbero_id = b.id and p.rol = 'barbero' where b.id = p_barbero and b.activo)
$$;

-- =========================================================
--  El barbero
-- =========================================================
create or replace function public.mi_checador() returns json
language plpgsql stable security definer set search_path = public as $$
declare v_b bigint := public.mi_barbero(); c checador_config; t record; k checadas; hoy date := public.hoy_local(); v_toca boolean;
begin
  if public.mi_rol() is distinct from 'barbero' or not public._checa(v_b) then return null; end if;
  select x.* into c from checador_config x join barberos b on b.sucursal_id = x.sucursal_id where b.id = v_b;
  if not found or not c.activo then return json_build_object('activo', false); end if;
  select * into t from public._turno_de(v_b, hoy);
  v_toca := found;
  select * into k from checadas where barbero_id = v_b and fecha = hoy;
  return json_build_object('activo', true, 'ubicacion', c.lat is not null, 'fecha', hoy, 'trabaja', v_toca or k.debe_entrar is not null,
    'entra', coalesce(k.debe_entrar, t.entra), 'sale', coalesce(k.debe_salir, t.sale), 'tolerancia', c.tolerancia,
    'entrada', k.entrada, 'salida', k.salida, 'entrada_rev', k.entrada_rev, 'salida_rev', k.salida_rev);
end $$;

create or replace function public.checar(p_tipo text, p_lat double precision default null, p_lon double precision default null, p_precision double precision default null) returns json
language plpgsql security definer set search_path = public as $$
declare
  v_b bigint := public.mi_barbero(); c checador_config; k checadas; t record;
  hoy date := public.hoy_local(); v_ahora timestamptz := public.ahora_local() at time zone 'America/Mexico_City';
  v_m double precision; v_rev text; v_prec double precision := greatest(0, coalesce(p_precision, 0));
begin
  if public.mi_rol() is distinct from 'barbero' or not public._checa(v_b) then raise exception 'Solo checan los barberos con cuenta'; end if;
  if p_tipo is null or p_tipo not in ('entrada','salida') then raise exception 'Dato inválido'; end if;
  select x.* into c from checador_config x join barberos b on b.sucursal_id = x.sucursal_id where b.id = v_b;
  if not found or not c.activo then raise exception 'El checador está apagado'; end if;

  if c.lat is not null then
    if p_lat is null or p_lon is null or p_lat not between -90 and 90 or p_lon not between -180 and 180 then v_rev := 'sin_ubicacion';
    else
      v_m := 12742000 * asin(least(1, sqrt(power(sin(radians(p_lat - c.lat) / 2), 2)
             + cos(radians(c.lat)) * cos(radians(p_lat)) * power(sin(radians(p_lon - c.lon) / 2), 2))));
      -- El GPS se equivoca bajo techo: se perdona hasta 150 m de su propio margen de error
      v_rev := case when v_m <= c.radio_m + least(v_prec, 150) then 'ok' when v_prec > 500 then 'sin_ubicacion' else 'lejos' end;
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtext('checar-' || v_b));
  select * into k from checadas where barbero_id = v_b and fecha = hoy;
  if p_tipo = 'entrada' then
    if k.entrada is not null then raise exception 'Ya habías checado tu entrada'; end if;
    select * into t from public._turno_de(v_b, hoy);
    insert into checadas (sucursal_id, barbero_id, fecha, debe_entrar, debe_salir, tolerancia, entrada, entrada_rev, entrada_metros)
    values (c.sucursal_id, v_b, hoy, t.entra, t.sale, c.tolerancia, v_ahora, v_rev, round(v_m)::int)
    on conflict (barbero_id, fecha) do update set entrada = excluded.entrada, entrada_rev = excluded.entrada_rev,
      entrada_metros = excluded.entrada_metros, revisada = false;
  else
    if k.entrada is null then raise exception 'Primero checa tu entrada. Si se te olvidó, pídele a Alejandro que la corrija.'; end if;
    if k.salida is not null then raise exception 'Ya habías checado tu salida'; end if;
    -- Si la entrada ya estaba revisada y la salida sale rara, vuelve a quedar por revisar
    update checadas set salida = v_ahora, salida_rev = v_rev, salida_metros = round(v_m)::int,
      revisada = revisada and coalesce(v_rev, 'ok') = 'ok' where id = k.id;
  end if;
  return public.mi_checador();
end $$;

-- =========================================================
--  Alejandro
-- =========================================================
-- Un renglón por barbero y día que le tocaba o que vino. estado:
--   puntual, retardo, extra (no le tocaba), falta, justificada,
--   pendiente (hoy, aún a tiempo) y tarde (hoy, ya debería estar)
create or replace function public.reporte_asistencia(p_desde date, p_hasta date) returns json
language plpgsql stable security definer set search_path = public as $$
declare v_suc bigint := public.sucursal_actual(); c checador_config; hoy date := public.hoy_local(); v_min int := public._min(public.ahora_local()::time);
begin
  if public.mi_rol() is distinct from 'admin' then raise exception 'Solo el administrador'; end if;
  if p_desde is null or p_hasta is null or p_hasta - p_desde > 366 then raise exception 'Elige hasta un año'; end if;
  select * into c from checador_config where sucursal_id = v_suc;
  return (
    with guardadas as (
      select k.id, k.barbero_id, k.fecha, k.debe_entrar, k.debe_salir, k.tolerancia, k.entrada, k.salida, k.entrada_rev, k.salida_rev,
             k.entrada_metros, k.salida_metros, k.revisada, k.justificada, k.nota, k.corregida_en
        from checadas k where k.sucursal_id = v_suc and k.fecha between p_desde and p_hasta
    ), calculadas as (   -- días sin renglón: hoy, o si la tarea de la noche no corrió
      select null::bigint, b.id, f.d::date, t.entra, t.sale, c.tolerancia, null::timestamptz, null::timestamptz, null::text, null::text,
             null::int, null::int, false, false, null::text, null::timestamptz
        from barberos b
        cross join generate_series(greatest(p_desde, c.desde, b.checa_desde), least(p_hasta, hoy), interval '1 day') f(d)
        cross join lateral public._turno_de(b.id, f.d::date) t
       where c.activo and b.sucursal_id = v_suc and public._checa(b.id)
         and not exists (select 1 from checadas k where k.barbero_id = b.id and k.fecha = f.d::date)
    ), r as (select * from guardadas union all select * from calculadas
    ), x as (
      select r.*, public._min((r.entrada at time zone 'America/Mexico_City')::time) as e, public._min((r.salida at time zone 'America/Mexico_City')::time) as s,
             public._min(r.debe_entrar) as de, public._min(r.debe_salir) as ds from r
    )
    select coalesce(json_agg(json_build_object('id', x.id, 'barbero_id', x.barbero_id, 'fecha', x.fecha, 'debe_entrar', x.debe_entrar, 'debe_salir', x.debe_salir,
      'entrada', x.entrada, 'salida', x.salida, 'nota', x.nota, 'justificada', x.justificada, 'corregida', x.corregida_en is not null, 'revisada', x.revisada,
      'entrada_rev', x.entrada_rev, 'salida_rev', x.salida_rev, 'entrada_metros', x.entrada_metros, 'salida_metros', x.salida_metros,
      'por_revisar', not x.revisada and (coalesce(x.entrada_rev, 'ok') <> 'ok' or coalesce(x.salida_rev, 'ok') <> 'ok'),
      'estado', case
        when x.entrada is not null then case when x.de is null then 'extra' when x.e > x.de + x.tolerancia and not x.justificada then 'retardo' else 'puntual' end
        when x.justificada then 'justificada'
        when x.fecha < hoy or v_min >= x.ds then 'falta'
        when v_min > x.de + x.tolerancia then 'tarde' else 'pendiente' end,
      'retardo_min', case when x.entrada is not null and x.e > x.de + x.tolerancia then x.e - x.de else 0 end,
      'antes_min', case when x.salida is not null and x.s < x.ds - x.tolerancia then x.ds - x.s else 0 end,
      'sin_salida', x.entrada is not null and x.salida is null and x.fecha < hoy,
      'minutos', case when x.salida is not null then round(extract(epoch from x.salida - x.entrada) / 60)::int else 0 end) order by x.fecha, x.barbero_id), '[]'::json)
    from x where x.entrada is not null or x.justificada or x.de is not null
  );
end $$;

-- Corregir un día: horas en blanco = no checó. Queda guardado cómo estaba y quién lo cambió.
create or replace function public.corregir_checada(p_barbero bigint, p_fecha date, p_entrada time default null, p_salida time default null,
  p_justificada boolean default false, p_nota text default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare b barberos; k checadas; n checadas; t record; v_e timestamptz; v_s timestamptz; v_cambio_e boolean; v_cambio_s boolean;
begin
  if public.mi_rol() is distinct from 'admin' then raise exception 'Solo el administrador corrige las checadas'; end if;
  select * into b from barberos where id = p_barbero;
  if not found then raise exception 'Ese barbero no existe'; end if;
  if p_fecha is null or p_fecha > public.hoy_local() then raise exception 'Ese día todavía no llega'; end if;
  if p_salida is not null and p_entrada is null then raise exception 'Falta la hora de entrada'; end if;
  if p_salida < p_entrada then raise exception 'La salida debe ser después de la entrada'; end if;
  perform pg_advisory_xact_lock(hashtext('checar-' || p_barbero));
  select * into k from checadas where barbero_id = p_barbero and fecha = p_fecha;
  if k.id is null then
    select * into t from public._turno_de(p_barbero, p_fecha);
    insert into checadas (sucursal_id, barbero_id, fecha, debe_entrar, debe_salir, tolerancia)
    values (b.sucursal_id, p_barbero, p_fecha, t.entra, t.sale, coalesce((select x.tolerancia from checador_config x where x.sucursal_id = b.sucursal_id), 10))
    returning * into n;
  else n := k; end if;
  -- Si no se tocó la hora, se conserva exacta (con segundos) y con su marca de ubicación
  v_cambio_e := p_entrada is distinct from date_trunc('minute', k.entrada at time zone 'America/Mexico_City')::time;
  v_cambio_s := p_salida is distinct from date_trunc('minute', k.salida at time zone 'America/Mexico_City')::time;
  v_e := case when v_cambio_e then (p_fecha + p_entrada) at time zone 'America/Mexico_City' else k.entrada end;
  v_s := case when v_cambio_s then (p_fecha + p_salida) at time zone 'America/Mexico_City' else k.salida end;
  if v_s < v_e then v_s := v_e; end if;   -- mismo minuto
  update checadas set entrada = v_e, salida = v_s, justificada = coalesce(p_justificada, false), nota = nullif(left(btrim(coalesce(p_nota, '')), 200), ''),
    entrada_rev = case when v_cambio_e then null else entrada_rev end, entrada_metros = case when v_cambio_e then null else entrada_metros end,
    salida_rev = case when v_cambio_s then null else salida_rev end, salida_metros = case when v_cambio_s then null else salida_metros end,
    revisada = true, corregida_en = case when v_cambio_e or v_cambio_s then now() else corregida_en end
   where id = n.id returning * into n;
  insert into checadas_cambios (sucursal_id, checada_id, antes, despues, por)
  values (n.sucursal_id, n.id, case when k.id is not null then to_jsonb(k) end, to_jsonb(n), auth.uid());
  return true;
end $$;

-- «Está bien»: checó lejos o sin ubicación, pero sí estaba
create or replace function public.aprobar_checada(p_id bigint) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if public.mi_rol() is distinct from 'admin' then raise exception 'Solo el administrador'; end if;
  update checadas set revisada = true where id = p_id;
  return found;
end $$;

-- Cada noche se guardan las faltas del día con el turno que tenían (si luego cambia el turno, el pasado no se mueve)
create or replace function public._cerrar_asistencia(p_fecha date default null) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  p_fecha := coalesce(p_fecha, public.hoy_local() - 1);
  insert into checadas (sucursal_id, barbero_id, fecha, debe_entrar, debe_salir, tolerancia)
  select b.sucursal_id, b.id, p_fecha, t.entra, t.sale, c.tolerancia
    from checador_config c join barberos b on b.sucursal_id = c.sucursal_id cross join lateral public._turno_de(b.id, p_fecha) t
   where c.activo and p_fecha >= c.desde and p_fecha >= coalesce(b.checa_desde, p_fecha) and public._checa(b.id)
  on conflict (barbero_id, fecha) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------- Permisos ----------
do $$
declare f text;
begin
  foreach f in array array['_checador_desde()','_turno_de(bigint,date)','_checa(bigint)','_cerrar_asistencia(date)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
  end loop;
  foreach f in array array['mi_checador()','checar(text,double precision,double precision,double precision)','reporte_asistencia(date,date)',
    'corregir_checada(bigint,date,time,time,boolean,text)','aprobar_checada(bigint)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon';
    execute 'grant execute on function public.' || f || ' to authenticated';
  end loop;
end $$;

-- ---------- Tiempo real y tarea de la noche (00:10 de México) ----------
do $$ begin
  alter publication supabase_realtime add table public.checadas;
exception when duplicate_object then null; when undefined_object then null; end $$;
do $$ begin
  perform cron.schedule('cerrar-asistencia', '10 6 * * *', 'select public._cerrar_asistencia()');
exception when others then
  raise notice 'No se pudo programar la tarea: %', sqlerrm;
end $$;

commit;

notify pgrst, 'reload schema';

-- Revisa el resultado: debe decir «listo»
select case when to_regclass('public.checadas') is not null then 'listo' end as checador;
