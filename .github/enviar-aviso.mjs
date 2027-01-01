/**
 * Se ejecuta en GitHub (repositorio de datos) cada vez que cambia aviso.json:
 * manda el aviso a Firebase Cloud Messaging, al tema «todos», y Firebase se lo
 * hace llegar a todos los móviles con la app.
 *
 * La llave de Firebase (cuenta de servicio, JSON) está en el secreto
 * FIREBASE_CUENTA del repositorio; nunca en la app ni en este archivo.
 * Sin dependencias: solo Node 20.
 *
 * Prueba sin enviar nada:  SIN_ENVIAR=1 node enviar-aviso.mjs aviso.json
 */
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const TEMA = 'todos';
/** Canal con el sonido de la app (desde la 1.2.0). En las anteriores no existe y suena el normal. */
export const CANAL_ANDROID = 'avisos2';
/** Dibujo que acompaña al aviso si no lleva foto. */
export const IMAGEN = 'https://raw.githubusercontent.com/elllamadordeplatamarchena-boop/el-llamador-datos/main/icono-aviso.png';
/** El mismo sonido en iPhone. */
export const SONIDO_IPHONE = 'aviso.wav';
const ALCANCE = 'https://www.googleapis.com/auth/firebase.messaging';
const URL_TOKEN = 'https://oauth2.googleapis.com/token';

const base64url = (x) => Buffer.from(x).toString('base64url');

/** Lee y comprueba aviso.json. Lanza con un mensaje claro si no vale. */
export function leerAviso(texto) {
  const a = JSON.parse(texto);
  const titulo = typeof a.titulo === 'string' ? a.titulo.trim() : '';
  const cuerpo = typeof a.texto === 'string' ? a.texto.trim() : '';
  if (!titulo || !cuerpo) throw new Error('aviso.json no tiene título y texto.');
  const aviso = { id: String(a.id ?? ''), titulo: titulo.slice(0, 60), texto: cuerpo.slice(0, 200) };
  // Qué se abre al tocarlo (lo pone el panel al publicar).
  for (const k of ['abrir', 'elemento', 'commit']) if (typeof a[k] === 'string' && a[k]) aviso[k] = a[k];
  if (typeof a.imagen === 'string' && a.imagen.startsWith('https://')) aviso.imagen = a.imagen;
  return aviso;
}

/** Mensaje para la API v1 de Firebase Cloud Messaging. */
export function mensajeFcm(aviso) {
  const { id, abrir, elemento, commit } = aviso;
  // Firebase solo admite textos en «data».
  const data = Object.fromEntries(Object.entries({ tipo: 'aviso', id, abrir, elemento, commit }).filter(([, v]) => v !== undefined));
  return {
    message: {
      topic: TEMA,
      notification: { title: aviso.titulo, body: aviso.texto, image: aviso.imagen ?? IMAGEN },
      android: { priority: 'HIGH', notification: { channel_id: CANAL_ANDROID, sound: 'aviso' } },
      apns: { headers: { 'apns-priority': '10' }, payload: { aps: { sound: SONIDO_IPHONE } } },
      data,
    },
  };
}

/** JWT firmado con la cuenta de servicio, para pedir el permiso de envío a Google. */
export function jwtCuenta(cuenta, ahoraS = Math.floor(Date.now() / 1000)) {
  const cabecera = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const datos = base64url(
    JSON.stringify({ iss: cuenta.client_email, scope: ALCANCE, aud: URL_TOKEN, iat: ahoraS, exp: ahoraS + 3600 }),
  );
  const firma = createSign('RSA-SHA256').update(`${cabecera}.${datos}`).sign(cuenta.private_key);
  return `${cabecera}.${datos}.${base64url(firma)}`;
}

async function tokenAcceso(cuenta) {
  const r = await fetch(URL_TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwtCuenta(cuenta),
    }),
  });
  const cuerpo = await r.json().catch(() => ({}));
  if (!r.ok || typeof cuerpo.access_token !== 'string') {
    throw new Error(`Google no ha dado permiso (${r.status}): revisa el secreto FIREBASE_CUENTA. ${JSON.stringify(cuerpo)}`);
  }
  return cuerpo.access_token;
}

async function principal() {
  const aviso = leerAviso(readFileSync(process.argv[2] ?? 'aviso.json', 'utf8'));
  const mensaje = mensajeFcm(aviso);
  if (process.env.SIN_ENVIAR === '1') {
    console.log(JSON.stringify(mensaje, null, 2));
    return;
  }
  if (!process.env.FIREBASE_CUENTA) throw new Error('Falta el secreto FIREBASE_CUENTA en el repositorio.');
  const cuenta = JSON.parse(process.env.FIREBASE_CUENTA);
  const token = await tokenAcceso(cuenta);
  const r = await fetch(`https://fcm.googleapis.com/v1/projects/${cuenta.project_id}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(mensaje),
  });
  const cuerpo = await r.text();
  if (!r.ok) throw new Error(`Firebase no ha aceptado el aviso (${r.status}): ${cuerpo}`);
  console.log(`Aviso enviado a todos: «${aviso.titulo}». ${cuerpo}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  principal().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
