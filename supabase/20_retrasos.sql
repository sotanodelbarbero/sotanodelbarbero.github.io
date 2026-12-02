-- =========================================================
--  Avisos de retraso: cuando el corte se atrasa por culpa de la barbería.
--  Pegar todo en Supabase > SQL Editor > Run (después de 16_recordatorios.sql).
--  Se puede volver a ejecutar sin problema.
--
--  - El panel calcula si un barbero va atrasado (el cliente anterior sigue en
--    la silla, o hay clientes con cita esperando) y avisa a sus siguientes citas.
--  - A quien activó avisos en su celular le llega una notificación sola.
--  - A los demás, el panel les deja el WhatsApp de disculpa listo para enviar.
--  - En la página de su cita, el cliente ve «Vamos unos X min atrasados».
--  Necesita la función «avisos» (supabase/functions/avisos/index.ts, versión nueva).
-- =========================================================

alter table public.citas add column if not exists retraso_min    int;          -- último retraso avisado (minutos)
alter table public.citas add column if not exists retraso_en     timestamptz;  -- cuándo se avisó
alter table public.citas add column if not exists retraso_wa_min int;          -- retraso que se le mandó por WhatsApp

-- Si la cita cambia de día u hora: los avisos se vuelven a mandar y el retraso se olvida
create or replace function public._reiniciar_avisos() returns trigger
language plpgsql as $$
begin
  if (new.fecha, new.hora) is distinct from (old.fecha, old.hora) then
    new.aviso24_en := null; new.aviso2_en := null; new.recordada_en := null;
    new.retraso_min := null; new.retraso_en := null; new.retraso_wa_min := null;
  end if;
  return new;
end $$;

-- Consultar mi cita: igual que antes, más el retraso de hoy (si lo hay)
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
                        and c.retraso_en > now() - interval '3 hours' then c.retraso_min end
  )
  from citas c
  join servicios s on s.id = c.servicio_id
  left join barberos b on b.id = c.barbero_id
  left join visitas v on v.id = c.visita_id
  where c.token = p_token
$$;
revoke all on function public.estado_cita(uuid) from public;
grant execute on function public.estado_cita(uuid) to anon, authenticated;
