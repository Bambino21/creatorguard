# CreatorGuard

CreatorGuard es una aplicación para creadores de contenido que reúne herramientas de auditoría de enlaces, monitoreo de precios, seguimiento de acuerdos con marcas y análisis de divulgaciones comerciales.

**Demo:** [creatorguard-2f508.web.app](https://creatorguard-2f508.web.app)

## Funcionalidades

- Auditoría de enlaces y señales de disponibilidad en contenido de plataformas de video.
- Vigilante de precios con semáforo, historial y alertas de cambios.
- Seguimiento de acuerdos con marcas y generación de reportes PDF.
- Análisis de divulgaciones comerciales y gestión de suscripción con Stripe.
- Notificaciones en la aplicación, con integraciones opcionales para Discord y Telegram.

La disponibilidad de cada integración depende de su configuración y de servicios externos. Algunas tiendas pueden bloquear el acceso automatizado; ScraperAPI es opcional y puede generar costos.

## Arquitectura y stack

| Capa | Tecnologías y responsabilidades |
| --- | --- |
| Cliente | Angular 22, TypeScript, Firebase Authentication y Firestore; interfaz web y proyecto Android con Capacitor. |
| API y procesamiento | Node.js, Express y TypeScript en `creator-guard-core/`; API autenticada y proceso de auditoría y monitoreo. |
| Datos y servicios | Firebase Admin SDK y Firestore; Stripe, YouTube Data API y notificaciones opcionales. |
| Extracción | HTTP y Playwright, con proxy ScraperAPI opcional. |
| Despliegue | Firebase Hosting para el cliente; Docker y Render para el backend. |
| Pruebas | Vitest para frontend y backend. |

El cliente usa Firebase para autenticación y datos en tiempo real; la API verifica el token del usuario antes de ejecutar operaciones protegidas. El worker procesa solicitudes y actualiza Firestore. Las reglas locales están en `firestore.rules`.

## Instalación local

### Requisitos

- Node.js 24 y npm 11.
- Un proyecto Firebase propio con Authentication (Google) y Firestore habilitados.
- Credenciales de Firebase Admin mediante Application Default Credentials o una cuenta de servicio. Mantén las llaves privadas fuera del repositorio.
- Las integraciones externas requieren sus propias credenciales y configuración; no son necesarias para ejecutar todas las pruebas unitarias.

### Configuración

1. Clona el repositorio e instala las dependencias de ambos proyectos:

   ```bash
   git clone https://github.com/Bambino21/creatorguard.git
   cd creatorguard
   npm ci
   npm --prefix creator-guard-core ci
   ```

2. Copia `creator-guard-core/.env.example` a `creator-guard-core/.env` y completa solo las variables necesarias para tu entorno:

   ```bash
   cp creator-guard-core/.env.example creator-guard-core/.env
   ```

   En PowerShell: `Copy-Item creator-guard-core\.env.example creator-guard-core\.env`.

   Define `FIREBASE_PROJECT_ID` y autentica Firebase Admin con la identidad del entorno, `GOOGLE_APPLICATION_CREDENTIALS`, `FIREBASE_SERVICE_ACCOUNT_PATH` o `FIREBASE_SERVICE_ACCOUNT_JSON`. Usa únicamente una cuenta de servicio de tu propio proyecto y nunca subas su contenido.

   Para funciones opcionales configura, según corresponda, `YOUTUBE_API_KEY`, `SCRAPER_API_KEY`, las variables de Stripe, `DISCORD_WEBHOOK_URL` y las de Telegram. Consulta `.env.example` para la lista completa y los valores predeterminados del servidor y el worker.

   Checkout acepta el plan `creator` o `pro`. Configura `STRIPE_PRICE_ID_CREATOR`
   (o el valor anterior `STRIPE_PRICE_ID`) para Creador y `STRIPE_PRICE_ID_PRO`
   para Pro; ambos precios deben existir en la cuenta de Stripe correspondiente.
   Las sesiones anteriores sin plan se consideran Creador.

3. Configura los datos **web** de tu propio proyecto Firebase en `src/environments/environment.ts`. El cliente de desarrollo usa `/api` mediante `proxy.conf.json`, que apunta al backend local en el puerto 3000. Para una compilación de producción propia, revisa también `src/environments/environment.prod.ts` y su URL de API.

4. Habilita Google como proveedor de autenticación, autoriza los dominios correspondientes y despliega las reglas de Firestore en tu proyecto. La configuración Firebase del navegador y su API key no son secretos: restringe la clave en Google Cloud y aplica reglas de Firestore adecuadas para proteger los datos.

5. Instala Chromium para Playwright:

   ```bash
   cd creator-guard-core
   npx playwright install chromium
   cd ..
   ```

### Ejecutar

Desde la raíz, inicia el cliente y la API juntos:

```bash
npm run dev:all
```

Abre `http://localhost:4200/`. Para procesar también los ciclos periódicos de monitoreo, inicia el worker en otra terminal:

```bash
cd creator-guard-core
npm run start:bot
```

El worker revisa los videos procesados cada siete días por defecto. Configura
`LINK_AUDITOR_RECHECK_INTERVAL_MS` para cambiar ese intervalo. Los contratos con
video se programan al iniciar el seguimiento, cada siete días y al vencer; el
worker comprueba los contratos como mínimo cada hora mientras esté activo.
El botón de revisión inmediata requiere la API y encola una auditoría nueva.
Los planes de pago pueden descargar un comprobante PDF por contrato. El documento
refleja el estado guardado y no certifica que el enlace haya permanecido publicado
durante todo el acuerdo. El contador visible muestra los contratos no finalizados.
El registro individual y la importación usan `POST /api/contracts` y el servidor
comprueba la cuota de 3, 25 u 80 contratos no finalizados en una transacción,
incluyendo los contratos anteriores. La importación está disponible para planes
de pago y acepta CSV, tabulaciones o `|`, con fechas `AAAA-MM-DD`. Las reglas
niegan las altas directas: actualiza la API antes de publicar esas reglas y el
cliente actualizado. Los contratos anteriores no se eliminan ni se migran.

La API también expone `POST /api/audit/channel` y `POST /api/audit/link-in-bio`
con `{ "url": "...", "automatic": true }`, y `POST /api/audit/batch` con
`{ "urls": ["..."], "automatic": true }`. Requieren un token de Firebase en
`Authorization: Bearer ...`; `automatic` es opcional y solo está disponible
en planes de pago. Cada respuesta incluye el reporte y se guarda en
`users/{uid}/monitored_sources`. Gratis puede revisar 3 elementos, Creador 50
y Pro 150; los canales recuperan como máximo 50 videos. La vigilancia está
limitada a 1 fuente/50 elementos en Creador y 3 fuentes/150 en Pro.
Una respuesta `desconocido` indica que no fue posible comprobar un enlace;
no debe interpretarse como enlace sano o roto.
En la interfaz, el revisor muestra una barra de espera indeterminada: la API
actual responde al finalizar y no comunica cuántos elementos lleva procesados.
El centro de alertas del encabezado muestra los avisos nuevos de
`users/{uid}/alerts`; las alertas anteriores permanecen en la lista de contratos.
Las tarjetas de planes envían la selección a Checkout; los precios y las
credenciales deben configurarse y verificarse en Stripe antes de venderlos.

Para los nuevos recordatorios y revisiones semanales, configura en el servidor
`CRON_SECRET` con al menos 32 caracteres aleatorios y programa una llamada diaria
`POST /api/cron/run` con el encabezado `x-cron-secret`. El programador es externo
y debe configurarse por separado; simplemente iniciar la API no lo activa.
La ejecución usa el calendario de Ciudad de México para los recordatorios y
escribe alertas en `users/{uid}/alerts`. Configura `RESEND_API_KEY` y
`RESEND_FROM_EMAIL` para enviar correos a usuarios de pago con dirección
verificada. Si faltan ambas variables, los correos permanecen pendientes;
errores de procesamiento producen HTTP 500 para permitir reintentos.
Los avisos de contratos dependen de que el cron se ejecute en los días previstos;
por ahora no recupera recordatorios de días perdidos.

La extracción y la identificación de marcas o enlaces pueden fallar, en especial
con enlaces cortos. Al no detectar la marca en una revisión vencida el contrato
se finaliza automáticamente; esto no garantiza que no quede un enlace no identificable.
Al entrar al panel y enviar videos o contratos, el cliente consulta `/health` en
la API configurada para intentar despertarla sin bloquear la interfaz. Esta llamada
no inicia el worker independiente: debe estar desplegado y activo por separado
para procesar las solicitudes pendientes.
Si se registra un contrato ya vencido, el cliente guarda el contrato y una alerta
inicial en una sola operación; las reglas de Firestore permiten esa alerta únicamente
junto con el nuevo contrato vencido del mismo usuario. El contrato sigue vigente
hasta el final de su fecha de término. El worker puede emitir otra alerta al completar
la revisión; marcar el contrato como finalizado no elimina las alertas ya recibidas.

Price Watchdog acepta enlaces de afiliados y URL con parámetros de seguimiento:
resuelve redirecciones públicas y normaliza los enlaces de Amazon y Mercado Libre.
La lectura depende de la disponibilidad de la tienda y sus medidas antibot;
si falla Playwright, se intenta gratuitamente una lectura móvil directa de Amazon
o Mercado Libre. Esta no requiere API externa y también puede ser bloqueada.
Si tampoco funciona, se consulta Jina Reader con el identificador público canónico
de productos compatibles de Amazon, Mercado Libre México, Walmart, Liverpool o
AliExpress, sin parámetros de afiliación. Mercado Libre puede rechazar su API pública
sin autenticación; en ese caso se utilizan los respaldos disponibles.
`SCRAPER_API_KEY` es opcional y no garantiza acceso a todos los sitios.

No uses las credenciales ni la configuración de producción para pruebas locales. Algunas funciones, como los pagos y el acceso Premium, requieren configuración adicional en Firebase y Stripe.

## Pruebas y compilación

```bash
# Frontend
npm test -- --watch=false
npm run build

# Backend
npm --prefix creator-guard-core test
npm --prefix creator-guard-core run build
```

## Seguridad

No incluyas archivos `.env`, llaves de servicio, tokens ni credenciales en commits, imágenes Docker o capturas. Guarda los secretos en variables de entorno del proveedor de despliegue. Antes de publicar un repositorio, revisa también su historial completo y rota cualquier credencial expuesta.
