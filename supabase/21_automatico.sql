-- =========================================================
--  La fila camina sola: los barberos ya no dependen de «Atender» y «Cobrar».
--  Pegar todo en Supabase > SQL Editor > Run (después de 20_retrasos.sql).
--  Se puede volver a ejecutar sin problema.
--
--  Cada minuto, la base de datos (aunque nadie tenga el panel abierto):
--    1) Da por terminado al cliente que lleva en la silla lo que dura su
--       servicio + 15 min: lo cobra al precio del servicio, en efectivo y sin
--       propina, marcado como «automático». Cuenta en la caja, y en el corte
--       de caja sale aparte para revisarlo contra el dinero y corregirlo.
--    2) Pasa a la silla al siguiente cliente de cada barbero que está libre,
--       en su horario de turno y sin bloqueo (descanso, comida). Primero los
--       clientes con cita que ya llegaron, luego los que lo esperan a él,
--       luego los que aceptan a cualquiera.
--  A los 10 min de pasarse, al barbero le llega «¿Ya terminaste?» al celular
--  (o al administrador si el barbero no tiene cuenta), por si fue con
--  tarjeta o dejó propina: al tocarlo se abre su cobro.
--  Si cobran sin haber tocado «Atender», se calcula a qué hora empezó.
--  Necesita la función «avisos» (supabase/functions/avisos/index.ts, versión nueva).
-- =========================================================

alter table public.visitas add column if not exists aviso_cobro_en    timestamptz;  -- ya se le preguntó «¿ya terminaste?»
alter table public.visitas add column if not exists cobro_auto        boolean not null default false;  -- lo cobró el sistema
alter table public.visitas add column if not exists cobro_revisado_en timestamptz;  -- alguien revisó el cobro automático

create or replace function public._sellar_atencion() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- Empieza a atenderse
  if new.estado = 'atendiendo' and (tg_op = 'INSERT' or old.estado is distinct from 'atendiendo') then
    new.atendido_en := now();
    new.aviso_cobro_en := null;
  end if;
  -- Cobrado sin haber pasado por «Atender»: empezó hace lo que dura su servicio
  if new.estado = 'cobrado' and new.atendido_en is null then
    new.atendido_en := now() - make_interval(mins => coalesce((select duracion_min from servicios where id = new.servicio_id), 30));
  end if;
  -- Un cobro automático que alguien de la barbería corrige queda revisado
  if tg_op = 'UPDATE' and new.cobro_auto and old.estado = 'cobrado' and new.estado = 'cobrado' and auth.uid() is not null
     and (new.monto, new.propina, new.metodo_pago, new.barbero_id, new.servicio_id)
         is distinct from (old.monto, old.propina, old.metodo_pago, old.barbero_id, old.servicio_id) then
    new.cobro_revisado_en := coalesce(new.cobro_revisado_en, now());
  end if;
  -- Si lo regresan a la fila o lo cancelan, deja de ser un cobro automático
  if new.estado <> 'cobrado' then new.cobro_auto := false; new.cobro_revisado_en := null; end if;
  -- Al cobrar (o si el admin cambia el barbero de un cobro) se congela el % de ese barbero
  if new.estado = 'cobrado' and (tg_op = 'INSERT' or old.estado is distinct from 'cobrado'
                                 or new.barbero_id is distinct from old.barbero_id) then
    new.comision_pct := (select comision_pct from barberos where id = new.barbero_id);
  elsif tg_op = 'UPDATE' and public.mi_rol() is distinct from 'admin' and auth.uid() is not null then
    new.comision_pct := old.comision_pct;      -- nadie más lo puede cambiar a mano
  end if;
  if new.estado = 'espera' then new.atendido_en := null; end if;
  return new;
end $$;

-- ---------- Un barbero puede corregir el cobro automático de HOY (método, propina, monto) ----------
drop policy if exists visitas_barbero_corregir_auto on public.visitas;
create policy visitas_barbero_corregir_auto on public.visitas for update to authenticated
  using ((select public.mi_rol()) = 'barbero' and fecha = public.hoy_local() and estado = 'cobrado' and cobro_auto)
  with check ((select public.mi_rol()) = 'barbero' and fecha = public.hoy_local());

-- ---------- La fila camina sola (cada minuto) ----------
create or replace function public._automatizar_fila() returns void
language plpgsql security definer set search_path = public as $$
declare
  hoy   date := (ahora_local())::date;
  t     int  := public._min(ahora_local()::time);
  b     record;
  sig   bigint;
begin
  -- 1) Terminados por tiempo: cobro automático
  update visitas v
     set estado = 'cobrado', cobro_auto = true,
         monto = coalesce(v.monto, s.precio, 0), propina = coalesce(v.propina, 0),
         metodo_pago = coalesce(v.metodo_pago, 'efectivo')
    from servicios s
   where s.id = v.servicio_id and v.estado = 'atendiendo' and v.fecha = hoy
     and v.atendido_en is not null and v.barbero_id is not null
     and v.atendido_en + make_interval(mins => coalesce(s.duracion_min, 30) + 15) < now();

  -- 2) Barberos libres pasan al siguiente (solo con la barbería abierta)
  if not coalesce((public._abierto_hoy() ->> 'abierto')::boolean, false) then return; end if;
  for b in select id from barberos where activo order by id loop
    continue when exists (select 1 from visitas where fecha = hoy and estado = 'atendiendo' and barbero_id = b.id);
    continue when public._fuera_turno(b.id, hoy, t, t + 1);
    continue when public._bloqueado(b.id, hoy, t, t + 1) or public._bloqueado(null, hoy, t, t + 1);
    select id into sig from visitas
     where fecha = hoy and estado = 'espera' and (barbero_id = b.id or barbero_id is null)
     order by (hora_cita is null), hora_cita, (barbero_id is null), turno
     limit 1;
    continue when sig is null;
    update visitas set estado = 'atendiendo', barbero_id = b.id where id = sig and estado = 'espera';
  end loop;
exception when others then
  raise notice 'automatizar_fila: %', sqlerrm;   -- nunca detiene nada: se intenta en el siguiente minuto
end $$;
revoke all on function public._automatizar_fila() from public, anon, authenticated;

-- ---------- «¿Ya terminaste?» (cada 5 minutos, por la función «avisos») ----------
create or replace function public._lanzar_pendientes() returns void
language plpgsql security definer set search_path = public as $$
declare v_url text; v_sec text;
begin
  if not exists (
    select 1 from visitas v left join servicios s on s.id = v.servicio_id
     where v.estado = 'atendiendo' and v.aviso_cobro_en is null and v.atendido_en is not null
       and v.fecha = (ahora_local())::date
       and v.atendido_en + make_interval(mins => coalesce(s.duracion_min, 30) + 10) < now()
  ) then return; end if;
  select valor into v_url from privado.ajustes where clave = 'avisos_url';
  select valor into v_sec from privado.ajustes where clave = 'avisos_secreto';
  if v_url is null or v_sec is null then return; end if;
  perform net.http_post(
    url     := v_url,
    body    := jsonb_build_object('tipo', 'pendientes'),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-avisos-secreto', v_sec)
  );
exception when others then
  null;   -- sin pg_net o con error: se intenta en la siguiente vuelta
end $$;
revoke all on function public._lanzar_pendientes() from public, anon, authenticated;

do $$ begin
  create extension if not exists pg_cron;
exception when others then
  raise notice 'No se pudo activar pg_cron: %', sqlerrm;
end $$;
do $$ begin
  perform cron.schedule('fila-automatica', '* * * * *', 'select public._automatizar_fila()');
  perform cron.schedule('pendientes-cobro', '*/5 * * * *', 'select public._lanzar_pendientes()');
exception when others then
  raise notice 'No se pudo programar la fila automática: %', sqlerrm;
end $$;
