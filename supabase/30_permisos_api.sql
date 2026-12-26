-- =========================================================
--  30 · Permisos para que las páginas lean y escriban (proyectos nuevos).
--  Pegar todo en Supabase > SQL Editor > Run (después de 29_negocios.sql).
--  Se puede volver a ejecutar sin problema.
--
--  Los proyectos de Supabase creados desde 2025 ya no dan permiso automático
--  a la página («anon» y «authenticated») sobre las tablas nuevas. Sin esto,
--  la página dice «permission denied». Lo que cada quien puede ver o cambiar
--  lo siguen decidiendo las reglas de seguridad (RLS) de cada tabla.
-- =========================================================
begin;

grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on all tables in schema public to anon, authenticated, service_role;
grant usage, select on all sequences in schema public to anon, authenticated, service_role;
alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated, service_role;
alter default privileges in schema public grant usage, select on sequences to anon, authenticated, service_role;

-- Lo que a propósito NO debe verse desde la página (igual que en 04, 17, 24 y 25)
revoke all on public.clientes_resumen from anon;
revoke all on public.google_vinculos, public.google_codigos, public.google_pendientes from anon, authenticated;

commit;

notify pgrst, 'reload schema';

select 'listo' as permisos;
