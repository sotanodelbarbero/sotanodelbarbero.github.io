-- =========================================================
--  26 · Todo en línea: anticipos y pagos, tienda, cursos, opiniones,
--  galería y visitas a la página.
--  Pegar todo en Supabase > SQL Editor > Run (después de 24_sucursales.sql).
--  Se puede volver a ejecutar sin problema. Si algo falla, no cambia nada.
--
--  Nada cambia para los clientes hasta que Alejandro lo enciende en el
--  panel (Mi página y Productos).
--  - El cobro con tarjeta necesita la función «pagos» (ver LEEME).
--  - Un curso es un producto de tipo «curso»: sus existencias son los lugares.
--    Así usa las mismas ventas, caja y reportes.
--  - Lo pagado antes por la página se guarda en visitas.anticipo, para que el
--    efectivo de la caja cuadre: solo cuenta lo que se cobró en la barbería.
-- =========================================================
begin;

do $$ begin
  if to_regclass('public.sucursales') is null then raise exception 'Primero ejecuta 24_sucursales.sql y luego este.'; end if;
end $$;

-- ---------- Cómo se cobra en línea (una fila por sucursal) ----------
create table if not exists public.cobros_config (
  sucursal_id      bigint primary key default public.sucursal_actual() references public.sucursales(id),
  modo             text not null default 'no' check (modo in ('no','anticipo','total')),   -- qué se pide al agendar
  anticipo_tipo    text not null default 'porcentaje' check (anticipo_tipo in ('porcentaje','fijo')),
  anticipo_valor   numeric(10,2) not null default 50 check (anticipo_valor > 0),
  tarjeta          boolean not null default false,
  transferencia    boolean not null default false,
  banco            text check (banco is null or char_length(banco) <= 60),
  titular          text check (titular is null or char_length(titular) <= 80),
  clabe            text check (clabe is null or clabe ~ '^([0-9]{16}|[0-9]{18})$'),
  minutos_limite   int not null default 60 check (minutos_limite between 20 and 1440),     -- sin pagar, se libera el lugar
  politica         text check (politica is null or char_length(politica) <= 300),
  tienda           boolean not null default false,
  pagar_al_recoger boolean not null default true,
  constraint cobros_porcentaje check (anticipo_tipo <> 'porcentaje' or anticipo_valor <= 100),
  constraint cobros_con_metodo check (modo = 'no' or tarjeta or transferencia),
  constraint cobros_con_clabe check (not transferencia or (clabe is not null and titular is not null))
);

create or replace function public._cobros(p_suc bigint) returns public.cobros_config
language plpgsql stable security definer set search_path = public as $$
declare c cobros_config;
begin
  select * into c from cobros_config where sucursal_id = p_suc;
  if not found then
    c.sucursal_id := p_suc; c.modo := 'no'; c.anticipo_tipo := 'porcentaje'; c.anticipo_valor := 50; c.tarjeta := false;
    c.transferencia := false; c.minutos_limite := 60; c.tienda := false; c.pagar_al_recoger := true;
  end if;
  return c;
end $$;

-- ---------- Tienda ----------
alter table public.productos add column if not exists tipo text not null default 'producto';
alter table public.productos add column if not exists descripcion text;
alter table public.productos add column if not exists foto text;
alter table public.productos add column if not exists en_linea boolean not null default false;
alter table public.productos add column if not exists inicia date;       -- cursos: después de este día ya no se ofrece
alter table public.productos add column if not exists detalle text;      -- cursos: «10:00 a 14:00, incluye material»
alter table public.productos drop constraint if exists productos_en_linea_ok;
alter table public.productos add constraint productos_en_linea_ok check (tipo in ('producto','curso')
  and coalesce(char_length(descripcion), 0) <= 600 and coalesce(char_length(foto), 0) <= 200 and coalesce(char_length(detalle), 0) <= 120);

create table if not exists public.pedidos (
  id             bigint generated always as identity primary key,
  token          uuid not null unique default gen_random_uuid(),
  sucursal_id    bigint not null references public.sucursales(id),
  cliente_nombre text not null check (char_length(btrim(cliente_nombre)) between 2 and 80),
  telefono       text not null check (telefono ~ '^[0-9]{10,20}$'),
  nota           text check (nota is null or char_length(nota) <= 200),
  total          numeric(10,2) not null check (total >= 0),
  estado         text not null default 'nuevo' check (estado in ('nuevo','listo','entregado','cancelado')),
  creado_en      timestamptz not null default now(),
  entregado_en   timestamptz
);
create index if not exists pedidos_suc_idx on public.pedidos (sucursal_id, estado, creado_en desc);
create table if not exists public.pedido_items (
  id           bigint generated always as identity primary key,
  pedido_id    bigint not null references public.pedidos(id) on delete cascade,
  producto_id  bigint not null references public.productos(id),
  nombre       text not null,
  cantidad     int not null check (cantidad between 1 and 10),
  precio_unit  numeric(10,2) not null check (precio_unit >= 0)
);
create index if not exists pedido_items_pedido_idx on public.pedido_items (pedido_id);
create index if not exists pedido_items_producto_idx on public.pedido_items (producto_id);

-- ---------- Pagos ----------
create table if not exists public.pagos (
  id             bigint generated always as identity primary key,
  sucursal_id    bigint not null references public.sucursales(id),
  cita_id        bigint unique references public.citas(id) on delete set null,
  pedido_id      bigint unique references public.pedidos(id) on delete set null,
  cliente_nombre text not null,
  concepto       text not null,
  tipo           text not null check (tipo in ('anticipo','total')),
  total          numeric(10,2) not null,
  monto          numeric(10,2) not null check (monto > 0),
  estado         text not null default 'pendiente'
                 check (estado in ('pendiente','por_confirmar','pagado','vencido','cancelado','devuelto')),
  metodo         text check (metodo in ('tarjeta','transferencia')),
  referencia     text check (referencia is null or char_length(referencia) <= 60),
  mp_pago_id     text,
  mp_url         text,
  nota           text,
  vence_en       timestamptz not null,
  creado_en      timestamptz not null default now(),
  pagado_en      timestamptz,
  confirmado_por uuid
);
create index if not exists pagos_suc_idx on public.pagos (sucursal_id, creado_en desc);

alter table public.visitas add column if not exists anticipo numeric(10,2) not null default 0;
alter table public.visitas add column if not exists anticipo_metodo text;

-- ---------- Opiniones: solo de quien ya vino y pagó ----------
create table if not exists public.opiniones (
  id          bigint generated always as identity primary key,
  sucursal_id bigint not null references public.sucursales(id),
  visita_id   bigint not null unique references public.visitas(id) on delete cascade,
  barbero_id  bigint references public.barberos(id) on delete set null,
  nombre      text not null,
  estrellas   int not null check (estrellas between 1 and 5),
  comentario  text check (comentario is null or char_length(comentario) <= 500),
  respuesta   text check (respuesta is null or char_length(respuesta) <= 500),
  visible     boolean not null default true,
  creado_en   timestamptz not null default now()
);
create index if not exists opiniones_suc_idx on public.opiniones (sucursal_id, creado_en desc);

-- ---------- Galería: hasta 10 fotos por sucursal ----------
create table if not exists public.galeria (
  id          bigint generated always as identity primary key,
  sucursal_id bigint not null default public.sucursal_actual() references public.sucursales(id),
  ruta        text not null unique check (char_length(ruta) between 3 and 200),
  descripcion text check (descripcion is null or char_length(descripcion) <= 80),
  creado_en   timestamptz not null default now()
);
create or replace function public._tope_galeria() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtext('galeria-' || new.sucursal_id));
  if (select count(*) from galeria where sucursal_id = new.sucursal_id) >= 10 then
    raise exception 'La galería ya tiene 10 fotos. Borra una para subir otra.';
  end if;
  return new;
end $$;
drop trigger if exists tope_galeria on public.galeria;
create trigger tope_galeria before insert on public.galeria for each row execute function public._tope_galeria();

-- ---------- Visitas a la página: un número al azar por celular, sin datos personales ----------
create table if not exists public.pagina_vistas (
  sucursal_id bigint not null references public.sucursales(id),
  fecha       date not null,
  pagina      text not null check (pagina in ('inicio','cita','turno','tienda')),
  visitante   uuid not null,
  veces       int not null default 1,
  primary key (sucursal_id, fecha, pagina, visitante)
);

-- =========================================================
--  Seguridad: los clientes no leen ninguna de estas tablas; usan las funciones
-- =========================================================
do $$
declare t text;
begin
  foreach t in array array['cobros_config','pedidos','pagos','opiniones','galeria','pagina_vistas'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists solo_mi_sucursal on public.%I', t);
    execute format('create policy solo_mi_sucursal on public.%I as restrictive for all to anon, authenticated
                    using ((select public.sucursal_filtro()) is null or sucursal_id = (select public.sucursal_filtro()))
                    with check ((select public.sucursal_filtro()) is null or sucursal_id = (select public.sucursal_filtro()))', t);
    execute format('drop policy if exists %I on public.%I', t || '_leer', t);
    execute format('create policy %I on public.%I for select to authenticated using ((select public.mi_rol()) %s)', t || '_leer', t,
                   case when t = 'pagina_vistas' then '= ''admin''' else 'is not null' end);
  end loop;
  -- Lo que el admin cambia directo. Pedidos, pagos y opiniones solo cambian con sus funciones.
  foreach t in array array['cobros_config','galeria'] loop
    execute format('drop policy if exists %I on public.%I', t || '_admin', t);
    execute format('create policy %I on public.%I for all to authenticated using ((select public.mi_rol()) = ''admin'') with check ((select public.mi_rol()) = ''admin'')', t || '_admin', t);
  end loop;
end $$;
alter table public.pedido_items enable row level security;
drop policy if exists pedido_items_leer on public.pedido_items;
create policy pedido_items_leer on public.pedido_items for select to authenticated
  using (exists (select 1 from public.pedidos p where p.id = pedido_id));   -- se ven si se ve su pedido

-- ---------- Aviso al celular del admin (función «avisos») ----------
create or replace function public._avisar_sitio(p_que text, p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
declare v_url text; v_sec text;
begin
  select valor into v_url from privado.ajustes where clave = 'avisos_url';
  select valor into v_sec from privado.ajustes where clave = 'avisos_secreto';
  if v_url is null or v_sec is null then return; end if;
  perform net.http_post(url := v_url, body := jsonb_build_object('tipo', 'sitio', 'que', p_que, 'id', p_id),
                        headers := jsonb_build_object('Content-Type', 'application/json', 'x-avisos-secreto', v_sec));
exception when others then null;   -- sin aviso, lo demás se guarda igual
end $$;

-- =========================================================
--  Anticipos de citas
-- =========================================================
create or replace function public._cita_pago() returns trigger
language plpgsql security definer set search_path = public as $$
declare c cobros_config; s servicios; v numeric;
begin
  -- Solo lo que agenda el cliente en la página. Las del panel y Telegram no piden anticipo.
  if coalesce(current_setting('role', true), '') not in ('anon','authenticated') or public.mi_rol() is not null then return null; end if;
  c := public._cobros(new.sucursal_id);
  if c.modo = 'no' or new.estado <> 'agendada' then return null; end if;
  select * into s from servicios where id = new.servicio_id;
  v := case when c.modo = 'total' then s.precio
            when c.anticipo_tipo = 'fijo' then c.anticipo_valor
            else ceil(s.precio * c.anticipo_valor / 100) end;
  v := least(v, s.precio);
  if coalesce(v, 0) <= 0 then return null; end if;
  insert into pagos (sucursal_id, cita_id, cliente_nombre, concepto, tipo, total, monto, vence_en)
  values (new.sucursal_id, new.id, new.cliente_nombre, s.nombre, case when v >= s.precio then 'total' else 'anticipo' end, s.precio, v,
          least(now() + make_interval(mins => c.minutos_limite),
                greatest(now() + interval '20 minutes', (new.fecha + new.hora) at time zone 'America/Mexico_City')));
  return null;
end $$;
drop trigger if exists cita_pago on public.citas;
create trigger cita_pago after insert on public.citas for each row execute function public._cita_pago();

-- Al cancelar la cita, lo que faltaba pagar ya no se cobra (lo pagado se queda para devolverlo)
create or replace function public._cita_pago_cancelar() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.estado = 'cancelada' and old.estado <> 'cancelada' then
    update pagos set estado = 'cancelado' where cita_id = new.id and estado = 'pendiente';
  end if;
  return null;
end $$;
drop trigger if exists cita_pago_cancelar on public.citas;
create trigger cita_pago_cancelar after update on public.citas for each row execute function public._cita_pago_cancelar();

-- Al cobrar el corte: cuánto ya había pagado en línea (lo pone la base de datos, no el panel)
create or replace function public._anticipo_visita() returns trigger
language plpgsql security definer set search_path = public as $$
declare p pagos;
begin
  new.anticipo := 0; new.anticipo_metodo := null;
  if new.estado = 'cobrado' then
    select g.* into p from pagos g join citas c on c.id = g.cita_id where c.visita_id = new.id and g.estado = 'pagado' limit 1;
    if found then
      new.anticipo := least(p.monto, coalesce(new.monto, 0)); new.anticipo_metodo := p.metodo;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists zz_anticipo on public.visitas;
create trigger zz_anticipo before insert or update on public.visitas for each row execute function public._anticipo_visita();

-- Lo que ve el cliente antes de confirmar
create or replace function public.cobro_publico() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object('modo', c.modo, 'anticipo_tipo', c.anticipo_tipo, 'anticipo_valor', c.anticipo_valor,
                           'minutos', c.minutos_limite, 'politica', c.politica, 'tienda', c.tienda)
  from public._cobros(public.sucursal_actual()) c
$$;

-- El pago de una cita o de un pedido (con su enlace secreto)
create or replace function public._pago_de(p_token uuid) returns public.pagos
language sql stable security definer set search_path = public as $$
  select g.* from pagos g left join citas c on c.id = g.cita_id left join pedidos p on p.id = g.pedido_id
   where c.token = p_token or p.token = p_token limit 1
$$;
create or replace function public.pago_publico(p_token uuid) returns json
language plpgsql stable security definer set search_path = public as $$
declare g pagos := public._pago_de(p_token); c cobros_config;
begin
  if g.id is null then return null; end if;
  c := public._cobros(g.sucursal_id);
  return json_build_object('estado', g.estado, 'tipo', g.tipo, 'monto', g.monto, 'total', g.total, 'metodo', g.metodo,
    'referencia', g.referencia, 'vence_en', g.vence_en, 'clave', g.id, 'politica', c.politica,
    'tarjeta', c.tarjeta, 'transferencia', c.transferencia,
    'cuenta', case when c.transferencia and g.estado in ('pendiente','por_confirmar')
                   then json_build_object('banco', c.banco, 'titular', c.titular, 'clabe', c.clabe) end);
end $$;

-- «Ya hice la transferencia»: el lugar deja de vencerse y Alejandro la revisa en su banco
create or replace function public.avisar_transferencia(p_token uuid, p_referencia text default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare g pagos := public._pago_de(p_token);
begin
  if g.id is null or not (public._cobros(g.sucursal_id)).transferencia then return false; end if;
  update pagos set estado = 'por_confirmar', metodo = 'transferencia', referencia = nullif(left(btrim(coalesce(p_referencia, '')), 60), '')
   where id = g.id and estado = 'pendiente';
  if not found then return false; end if;
  perform public._avisar_sitio('transferencia', g.id);
  return true;
end $$;

-- Marcar pagado. Si el lugar ya se había liberado, se recupera cuando todavía cabe.
create or replace function public._pago_listo(p_id bigint, p_metodo text) returns void
language plpgsql security definer set search_path = public as $$
declare g pagos; c citas; antes text;
begin
  select * into g from pagos where id = p_id for update;
  antes := g.estado;
  update pagos set estado = 'pagado', metodo = p_metodo, pagado_en = now(), confirmado_por = auth.uid() where id = p_id;
  if antes = 'vencido' and g.pedido_id is not null then
    update pedidos set estado = 'nuevo' where id = g.pedido_id and estado = 'cancelado';
  elsif antes = 'vencido' and g.cita_id is not null then
    select * into c from citas where id = g.cita_id;
    if c.estado = 'cancelada' then
      perform pg_advisory_xact_lock(hashtext('cita-' || c.fecha::text));
      if public._cita_cabe(c.fecha, c.hora, c.duracion_min, c.barbero_id, c.id, c.sucursal_id) then
        update citas set estado = 'agendada' where id = c.id;
      else
        update pagos set nota = 'Pagó cuando su lugar ya se había liberado. Reagéndalo o devuélvele su dinero.' where id = p_id;
      end if;
    end if;
  end if;
  -- Si el corte ya se había cobrado, el gatillo zz_anticipo vuelve a calcular cuánto fue en línea
  update visitas set anticipo = 0 where estado = 'cobrado' and id = (select visita_id from citas where id = g.cita_id);
end $$;

-- Solo la función «pagos» (llave de servidor): lo que dice Mercado Pago
create or replace function public.pago_mercadopago(p_id bigint, p_mp text, p_estado text, p_monto numeric) returns boolean
language plpgsql security definer set search_path = public as $$
declare g pagos;
begin
  select * into g from pagos where id = p_id for update;
  if not found then return false; end if;
  if p_estado = 'approved' then
    if g.mp_pago_id = p_mp and g.estado in ('pagado','devuelto') then return true; end if;   -- aviso repetido
    if p_monto < g.monto then return false; end if;
    if g.estado in ('pagado','devuelto') then
      update pagos set nota = 'Pago doble: revisa y devuelve el pago ' || p_mp || ' en Mercado Pago.' where id = p_id;
      return true;
    end if;
    update pagos set mp_pago_id = p_mp where id = p_id;
    perform public._pago_listo(p_id, 'tarjeta');
    perform public._avisar_sitio('pago', p_id);
  elsif p_estado in ('refunded','charged_back') and g.mp_pago_id = p_mp then
    update pagos set estado = 'devuelto' where id = p_id;
  end if;
  return true;
end $$;

-- Panel: recibido / no llegó / devuelto
create or replace function public.resolver_pago(p_id bigint, p_accion text) returns text
language plpgsql security definer set search_path = public as $$
declare g pagos;
begin
  if public.mi_rol() is distinct from 'admin' then raise exception 'Solo el administrador revisa los pagos'; end if;
  select * into g from pagos where id = p_id for update;
  if not found then raise exception 'El pago no existe'; end if;
  if p_accion = 'recibido' and g.estado in ('pendiente','por_confirmar','vencido') then
    perform public._pago_listo(p_id, 'transferencia');
  elsif p_accion = 'no_llego' and g.estado = 'por_confirmar' then   -- vuelve a tener tiempo para pagar
    update pagos set estado = 'pendiente', metodo = null, mp_url = null,
           vence_en = now() + make_interval(mins => (public._cobros(g.sucursal_id)).minutos_limite) where id = p_id;
  elsif p_accion = 'devuelto' and g.estado in ('pagado','por_confirmar') then
    -- Si ya se usó en un cobro, marcarlo devuelto descuadraría la caja
    if exists (select 1 from citas c join visitas v on v.id = c.visita_id where c.id = g.cita_id and v.estado = 'cobrado' and v.anticipo > 0)
       or exists (select 1 from pedidos where id = g.pedido_id and estado = 'entregado') then
      raise exception 'Ese pago ya se usó en un cobro. Primero borra ese cobro en Caja.';
    end if;
    update pagos set estado = 'devuelto' where id = p_id;
  else
    raise exception 'Ese pago ya cambió. Actualiza la lista.';
  end if;
  return (select estado from pagos where id = p_id);
end $$;

-- Sin pagar a tiempo: se libera el lugar (10 min de gracia por si el pago viene en camino)
create or replace function public._vencer_pagos() returns int
language plpgsql security definer set search_path = public as $$
declare g record; n int := 0;
begin
  for g in update pagos set estado = 'vencido' where estado = 'pendiente' and vence_en < now() - interval '10 minutes' returning * loop
    update citas set estado = 'cancelada' where id = g.cita_id and estado = 'agendada';
    update pedidos set estado = 'cancelado' where id = g.pedido_id and estado in ('nuevo','listo');
    n := n + 1;
  end loop;
  return n;
end $$;

-- =========================================================
--  Tienda
-- =========================================================
-- Lo que hay menos lo ya apartado en pedidos sin entregar
create or replace function public._disponible(p_id bigint) returns int
language sql stable security definer set search_path = public as $$
  select greatest(0, p.existencias - coalesce((select sum(i.cantidad) from pedido_items i join pedidos d on d.id = i.pedido_id
                                                where i.producto_id = p.id and d.estado in ('nuevo','listo')), 0))::int
  from productos p where p.id = p_id
$$;
create or replace function public.tienda_publica() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object('activa', c.tienda, 'tarjeta', c.tarjeta, 'transferencia', c.transferencia,
    'recoger', c.pagar_al_recoger or not (c.tarjeta or c.transferencia), 'minutos', c.minutos_limite, 'politica', c.politica,
    'productos', case when c.tienda then (
      select coalesce(json_agg(json_build_object('id', p.id, 'tipo', p.tipo, 'nombre', p.nombre, 'descripcion', p.descripcion, 'precio', p.precio,
               'foto', p.foto, 'detalle', p.detalle, 'inicia', p.inicia, 'disponible', least(10, public._disponible(p.id))) order by p.tipo desc, p.nombre), '[]'::json)
        from productos p where p.sucursal_id = c.sucursal_id and p.activo and p.en_linea and (p.inicia is null or p.inicia >= public.hoy_local())
    ) else '[]'::json end)
  from public._cobros(public.sucursal_actual()) c
$$;

create or replace function public.crear_pedido(p_nombre text, p_telefono text, p_items json, p_pagar boolean default false, p_nota text default null) returns json
language plpgsql security definer set search_path = public as $$
declare
  v_suc bigint := public.sucursal_actual();
  c cobros_config := public._cobros(v_suc);
  tel text := regexp_replace(coalesce(p_telefono, ''), '[^0-9]', '', 'g');
  it record; p productos; d pedidos; v_total numeric := 0; n int := 0; v_linea boolean := c.tarjeta or c.transferencia;
begin
  p_nombre := btrim(coalesce(p_nombre, ''));
  if not c.tienda then raise exception 'La tienda está cerrada'; end if;
  if char_length(p_nombre) not between 2 and 80 then raise exception 'Nombre inválido'; end if;
  if char_length(tel) not between 10 and 20 then raise exception 'Teléfono inválido'; end if;
  if p_items is null or json_typeof(p_items) <> 'array' or json_array_length(p_items) not between 1 and 20 then raise exception 'Pedido vacío'; end if;
  if p_pagar and not v_linea then raise exception 'El pago en línea no está activo'; end if;
  if not coalesce(p_pagar, false) and v_linea and not c.pagar_al_recoger then raise exception 'Este pedido se paga en línea'; end if;
  perform pg_advisory_xact_lock(hashtext('tienda-' || v_suc));
  if (select count(*) from pedidos where telefono = tel and estado in ('nuevo','listo')) >= 3 then raise exception 'Ya tienes 3 pedidos pendientes'; end if;

  insert into pedidos (sucursal_id, cliente_nombre, telefono, nota, total)
  values (v_suc, p_nombre, tel, nullif(left(btrim(coalesce(p_nota, '')), 200), ''), 0) returning * into d;
  for it in select x.id, sum(x.cantidad)::int as cantidad from json_to_recordset(p_items) x(id bigint, cantidad int) group by x.id loop
    select * into p from productos where id = it.id and sucursal_id = v_suc and activo and en_linea and (inicia is null or inicia >= public.hoy_local());
    if not found then raise exception 'Un producto ya no está a la venta'; end if;
    if it.cantidad is null or it.cantidad not between 1 and 10 then raise exception 'Cantidad inválida'; end if;
    if public._disponible(p.id) < it.cantidad then raise exception 'Ya no hay suficiente: %', p.nombre; end if;
    insert into pedido_items (pedido_id, producto_id, nombre, cantidad, precio_unit) values (d.id, p.id, p.nombre, it.cantidad, p.precio);
    v_total := v_total + p.precio * it.cantidad; n := n + it.cantidad;
  end loop;
  update pedidos set total = v_total where id = d.id;
  if p_pagar and v_total > 0 then
    insert into pagos (sucursal_id, pedido_id, cliente_nombre, concepto, tipo, total, monto, vence_en)
    values (v_suc, d.id, p_nombre, 'Pedido ' || d.id || ' (' || n || case when n = 1 then ' artículo)' else ' artículos)' end,
            'total', v_total, v_total, now() + make_interval(mins => c.minutos_limite));
  end if;
  perform public._avisar_sitio('pedido', d.id);
  return json_build_object('token', d.token, 'numero', d.id);
end $$;

create or replace function public.estado_pedido(p_token uuid) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object('numero', d.id, 'estado', d.estado, 'nombre', split_part(d.cliente_nombre, ' ', 1), 'total', d.total,
    'fecha', (d.creado_en at time zone 'America/Mexico_City')::date, 'sucursal', public._suc_json(d.sucursal_id),
    'items', (select json_agg(json_build_object('nombre', i.nombre, 'cantidad', i.cantidad, 'precio', i.precio_unit, 'detalle', p.detalle, 'inicia', p.inicia) order by i.id)
                from pedido_items i join productos p on p.id = i.producto_id where i.pedido_id = d.id))
  from pedidos d where d.token = p_token
$$;

-- Panel: listo / cancelado / entregado. Entregar registra la venta (inventario, caja y reportes).
create or replace function public.mover_pedido(p_id bigint, p_estado text, p_metodo text default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare d pedidos; g pagos; v_metodo text;
begin
  if public.mi_rol() is null then raise exception 'Sin permiso'; end if;
  select * into d from pedidos where id = p_id for update;
  if not found or (public.mi_rol() <> 'admin' and d.sucursal_id <> public.sucursal_actual()) then raise exception 'El pedido no existe'; end if;
  if d.estado not in ('nuevo','listo') then raise exception 'Ese pedido ya se cerró'; end if;
  select * into g from pagos where pedido_id = d.id for update;
  if p_estado = 'entregado' then
    if g.estado = 'por_confirmar' then raise exception 'Primero confirma la transferencia'; end if;
    v_metodo := case when g.estado = 'pagado' then g.metodo else p_metodo end;
    if v_metodo is null or v_metodo not in ('efectivo','tarjeta','transferencia') then raise exception 'Falta cómo pagó'; end if;
    insert into ventas_productos (sucursal_id, fecha, producto_id, cantidad, precio_unit, metodo_pago, cliente_nombre)
    select d.sucursal_id, public.hoy_local(), producto_id, cantidad, precio_unit, v_metodo, d.cliente_nombre from pedido_items where pedido_id = d.id;
    update pagos set estado = 'cancelado' where pedido_id = d.id and estado = 'pendiente';   -- pagó en la barbería
    update pedidos set estado = 'entregado', entregado_en = now() where id = d.id;
  elsif p_estado = 'cancelado' then
    update pagos set estado = 'cancelado' where pedido_id = d.id and estado = 'pendiente';
    update pedidos set estado = 'cancelado' where id = d.id;
  elsif p_estado = 'listo' then
    update pedidos set estado = 'listo' where id = d.id;
  else raise exception 'Estado inválido'; end if;
  return true;
end $$;

-- =========================================================
--  Opiniones
-- =========================================================
create or replace function public._visita_opinable(p_token uuid) returns public.visitas
language sql stable security definer set search_path = public as $$
  select v.* from visitas v where v.estado = 'cobrado' and v.fecha >= public.hoy_local() - 60
     and (v.token = p_token or v.id = (select visita_id from citas where token = p_token)) limit 1
$$;
create or replace function public.mi_opinion(p_token uuid) returns json
language plpgsql stable security definer set search_path = public as $$
declare v visitas := public._visita_opinable(p_token);
begin
  if v.id is null then return null; end if;
  return json_build_object('puede', true, 'barbero', (select nombre from barberos where id = v.barbero_id),
    'estrellas', (select estrellas from opiniones where visita_id = v.id), 'comentario', (select comentario from opiniones where visita_id = v.id));
end $$;
create or replace function public.dejar_opinion(p_token uuid, p_estrellas int, p_comentario text default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare v visitas := public._visita_opinable(p_token); v_id bigint; v_nueva boolean;
begin
  if v.id is null then raise exception 'Solo se puede opinar después de tu visita'; end if;
  if p_estrellas is null or p_estrellas not between 1 and 5 then raise exception 'Elige de 1 a 5 estrellas'; end if;
  v_nueva := not exists (select 1 from opiniones where visita_id = v.id);
  insert into opiniones (sucursal_id, visita_id, barbero_id, nombre, estrellas, comentario)
  values (v.sucursal_id, v.id, v.barbero_id, split_part(btrim(v.cliente_nombre), ' ', 1), p_estrellas, nullif(left(btrim(coalesce(p_comentario, '')), 500), ''))
  on conflict (visita_id) do update set estrellas = excluded.estrellas, comentario = excluded.comentario
  returning id into v_id;
  if v_nueva then perform public._avisar_sitio('opinion', v_id); end if;
  return true;
end $$;
create or replace function public.opiniones_publicas() returns json
language sql stable security definer set search_path = public as $$
  with o as (select * from opiniones where visible and sucursal_id = public.sucursal_actual())
  select json_build_object('total', (select count(*) from o), 'promedio', (select round(avg(estrellas), 1) from o),
    'lista', (select coalesce(json_agg(x), '[]'::json) from (
       select o.nombre, o.estrellas, o.comentario, o.respuesta, b.nombre as barbero, (o.creado_en at time zone 'America/Mexico_City')::date as fecha
         from o left join barberos b on b.id = o.barbero_id order by (o.comentario is null), o.creado_en desc limit 12) x))
$$;
-- El admin contesta u oculta; nunca cambia lo que escribió el cliente
create or replace function public.moderar_opinion(p_id bigint, p_visible boolean, p_respuesta text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if public.mi_rol() is distinct from 'admin' then raise exception 'Solo el administrador'; end if;
  update opiniones set visible = p_visible, respuesta = nullif(left(btrim(coalesce(p_respuesta, '')), 500), '') where id = p_id;
  return found;
end $$;

create or replace function public.galeria_publica() returns json
language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(json_build_object('ruta', ruta, 'descripcion', descripcion) order by id), '[]'::json)
    from galeria where sucursal_id = public.sucursal_actual()
$$;

-- =========================================================
--  Visitas a la página
-- =========================================================
create or replace function public.registrar_vista(p_pagina text, p_visitante uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_suc bigint := public.sucursal_actual();
begin
  if p_visitante is null or p_pagina is null or p_pagina not in ('inicio','cita','turno','tienda') then return; end if;
  if (select count(*) from pagina_vistas where sucursal_id = v_suc and fecha = public.hoy_local()) >= 5000 then return; end if;   -- tope contra abuso
  insert into pagina_vistas (sucursal_id, fecha, pagina, visitante) values (v_suc, public.hoy_local(), p_pagina, p_visitante)
  on conflict (sucursal_id, fecha, pagina, visitante) do update set veces = least(pagina_vistas.veces + 1, 1000);
end $$;
create or replace function public.visitas_resumen() returns json
language plpgsql stable security definer set search_path = public as $$
declare v_suc bigint := public.sucursal_actual(); hoy date := public.hoy_local();
begin
  if public.mi_rol() is distinct from 'admin' then raise exception 'Solo el administrador'; end if;
  return json_build_object(
    'hoy',    (select count(distinct visitante) from pagina_vistas where sucursal_id = v_suc and fecha = hoy),
    'semana', (select count(distinct visitante) from pagina_vistas where sucursal_id = v_suc and fecha > hoy - 7),
    'mes',    (select count(distinct visitante) from pagina_vistas where sucursal_id = v_suc and fecha > hoy - 30),
    'vistas', (select coalesce(sum(veces), 0) from pagina_vistas where sucursal_id = v_suc and fecha > hoy - 30),
    'paginas', (select coalesce(json_object_agg(pagina, n), '{}'::json) from (select pagina, count(distinct visitante) n from pagina_vistas
                 where sucursal_id = v_suc and fecha > hoy - 30 group by pagina) x),
    'dias',   (select json_agg(json_build_object('fecha', d::date, 'personas', (select count(distinct visitante) from pagina_vistas
                 where sucursal_id = v_suc and fecha = d::date)) order by d) from generate_series(hoy - 13, hoy, interval '1 day') d));
end $$;

-- ---------- Fotos de la galería y de los productos ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('sitio', 'sitio', true, 3145728, array['image/jpeg', 'image/webp', 'image/png'])
on conflict (id) do update set public = true, file_size_limit = 3145728, allowed_mime_types = array['image/jpeg', 'image/webp', 'image/png'];
drop policy if exists sitio_subir on storage.objects;
drop policy if exists sitio_borrar on storage.objects;
create policy sitio_subir on storage.objects for insert to authenticated with check (bucket_id = 'sitio' and public.mi_rol() = 'admin');
drop policy if exists sitio_leer on storage.objects;
create policy sitio_leer on storage.objects for select to authenticated using (bucket_id = 'sitio' and public.mi_rol() = 'admin');   -- sin esto no se pueden borrar los archivos
create policy sitio_borrar on storage.objects for delete to authenticated using (bucket_id = 'sitio' and public.mi_rol() = 'admin');

-- ---------- Permisos ----------
do $$
declare f text;
begin
  -- Internas
  foreach f in array array['_cobros(bigint)','_tope_galeria()','_avisar_sitio(text,bigint)','_cita_pago()','_cita_pago_cancelar()','_anticipo_visita()',
    '_pago_de(uuid)','_pago_listo(bigint,text)','_vencer_pagos()','_disponible(bigint)','_visita_opinable(uuid)',
    'pago_mercadopago(bigint,text,text,numeric)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
  end loop;
  -- Panel
  foreach f in array array['resolver_pago(bigint,text)','mover_pedido(bigint,text,text)','moderar_opinion(bigint,boolean,text)','visitas_resumen()'] loop
    execute 'revoke all on function public.' || f || ' from public, anon';
    execute 'grant execute on function public.' || f || ' to authenticated';
  end loop;
  -- Clientes
  foreach f in array array['cobro_publico()','pago_publico(uuid)','avisar_transferencia(uuid,text)','tienda_publica()',
    'crear_pedido(text,text,json,boolean,text)','estado_pedido(uuid)','mi_opinion(uuid)','dejar_opinion(uuid,int,text)',
    'opiniones_publicas()','galeria_publica()','registrar_vista(text,uuid)'] loop
    execute 'revoke all on function public.' || f || ' from public';
    execute 'grant execute on function public.' || f || ' to anon, authenticated';
  end loop;
  begin
    grant all on public.pagos, public.pedidos, public.opiniones, public.cobros_config to service_role;
    grant execute on function public._pago_de(uuid) to service_role;
    grant execute on function public.pago_mercadopago(bigint,text,text,numeric) to service_role;
  exception when undefined_object then null; end;
end $$;

-- ---------- Tiempo real y tareas ----------
do $$
declare t text;
begin
  foreach t in array array['pedidos','pagos','opiniones'] loop
    begin execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null; when undefined_object then null; end;
  end loop;
end $$;
do $$ begin
  perform cron.schedule('vencer-pagos', '*/5 * * * *', 'select public._vencer_pagos()');
  perform cron.schedule('limpiar-vistas', '30 9 * * 0', 'delete from public.pagina_vistas where fecha < current_date - 400');
exception when others then
  raise notice 'No se pudieron programar las tareas: %', sqlerrm;
end $$;

commit;

notify pgrst, 'reload schema';

-- Revisa el resultado: debe decir «listo»
select case when to_regclass('public.pagos') is not null then 'listo' end as en_linea;
