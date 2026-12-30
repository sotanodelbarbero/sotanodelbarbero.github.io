-- =========================================================
--  35 · El precio del plan se enseña en la página, antes de crear la cuenta.
--  Pegar todo en Supabase > SQL Editor > Run (después de 34_eliminar.sql).
--  Se puede volver a ejecutar sin problema.
--
--  Sin esto, la página enseña el precio de config.js.
--  Una barbería nueva sigue naciendo con 15 días gratis (31_planes.sql): al
--  crearla escoge si los usa o si paga de una vez (crear.html).
-- =========================================================
begin;

create or replace function public.precio_plan() returns numeric
language sql stable security definer set search_path = public as $$
  select nullif(precio, 0) from plataforma_ajustes where id = 1
$$;
revoke all on function public.precio_plan() from public;
grant execute on function public.precio_plan() to anon, authenticated;

commit;
notify pgrst, 'reload schema';
select 'listo' as precio;
