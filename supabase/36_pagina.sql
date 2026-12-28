-- =========================================================
--  36 · El diseño de la página de cada barbería.
--  Pegar todo en Supabase > SQL Editor > Run (después de 34_eliminar.sql).
--  Se puede volver a ejecutar sin problema. Si vuelves a ejecutar 19, 26 o 34,
--  ejecuta otra vez este.
--
--  - negocios.pagina guarda estilo, colores, letra, fotos, textos y secciones.
--    Vacío = la página de siempre. Lo cambia el admin en Mi página › Diseño.
--  - Cada admin solo sube y borra fotos de SU barbería (antes la regla solo
--    pedía ser admin, de cualquiera).
-- =========================================================
begin;

do $$ begin
  if to_regclass('public.plataforma_bajas') is null then
    raise exception 'Primero ejecuta 34_eliminar.sql y luego este.';
  end if;
end $$;

alter table public.negocios add column if not exists pagina jsonb;

-- Lo escribe el admin y lo ve todo mundo: solo se aceptan textos cortos, colores, fotos propias y enlaces de esas redes
create or replace function public._pagina_ok(p jsonb) returns boolean
language sql immutable set search_path = public as $$
  select p is null or coalesce(
    jsonb_typeof(p) = 'object' and length(p::text) <= 6000
    and coalesce(p ->> 'color', '') ~ '^(#[0-9a-f]{6})?$'
    and coalesce(p ->> 'fotoPortada', '') ~ '^([0-9]{1,9}/pagina/[a-z0-9-]{1,60}\.jpg)?$'
    and coalesce(p ->> 'fotoNosotros', '') ~ '^([0-9]{1,9}/pagina/[a-z0-9-]{1,60}\.jpg)?$'
    and coalesce(p ->> 'facebook', '') ~ '^(https://(www\.|m\.)?facebook\.com/[^\s"<>]{1,150})?$'
    and coalesce(p ->> 'tiktok', '') ~ '^(https://(www\.)?tiktok\.com/@[^\s"<>]{1,80})?$'
    and char_length(coalesce(p ->> 'nosotros', '')) <= 700, false)
$$;
alter table public.negocios drop constraint if exists negocios_pagina_ok;
alter table public.negocios add constraint negocios_pagina_ok check (public._pagina_ok(pagina));
grant execute on function public._pagina_ok(jsonb) to anon, authenticated;

-- Al eliminar una barbería, también se van estas fotos
select public._parchar('public.dueno_eliminar(bigint, text)',
  'union all select split_part(n.logo, ''/object/public/sitio/'', 2) where n.logo like ''%/object/public/sitio/%''',
  'union all select split_part(n.logo, ''/object/public/sitio/'', 2) where n.logo like ''%/object/public/sitio/%''
        union all select n.pagina ->> k from unnest(array[''fotoPortada'', ''fotoNosotros'']) k where coalesce(n.pagina ->> k, '''') <> ''''');

-- ---------- Fotos: cada quien en la carpeta de su barbería ----------
-- «sitio»: 12/galeria/… (12 = sucursal) o n5/logo/… (5 = barbería). «cortes»: 8/… (8 = barbero).
create or replace function public._carpeta_mia(p_bucket text, p_carpeta text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.mi_rol() = 'admin' and case p_bucket
    when 'sitio' then p_carpeta = 'n' || public.mi_negocio()
      or exists (select 1 from sucursales where id::text = p_carpeta and negocio_id = public.mi_negocio())
    when 'cortes' then exists (select 1 from barberos b join sucursales s on s.id = b.sucursal_id
      where b.id::text = p_carpeta and s.negocio_id = public.mi_negocio())
    else false end, false)
$$;
revoke all on function public._carpeta_mia(text, text) from public, anon;
grant execute on function public._carpeta_mia(text, text) to authenticated;

drop policy if exists sitio_subir on storage.objects;
drop policy if exists sitio_leer on storage.objects;
drop policy if exists sitio_borrar on storage.objects;
create policy sitio_subir on storage.objects for insert to authenticated
  with check (bucket_id = 'sitio' and public._carpeta_mia('sitio', (storage.foldername(name))[1]));
create policy sitio_leer on storage.objects for select to authenticated
  using (bucket_id = 'sitio' and public._carpeta_mia('sitio', (storage.foldername(name))[1]));
create policy sitio_borrar on storage.objects for delete to authenticated
  using (bucket_id = 'sitio' and public._carpeta_mia('sitio', (storage.foldername(name))[1]));

drop policy if exists cortes_subir on storage.objects;
drop policy if exists cortes_borrar on storage.objects;
create policy cortes_subir on storage.objects for insert to authenticated
  with check (bucket_id = 'cortes' and (public._carpeta_mia('cortes', (storage.foldername(name))[1])
    or (public.mi_barbero() is not null and (storage.foldername(name))[1] = public.mi_barbero()::text)));
create policy cortes_borrar on storage.objects for delete to authenticated
  using (bucket_id = 'cortes' and (public._carpeta_mia('cortes', (storage.foldername(name))[1])
    or (public.mi_barbero() is not null and (storage.foldername(name))[1] = public.mi_barbero()::text)));

commit;
notify pgrst, 'reload schema';

select 'listo' as diseno_de_paginas, count(*) as barberias from public.negocios;
