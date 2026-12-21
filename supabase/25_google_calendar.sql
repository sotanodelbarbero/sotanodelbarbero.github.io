-- =========================================================
--  25 · Google Calendar: las citas en el calendario de cada quien.
--  Pegar todo en Supabase > SQL Editor > Run (después de 24_sucursales.sql).
--  Se puede volver a ejecutar sin problema. Si algo falla, no cambia nada.
--
--  Cada barbero (y Alejandro) conecta SU cuenta de Google desde el panel.
--  La función «calendario» (supabase/functions/calendario) le crea un
--  calendario aparte y ahí pone, mueve y borra sus citas.
--
--  Cada cita que cambia se apunta en una lista de pendientes y se avisa a la
--  función. Si Google falla, se queda en la lista y se reintenta solo.
-- =========================================================
begin;

do $$ begin
  if to_regclass('public.sucursales') is null then raise exception 'Primero ejecuta 24_sucursales.sql y luego este.'; end if;
end $$;

-- ---------- Quién está conectado ----------
create table if not exists public.google_vinculos (
  user_id        uuid primary key references auth.users(id) on delete cascade,
  correo         text,
  refresh_token  text not null,
  calendario_id  text not null,
  todas          boolean not null default true,   -- solo cuenta para el admin: todas las citas o nada más las suyas
  error          text,                            -- lleno = Google ya no acepta el permiso, hay que reconectar
  creado_en      timestamptz not null default now()
);
-- Código de un solo uso mientras la persona acepta en Google (dura 15 min)
create table if not exists public.google_codigos (
  codigo   text primary key,
  user_id  uuid not null references auth.users(id) on delete cascade,
  expira   timestamptz not null default now() + interval '15 minutes'
);
-- Citas por pasar a Google. «v» sube con cada cambio, para no perder uno que llegue a medio envío.
create table if not exists public.google_pendientes (
  cita_id    bigint primary key,
  v          int not null default 1,
  intentos   int not null default 0,
  tomado_en  timestamptz
);

-- Guardan permisos de Google: solo las toca la función, con la llave de servidor. Ni el admin las lee.
alter table public.google_vinculos   enable row level security;
alter table public.google_codigos    enable row level security;
alter table public.google_pendientes enable row level security;
revoke all on public.google_vinculos, public.google_codigos, public.google_pendientes from anon, authenticated;

-- A quien se le quita el acceso al panel también se le corta el calendario
create or replace function public._google_sin_acceso() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.rol is null then delete from google_vinculos where user_id = new.user_id; end if;
  return null;
end $$;
drop trigger if exists google_sin_acceso on public.perfiles;
create trigger google_sin_acceso after update of rol on public.perfiles
  for each row execute function public._google_sin_acceso();

-- ---------- Llamar a la función ----------
insert into privado.ajustes (clave, valor)
select 'calendario_url', replace(valor, '/functions/v1/avisos', '/functions/v1/calendario')
  from privado.ajustes where clave = 'avisos_url'
on conflict (clave) do nothing;

create or replace function public._google_llamar() returns void
language plpgsql security definer set search_path = public as $$
declare v_url text; v_sec text;
begin
  select valor into v_url from privado.ajustes where clave = 'calendario_url';
  select valor into v_sec from privado.ajustes where clave = 'avisos_secreto';
  if v_url is null or v_sec is null then return; end if;
  -- Aquí no sale ningún dato: la función lee la lista de pendientes por su cuenta
  perform net.http_post(
    url     := v_url,
    body    := '{"tipo":"citas"}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-avisos-secreto', v_sec)
  );
exception when others then
  null;   -- sin pg_net o con error: se reintenta con el cron
end $$;

-- ---------- Cada cita que cambia ----------
create or replace function public._google_cita() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from google_vinculos where error is null) then return null; end if;
  if tg_op = 'UPDATE' and (new.fecha, new.hora, new.duracion_min, new.barbero_id, new.estado, new.cliente_nombre, new.servicio_id)
     is not distinct from (old.fecha, old.hora, old.duracion_min, old.barbero_id, old.estado, old.cliente_nombre, old.servicio_id) then
    return null;
  end if;
  insert into google_pendientes (cita_id) values (case when tg_op = 'DELETE' then old.id else new.id end)
  on conflict (cita_id) do update set v = google_pendientes.v + 1, intentos = 0;
  perform public._google_llamar();
  return null;
exception when others then
  return null;   -- pase lo que pase, la cita se guarda
end $$;
drop trigger if exists google_cita on public.citas;
create trigger google_cita after insert or update or delete on public.citas
  for each row execute function public._google_cita();

-- ---------- Lo que usa la función ----------
-- Al conectarse (o cambiar entre «todas» y «solo las mías»): repasar las citas que vienen
create or replace function public.google_encolar_futuras() returns void
language sql security definer set search_path = public as $$
  insert into google_pendientes (cita_id)
  select id from citas where fecha >= public.hoy_local() and estado = 'agendada'
  on conflict (cita_id) do update set v = google_pendientes.v + 1, intentos = 0
$$;
-- Toma unas cuantas. Nadie más las toma por 2 minutos, para que dos envíos no se pisen.
create or replace function public.google_tomar(p_max int default 20) returns setof public.google_pendientes
language sql security definer set search_path = public as $$
  update google_pendientes g set tomado_en = now()
   where g.cita_id in (select cita_id from google_pendientes
                        where tomado_en is null or tomado_en < now() - interval '2 minutes'
                        order by cita_id limit p_max for update skip locked)
  returning g.*
$$;
-- Ya quedó (o falló). Si la cita cambió mientras tanto, vuelve a la lista.
create or replace function public.google_soltar(p_cita bigint, p_v int, p_ok boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_ok then
    delete from google_pendientes where cita_id = p_cita and v = p_v;
    update google_pendientes set tomado_en = null where cita_id = p_cita;
  else
    update google_pendientes set intentos = intentos + 1 where cita_id = p_cita;   -- se reintenta al vencer los 2 minutos
    delete from google_pendientes where cita_id = p_cita and intentos >= 20;
  end if;
end $$;

-- Reintentos: solo llama si de verdad quedó algo pendiente
create or replace function public._google_revisar() returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from google_codigos where expira < now();
  if exists (select 1 from google_pendientes where tomado_en is null or tomado_en < now() - interval '2 minutes') then
    perform public._google_llamar();
  end if;
end $$;

revoke all on function public._google_sin_acceso() from public, anon, authenticated;
revoke all on function public._google_llamar() from public, anon, authenticated;
revoke all on function public._google_cita() from public, anon, authenticated;
revoke all on function public._google_revisar() from public, anon, authenticated;
revoke all on function public.google_encolar_futuras() from public, anon, authenticated;
revoke all on function public.google_tomar(int) from public, anon, authenticated;
revoke all on function public.google_soltar(bigint,int,boolean) from public, anon, authenticated;
do $$ begin
  grant all on public.google_vinculos, public.google_codigos, public.google_pendientes to service_role;
  grant execute on function public.google_encolar_futuras() to service_role;
  grant execute on function public.google_tomar(int) to service_role;
  grant execute on function public.google_soltar(bigint,int,boolean) to service_role;
exception when undefined_object then null; end $$;

do $$ begin
  perform cron.schedule('google-calendario', '*/5 * * * *', 'select public._google_revisar()');
exception when others then
  raise notice 'No se pudo programar el reintento de Google Calendar: %', sqlerrm;
end $$;

commit;

notify pgrst, 'reload schema';

-- Revisa el resultado: debe decir «listo»
select case when exists (select 1 from privado.ajustes where clave = 'calendario_url') then 'listo' else 'falta 15_notificaciones.sql' end as google_calendar;
