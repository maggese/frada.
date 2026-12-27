/**
 * frada. · Reservas → Google Calendar
 *
 * Cómo instalarlo (desde la cuenta de Google del local):
 *  1. Entrá a script.google.com → Nuevo proyecto. Pegá este código.
 *  2. Configuración del proyecto → Zona horaria: America/Argentina/Buenos_Aires.
 *  3. Implementar → Aplicación web.
 *       Ejecutar como: Yo · Quién tiene acceso: Cualquier usuario.
 *  4. Copiá la URL que termina en /exec y pegala en script.js (CONFIG.endpointReservas).
 *  5. La primera vez Google pide permisos para Calendar y Gmail: aceptalos.
 */

const NOMBRE_CALENDARIO = "Reservas frada.";
const DURACION_MIN = 90;                 // tiempo que ocupa una reserva
const CAPACIDAD_PERSONAS = 30;           // personas máximas que entran en el sector de reservas
const PERSONAS_POR_DEFECTO = 2;          // para eventos cargados a mano sin dato de personas
const HORARIOS_VALIDOS = ["20:00", "20:15", "20:30", "20:45", "21:00", "21:15"];
const DIAS_PERMITIDOS = [5, 6];          // 5 = viernes, 6 = sábado
const EMAIL_AVISOS = "";                 // mail del local para recibir cada reserva (opcional)
const DIRECCION = "Av. San Martín 1960, Caballito, CABA";
const URL_SITIO = "https://frada.pages.dev";
// Contacto que aparece en el mail y en la cancelación. Para WhatsApp: { nombre: "WhatsApp", url: "https://wa.me/549..." }
const CONTACTO = { nombre: "Instagram", url: "https://www.instagram.com/frada.ba" };

/* Único punto de entrada. Según "accion" consulta, reserva o cancela. */
function doGet(e) {
  const p = e.parameter;

  // Cancelación: se abre desde el link del mail o de la pantalla de confirmación
  if (p.accion === "cancelar") return paginaCancelacion(p.token);

  let resultado;
  try {
    resultado = p.accion === "reservar" ? reservar(p) : consultarDisponibilidad(p);
  } catch (error) {
    resultado = { ok: false, error: "No pudimos procesar la consulta. Escribinos por Instagram." };
  }
  return respuesta(resultado, p.callback);
}

/* Lugares libres por horario para todos los viernes y sábados del rango pedido */
function consultarDisponibilidad(p) {
  const desde = parsearFecha(p.desde);
  const hasta = parsearFecha(p.hasta);
  if (!desde || !hasta) return { ok: false, error: "Rango inválido." };

  const fin = new Date(hasta.getFullYear(), hasta.getMonth(), hasta.getDate() + 1);
  const eventos = obtenerCalendario().getEvents(desde, fin);
  const dias = {};

  for (let d = new Date(desde.getFullYear(), desde.getMonth(), desde.getDate()); d < fin;
       d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
    if (!DIAS_PERMITIDOS.includes(d.getDay())) continue;

    const clave = aISO(d);
    dias[clave] = {};
    HORARIOS_VALIDOS.forEach((hora) => {
      const { inicio, fin: finTurno } = ventana(d, hora);
      dias[clave][hora] = CAPACIDAD_PERSONAS - personasMaximasOcupadas(eventos, inicio, finTurno);
    });
  }
  return { ok: true, dias: dias };
}

function reservar(p) {
  const nombre = String(p.nombre || "").trim().slice(0, 80);
  const telefono = String(p.telefono || "").trim().slice(0, 40);
  const email = String(p.email || "").trim().slice(0, 120);
  const personas = parseInt(p.personas, 10) || PERSONAS_POR_DEFECTO;
  const comentarios = String(p.comentarios || "").trim().slice(0, 300);

  if (!nombre || !telefono) return { ok: false, error: "Faltan datos de contacto." };
  if (!emailValido(email)) return { ok: false, error: "Ingresá un email válido para enviarte la confirmación." };
  if (personas < 1 || personas > 8) return { ok: false, error: "Elegí una cantidad de personas válida." };

  const fecha = parsearFecha(p.fecha);
  if (!fecha) return { ok: false, error: "Elegí un día válido." };
  if (!DIAS_PERMITIDOS.includes(fecha.getDay())) {
    return { ok: false, error: "Solo tomamos reservas para viernes y sábados." };
  }
  if (!HORARIOS_VALIDOS.includes(p.hora)) {
    return { ok: false, error: "Elegí un horario entre las 20:00 y las 21:15 hs." };
  }

  const { inicio, fin } = ventana(fecha, p.hora);
  if (inicio <= new Date()) return { ok: false, error: "Ese horario ya pasó. Elegí otro." };

  const tokenRecibido = String(p.token || "");
  const token = /^[A-Za-z0-9-]{20,64}$/.test(tokenRecibido) ? tokenRecibido : Utilities.getUuid();
  const titulo = `${nombre} · ${personas} ${personas === 1 ? "persona" : "personas"}`;
  const descripcion = [
    `Teléfono: <a href="tel:${telefono.replace(/[^\d+]/g, "")}">${escaparHtml(telefono)}</a>`,
    `Email: ${escaparHtml(email)}`,
    `Personas: ${personas}`,
    comentarios ? `Comentarios: ${escaparHtml(comentarios)}` : "",
    "",
    "Reserva creada desde la web.",
  ].filter(Boolean).join("\n");

  // De a una reserva por vez: así dos personas no pueden quedarse con el mismo último lugar.
  const turno = LockService.getScriptLock();
  turno.waitLock(20000);
  try {
    const calendario = obtenerCalendario();
    const ocupadas = personasMaximasOcupadas(calendario.getEvents(inicio, fin), inicio, fin);
    if (ocupadas + personas > CAPACIDAD_PERSONAS) {
      return { ok: false, error: `No hay lugar para ${personas} personas en ese horario. Probá con menos personas u otro horario.` };
    }

    const evento = calendario.createEvent(titulo, inicio, fin, { description: descripcion });
    evento.setTag("personas", String(personas));
    evento.setTag("token", token);
  } finally {
    turno.releaseLock();
  }

  const fechaTexto = fechaLegible(inicio);
  const linkCancelar = urlCancelar(token);

  let emailEnviado = false;
  try {
    const textoPlano = [
      `Hola ${nombre}, tu reserva en frada. está confirmada.`,
      "",
      `Día: ${fechaTexto}`,
      `Horario: ${p.hora} hs`,
      `Personas: ${personas}`,
      `Dirección: ${DIRECCION}`,
      "",
      "Si no podés venir, cancelá tu reserva desde este link:",
      linkCancelar,
      "",
      `Si tenés problemas, escribinos por ${CONTACTO.nombre}: ${CONTACTO.url}`,
      "",
      "Un paréntesis en tu día.",
    ].join("\n");

    MailApp.sendEmail({
      to: email,
      name: "frada.",
      subject: `Reserva confirmada · ${fechaTexto} a las ${p.hora} hs`,
      body: textoPlano,
      htmlBody: htmlConfirmacion(escaparHtml(nombre), fechaTexto, p.hora, personas, linkCancelar),
    });
    emailEnviado = true;
  } catch (error) {
    // Si el mail falla, la reserva igual queda registrada y la página avisa que guarde el link.
  }

  if (EMAIL_AVISOS) {
    try {
      MailApp.sendEmail(
        EMAIL_AVISOS,
        `Nueva reserva: ${nombre} · ${p.hora} hs`,
        descripcion + `\nFecha: ${fechaTexto} ${p.hora} hs`
      );
    } catch (error) {
      // Mismo criterio: el aviso al local no bloquea la reserva.
    }
  }

  return { ok: true, fechaTexto: fechaTexto, cancelUrl: linkCancelar, emailEnviado: emailEnviado };
}

/* Próxima reserva que tiene ese token, o undefined */
function buscarPorToken(token) {
  const ahora = new Date();
  const hasta = new Date(ahora.getTime() + 366 * 24 * 60 * 60 * 1000);
  return obtenerCalendario().getEvents(ahora, hasta).find((ev) => ev.getTag("token") === token);
}

/* Cancela la reserva que tiene ese token. La llama el botón de paginaCancelacion. Queda registrada, pero sin personas ni lugar ocupado */
function cancelarPorToken(token) {
  const evento = token ? buscarPorToken(token) : null;
  if (!evento) return "No encontramos esa reserva. Puede que ya haya pasado la fecha.";
  if (evento.getTag("cancelada") === "1") {
    return "Esta reserva ya estaba cancelada.";
  }

  evento.setTitle("CANCELADA · " + evento.getTitle());
  evento.setTag("personas", "0");
  evento.setTag("cancelada", "1");
  return "Tu reserva fue cancelada. Gracias por avisar, esperamos verte en otra oportunidad.";
}

/* Abrir el link solo muestra la reserva: se cancela recién al tocar el botón */
function paginaCancelacion(token) {
  const evento = token ? buscarPorToken(token) : null;
  const activa = evento && evento.getTag("cancelada") !== "1";
  let mensaje = "No encontramos esa reserva. Puede que ya haya pasado la fecha.";
  if (evento && !activa) mensaje = "Esta reserva ya estaba cancelada.";
  if (activa) {
    const inicio = evento.getStartTime();
    const hora = Utilities.formatDate(inicio, Session.getScriptTimeZone(), "HH:mm");
    mensaje = `¿Querés cancelar tu reserva del ${fechaLegible(inicio)} a las ${hora} hs?`;
  }

  // El token ya coincidió con una reserva guardada, que solo admite letras, números y guiones.
  const boton = activa ? `
  <p><button id="cancelar" type="button">Sí, cancelar reserva</button></p>
  <script>
    const boton = document.getElementById("cancelar");
    const mensaje = document.getElementById("mensaje");
    boton.addEventListener("click", () => {
      boton.disabled = true;
      boton.textContent = "Cancelando...";
      google.script.run
        .withSuccessHandler((texto) => { mensaje.textContent = texto; boton.remove(); })
        .withFailureHandler(() => {
          mensaje.textContent = "No pudimos cancelar la reserva. Probá de nuevo o escribinos.";
          boton.disabled = false;
          boton.textContent = "Sí, cancelar reserva";
        })
        .cancelarPorToken("${token}");
    });
  </script>` : "";

  return HtmlService.createHtmlOutput(
    `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <title>frada. · Cancelación</title>
  <style>
    body { font-family: Arial, Helvetica, sans-serif; background: #f6f1e8; color: #2a2526; text-align: center; padding: 3rem 1.5rem; line-height: 1.5; }
    h1 { color: #3d3839; font-size: 2rem; margin-bottom: 1rem; }
    p { font-size: 1.05rem; max-width: 480px; margin: 0 auto 1rem; }
    a { color: #e0653a; font-weight: bold; }
    button { background: #e0653a; color: #fff; border: 0; border-radius: 999px; padding: 13px 28px; font: bold 1rem Arial, Helvetica, sans-serif; cursor: pointer; }
    button:disabled { opacity: 0.6; cursor: default; }
    .chica { font-size: 0.85rem; color: #6e6563; margin-top: 2rem; }
  </style>
</head>
<body>
  <h1>frada.</h1>
  <p id="mensaje" role="status">${mensaje}</p>${boton}
  <p><a href="${URL_SITIO}" target="_top">Volver a la página</a></p>
  <p class="chica">Si tenés problemas, <a href="${CONTACTO.url}" target="_blank" rel="noopener">escribinos por ${CONTACTO.nombre}</a>.</p>
</body>
</html>`
  ).setTitle("frada. · Cancelación")
    .addMetaTag("viewport", "width=device-width, initial-scale=1"); // Google ignora el <meta> del HTML
}

/* Máximo de personas sentadas al mismo tiempo dentro de la ventana [inicio, fin] */
function personasMaximasOcupadas(eventos, inicio, fin) {
  const puntos = [inicio];
  eventos.forEach((ev) => {
    const t = ev.getStartTime();
    if (t > inicio && t < fin) puntos.push(t);
  });

  let maximo = 0;
  puntos.forEach((t) => {
    const ocupadas = eventos
      .filter((ev) => ev.getStartTime() <= t && ev.getEndTime() > t)
      .reduce((total, ev) => total + personasDe(ev), 0);
    maximo = Math.max(maximo, ocupadas);
  });
  return maximo;
}

function personasDe(evento) {
  const valor = parseInt(evento.getTag("personas"), 10);
  return isNaN(valor) ? PERSONAS_POR_DEFECTO : valor;
}

function urlCancelar(token) {
  return `${ScriptApp.getService().getUrl()}?accion=cancelar&token=${token}`;
}

/* Evita que lo que escribe el cliente se interprete como código en el mail o en el calendario */
function escaparHtml(texto) {
  return texto.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function emailValido(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || "");
}

function parsearFecha(texto) {
  const [año, mes, día] = String(texto || "").split("-").map(Number);
  if (!año || !mes || !día) return null;
  return new Date(año, mes - 1, día);
}

function aISO(d) {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const día = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${día}`;
}

function ventana(fecha, hora) {
  const [h, m] = hora.split(":").map(Number);
  const inicio = new Date(fecha.getFullYear(), fecha.getMonth(), fecha.getDate(), h, m, 0);
  const fin = new Date(inicio.getTime() + DURACION_MIN * 60 * 1000);
  return { inicio, fin };
}

function obtenerCalendario() {
  const existentes = CalendarApp.getCalendarsByName(NOMBRE_CALENDARIO);
  return existentes.length ? existentes[0] : CalendarApp.createCalendar(NOMBRE_CALENDARIO);
}

function fechaLegible(d) {
  const dias = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
  const meses = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
  return `${dias[d.getDay()]} ${d.getDate()} de ${meses[d.getMonth()]}`;
}

/* Con "callback" responde JSONP (no depende de CORS); sin él, responde JSON normal */
function respuesta(objeto, callback) {
  const json = JSON.stringify(objeto);
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(callback || "")) {
    return ContentService.createTextOutput(`${callback}(${json})`)
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(json)
    .setMimeType(ContentService.MimeType.JSON);
}

/* Mail de confirmación con los colores de frada. */
function htmlConfirmacion(nombre, fechaTexto, hora, personas, linkCancelar) {
  const fila = (etiqueta, valor) => `
    <tr>
      <td style="padding:10px 18px;font-size:13px;color:#6e6563;border-bottom:1px solid #e2d8cc;">${etiqueta}</td>
      <td style="padding:10px 18px;font-size:15px;font-weight:bold;color:#2a2526;text-align:right;border-bottom:1px solid #e2d8cc;">${valor}</td>
    </tr>`;

  return `<!DOCTYPE html>
<html lang="es">
<body style="margin:0;padding:0;background:#f6f1e8;font-family:Arial,Helvetica,sans-serif;color:#2a2526;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f1e8;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fdfbf7;border-radius:16px;border:1px solid #e2d8cc;">
          <tr>
            <td style="background:#2a2526;padding:28px 24px;text-align:center;border-radius:16px 16px 0 0;">
              <div style="font-size:30px;font-weight:bold;color:#ffffff;">frada.</div>
              <div style="font-size:14px;color:#f5c65c;margin-top:6px;">Un paréntesis en tu día.</div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 24px 8px;">
              <p style="margin:0 0 8px;font-size:18px;">Hola ${nombre},</p>
              <p style="margin:0 0 22px;font-size:15px;line-height:1.5;color:#6e6563;">Tu reserva está confirmada. Te esperamos.</p>

              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f1e8;border-radius:12px;border:1px solid #e2d8cc;">
                ${fila("Día", fechaTexto)}
                ${fila("Horario", `${hora} hs`)}
                ${fila("Personas", personas)}
                <tr>
                  <td style="padding:10px 18px;font-size:13px;color:#6e6563;">Dirección</td>
                  <td style="padding:10px 18px;font-size:15px;font-weight:bold;color:#2a2526;text-align:right;">${DIRECCION}</td>
                </tr>
              </table>

              <p style="margin:26px 0 14px;font-size:14px;line-height:1.5;color:#6e6563;">Si no podés venir, cancelá tu reserva con este botón. El lugar queda libre para otra persona.</p>
              <div style="text-align:center;margin-bottom:12px;">
                <a href="${linkCancelar}" style="display:inline-block;background:#e0653a;color:#ffffff;text-decoration:none;padding:13px 28px;border-radius:999px;font-weight:bold;font-size:15px;">Cancelar reserva</a>
              </div>
              <p style="margin:18px 0 12px;font-size:12px;line-height:1.5;color:#6e6563;text-align:center;">Si tenés problemas, <a href="${CONTACTO.url}" style="color:#e0653a;font-weight:bold;">escribinos por ${CONTACTO.nombre}</a>.</p>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 24px 26px;text-align:center;font-size:12px;color:#6e6563;border-top:1px solid #e2d8cc;">
              Av. San Martín 1960, Caballito · <a href="https://www.instagram.com/frada.ba" style="color:#e0653a;text-decoration:none;font-weight:bold;">@frada.ba</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
