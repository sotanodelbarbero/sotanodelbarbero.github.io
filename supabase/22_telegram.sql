-- =========================================================
--  22 · Asistente de Telegram
--
--  Un bot de Telegram con IA para el equipo: pregunta si ya atendieron
--  a alguien y con qué pagó, avisa de citas nuevas o canceladas, manda
--  el resumen del día y responde cosas como «¿cómo va la fila?»,
--  «mete a Juan a la fila», «cobra al turno 5 con tarjeta» o
--  «agéndame a Pedro mañana a las 5».
--
--  Lo usa la función «asistente» (supabase/functions/asistente).
--  Ejecútalo DESPUÉS de 21_automatico.sql. Se puede ejecutar varias veces.
-- =========================================================

-- ---------- Quién es quién en Telegram ----------
-- Un chat de Telegram queda ligado a una cuenta del panel (admin o barbero)
create table if not exists public.telegram_vinculos (
  chat_id    bigint primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  nombre     text,
  creado_en  timestamptz not null default now()
);
create index if not exists telegram_vinculos_user_idx on public.telegram_vinculos (user_id);

-- Código de un solo uso que da el panel para ligar el chat (dura 15 min)
create table if not exists public.telegram_codigos (
  codigo   text primary key,
  user_id  uuid not null references auth.users(id) on delete cascade,
  expira   timestamptz not null default now() + interval '15 minutes'
);

-- Lo último que se platicó con el asistente (para que recuerde el contexto)
create table if not exists public.telegram_mensajes (
  id         bigint generated always as identity primary key,
  chat_id    bigint not null,
  rol        text not null check (rol in ('user','assistant')),
  texto      text not null,
  creado_en  timestamptz not null default now()
);
create index if not exists telegram_mensajes_chat_idx on public.telegram_mensajes (chat_id, id desc);

-- Solo la función (con llave de servicio) toca estas tablas; desde el panel
-- cada quien solo ve y puede quitar su propio vínculo.
alter table public.telegram_vinculos enable row level security;
alter table public.telegram_codigos  enable row level security;
alter table public.telegram_mensajes enable row level security;
drop policy if exists telegram_vinculos_mio on public.telegram_vinculos;
drop policy if exists telegram_vinculos_quitar on public.telegram_vinculos;
create policy telegram_vinculos_mio on public.telegram_vinculos for select to authenticated
  using (user_id = auth.uid());
create policy telegram_vinculos_quitar on public.telegram_vinculos for delete to authenticated
  using (user_id = auth.uid());

-- Cuándo se le preguntó por Telegram por este cliente (para no repetir)
alter table public.visitas add column if not exists tg_aviso_en timestamptz;

-- Dirección de la función (misma carpeta que «avisos»)
insert into privado.ajustes (clave, valor)
select 'asistente_url', replace(valor, '/functions/v1/avisos', '/functions/v1/asistente')
  from privado.ajustes where clave = 'avisos_url'
on conflict (clave) do nothing;

-- ---------- Agendar desde el asistente ----------
-- Igual que agendar_cita_staff, pero la llama la función (no hay sesión del panel)
create or replace function public.tg_agendar_cita(
  p_nombre text, p_telefono text, p_servicio_id bigint, p_barbero_id bigint,
  p_fecha date, p_hora time
) returns json
language plpgsql security definer set search_path = public as $$
declare
  dur int;
  tel text := regexp_replace(coalesce(p_telefono, ''), '[^0-9]', '', 'g');
  c citas;
begin
  p_nombre := btrim(coalesce(p_nombre, ''));
  if char_length(p_nombre) < 2 or char_length(p_nombre) > 80 then raise exception 'Nombre inválido'; end if;
  if char_length(tel) < 10 or char_length(tel) > 20 then raise exception 'Teléfono inválido (necesito 10 dígitos)'; end if;
  select duracion_min into dur from servicios where id = p_servicio_id and activo;
  if dur is null then raise exception 'Servicio inválido'; end if;
  if p_fecha < public.hoy_local() then raise exception 'Esa fecha ya pasó'; end if;

  perform pg_advisory_xact_lock(hashtext('cita-' || p_fecha::text));
  if not public._cita_cabe(p_fecha, p_hora, dur, p_barbero_id) then
    raise exception 'Ese horario no está disponible';
  end if;

  insert into citas (fecha, hora, duracion_min, cliente_nombre, telefono, servicio_id, barbero_id)
  values (p_fecha, p_hora, dur, p_nombre, tel, p_servicio_id, p_barbero_id)
  returning * into c;
  return json_build_object('id', c.id, 'token', c.token);
end $$;
revoke all on function public.tg_agendar_cita(text,text,bigint,bigint,date,time) from public, anon, authenticated;

-- ---------- Llamar a la función del asistente ----------
create or replace function public._tg_llamar(p_cuerpo jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare v_url text; v_sec text;
begin
  if not exists (select 1 from telegram_vinculos) then return; end if;   -- nadie conectado: nada que mandar
  select valor into v_url from privado.ajustes where clave = 'asistente_url';
  select valor into v_sec from privado.ajustes where clave = 'avisos_secreto';
  if v_url is null or v_sec is null then return; end if;
  perform net.http_post(
    url     := v_url,
    body    := p_cuerpo,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-avisos-secreto', v_sec)
  );
exception when others then
  null;   -- sin pg_net o con error: no se detiene nada
end $$;
revoke all on function public._tg_llamar(jsonb) from public, anon, authenticated;

-- Citas nuevas, canceladas o movidas → aviso por Telegram
create or replace function public._tg_cita() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_tipo text;
begin
  if tg_op = 'INSERT' then
    if new.estado = 'agendada' then v_tipo := 'nueva'; end if;
  elsif old.estado = 'agendada' and new.estado = 'cancelada' then
    v_tipo := 'cancelada';
  elsif old.estado = 'agendada' and new.estado = 'agendada'
        and (new.fecha, new.hora, new.barbero_id) is distinct from (old.fecha, old.hora, old.barbero_id) then
    v_tipo := 'movida';
  end if;
  if v_tipo is not null then
    perform public._tg_llamar(jsonb_build_object('tipo', 'cita', 'evento', v_tipo, 'cita', new.id, 'actor', auth.uid()));
  end if;
  return null;
end $$;
revoke all on function public._tg_cita() from public, anon, authenticated;
drop trigger if exists tg_avisar_cita on public.citas;
create trigger tg_avisar_cita after insert or update on public.citas
  for each row execute function public._tg_cita();

-- Cada 2 minutos: ¿alguien lleva rato en la silla o se cobró solo? → preguntar por Telegram
create or replace function public._tg_revisar() returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (
    select 1 from visitas v left join servicios s on s.id = v.servicio_id
     where v.fecha = public.hoy_local() and v.tg_aviso_en is null
       and ((v.estado = 'atendiendo' and v.atendido_en is not null
             and v.atendido_en + make_interval(mins => coalesce(s.duracion_min, 30) + 8) < now())
         or (v.estado = 'cobrado' and v.cobro_auto and v.cobro_revisado_en is null))
  ) then return; end if;
  perform public._tg_llamar(jsonb_build_object('tipo', 'revisar'));
end $$;
revoke all on function public._tg_revisar() from public, anon, authenticated;

do $$ begin
  create extension if not exists pg_cron;
exception when others then
  raise notice 'No se pudo activar pg_cron: %', sqlerrm;
end $$;
do $$ begin
  perform cron.schedule('telegram-revisar', '*/2 * * * *', 'select public._tg_revisar()');
  -- Hora de la Ciudad de México (UTC-6): 9:00 «buenos días» y 21:30 resumen del día
  perform cron.schedule('telegram-buenos-dias', '0 15 * * *', $q$select public._tg_llamar('{"tipo":"buenos_dias"}'::jsonb)$q$);
  perform cron.schedule('telegram-resumen', '30 3 * * *', $q$select public._tg_llamar('{"tipo":"resumen"}'::jsonb)$q$);
exception when others then
  raise notice 'No se pudieron programar los avisos de Telegram: %', sqlerrm;
end $$;

-- Limpieza: códigos vencidos y pláticas de más de 2 días
delete from public.telegram_codigos where expira < now();
delete from public.telegram_mensajes where creado_en < now() - interval '2 days';
