-- 28: pagos tardíos sin sobreventa y orden uniforme de bloqueos.
-- Ejecutar después de 27_checador.sql. Se puede repetir.
begin;

create or replace function public._pago_listo(p_id bigint, p_metodo text) returns void
language plpgsql security definer set search_path = public as $$
declare g pagos; c citas; antes text;
begin
  select * into g from pagos where id = p_id for update;
  antes := g.estado;
  update pagos set estado = 'pagado', metodo = p_metodo, pagado_en = now(), confirmado_por = auth.uid() where id = p_id;
  if antes = 'vencido' and g.pedido_id is not null then
    -- Comparte el candado de crear_pedido: un pago tardío no debe apartar
    -- productos o lugares que otro cliente ya compró después del vencimiento.
    perform pg_advisory_xact_lock(hashtext('tienda-' || g.sucursal_id));
    if exists (
      select 1 from pedido_items i left join productos p on p.id = i.producto_id
      where i.pedido_id = g.pedido_id and
        (p.id is null or not p.activo or (p.inicia is not null and p.inicia < public.hoy_local())
         or public._disponible(i.producto_id) < i.cantidad)
    ) then
      update pagos set nota = 'Pagó cuando su pedido ya se había liberado y no hay disponibilidad. Revisa y devuelve su dinero.' where id = p_id;
    else
      update pedidos set estado = 'nuevo' where id = g.pedido_id and estado = 'cancelado';
    end if;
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

create or replace function public.mover_pedido(p_id bigint, p_estado text, p_metodo text default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare d pedidos; g pagos; v_metodo text;
begin
  if public.mi_rol() is null then raise exception 'Sin permiso'; end if;
  -- El pago se bloquea primero, igual que al confirmarlo o vencerlo.
  select * into g from pagos where pedido_id = p_id for update;
  select * into d from pedidos where id = p_id for update;
  if not found or (public.mi_rol() <> 'admin' and d.sucursal_id <> public.sucursal_actual()) then raise exception 'El pedido no existe'; end if;
  if d.estado not in ('nuevo','listo') then raise exception 'Ese pedido ya se cerró'; end if;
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

commit;
