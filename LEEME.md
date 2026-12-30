# Barbería: registro por QR y corte de caja

**Página de la app:** https://softwareparabarberos.uk (en Cloudflare; ver `wrangler.jsonc` y `servidor.js`). Cada barbería entra por su enlace: softwareparabarberos.uk/sotano. La página actual del Sótano sigue aparte en https://sotanodelbarbero.github.io/
- Clientes: `…/turno.html` (tomar turno) y `…/cita.html` (agendar cita)
- Personal: `…/panel.html`
- QR para imprimir: `…/qr.html`

Para publicar cambios: guarda los archivos y ejecuta en esta carpeta
`git add -A && git commit -m "qué cambiaste" && git push`. GitHub actualiza la página en 1 o 2 minutos.

| Archivo | Para qué sirve |
|---|---|
| `index.html` | Página principal del negocio: servicios y precios, cómo funciona, horario y el botón **Obtén una cita**. |
| `turno.html` | Página que abre el QR (y el botón de la página principal). El cliente pone su nombre, elige el servicio y recibe su número de turno. |
| `cita.html` | **Agendar cita**: el cliente elige servicio, barbero (opcional), día y hora (cada 30 min) y puede cancelar o agregarla a su calendario. |
| `cliente.css` | Estilo compartido de `turno.html` y `cita.html`. |
| `panel.html` | Panel del personal (con contraseña): cola del día, cobros y corte de caja. |
| `qr.html` | Genera el QR para imprimirlo y pegarlo en la entrada. |
| `supabase/schema.sql` | Tablas, reglas de seguridad y servicios de ejemplo. |
| `supabase/06_productos.sql` | Productos (pomadas, ceras…): venta e inventario. |
| `supabase/07_citas.sql` | Citas con día y hora, y el horario de la barbería. |
| `supabase/08_panel.sql` | Bloqueos (vacaciones, comida, barbero que no viene), citas desde el panel y mover citas. |
| `supabase/functions/equipo/index.ts` | Función de Supabase para crear cuentas del equipo y cambiar contraseñas (ver **Equipo** abajo). |
| `supabase/09_calendario.sql` | Calendario de apertura: horario distinto o cerrado en días específicos. |
| `supabase/11_llegada.sql` | El cliente con cita avisa «Ya llegué» desde su celular o con el QR y entra a la fila con prioridad. |
| `supabase/12_turnos.sql` | Turno de cada barbero (por ejemplo, uno en la mañana y otro en la tarde). Las citas solo se apartan cuando hay un barbero de turno. |
| `supabase/13_turno_dia.sql` | Quién trabaja en un día específico: al darle horario a un día en el calendario, se elige quién viene y de qué hora a qué hora. |
| `supabase/14_tiempo_real.sql` | Todo en tiempo real: el panel escucha precios, barberos, horario, turnos y caja; las páginas de los clientes reciben un aviso público (sin datos personales) y se actualizan al momento. |
| `supabase/15_notificaciones.sql` | Avisos al celular de los barberos: cuando les agendan, cancelan o mueven una cita, aunque tengan el panel cerrado. |
| `supabase/functions/avisos/index.ts` | Función de Supabase que manda esos avisos (ver **Avisos al celular** abajo). |
| `supabase/16_recordatorios.sql` | Recordatorios de cita: el cliente confirma su asistencia, puede recibir avisos en su celular (24 h y 2 h antes) y el panel arma los WhatsApp de mañana. |
| `supabase/17_regreso_lealtad.sql` | Tarjeta de lealtad (sellos por teléfono y premio) y la lista «Les toca corte» para invitar a regresar. |
| `supabase/18_promos.sql` | Promos en días flojos: cada mañana se detectan los días con menos clientes, se propone una promo y Alejandro decide. |
| `supabase/19_fotos_cortes.sql` | Fotos de cortes: cada barbero sube las suyas en la pestaña **Fotos** del panel; salen en la página principal («Nuestros cortes») y al elegir barbero en la cita. Crea la carpeta pública `cortes` en Storage. |
| `supabase/20_retrasos.sql` | Avisos de retraso: si el corte se atrasa por culpa de la barbería, el panel lo detecta, avisa solo al celular de quien activó avisos y deja el WhatsApp de disculpa listo para los demás (botón **Voy atrasado** en Hoy). El cliente ve el retraso en su cita. Necesita la versión nueva de la función `avisos`. |
| `supabase/21_automatico.sql` | La fila camina sola: cada minuto la base de datos pasa a la silla al siguiente cliente de cada barbero libre (en su turno y sin bloqueo), y da por cobrado al que lleva el tiempo de su servicio + 15 min (efectivo, sin propina, marcado «automático» para revisarlo en el Corte de caja). A los 10 min el barbero recibe «¿Ya terminaste?» en su celular. Necesita la versión nueva de la función `avisos`. |
| `llegar.js` | «Cómo llegar» en la portada, la cita y el turno: mapa, ruta desde donde está el cliente y botones de Google Maps y Waze. El punto se pone en el panel: **Ajustes → Ubicación**. |
| `promos.js` | Muestra a los clientes la franja de la próxima promo aceptada (portada, cita y turno). |
| `supabase/22_telegram.sql` | Asistente de Telegram: tablas para conectar el chat de cada quien, avisos de citas, el «¿ya terminaste?» con botones cada 2 min, el «buenos días» de las 9:00 y el resumen de las 21:30. |
| `supabase/functions/asistente/index.ts` | El bot de Telegram con IA (ver **Asistente de Telegram** abajo). |
| `supabase/23_recomendados.sql` | Trae a un amigo: el cliente comparte su enlace (o el amigo escribe su teléfono al registrarse) y cuando al amigo le cobran su primer corte, los dos ganan +1 sello. La página del cliente avisa de sus novedades (sello ganado, le falta poco, ya le toca) con un aviso pequeño que sale una sola vez. Archivo `novedades.js`. |
| `supabase/24_sucursales.sql` | Varias sucursales en el mismo panel (ver **Sucursales** abajo). Si vuelves a ejecutar cualquiera de los anteriores (05 a 23), ejecuta este otra vez. |
| `supabase/25_google_calendar.sql` | Google Calendar: lista de citas por pasar al calendario de cada quien. |
| `supabase/functions/calendario/index.ts` | Función que conecta Google Calendar y pone, mueve y borra las citas (ver **Google Calendar** abajo). |
| `supabase/26_en_linea.sql` | Pagos y anticipos en línea, tienda y cursos, opiniones, galería y contador de visitas (ver **Pagos en línea** y **Mi página** abajo). |
| `pagar.html`, `supabase/33_mensualidad.sql` y `supabase/functions/mensualidad/index.ts` | Las barberías pagan su plan con tarjeta sin salir de la página (ver **Pago del plan con tarjeta**). |
| `supabase/34_eliminar.sql` | Los dueños eliminan barberías y cuentas desde `dueno.html`. Ejecutarlo no borra nada, solo instala los botones. |
| `supabase/35_precio.sql` | La página enseña el precio que pusiste en Cobros. Las barberías nuevas nacen con 15 días gratis, y al crearlas escogen si los usan o si pagan de una vez. |
| `supabase/36_pagina.sql` | El diseño de la página de cada barbería (Mi página → Diseño) y que cada admin solo suba o borre fotos de la suya. Si vuelves a ejecutar 19, 26 o 34, ejecuta otra vez este. |
| `supabase/functions/pagos/index.ts` | Función que cobra con Mercado Pago y recibe sus avisos de pago. |
| `supabase/27_checador.sql` | Checador: entrada y salida de los barberos, retardos, faltas y correcciones (ver **Asistencia** abajo). |
| `tienda.html` | **Tienda**: el cliente pide productos o aparta lugar en un curso, paga en línea o al recoger, y ve cómo va su pedido. |
| `enlinea.js` | Lo que comparten las páginas del cliente: caja de pago, opinión y contador de visitas. |
| `sucursales.js` | En las páginas de los clientes: elegir sucursal y ver sus datos. |
| `sw.js`, `manifest.webmanifest`, `icono-*.png` | Permiten recibir avisos y agregar el panel a la pantalla de inicio del celular. |
| `supabase/10_equipo.sql` | Guarda la comisión de cada cobro (cambiar el % no altera lo ya cobrado) y la hora en que empezó cada corte. |
| `pruebas/` | Pruebas de los casos de uso de la base de datos (`cd pruebas && npm install && npm test`). No tocan tu Supabase. |
| `config.js` | URL y clave del proyecto de Supabase, y la dirección, horario y WhatsApp que se ven en la página principal. |

## Cómo ponerlo en marcha
1. Crea un proyecto en Supabase y en el **SQL Editor** ejecuta `supabase/schema.sql`. Después ejecuta `supabase/03_roles.sql`, cambiando antes `CORREO-DE-ALEJANDRO` por su correo. Ese archivo crea los roles: admin (Alejandro), barbero y cliente (QR, sin cuenta). Al final ejecuta `supabase/04_admin.sql`, que agrega comisiones, gastos, cierre de caja y el resumen de clientes, después `supabase/05_cliente.sql`, que permite al cliente seguir su turno en vivo, después `supabase/06_productos.sql`, que agrega la venta e inventario de productos (pomadas, ceras, etc.), después `supabase/07_citas.sql`, que activa las citas con día y hora, después `supabase/08_panel.sql`, que agrega los bloqueos de agenda y las citas desde el panel, después `supabase/09_calendario.sql`, que activa el calendario de apertura, después `supabase/10_equipo.sql`, que congela la comisión de cada cobro, después `supabase/11_llegada.sql`, para que el cliente con cita avise que llegó, después `supabase/12_turnos.sql`, que agrega el turno de cada barbero, después `supabase/13_turno_dia.sql`, para elegir quién trabaja en un día específico, después `supabase/14_tiempo_real.sql`, para que todo se actualice en tiempo real, después `supabase/15_notificaciones.sql`, para los avisos al celular (ver **Avisos al celular**), después `supabase/16_recordatorios.sql`, para los recordatorios de cita, después `supabase/17_regreso_lealtad.sql`, para la tarjeta de lealtad y «Les toca corte», después `supabase/18_promos.sql`, para las promos en días flojos, después `supabase/19_fotos_cortes.sql`, para las fotos de cortes, después `supabase/20_retrasos.sql`, para los avisos de retraso, después `supabase/21_automatico.sql`, para el «¿Ya terminaste?» y el paso automático a la silla, después `supabase/22_telegram.sql`, para el asistente de Telegram (ver **Asistente de Telegram**), después `supabase/23_recomendados.sql`, para «trae a un amigo», después `supabase/24_sucursales.sql`, para tener varias sucursales, después `supabase/25_google_calendar.sql`, para Google Calendar, después `supabase/26_en_linea.sql`, para pagos en línea, tienda, opiniones, galería y visitas, y al final `supabase/27_checador.sql`, para el checador del equipo.
2. En **Project Settings > API**, copia la URL y la clave *publishable/anon* y pégalas en `config.js`.
3. En **Authentication > Users > Add user**, crea solo el usuario de Alejandro. Las cuentas de los barberos se crean desde el panel, en **Equipo** (ver abajo).
4. Publica la carpeta en un hosting estático (Netlify, Vercel o GitHub Pages) para que el QR funcione desde cualquier celular.
5. Abre `panel.html`, agrega los barberos en **Ajustes**, ajusta los precios e imprime el QR.

## Cómo se usa en el día
1. El cliente escanea el QR. Antes de registrarse ve cuánta gente hay y cuánto tendría que esperar. Se registra y se queda en la pantalla de su turno:
   - Ve cuántas personas hay antes que él y los minutos aproximados.
   - Cuando le toca, su celular vibra y suena.
   - Puede cancelar su turno si se tiene que ir.
2. En el panel aparece al instante, en **Hoy**.
3. El barbero toca **Atender** y luego **Cobrar** (monto, propina y si pagó en efectivo, con tarjeta o por transferencia).
4. Al cerrar, Alejandro abre **Corte**:
   - Captura el fondo inicial y los gastos del día.
   - El sistema calcula cuánto efectivo debe haber en la caja. Alejandro escribe lo que contó y la diferencia sale sola.
   - Abajo aparece cuánto hay que pagarle a cada barbero (comisión más propinas).
   - Al final da clic en **Cerrar caja del día**.
   - **Pasar libreta** (botón arriba en Caja): para registrar cortes de días anteriores apuntados en papel. Elige el día y el barbero y toca el servicio una vez por cada corte (sale con su precio; el monto y la propina se pueden cambiar). Avisa si ese barbero ya tiene cortes ese día para no pasarlos dos veces. Se guardan como cobros normales de ese día (caja, comisiones y reportes) a nombre de «Cliente de libreta», que no aparece en **Clientes**. Si te equivocas, se borran desde **Detalle de cobros** de ese día.
5. En **Clientes** ve a todos los que han venido: cuántas veces vino cada uno, cuánto ha gastado y quién ya no ha regresado. Tiene un botón para mandarles WhatsApp.
6. **Inicio**: al entrar al panel se ve el resumen del día (ventas contra ayer, atendidos, en espera, citas), la gráfica de la semana, las próximas citas y alertas: citas retrasadas, productos por agotarse, corte de ayer sin cerrar, cuentas por aprobar y bloqueos de hoy.
7. **Citas**: la **Agenda** muestra una columna por barbero; toca un hueco para apartar una cita ahí (clientes que llaman o escriben) o toca una cita para marcar que llegó, moverla o cancelarla. **Bloquear horario** cierra días (vacaciones, festivos), horas (comida) o el tiempo de un barbero; si hay citas en ese tiempo, el panel te da la lista con WhatsApp para avisarles.
8. **Citas (lista)**: en la pestaña **Citas** se ve la agenda de cualquier día. Las citas de hoy también salen en **Hoy**; cuando el cliente llega se toca **Llegó** y pasa a la fila con su barbero. Si no llegó, **No vino**. El horario se cambia en la pestaña **Horario**.
9. **Horario** (solo Alejandro): arriba está el **calendario del mes**; toca uno o varios días y elige **Abrir con horario…** (por ejemplo sábado de 9 a 15 o abrir un domingo), **Cerrar** (festivos) o **Volver al normal**. Abajo está el **horario normal de la semana**. Los clientes ven ese mismo calendario al agendar, y la página principal muestra el horario de la semana.
10. **Productos**: en el diálogo de **Cobrar** se agregan los productos que se lleva el cliente; con **+ Venta** se vende sin corte. Las piezas se descuentan solas. En la pestaña **Productos** Alejandro da de alta productos, registra la mercancía que llega con **+ Entrada** y ve cuáles están por agotarse. Los productos no dan comisión al barbero.
11. En **Reportes** ve la semana o el mes: ventas, comisiones, gastos, ganancia y totales por día, por barbero y por servicio. Se puede exportar a Excel.

## Reglas de la fila y las citas
- **Turnos sin cita**: solo en horario. Se dejan de aceptar cuando la espera ya no alcanza antes de cerrar (la página ofrece agendar cita). Si el mismo teléfono vuelve a registrarse, recibe el turno que ya tenía.
- **Citas**: cada 30 min, de hoy (con 15 min de anticipación) hasta 30 días. Nunca hay más citas encimadas que barberos activos, y un barbero elegido no tiene dos a la vez. Máximo 2 citas pendientes y 1 por día por teléfono.
- **Al llegar**, el cliente toca **Ya llegué** en su cita (desde 45 min antes hasta 30 min después de su hora), o el personal toca **Llegó** en el panel. Si escanea el QR y pone su teléfono, se toma como su llegada (no queda dos veces). El panel suena y avisa cuando alguien llega solo. El cliente con cita pasa **antes** que los que llegaron sin cita. La espera que ven los demás ya cuenta las citas que están por llegar.
- Las citas que pasan 2 horas sin que nadie toque **Llegó** se marcan **no vino** solas. En el panel se ve **retrasada X min** y el botón **Recordar/Escribir** abre WhatsApp con el mensaje listo.

## Equipo: cuentas de los barberos
En **Panel → Equipo** cada tarjeta muestra en vivo qué hace el barbero (libre, atendiendo a alguien y desde hace cuántos minutos, en descanso o fuera de horario). Al tocarla se abre su **perfil**: cortes, ventas, propinas y lo que hay que pagarle (hoy, 7 días o el mes), gráfica de 14 días, próximas citas, **días libres** y la comisión con botones −/+. Al **dar de baja** a alguien con citas, el panel ofrece pasarlas a "Por asignar", quitarle el acceso y te da la lista para avisar a sus clientes. Desde ahí Alejandro también agrega barberos, les crea su cuenta (correo y contraseña), cambia contraseñas o correos, edita la comisión, da de baja y quita el acceso. Al crear una cuenta o cambiar una contraseña, el panel muestra los datos una sola vez con botones para **Copiar** o **Enviar por WhatsApp**. Cualquiera del equipo puede cambiar su propia contraseña con **Mi contraseña**.

Crear cuentas y cambiar contraseñas de otros necesita la función `equipo` (se instala una sola vez):
1. En Supabase abre **Edge Functions → Deploy a new function → Via Editor**.
2. Nombre de la función: `equipo` (exactamente así).
3. Borra el ejemplo, pega todo el contenido de `supabase/functions/equipo/index.ts` y dale **Deploy**.

La función usa la llave de administrador que Supabase le da por dentro; esa llave nunca va en las páginas. Antes de hacer algo revisa que quien la llama haya iniciado sesión y sea administrador.

**Olvidé mi contraseña:** está en la pantalla de entrar y manda un enlace al correo. Para que funcione, una sola vez en Supabase:
1. **Authentication → URL Configuration**: en **Site URL** la dirección de la página, y en **Redirect URLs** la misma terminada en `/**`.
2. **Authentication → Emails → SMTP Settings**: conecta un servicio de correo. El de fábrica solo sirve para pruebas y no le escribe a cualquiera.

## Asistencia (checador)
Los barberos checan su entrada y su salida desde su celular. Viene apagado: nada cambia hasta encenderlo.

**Activarlo (una sola vez por sucursal):**
1. En el **SQL Editor** ejecuta `supabase/27_checador.sql` y publica `panel.html`.
2. Avísale a tu equipo que al checar se les pide su ubicación.
3. Alejandro abre **Equipo → Asistencia → Encender** (en el celular o la laptop) y marca dónde está el local: escribe la dirección y toca **Buscar**, pega un enlace largo de Google Maps o unas coordenadas, o toca **Usar mi ubicación actual** estando en la barbería. Si el punto no quedó exacto, lo mueve en el mapa. Luego **Aceptar**. La búsqueda y el mapa son de OpenStreetMap.
4. Cada barbero necesita su cuenta (**Crear su cuenta** en su tarjeta). El administrador no checa.

**En el día:**
- El barbero ve **Checar entrada** en Inicio y luego **Checar salida**. Si se le pasa la hora, el botón le sale en todas las secciones. La hora la pone el servidor, no su celular. En **Mis checadas** ve las suyas; no las puede cambiar.
- Alejandro ve en **Equipo → Asistencia** quién llegó y quién no, y el resumen de la semana o el mes: días, horas, retardos y faltas, con **Exportar a Excel**. En **Inicio** le avisa si alguien no ha checado.
- Si alguien checa lejos del local o sin ubicación, no se bloquea: queda **por revisar**, con **Está bien** o **Corregir**. Solo se guarda a cuántos metros estaba, y solo al checar.
- **Corregir** sirve para poner una hora olvidada, justificar una falta o un retardo y dejar una nota. Queda guardado qué decía antes y quién lo cambió.

**Cómo se cuenta:** se compara con el turno de cada quien (**Horario**), con 10 minutos de tolerancia (se cambia en Ajustes). Días cerrados, vacaciones y permisos no son falta. No hay faltas de antes de encenderlo. Un día sin salida no suma horas hasta corregirlo. La comida no se checa y nada se descuenta solo del pago. Cada noche se guardan las faltas con el turno de ese día, así que cambiar un turno después no mueve el pasado.

## Sucursales
Cada sucursal tiene **sus** precios, barberos, fila, citas, horario, productos, gastos, promos y caja. Se comparten **los clientes y sus sellos**: un corte en cualquiera suma a la misma tarjeta. Con una sola sucursal nada cambia a la vista.

**Activarlo (una sola vez), en este orden:**
1. Descarga un respaldo (**Ajustes → Respaldo**).
2. En Supabase → **Edge Functions**, reemplaza el código de `avisos` y `asistente` por la versión nueva y dale **Deploy**. Revisa que «Verify JWT» siga apagado.
3. Publica las páginas.
4. En el **SQL Editor** ejecuta `supabase/24_sucursales.sql`, mejor con la barbería cerrada. Todo lo que ya existe queda en la sucursal «Principal». Las páginas y funciones nuevas sirven antes y después de este paso; las viejas no, por eso va al final.

**Abrir una sucursal (Alejandro, en el panel):**
1. **Ajustes → Sucursales → + Abrir sucursal**: nombre, dirección y WhatsApp. Puede copiar los servicios y productos de la que está viendo. Empieza **oculta**: los clientes no la ven.
2. En **Equipo**, agrega a sus barberos. Una cuenta de barbero es de una sola sucursal.
3. Revisa **Precios** y **Horario**.
4. En **Ajustes → Sucursales** toca **Abrir a clientes**.
5. Imprime **su** QR desde Ajustes. El QR que ya está pegado sigue siendo el de la principal.

**En el día:**
- Alejandro cambia de sucursal con el selector de arriba del menú. Un barbero solo ve la suya.
- En **Reportes**, la tabla «Todas las sucursales» las compara y las suma.
- «Principal» se puede renombrar en **Editar**. Una sucursal no se borra: se oculta, y así no se pierde su historial. La principal no se puede ocultar.
- En Telegram, `/sucursal` elige con cuál trabaja el bot. Los botones de los avisos siempre actúan en la sucursal de ese cliente. El «buenos días» y el resumen llegan por sucursal.
- El respaldo de Excel incluye todas.

## Pago del plan con tarjeta

La barbería entra a su panel, toca **Pagar con tarjeta**, escoge 1, 3, 6 o 12 meses y paga en `pagar.html` con tarjeta, Apple Pay, Google Pay o Link (cada quien ve los que sirven en su celular o navegador). Si se aprueba, su acceso se extiende solo. Es un solo pago: no se vuelve a cobrar solo. El dinero llega a la cuenta de Stripe de la plataforma, no a la de la barbería.

1. Ejecuta `supabase/33_mensualidad.sql` en el SQL Editor.
2. En **Edge Functions → Deploy a new function → Via Editor**, nombre `mensualidad` (exactamente así), pega `supabase/functions/mensualidad/index.ts` y **Deploy**. En **Details** apaga **Verify JWT with legacy secret**: Stripe avisa sin sesión y la función revisa por su cuenta la sesión o la firma.
3. En `dueno.html`, en **Cobros**, toca **Conectar Stripe** y pega las dos claves de prueba. Los avisos de pago y el dominio se dan de alta solos. Con las de prueba solo los dueños ven el botón, no se cobra dinero y no se suman días.
4. Cuando la prueba salga bien, activa tu cuenta en Stripe, toca **Cambiar cuenta** y pega las dos claves reales.

PayPal no sale: por Stripe solo es para negocios en Europa.

Las claves se guardan en la base de datos y no se pueden leer desde la página. Nunca las pongas en un archivo.

## Pagos en línea
Al agendar se puede pedir un **anticipo** (porcentaje o cantidad fija) o el **pago completo**, con tarjeta (Mercado Pago) o por transferencia. De fábrica viene apagado: nada cambia hasta que Alejandro lo prenda en **Mi página**.

- El cliente aparta su lugar y tiene un tiempo para pagar (30 min a 1 día). Si no paga, el lugar se libera solo. Las citas que agenda el personal desde el panel no piden pago.
- **Tarjeta:** paga en la página de Mercado Pago y se confirma solo. La barbería nunca ve los datos de la tarjeta.
- **Transferencia:** el cliente ve la CLABE y toca «Ya hice la transferencia». Alejandro revisa su banco y toca **Recibido** o **No llegó** en **Mi página → Pagos en línea**. Mientras tanto el lugar sigue apartado.
- **Al cobrar**, el panel descuenta lo que ya pagó. Deja el monto completo del servicio. En la caja, el anticipo cuenta como tarjeta o transferencia, no como efectivo.
- **Devoluciones:** si alguien cancela después de pagar, sale «Por devolver». El dinero lo devuelves tú en Mercado Pago o en tu banco; **Ya lo devolví** solo lo anota.

**Instalar (una sola vez), en este orden:**
1. Descarga un respaldo (**Ajustes → Respaldo**).
2. En el **SQL Editor** ejecuta `supabase/26_en_linea.sql`.
3. En **Edge Functions**, reemplaza el código de `avisos` y de `asistente` por la versión nueva y dale **Deploy**. Revisa que «Verify JWT» siga apagado.
4. Publica las páginas. Con esto ya funcionan la tienda, las transferencias, las opiniones, la galería y las visitas.

**Para cobrar con tarjeta, además:**
1. En **mercadopago.com.mx/developers** entra con la cuenta donde quieres recibir el dinero → **Tus integraciones → Crear aplicación** → pagos en línea, **Checkout Pro**.
2. En el panel, **Mi página → Conectar Mercado Pago**. Ahí salen los mismos pasos y la dirección exacta que va en Webhooks.
3. En **Credenciales de producción** copia el **Access Token** y pégalo en el panel.
4. En **Webhooks → Configurar notificaciones**, modo productivo, pega la dirección que te da el panel (termina en `pagos?neg=…`), marca el evento **Pagos** y guarda. Copia la **clave secreta** y pégala en el panel. Cada barbería conecta su cuenta y le llega su dinero; las claves se guardan en la base de datos y ya nadie las puede leer.
5. Una sola vez para toda la app: ejecuta `supabase/32_funciones.sql` y en **Edge Functions → Deploy a new function → Via Editor**, nombre `pagos` (exactamente así), pega `supabase/functions/pagos/index.ts` y **Deploy**. Luego, en **Details**, apaga **«Verify JWT with legacy secret»** y guarda.
6. En el panel, **Mi página → Tarjeta** debe decir que tu cuenta está conectada. Préndela, guarda y haz una compra real de poco dinero antes de anunciarlo. Mercado Pago cobra comisión por cada pago.

## Mi página
Pestaña del panel, solo para Alejandro (en el celular está en **Más**):
- **Visitas:** cuántas personas entraron hoy, en 7 y en 30 días, y a qué páginas. Cada celular cuenta una vez al día; los que usan el panel no cuentan. No se guarda la dirección de internet de nadie.
- **Cobrar al agendar** y **con qué te pagan** (ver **Pagos en línea**).
- **Tienda:** se abre y se cierra aquí. En **Productos**, el botón **No se vende / Se vende** publica cada producto con foto y descripción, y **+ Curso** crea un curso con fecha, precio y lugares.
- **Pedidos:** salen arriba en **Productos** y los atiende todo el equipo: **Listo**, **Entregar** (ahí se cobra si faltaba, baja el inventario y entra a la caja) o **Cancelar**.
- **Galería:** hasta 10 fotos para la portada. Las de cortes siguen en **Fotos**.
- **Opiniones:** solo opina quien ya pagó un corte, desde la página de su turno o su cita. Se publican solas, con su primer nombre. Alejandro puede contestarlas u ocultarlas, no cambiarlas.

El **Historial** de citas y cobros está al final de **Reportes**, con buscador por nombre o teléfono. El **mapa** de la portada sale de la dirección de la sucursal (**Ajustes → Sucursales → Editar**).

### Diseño
En **Mi página → Diseño** cada barbería arma la suya, con vista previa de celular y de compu. Sus clientes no ven nada hasta **Publicar**.
- **Estilo:** ocho combinaciones listas. Después se cambia por separado color, fondo, letra y esquinas. Si un color no se leería, `pagina.js` lo ajusta solo.
- **Portada:** nombre grande, foto o logo; frase y un aviso hasta arriba.
- **Secciones:** esconder, ordenar, y dos nuevas: Equipo y Quiénes somos.
- Se aplica en la portada, la cita, el turno y la tienda. Opciones en `pagina.js`, estilos en `pagina.css`, pantalla del panel en `diseno.css`. Sin `36_pagina.sql` la pestaña no aparece y todo sigue igual.

## Avisos al celular (barberos)
A cada barbero le llega una notificación, aunque tenga el panel cerrado o el celular bloqueado, cuando:
- le agendan una cita (el cliente o alguien desde el panel),
- se cancela una cita suya,
- se la mueven de día u hora, o se la pasan a otro barbero (al otro le llega «Ya no es tuya»).

Las citas para «cualquier barbero» le llegan a todo el equipo de esa sucursal y a Alejandro. Quien hace el cambio desde el panel no recibe aviso de su propio cambio. Al tocar el aviso se abre el panel en **Citas**.

**Instalar (una sola vez):**
1. En Supabase → **SQL Editor** ejecuta `supabase/15_notificaciones.sql`.
2. En **Edge Functions → Deploy a new function → Via Editor**, nombre `avisos` (exactamente así). Pega todo `supabase/functions/avisos/index.ts` y dale **Deploy**. **Después**, en la función → pestaña **Details**, apaga **«Verify JWT with legacy secret»** (o «Enforce JWT verification») y dale **Save changes**: la función revisa por su cuenta quién la llama.
3. No hay llaves que copiar: la función crea las suyas la primera vez y las guarda en el esquema privado de la base de datos.

**Cada barbero, en su celular:**
- **Android (Chrome):** entra al panel, en **Inicio** toca **Activar avisos** y acepta el permiso. Le llega un aviso de prueba.
- **iPhone (iOS 16.4 o más nuevo):** en Safari abre el panel, toca **Compartir → Agregar a pantalla de inicio**, abre el panel desde ese ícono, entra y toca **Activar avisos**. En iPhone solo funcionan así.
- La campana de arriba muestra si están activados; desde ahí se manda una prueba o se desactivan. Al **cerrar sesión** se desactivan en ese celular.
- Si el celular lo usa otra cuenta y activa los avisos, pasan a esa cuenta.

Por privacidad, la base de datos solo le pasa a la función el número de cita (sin nombre ni teléfono); la función lee los datos y los manda cifrados al celular.

## Asistente de Telegram
Un bot de Telegram con IA para el equipo. Le pregunta al barbero cuando alguien lleva rato en la silla («¿ya terminaste? ¿cómo pagó?», con botones), avisa cuando el sistema cobró solo, avisa de citas nuevas, canceladas o movidas, manda a las 9:00 las citas del día y a las 21:30 el resumen. Y se le puede escribir: «¿cómo va la fila?», «mete a Juan a la fila para corte», «pasa al 4 a la silla», «cobra al 5 con tarjeta», «¿qué horas hay libres el viernes?», «agenda a Pedro mañana a las 5, su cel es …», «cancela la cita de Luis», «¿cuánto vendimos hoy?». También administra: inventario («llegaron 10 ceras», «¿qué se está acabando?»), venta de productos («vendí 2 pomadas en efectivo»), servicios y precios («sube el corte a 180»), gastos («anota luz 450»), reportes («¿cuánto ganamos este mes?», con comisiones y utilidad), horario y días especiales («cierra el 25 de diciembre»), bloqueos («bloquéame mañana de 2 a 4»), mover citas, buscar clientes y el equipo (comisiones, altas y bajas). Y el corte de caja («haz el corte, contamos 2,350»: dice cuánto debe haber, si sobra o falta, y cierra) y las cuentas del panel («crea la cuenta de Luis, luis@gmail.com», «cámbiale la contraseña a Beto», «quítale el acceso a …»; las contraseñas las genera el sistema y llegan en un mensaje aparte, sin pasar por la IA). Lo marcado como de admin solo lo puede hacer Alejandro; un barbero solo toca lo suyo. En el «buenos días» Alejandro también recibe qué productos se están acabando. Atajos sin IA: `/fila`, `/hoy`, `/sucursal`, `/olvidar`.

Instalación (una sola vez):
1. En Telegram habla con **@BotFather** → `/newbot` → ponle nombre (ej. «Sótano Asistente») y un usuario que termine en `bot`. Te da un **token** (algo como `123456:ABC...`).
2. (Opcional, para poder platicarle) Saca una llave **gratis** de Gemini en **aistudio.google.com** → Get API key. Sin llave igual funcionan los avisos, los botones, `/fila` y `/hoy`.
3. En Supabase → **Edge Functions → Secrets** agrega `TELEGRAM_TOKEN` (el token del paso 1) y, si la sacaste, `GEMINI_API_KEY` (la llave del paso 2).
4. En **Edge Functions → Deploy a new function → Via Editor**, nombre `asistente` (exactamente así). Pega todo `supabase/functions/asistente/index.ts` y dale **Deploy**. Después, en la función → **Details**, apaga **«Verify JWT with legacy secret»** (o «Enforce JWT verification») y guarda.
5. En el **SQL Editor** ejecuta `supabase/22_telegram.sql`.
6. Cada quien entra al panel → **Inicio → Conectar Telegram** (o en el botón de Avisos) → se abre Telegram → **Iniciar**. Listo. El chat queda ligado a su cuenta: el barbero solo cobra y ve ventas de lo suyo; el admin, todo.

Notas:
- Con `GEMINI_API_KEY` usa `gemini-3.5-flash-lite` (plan gratis de Google, con límite de mensajes por día; en el plan gratis Google puede usar las pláticas para mejorar sus productos). Otro modelo: secreto `GEMINI_MODELO`.
- Si en lugar de Gemini pones `ANTHROPIC_API_KEY` (Claude, de pago) usa `claude-opus-5-5`; para gastar menos, `ASISTENTE_MODELO` = `claude-haiku-5-5`.
- Los botones (cobrar, «sí estuvo bien», «se fue») y los atajos `/fila` y `/hoy` no usan IA: no cuestan.
- Al agendar o cancelar, el bot te da el enlace de WhatsApp para avisarle al cliente.

## Google Calendar
Cada barbero y Alejandro conectan su cuenta de Google con un botón (en **Agenda** o en **Ajustes → Google Calendar**). Se crea un calendario aparte, «Citas Sótano del Barbero», y ahí aparecen sus citas con recordatorio 1 hora y 10 minutos antes. Si una cita se mueve, cambia de barbero o se cancela en el panel, se corrige sola.

- **Barbero:** ve sus citas y las de «cualquier barbero» de su sucursal. **Alejandro:** las de todo el equipo, o solo las suyas si lo cambia en Ajustes.
- Es de un solo sentido: lo que se mueva en Google no cambia la cita.
- Google avisa *antes* de la cita. El aviso de «te acaban de agendar» sigue llegando por los avisos al celular y Telegram.
- El evento lleva nombre del cliente y servicio, sin teléfono. El permiso es solo para ese calendario: no se ven los eventos personales de nadie.
- Al quitarle el acceso al panel a alguien, deja de recibir citas.

**Instalar (una sola vez):**
1. En **console.cloud.google.com** crea un proyecto (ej. «Sótano del Barbero»).
2. **APIs y servicios → Biblioteca** → busca **Google Calendar API** → **Habilitar**.
3. **Google Auth Platform** (pantalla de consentimiento): nombre «Sótano del Barbero», tu correo, público **Externo**. Luego en **Público** toca **Publicar la app** para que quede **En producción**. En modo «Prueba», Google desconecta a todos cada 7 días.
4. En **Acceso a los datos** agrega el permiso `https://www.googleapis.com/auth/calendar.app.created`.
5. **Clientes → Crear cliente → Aplicación web**. En **URI de redireccionamiento autorizados** pega exactamente: `https://nkqrdeklzhxyilrsvyes.supabase.co/functions/v1/calendario`. Copia el **ID de cliente** y el **secreto**.
6. En Supabase → **Edge Functions → Secrets** agrega `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET`. El secreto no va en ningún archivo ni se manda por chat.
7. En **Edge Functions → Deploy a new function → Via Editor**, nombre `calendario` (exactamente así), pega `supabase/functions/calendario/index.ts` y **Deploy**. Luego, en **Details**, apaga **«Verify JWT with legacy secret»** y guarda.
8. En el **SQL Editor** ejecuta `supabase/25_google_calendar.sql`.

Al conectar, Google puede decir «Google no ha verificado esta app». Es normal en una app de uso interno: **Configuración avanzada → Ir a Sótano del Barbero**, y dejar marcada la casilla de calendarios. Sin verificar admite hasta 100 personas.

## Recordatorios de cita
- **El cliente**, en la pantalla de su cita (o con su enlace `cita.html?c=…`), toca **Confirmar asistencia**. En Android también puede tocar **Recordármelo en este celular**: le llega un aviso solo, un día antes y 2 horas antes (en iPhone solo si tiene la página en la pantalla de inicio).
- **El panel** marca con ✓ verde las citas confirmadas (semana, día, lista y detalle).
- **Recordar mañana** (en **Citas**, o el aviso que sale en **Inicio** desde el mediodía): lista las citas de mañana y con un toque abre el WhatsApp de cada cliente con el recordatorio ya escrito y su enlace para confirmar o cancelar. Queda marcado a quién ya se le mandó.
- Los avisos automáticos los manda la función `avisos`; la base de datos la llama cada 10 minutos (pg_cron) solo cuando hay algún aviso pendiente. Si la cita se mueve de día u hora, los avisos se vuelven a mandar con la hora nueva.

## Que el cliente regrese
- **Les toca corte** (pestaña **Clientes**): clientes con teléfono que llevan más de 3, 4 o 6 semanas sin venir y no tienen cita, los más frecuentes primero. Con un toque abre WhatsApp con la invitación lista (y sus sellos) y el enlace para agendar. Queda marcado a quién ya se invitó.
- **Tarjeta de lealtad** (configurable en **Ajustes**: sellos y premio, por ejemplo 10 cortes = corte gratis): cada corte cobrado con monto es un sello, contado por teléfono. El cliente ve sus sellos en su turno y en su cita. Al cobrar, el panel muestra cuántos lleva y, si le toca, el botón **Aplicar premio** (pone el monto en $0 y ese corte no cuenta como sello). Un corte gratis no genera comisión.

## Promos en días flojos
- Cada mañana a las 9:00 se revisan las últimas 8 semanas de cortes cobrados (hacen falta unas 4 semanas con 30+ cortes). Si un día de la semana viene 30 % o menos gente que el promedio y cae en los próximos 7 días, se arma una **propuesta** en su franja más floja (mañana o tarde), con 15 % de descuento, y **Alejandro recibe una notificación** (si activó los avisos en su celular).
- En **Inicio → Promos**, Alejandro elige **Aceptar**, **Cambiar** (día, horario, % o pesos, en qué) o **No, gracias**. También puede crear una con **+ Promo** o pedir la revisión con **Buscar días flojos**.
- Solo las promos aceptadas se ven: franja en la portada, la cita y el turno; **Compartir** manda el texto por WhatsApp; y al cobrar en ese horario el panel ofrece **Aplicar** el descuento.

## Respaldo y mantenimiento
- **Actualización de estabilidad (28):** después de instalar los archivos SQL hasta `27_checador.sql`, ejecuta `supabase/28_estabilidad.sql` en el SQL Editor. Evita reactivar pedidos vencidos si otro cliente ya apartó las existencias o el curso ya pasó, y unifica el orden de bloqueo de pagos y pedidos para evitar bloqueos cruzados. Si recibieron un pago tardío sin disponibilidad, el pedido queda cancelado y el pago queda registrado para revisar la devolución. Si vuelves a ejecutar `26_en_linea.sql`, ejecuta también el 28 al final.
- **Comprobar cambios:** en `pruebas/`, ejecuta `npm ci` y `npm test`. Incluye pruebas de la base de datos temporal y regresiones de interfaz con respuestas lentas, cambios de selección, navegación, horarios en vivo y cancelación de conexiones. No usa datos reales ni comprueba las integraciones externas en producción.
- **Conexión lenta:** publica también `conexion.js` junto con las páginas. Las peticiones que no reciben respuesta en 20 segundos (90 al subir fotos o usar las funciones) se cancelan; no se reintentan escrituras automáticamente. Ante una respuesta perdida, revisa si el turno, pedido o cobro ya aparece antes de repetirlo.
- **Respaldo:** en **Panel → Ajustes → Respaldo**, Alejandro descarga un Excel con todas las tablas (cortes, citas, ventas, caja, gastos, servicios, productos, equipo, horario). Guárdalo fuera de la computadora (Google Drive, USB). Si pasa una semana sin respaldar, **Inicio** lo recuerda. El Excel contiene teléfonos de clientes: no lo compartas.
- **Que Supabase no se pause:** el plan gratis pausa el proyecto tras 7 días sin actividad. La tarea `.github/workflows/mantener-activo.yml` consulta la fila pública todos los días a las 8:17 a. m. Se ve en GitHub → **Actions**. Si un día falla, GitHub manda un correo; entra a supabase.com y reactiva el proyecto.
- **Aviso de privacidad:** `privacidad.html`, enlazado desde la portada, el turno y la cita. Revísalo con quien lleve la parte legal y agrega el domicilio en `config.js` (`direccion`) para que aparezca.

## El cliente guarda su cita
En la pantalla de su cita tiene **Guarda tu cita**: Google Calendar, calendario del celular, enviársela por WhatsApp y **copiar enlace**. El enlace (`cita.html?c=…`) abre **su** cita en cualquier teléfono, para verla, avisar que llegó o cancelarla.
