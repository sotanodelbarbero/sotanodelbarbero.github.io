-- =========================================================
--  33 · Mensualidad con tarjeta: las barberías pagan su plan en pagar.html.
--  Pegar todo en Supabase > SQL Editor > Run (después de 32_funciones.sql).
--  Se puede volver a ejecutar sin problema. Si algo falla, no cambia nada.
--
--  - El dinero llega a la cuenta de Stripe de los dueños de la plataforma.
--    Se conecta en dueno.html; las llaves se guardan y ya nadie las puede leer.
--  - Los datos de la tarjeta los recibe Stripe, no nosotros.
--  - El precio sale de aquí, no del navegador. Al aprobarse el pago, el acceso
--    se extiende solo (30 días por mes) y queda anotado en la lista de pagos.
--  - Con llaves de prueba solo puede «pagar» un dueño, y no suma días ni dinero.
-- =========================================================
begin;

do $$ begin
  if to_regprocedure('public.datos_funciones()') is null then
    raise exception 'Primero ejecuta 32_funciones.sql y luego este.';
  end if;
end $$;

-- ---------- La cuenta de Stripe de la plataforma ----------
create table if not exists privado.plataforma_stripe (
  id             int primary key default 1 check (id = 1),
  publica        text not null,      -- clave publicable (pk_…; esta sí la ve el navegador)
  secreta          text not null,      -- clave secreta (sk_…)
  firma          text not null,      -- firma de los avisos (whsec_…)
  prueba         boolean not null,   -- llaves de prueba: no hay dinero de verdad
  actualizado_en timestamptz not null default now()
);
alter table privado.plataforma_stripe enable row level security;
revoke all on privado.plataforma_stripe from public, anon, authenticated;

-- ---------- Cada intento de pago ----------
create table if not exists public.plataforma_cobros (
  id         uuid primary key,
  negocio_id bigint not null references public.negocios(id),
  user_id    uuid not null,
  meses      int not null check (meses in (1, 3, 6, 12)),
  monto      numeric(10,2) not null check (monto > 0),
  prueba     boolean not null default false,
  estado     text not null default 'pendiente' check (estado in ('pendiente', 'pagado', 'rechazado', 'devuelto')),
  detalle    text,
  ref      text unique,
  pago_id    bigint references public.plataforma_pagos(id) on delete set null,
  creado_en  timestamptz not null default now()
);
create index if not exists plataforma_cobros_negocio on public.plataforma_cobros (negocio_id, creado_en desc);
alter table public.plataforma_cobros enable row level security;
revoke all on public.plataforma_cobros from anon, authenticated;

-- ---------- Para dueno.html ----------
create or replace function public.dueno_stripe_estado() returns json
language plpgsql stable security definer set search_path = public as $$
declare k privado.plataforma_stripe;
begin
  perform public._solo_dueno();
  select * into k from privado.plataforma_stripe where id = 1;
  return json_build_object('listo', k.id is not null, 'prueba', coalesce(k.prueba, false), 'termina', right(k.secreta, 4));
end $$;

create or replace function public.dueno_stripe_quitar() returns json
language plpgsql security definer set search_path = public as $$
begin
  perform public._solo_dueno();
  delete from privado.plataforma_stripe where id = 1;
  return public.dueno_stripe_estado();
end $$;

-- ---------- Solo para la función «mensualidad» (llave de servidor) ----------
create or replace function public._plat_es_dueno(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from plataforma_duenos where user_id = p_user)
$$;

create or replace function public._plat_stripe() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object('publica', publica, 'secreta', secreta, 'firma', firma, 'prueba', prueba) from privado.plataforma_stripe where id = 1
$$;

create or replace function public._plat_stripe_guardar(p_publica text, p_secreta text, p_firma text, p_prueba boolean) returns void
language sql security definer set search_path = public as $$
  insert into privado.plataforma_stripe (id, publica, secreta, firma, prueba) values (1, p_publica, p_secreta, p_firma, p_prueba)
  on conflict (id) do update set publica = excluded.publica, secreta = excluded.secreta, firma = excluded.firma, prueba = excluded.prueba, actualizado_en = now()
$$;

-- Abre un intento de pago. p_id lo pone la página: repetir el mismo no crea otro.
create or replace function public._plat_cobro_crear(p_user uuid, p_id uuid, p_meses int, p_monto numeric) returns json
language plpgsql security definer set search_path = public as $$
declare v_neg bigint; n negocios; c plataforma_cobros; v_precio numeric; v_prueba boolean;
begin
  select negocio_id into v_neg from perfiles where user_id = p_user and rol = 'admin';
  if v_neg is null then raise exception 'Solo el administrador de la barbería puede pagar'; end if;
  select * into n from negocios where id = v_neg for update;   -- uno por uno: dos ventanas no cobran a la vez
  select prueba into v_prueba from privado.plataforma_stripe where id = 1;
  if v_prueba is null then raise exception 'El pago con tarjeta todavía no está activo'; end if;
  if v_prueba and not public._plat_es_dueno(p_user) then raise exception 'El pago con tarjeta todavía no está activo'; end if;

  select * into c from plataforma_cobros where id = p_id;
  if c.id is not null then
    if c.negocio_id <> v_neg then raise exception 'Ese pago no es de tu barbería'; end if;
    return json_build_object('nuevo', false, 'estado', c.estado);
  end if;
  if not n.activo then raise exception 'Tu barbería está pausada. Escríbenos antes de pagar.'; end if;
  if n.pagado_hasta is null and not v_prueba then raise exception 'Tu barbería no tiene fecha de vencimiento: no necesitas pagar'; end if;
  if p_meses is null or p_meses not in (1, 3, 6, 12) then raise exception 'Escoge cuántos meses quieres pagar'; end if;
  if exists (select 1 from plataforma_cobros where negocio_id = v_neg and estado = 'pendiente') then
    raise exception 'Tienes un pago en revisión. Espera el resultado antes de pagar otra vez.';
  end if;
  if (select count(*) from plataforma_cobros where negocio_id = v_neg and creado_en > now() - interval '1 hour') >= 8 then
    raise exception 'Demasiados intentos. Espera una hora o escríbenos.';
  end if;
  select precio * p_meses into v_precio from plataforma_ajustes where id = 1;
  if coalesce(v_precio, 0) <= 0 then raise exception 'Todavía no hay precio. Escríbenos.'; end if;
  if p_monto is distinct from v_precio then raise exception 'El precio cambió. Actualiza la página.'; end if;
  insert into plataforma_cobros (id, negocio_id, user_id, meses, monto, prueba) values (p_id, v_neg, p_user, p_meses, v_precio, v_prueba);
  return json_build_object('nuevo', true, 'estado', 'pendiente', 'monto', v_precio, 'nombre', n.nombre);
end $$;

-- Los que siguen sin resultado (para preguntarle a Stripe antes de cobrar otra vez)
create or replace function public._plat_cobros_de(p_user uuid) returns json
language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(json_build_object('id', c.id, 'ref', c.ref, 'estado', c.estado, 'detalle', c.detalle, 'prueba', c.prueba,
           'segundos', extract(epoch from now() - c.creado_en)::int) order by c.creado_en desc), '[]'::json)
    from plataforma_cobros c join perfiles p on p.negocio_id = c.negocio_id and p.user_id = p_user and p.rol = 'admin'
   where c.creado_en > now() - interval '60 days'
$$;

-- Lo que Stripe dice de un pago. Repetirlo no cambia nada.
create or replace function public._plat_cobro_anotar(p_id uuid, p_ref text, p_estado text, p_detalle text, p_monto numeric) returns text
language plpgsql security definer set search_path = public as $$
declare c plataforma_cobros; v_hasta timestamptz; v_pago bigint; v_dias int;
begin
  select * into c from plataforma_cobros where id = p_id for update;
  if c.id is null then return null; end if;
  if c.ref is not null and p_ref is not null and c.ref <> p_ref then return c.estado; end if;   -- cada intento es un solo pago
  v_dias := c.meses * 30;
  if p_estado = 'approved' then
    if c.estado in ('pagado', 'devuelto') then return c.estado; end if;
    if p_ref is null or p_monto is null or p_monto < c.monto then return c.estado; end if;
    if not c.prueba then
      select case when pagado_hasta is null then null else greatest(now(), pagado_hasta) + make_interval(days => v_dias) end into v_hasta
        from negocios where id = c.negocio_id for update;
      -- «Sin límite» se queda sin límite; una barbería pausada sigue pausada
      update negocios set pagado_hasta = v_hasta where id = c.negocio_id and v_hasta is not null;
      insert into plataforma_pagos (negocio_id, monto, dias, nota, hasta, creado_por)
      values (c.negocio_id, c.monto, v_dias, 'Tarjeta en línea. Stripe ' || p_ref, coalesce(v_hasta, now()), c.user_id) returning id into v_pago;
    end if;
    update plataforma_cobros set estado = 'pagado', ref = p_ref, detalle = p_detalle, pago_id = v_pago where id = p_id;
    return 'pagado';
  elsif p_estado in ('refunded', 'charged_back') then
    if c.estado = 'devuelto' then return c.estado; end if;
    if c.estado = 'pagado' and not c.prueba then   -- se regresó el dinero: se quitan esos días
      update negocios set pagado_hasta = pagado_hasta - make_interval(days => v_dias) where id = c.negocio_id;
      update plataforma_pagos set monto = 0, nota = 'Devuelto. Stripe ' || p_ref where id = c.pago_id;
    end if;
    update plataforma_cobros set estado = 'devuelto', ref = coalesce(ref, p_ref), detalle = p_detalle where id = p_id;
    return 'devuelto';
  elsif p_estado in ('rejected', 'cancelled') then
    if c.estado = 'pendiente' then update plataforma_cobros set estado = 'rechazado', ref = coalesce(ref, p_ref), detalle = p_detalle where id = p_id; return 'rechazado'; end if;
    return c.estado;
  end if;
  update plataforma_cobros set ref = coalesce(ref, p_ref), detalle = p_detalle where id = p_id and estado = 'pendiente';
  return c.estado;
end $$;

-- El panel ofrece «Pagar con tarjeta» solo si ya se puede
create or replace function public._plat_tarjeta() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select not prueba or public._plat_es_dueno(auth.uid()) from privado.plataforma_stripe where id = 1), false)
$$;
select public._parchar('public.mi_plan()', '''precio'', a.precio, ''datos_pago''', '''precio'', a.precio, ''tarjeta'', public._plat_tarjeta(), ''datos_pago''');

-- «pagar» es una página de la app: ninguna barbería se puede llamar así
select public._parchar('public._slug_de(text)', '''barberia'', ''cuenta'', ''dueno'')', '''pagar'', ''barberia'', ''cuenta'', ''dueno'')');

-- ---------- Permisos ----------
revoke all on function public.dueno_stripe_estado() from public, anon;
revoke all on function public.dueno_stripe_quitar() from public, anon;
grant execute on function public.dueno_stripe_estado() to authenticated;
grant execute on function public.dueno_stripe_quitar() to authenticated;
do $$ declare f text; begin
  foreach f in array array['_plat_es_dueno(uuid)', '_plat_stripe()', '_plat_stripe_guardar(text, text, text, boolean)', '_plat_cobro_crear(uuid, uuid, int, numeric)',
                           '_plat_cobros_de(uuid)', '_plat_cobro_anotar(uuid, text, text, text, numeric)', '_plat_tarjeta()'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
    execute 'grant execute on function public.' || f || ' to service_role';
  end loop;
end $$;

commit;
notify pgrst, 'reload schema';
select 'listo' as mensualidad;
