// Recuperar la clave de la copia de seguridad con el correo del taller.
//
// Es opcional: sólo si el taller deja la casilla marcada, su clave se guarda
// acá cifrada con RESPALDO_RECUPERACION_KEY (variable de Vercel, distinta del
// token del storage: con uno solo de los dos no se puede abrir nada).
//
// REGLA QUE NO HAY QUE ROMPER: la clave guardada es siempre la que mandó quien
// puso el correo. Nunca se cambia el correo conservando la clave anterior sin
// que la vuelvan a mandar: si no, con sólo el código de licencia alguien podría
// poner su propio correo y pedir la clave del taller.
//
// Los topes (5 correos por día, 5 intentos por número) se cuentan creando un
// archivo por intento SIN permitir sobrescribir. Un contador que se lee y se
// vuelve a escribir se saltea mandando muchos pedidos a la vez.
//
// Empieza con "_": Vercel no lo expone como ruta.
import { put, list, del } from '@vercel/blob';
import crypto from 'crypto';
import { enviarCorreo } from './_correo.js';

const POR_DIA = 5;
const INTENTOS = 5;
const VENCE_MS = 15 * 60 * 1000;

const secreto = () => process.env.RESPALDO_RECUPERACION_KEY || '';
const llave = () => crypto.createHash('sha256').update('clave:' + secreto()).digest();
const firma = (texto) => crypto.createHmac('sha256', secreto()).update(texto).digest('hex');
const correoValido = (c) => c.length <= 120 && /^[^@\s<>"',;]+@[^@\s<>"',;]+\.[^@\s<>"',;]+$/.test(c);

class Aviso extends Error {
  constructor(status, mensaje) { super(mensaje); this.status = status; }
}

function cifrar(texto, taller) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', llave(), iv);
  c.setAAD(Buffer.from(taller));
  const datos = Buffer.concat([c.update(texto, 'utf8'), c.final()]);
  return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), datos: datos.toString('base64') };
}

function descifrar(p, taller) {
  const d = crypto.createDecipheriv('aes-256-gcm', llave(), Buffer.from(p.iv, 'base64'));
  d.setAAD(Buffer.from(taller));
  d.setAuthTag(Buffer.from(p.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(p.datos, 'base64')), d.final()]).toString('utf8');
}

// ¿Esta clave abre la copia? Mismo cifrado que cifrarParaRespaldo en la app.
export async function claveAbre(paquete, clave) {
  try {
    const k = await new Promise((ok, mal) => crypto.pbkdf2(clave, Buffer.from(paquete.salt, 'base64'), 150000, 32, 'sha256', (e, r) => (e ? mal(e) : ok(r))));
    const todo = Buffer.from(paquete.datos, 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(paquete.iv, 'base64'));
    d.setAuthTag(todo.subarray(todo.length - 16));
    d.update(todo.subarray(0, todo.length - 16));
    d.final();
    return true;
  } catch (e) { return false; }
}

// m•••••@hotmail.com
export function taparCorreo(c) {
  const [u, d] = String(c).split('@');
  return u.slice(0, 1) + '•••••' + (u.length > 3 ? u.slice(-1) : '') + '@' + d;
}

async function guardarJson(ruta, obj, pisar) {
  await put(ruta, JSON.stringify(obj), {
    access: 'private', addRandomSuffix: false, allowOverwrite: pisar,
    contentType: 'application/json', cacheControlMaxAge: 0,
  });
}

// Ocupa uno de `max` lugares. Si el storage falla, cuenta como ocupado.
async function ocuparLugar(prefijo, max) {
  for (let n = 1; n <= max; n++) {
    try { await guardarJson(`${prefijo}-${n}.json`, {}, false); return true; } catch (e) { /* ocupado */ }
  }
  return false;
}

async function correoDelDia(base) {
  const hoy = new Date().toISOString().slice(0, 10);
  if (!(await ocuparLugar(`${base}t/correo-${hoy}`, POR_DIA))) {
    throw new Aviso(429, 'Ya se mandaron varios correos hoy. Probá mañana, o escribinos por WhatsApp.');
  }
}

async function limpiarViejos(base) {
  try {
    const l = await list({ prefix: base + 't/' });
    const viejos = l.blobs.filter((b) => Date.now() - new Date(b.uploadedAt).getTime() > 2 * 24 * 3600 * 1000);
    if (viejos.length) await del(viejos.map((b) => b.url));
  } catch (e) { /* se limpia la próxima */ }
}

function armarCorreo(titulo, parrafos, numero) {
  const texto = [titulo, '', ...(numero ? [numero, ''] : []), ...parrafos, '', 'Estelita · Mar del Plata'].join('\n');
  const html = `<!doctype html><html lang="es"><meta charset="utf-8"><body style="margin:0;background:#F4F6FA;font-family:Segoe UI,Arial,sans-serif;color:#16233B;">
<div style="max-width:480px;margin:0 auto;padding:28px 16px;"><p style="font-size:18px;font-weight:800;letter-spacing:2px;color:#123C8F;margin:0 0 16px;">ESTELITA</p>
<div style="background:#fff;border:1px solid #E3E8F0;border-radius:16px;padding:24px 22px;font-size:15px;line-height:1.5;"><p style="font-size:17px;font-weight:700;margin:0 0 12px;">${titulo}</p>
${numero ? `<p style="font-family:Consolas,monospace;font-size:32px;font-weight:800;letter-spacing:8px;color:#123C8F;background:#EAF1FE;border-radius:12px;padding:14px;text-align:center;margin:0 0 14px;">${numero}</p>` : ''}
${parrafos.map((p) => `<p style="margin:0 0 10px;">${p}</p>`).join('')}</div></div></body></html>`;
  return { texto, html };
}

/**
 * Atiende las acciones "recuperacion-*" de /api/respaldo (la licencia ya está
 * validada). `taller` es el hash de la licencia; `leer(ruta)` devuelve el JSON
 * de un archivo del storage o null si no existe.
 */
export async function recuperacion(accion, body, { taller, leer }) {
  if (!secreto()) {
    if (accion === 'recuperacion-estado') return { ok: true, disponible: false, activa: false };
    throw new Aviso(503, 'La recuperación por correo no está disponible.');
  }
  const base = `recuperacion/${taller}/`;
  const ficha = await leer(base + 'clave.json');
  const activa = !!(ficha && ficha.clave);

  if (accion === 'recuperacion-estado') {
    return { ok: true, disponible: true, activa, correo: activa ? taparCorreo(ficha.correo) : '' };
  }

  if (accion === 'recuperacion-guardar' || accion === 'recuperacion-quitar') {
    const clave = String(body.clave || '');
    if (!clave || clave.length > 300) throw new Aviso(403, 'Esa no es la clave de tu taller.');
    // Se reintenta: recién subida, la nube puede tardar un segundo en mostrarla.
    for (let intento = 1; ; intento++) {
      const copia = await leer(`respaldos/${taller}/datos.json`);
      if (copia && await claveAbre(copia, clave)) break;
      if (intento === 3) throw copia ? new Aviso(403, 'Esa no es la clave de tu taller.') : new Aviso(409, 'Todavía no hay datos guardados.');
      await new Promise((r) => setTimeout(r, 800));
    }

    if (accion === 'recuperacion-quitar') {
      // Se pisa (en vez de borrar) para que ninguna copia vieja quede servida.
      if (ficha) await guardarJson(base + 'clave.json', { quitada: new Date().toISOString() }, true);
      return { ok: true, disponible: true, activa: false, correo: '' };
    }

    // Sin correo: cambió la clave de la copia y se mantiene el correo que había.
    const nuevo = String(body.correo || '').trim().toLowerCase();
    if (!nuevo && !activa) return { ok: true, disponible: true, activa: false, correo: '' };
    const correo = nuevo || ficha.correo;
    if (!correoValido(correo)) throw new Aviso(400, 'Ese correo no parece válido. Revisalo.');
    const cambia = !activa || ficha.correo !== correo;
    if (cambia) await correoDelDia(base);
    await guardarJson(base + 'clave.json', { correo, clave: cifrar(clave, taller), desde: new Date().toISOString() }, true);
    let avisoEnviado = true;
    if (cambia) {
      const c = armarCorreo('Este correo quedó guardado en Estelita', [
        'Si te olvidás tu clave, la vas a poder recuperar con este correo.',
        'No tenés que hacer nada más. Si no usás Estelita, alguien escribió mal su correo: podés ignorar este mensaje.',
      ]);
      avisoEnviado = (await enviarCorreo({ para: correo, asunto: 'Tu correo quedó guardado en Estelita', ...c })).ok;
    }
    return { ok: true, disponible: true, activa: true, correo: taparCorreo(correo), avisoEnviado };
  }

  if (accion === 'recuperacion-pedir') {
    if (!activa) throw new Aviso(404, 'Tu taller no dejó un correo para recuperar la clave. Si tenés otro equipo con Estelita, probá ahí, o escribile al equipo de Estelita.');
    await limpiarViejos(base);
    await correoDelDia(base);
    const pedido = crypto.randomBytes(12).toString('hex');
    const numero = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    await guardarJson(`${base}t/numero-${pedido}.json`, { firma: firma(pedido + numero), vence: Date.now() + VENCE_MS }, false);
    const c = armarCorreo('Tu número para recuperar la clave', [
      'Escribilo en Estelita. Sirve por 15 minutos.',
      'Si no lo pediste vos, no se lo pases a nadie: con ese número se puede ver tu clave.',
    ], numero);
    const r = await enviarCorreo({ para: ficha.correo, asunto: 'Tu número para recuperar la clave de Estelita', ...c });
    if (!r.ok) throw new Aviso(502, 'No se pudo mandar el correo. Probá en unos minutos.');
    return { ok: true, pedido, correo: taparCorreo(ficha.correo) };
  }

  if (accion === 'recuperacion-ver') {
    const pedido = String(body.pedido || '');
    const numero = String(body.numero || '').replace(/\D/g, '');
    if (!activa || !/^[a-f0-9]{24}$/.test(pedido)) throw new Aviso(400, 'Pedí un número nuevo.');
    if (numero.length !== 6) throw new Aviso(400, 'El número tiene 6 cifras.');
    const ruta = `${base}t/numero-${pedido}.json`;
    const g = await leer(ruta);
    if (!g || !g.firma || Date.now() > g.vence) throw new Aviso(410, 'Ese número ya venció. Pedí uno nuevo.');
    if (!(await ocuparLugar(`${base}t/intento-${pedido}`, INTENTOS))) throw new Aviso(429, 'Demasiados intentos. Pedí un número nuevo.');
    if (!crypto.timingSafeEqual(Buffer.from(g.firma), Buffer.from(firma(pedido + numero)))) {
      throw new Aviso(403, 'Ese número no es. Fijate en el último correo que te llegó.');
    }
    await guardarJson(ruta, {}, true); // sirve una sola vez
    return { ok: true, clave: descifrar(ficha.clave, taller) };
  }

  throw new Aviso(400, 'Acción desconocida.');
}
