import { chromium, type BrowserContext } from '@playwright/test';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import path from 'node:path';
import { hasLegalDisclosureRisk } from './disclosures';
import { auditLink } from './link-checker';

const serviceAccount = require(
  path.resolve(process.cwd(), 'creatorguard-2f508-firebase-adminsdk-fbsvc-51bdaa5fa7.json'),
);
const adminApp =
  getApps().find((app) => app.name === 'creatorGuardBot') ??
  initializeApp({ credential: cert(serviceAccount) }, 'creatorGuardBot');
const db = getFirestore(adminApp);

async function main(context: BrowserContext): Promise<void> {
  console.log('Buscando solicitudes de auditoría pendientes en Firestore...');
  const solicitudesSnapshot = await db
    .collection('solicitudes_auditoria')
    .where('status', '==', 'pendiente')
    .get();
  const solicitudPendiente = solicitudesSnapshot.docs[0];

  if (!solicitudPendiente) {
    console.log('No hay solicitudes pendientes para procesar.');
    return;
  }

  const urlVideo = solicitudPendiente.data()['urlVideo'];
  if (typeof urlVideo !== 'string' || !urlVideo.trim()) {
    throw new Error(
      `La solicitud pendiente ${solicitudPendiente.id} no contiene una URL de video válida.`,
    );
  }

  console.log(`Procesando la solicitud ${solicitudPendiente.id}: ${urlVideo}`);
  const page = await context.newPage();

  try {
    await page.goto(urlVideo);
    await page.waitForTimeout(3000);

    await page
      .locator('tp-yt-paper-button#expand, ytd-text-inline-expander #expand')
      .first()
      .click();

    const description = page.locator('ytd-text-inline-expander').first();
    const descriptionText = await description.innerText();
    const links = await description
      .locator('a[href]')
      .evaluateAll((anchors) =>
        anchors
          .map((anchor) => anchor.getAttribute('href'))
          .filter((href): href is string => href !== null && /^https?:\/\//i.test(href)),
      );

    const videoId = new URL(urlVideo).searchParams.get('v');
    if (!videoId) {
      throw new Error('No se pudo obtener el ID del video desde la URL.');
    }

    const channelHref = await page
      .locator('ytd-video-owner-renderer a[href]')
      .first()
      .getAttribute('href');
    if (!channelHref) {
      throw new Error('No se pudo obtener el enlace del canal del video.');
    }

    const channelUrl = new URL(channelHref, page.url()).href;
    const auditedLinks = await Promise.all(links.map((link) => auditLink(link)));
    const brokenLinks = auditedLinks.filter((link) => link.status === 'roto').length;
    const legalRisk = hasLegalDisclosureRisk(descriptionText, links);
    const warnings = [];
    if (brokenLinks > 0) {
      warnings.push(
        `Se detectaron ${brokenLinks} enlace${brokenLinks === 1 ? '' : 's'} roto${brokenLinks === 1 ? '' : 's'}.`,
      );
    }
    if (legalRisk) {
      warnings.push(
        'Riesgo de multa: se detectaron enlaces externos a marcas comerciales sin una etiqueta de divulgación publicitaria obligatoria.',
      );
    }
    const scanRecord = {
      videoId,
      channelUrl,
      links: auditedLinks,
      brokenLinks,
      timestamp: Timestamp.now(),
      hasErrors: brokenLinks > 0 || legalRisk,
      legalRisk,
      warningMessage: warnings.length > 0 ? warnings.join(' ') : null,
    };
    console.log('Enlaces encontrados en la descripción:');
    for (const link of auditedLinks) {
      console.log(`${link.url} — ${link.status}`);
    }
    const reportReference = await db.collection('scans_history').add(scanRecord);
    console.log(`Reporte guardado en Firestore. ID del documento: ${reportReference.id}`);
    await solicitudPendiente.ref.update({
      status: 'completado',
      reportId: reportReference.id,
    });
    console.log(
      `Solicitud ${solicitudPendiente.id} marcada como completada con el reporte ${reportReference.id}.`,
    );
  } finally {
    await page.close();
  }
}
// Función de Seguridad Avanzada: Emula pausas humanas totalmente aleatorias entre 5 y 15 segundos
const esperarTiempoHumanoAleatorio = () => {
  const tiempoMinimo = 5000;  // 5 segundos
  const tiempoMaximo = 15000; // 15 segundos
  const tiempoAlAzar = Math.floor(Math.random() * (tiempoMaximo - tiempoMinimo + 1)) + tiempoMinimo;
  console.log(`[Seguridad Bot] Simulando pausa humana por ${tiempoAlAzar / 1000} segundos...`);
  return new Promise(resolve => setTimeout(resolve, tiempoAlAzar));
};


async function procesarPrecios(contexto: BrowserContext): Promise<void> {
  console.log('Buscando solicitudes de monitoreo de precios pendientes...');

  await esperarTiempoHumanoAleatorio();

  const solicitudesSnapshot = await db
    .collection('solicitudes_precios')
    .where('status', '==', 'pendiente')
    .get();

  if (solicitudesSnapshot.empty) {
    console.log('No hay solicitudes de precios pendientes para procesar.');
    return;
  }

  console.log(`Se procesarán ${solicitudesSnapshot.size} solicitudes de precios.`);

  for (const solicitud of solicitudesSnapshot.docs) {
    const datosPrecio = solicitud.data();
    const urlProducto = datosPrecio['urlVideo'];
    const precioEsperado = datosPrecio['precioEsperado'];
    const plataforma = datosPrecio['tiendaPlataforma'];
    let precioReal: number | null = null;
    let resultadoSemaforo: 'match' | 'changed' | 'error' = 'error';
    let mensajeSemaforo = 'No se pudo extraer el precio de la página.';
    let pagina: Awaited<ReturnType<BrowserContext['newPage']>> | undefined;

    console.log(`Procesando ${solicitud.id}: ${urlProducto} (${plataforma}).`);

    try {
      if (typeof urlProducto !== 'string' || !urlProducto.trim()) {
        throw new Error('La solicitud no contiene una URL de producto válida.');
      }
      if (typeof precioEsperado !== 'number' || !Number.isFinite(precioEsperado)) {
        throw new Error('La solicitud no contiene un precio esperado válido.');
      }

      console.log('[Playwright] Abriendo pestaña para consultar el precio...');
      pagina = await contexto.newPage();
      await pagina.setExtraHTTPHeaders({
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept-Language': 'es-MX,es;q=0.9',
      });
      await pagina.goto(urlProducto, { waitUntil: 'networkidle', timeout: 60_000 });

      const selectorPrecio =
        typeof datosPrecio['cssSelector'] === 'string'
          ? datosPrecio['cssSelector']
          : '.a-price-whole';
      console.log(`[Playwright] Buscando precio con selector: ${selectorPrecio}`);
      await pagina.waitForSelector(selectorPrecio, { timeout: 15_000 });

      const textoPrecioRaw = await pagina.$eval(selectorPrecio, (element) => element.textContent);
      if (!textoPrecioRaw?.trim()) {
        throw new Error('El selector de precio no devolvió texto.');
      }

      const textoLimpio = textoPrecioRaw.replace(/[^\d.,]/g, '').trim();
      const precioExtraido = Number.parseFloat(textoLimpio.replace(',', ''));
      if (!Number.isFinite(precioExtraido)) {
        throw new Error(`El texto del precio no es válido: ${textoPrecioRaw}`);
      }

      precioReal = precioExtraido;
      resultadoSemaforo = precioReal === precioEsperado ? 'match' : 'changed';
      mensajeSemaforo =
        resultadoSemaforo === 'match'
          ? 'El precio coincide perfectamente con lo esperado.'
          : `Alerta: El precio cambió. Esperado: ${precioEsperado}, encontrado: ${precioReal}.`;
      console.log(`[Playwright] Precio encontrado: ${precioReal}.`);
    } catch (error: unknown) {
      mensajeSemaforo =
        error instanceof Error ? error.message : 'Error desconocido al consultar el precio.';
      console.error(`[Playwright] No se pudo procesar ${solicitud.id}:`, error);
    } finally {
      if (pagina) {
        try {
          await pagina.close();
        } catch (error: unknown) {
          console.error(`[Playwright] No se pudo cerrar la pestaña de ${solicitud.id}:`, error);
        }
      }
    }

    try {
      await solicitud.ref.update({
        status: 'procesado',
        precioReal,
        resultadoSemaforo,
        mensajeSemaforo,
        fechaActualizacion: new Date(),
      });
      console.log(
        `[Firebase] Solicitud ${solicitud.id} actualizada con resultado ${resultadoSemaforo}.`,
      );
    } catch (error: unknown) {
      console.error(`[Firebase] No se pudo actualizar la solicitud ${solicitud.id}:`, error);
    }
  }
}

async function ejecutar(): Promise<void> {
  const browser = await chromium.launch({ channel: 'chrome', headless: false });
  const context = await browser.newContext();

  try {
    while (true) {
      console.log('Iniciando un nuevo ciclo de revisión...');
      try {
        await main(context);
      } catch (error: unknown) {
        console.error('Error durante la auditoría de videos:', error);
      }

      try {
        await procesarPrecios(context);
      } catch (error: unknown) {
        console.error('Error durante el procesamiento de precios:', error);
      }

      console.log('Ciclo finalizado. Próxima revisión en 10 segundos...');
      await new Promise((resolve) => setTimeout(resolve, 10_000));
    }
  } finally {
    await browser.close();
  }
}

ejecutar().catch((error: unknown) => {
  console.error('Error al ejecutar la auditoría y procesar los precios:', error);
  process.exitCode = 1;
});
