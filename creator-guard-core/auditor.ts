import { chromium, type BrowserContext } from '@playwright/test';
import {
  addDoc,
  collection,
  getDocs,
  query,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { hasLegalDisclosureRisk } from './disclosures';
import { db } from './firebase-config';
import { auditLink } from './link-checker';

async function main(context: BrowserContext): Promise<void> {
  console.log('Buscando solicitudes de auditoría pendientes en Firestore...');
  const solicitudesQuery = query(
    collection(db, 'solicitudes_auditoria'),
    where('status', '==', 'pendiente'),
  );
  const solicitudesSnapshot = await getDocs(solicitudesQuery);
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
    const reportReference = await addDoc(collection(db, 'scans_history'), scanRecord);
    console.log(`Reporte guardado en Firestore. ID del documento: ${reportReference.id}`);
    await updateDoc(solicitudPendiente.ref, {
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
  const { getFirestore, collection, query, where, getDocs } = await import('firebase/firestore');
  const { db: baseDatos } = await import('./firebase-config');

  console.log('Buscando solicitudes de monitoreo de precios pendientes...');

  await esperarTiempoHumanoAleatorio();

  const solicitudesQuery = query(
    collection(baseDatos, 'solicitudes_precios'),
    where('status', '==', 'pendiente')
  );

  const solicitudesSnapshot = await getDocs(solicitudesQuery);
  
  if (solicitudesSnapshot.empty) {
    console.log('No hay solicitudes de precios pendientes para procesar.');
    return;
  }

  const primerDocumento = solicitudesSnapshot.docs[0];
  const datosPrecio: any = primerDocumento.data();
  const urlProducto = datosPrecio.urlVideo;
  const precioEsperado = datosPrecio.precioEsperado;
  const plataforma = datosPrecio.tiendaPlataforma;

  console.log(`Procesando precio para el enlace: ${urlProducto} de la tienda: ${plataforma}`);

 
  console.log('[Playwright] Abriendo pestaña del navegador Chrome...');
  const pagina = await contexto.newPage();

  await pagina.setExtraHTTPHeaders({
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Accept-Language': 'es-MX,es;q=0.9'
  });
    // 3. Navegar a la URL del producto de forma sigilosa
  console.log(`[Playwright] Navegando a la URL: ${urlProducto}`);
  await pagina.goto(urlProducto, { waitUntil: 'networkidle', timeout: 60000 });
  // 4. Extraer el texto del precio usando el selector de la plataforma y limpiarlo
  let precioActual: number | null = null;
  // 5. Leer el selector CSS dinámico enviado desde la base de datos de Firebase
  const selectorPrecio = datosPrecio.cssSelector || '.a-price-whole'; 
  console.log(`[Playwright] Conectando a ${plataforma}. Buscando precio con selector universal: ${selectorPrecio}`);

  try {
    // Esperar a que el selector de la tienda aparezca en la pantalla de Chrome
    await pagina.waitForSelector(selectorPrecio, { timeout: 15000 });
    
    // 6. Extraer el texto interno del precio sin importar la tienda
    const textoPrecioRaw = await pagina.$eval(selectorPrecio, el => el.textContent);
    console.log(`[Playwright] Texto crudo extraído de la página: ${textoPrecioRaw}`);

    if (textoPrecioRaw) {
      // Limpiador Universal: Elimina letras, espacios y símbolos ($, €, MXN), dejando solo el número
      let textoLimpio = textoPrecioRaw.replace(/[^\d.,]/g, '').trim();
      
      // Convertir el texto limpio a un número real operativo
      precioActual = parseFloat(textoLimpio.replace(',', '')) || 0;
      console.log(`[Playwright] -> Precio procesado con éxito: ${precioActual}`);
    }
  } catch (error: any) {
    console.error(`[Playwright] Error de extracción en ${plataforma}: ${error.message}`);
    precioActual = 0;
  }

  // 7. Cerrar la pestaña de Chrome para proteger la memoria RAM del servidor
  await pagina.close();
    // 8. Comparar precios para determinar el estado del Semáforo
  let estadoSemaforo: 'match' | 'changed' | 'error' = 'match';
  let mensajeSemaforo = 'El precio coincide perfectamente con lo esperado.';

  if (precioActual === 0) {
    estadoSemaforo = 'error';
    mensajeSemaforo = 'Error: No se pudo extraer el precio de la página.';
  } else if (precioActual !== precioEsperado) {
    estadoSemaforo = 'changed';
    mensajeSemaforo = `Alerta: El precio cambió. Esperado: ${precioEsperado}, Encontrado: ${precioActual}`;
  }

  // 9. Actualizar el documento en Firestore para cambiar el estado a 'procesado'
  const { doc, updateDoc } = await import('firebase/firestore');
  const solicitudRef = doc(baseDatos, 'solicitudes_precios', solicitudesSnapshot.docs[0].id);

  console.log(`[Firebase] Actualizando semáforo en tiempo real con estado: ${estadoSemaforo}`);
  await updateDoc(solicitudRef, {
    status: 'procesado',
    precioEncontrado: precioActual,
    resultadoSemaforo: estadoSemaforo,
    mensajeSemaforo: mensajeSemaforo,
    fechaActualizacion: new Date()
  });
}

async function ejecutar(): Promise<void> {
  const browser = await chromium.launch({ channel: 'chrome', headless: false });
  const context = await browser.newContext();

  try {
    while (true) {
      try {
        console.log('Iniciando un nuevo ciclo de revisión...');
        await main(context);
        await procesarPrecios(context);
      } catch (error: unknown) {
        console.error('Error durante el ciclo de auditoría y revisión de precios:', error);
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
