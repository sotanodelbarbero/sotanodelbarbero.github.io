-- =========================================================
--  35 · Primero se paga: ya no hay días gratis automáticos.
--  Pegar todo en Supabase > SQL Editor > Run (después de 34_eliminar.sql).
--  Se puede volver a ejecutar sin problema.
--
--  - Una barbería nueva se crea SIN acceso. Entra cuando paga, o cuando un
--    dueño le da días o la deja sin límite en dueno.html.
--  - Las que ya existen se quedan exactamente como están.
-- =========================================================
begin;

do $$ begin
  if to_regclass('public.plataforma_bajas') is null then
    raise exception 'Primero ejecuta 34_eliminar.sql y luego este.';
  end if;
end $$;

alter table public.negocios alter column pagado_hasta set default now();

-- «nuevo»: creó su cuenta y nunca ha pagado ni le han dado días
select public._parchar('public.mi_plan()',
  '''prueba'', v_pagos = 0 and n.pagado_hasta is not null,',
  '''prueba'', v_pagos = 0 and n.pagado_hasta is not null,
    ''nuevo'', v_pagos = 0 and coalesce(n.pagado_hasta <= n.creado_en + interval ''1 minute'', false),');

-- El precio se enseña en la página de registro, antes de crear la cuenta
create or replace function public.precio_plan() returns numeric
language sql stable security definer set search_path = public as $$
  select nullif(precio, 0) from plataforma_ajustes where id = 1
$$;
revoke all on function public.precio_plan() from public;
grant execute on function public.precio_plan() to anon, authenticated;

commit;
notify pgrst, 'reload schema';
select 'listo' as pago_primero;
