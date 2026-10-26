import { NgIf } from '@angular/common';
import { ChangeDetectorRef, Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { FirebaseOptions, getApps, initializeApp } from 'firebase/app';

const firebaseConfig: FirebaseOptions = {
  apiKey: 'AIzaSyBo9_iLGfS9OXo22DZRuysRtvJD0lug-mo',
  authDomain: 'creatorguard-2f508.firebaseapp.com',
  projectId: 'creatorguard-2f508',
  storageBucket: 'creatorguard-2f508.firebasestorage.app',
};

const firebaseAppName = 'creator-guard-dashboard';

@Component({
  selector: 'app-root',
  imports: [FormsModule, NgIf],
  styleUrl: './app.css',
  templateUrl: './app.html',
})
export class App {
  urlVideo: string = '';
  usuarioPlan: string = 'gratis';
  videosMonitoreados: number = 0;
  limiteVideos: number = 10;
  mostrarAlertaUpgrade = false;

  private readonly changeDetector = inject(ChangeDetectorRef);

  enlacesCorrectos = 0;
  patrociniosVencer = 0;
  riesgoMulta = 0;
    // Variables para la Herramienta 2: Price Watchdog
  watchdogUrl: string = '';
  watchdogExpectedPrice: number | null = null;
  watchdogPlatform: string = 'Amazon';
  priceWatchdogResults: any[] = [];
     async enviarPrecioAlBot() {
    if (this.watchdogUrl && this.watchdogExpectedPrice) {
      try {
        // 1. Mensaje inicial en consola
        console.log('Enviando datos al Price Watchdog de Firebase...');

        // 2. Importar las herramientas oficiales de Firestore
        const { addDoc, collection, getFirestore } = await import('firebase/firestore');
        const db = getFirestore();

        // 3. Guardar la solicitud en la colección correspondiente
        await addDoc(collection(db, 'solicitudes_precios'), {
          urlVideo: this.watchdogUrl,
          precioEsperado: Number(this.watchdogExpectedPrice), // Aseguramos que se guarde como número
          tiendaPlataforma: this.watchdogPlatform,
          fecha: new Date(),
          status: 'pendiente'
        });

        // 4. Mensaje de éxito si Firebase aceptó el registro
        console.log('¡Solicitud de Price Watchdog guardada con éxito en Firebase!');
        alert('¡Vigilancia activada con éxito!');
        
        // 5. Limpiar los cuadros de texto automáticamente
        this.watchdogUrl = '';
        this.watchdogExpectedPrice = null;

      } catch (error) {
        console.error('Error crítico al conectar con Firestore:', error);
        alert('Hubo un problema con la base de datos de Firebase.');
      }
    }
  }




  async iniciarAuditoria(): Promise<void> {
    if (this.videosMonitoreados >= this.limiteVideos) {
      this.mostrarAlertaUpgrade = true;
      console.warn('Límite de plan alcanzado. Haz un Upgrade a Pro para auditar más videos');
      this.changeDetector.markForCheck();
      return;
    }

    this.mostrarAlertaUpgrade = false;
    this.enlacesCorrectos = 0;
    this.patrociniosVencer = 0;
    this.riesgoMulta = 0;
    this.changeDetector.markForCheck();

    console.log('Botón presionado de forma exitosa');

    try {
      const { addDoc, collection, getDocs, getFirestore, limit, orderBy, query } =
        await import('firebase/firestore');
      const firebaseApp =
        getApps().find((app) => app.name === firebaseAppName) ??
        initializeApp(firebaseConfig, firebaseAppName);
      const db = getFirestore(firebaseApp);
      console.log('Auditando el video: ', this.urlVideo);
      const solicitudGuardada = await addDoc(collection(db, 'solicitudes_auditoria'), {
        urlVideo: this.urlVideo,
        fecha: new Date(),
        status: 'pendiente',
      });
      console.log('Solicitud de auditoría guardada con éxito en Firestore:', solicitudGuardada.id);
      this.videosMonitoreados += 1;
      const scansHistoryQuery = query(
        collection(db, 'scans_history'),
        orderBy('timestamp', 'desc'),
        limit(1),
      );
      const querySnapshot = await getDocs(scansHistoryQuery);
      const latestReport = querySnapshot.docs[0];

      if (latestReport) {
        const data = latestReport.data();
        const links = data['links'];
        this.enlacesCorrectos = Array.isArray(links) ? links.length : 0;
        this.patrociniosVencer = 0;
        const warningMessage = data['warningMessage'];
        const indicatesAdvertisingViolation =
          typeof warningMessage === 'string' &&
          /publicidad|publicitaria|publicitario|patrocinio|divulgaci[oó]n/i.test(warningMessage);
        this.riesgoMulta = data['legalRisk'] === true || indicatesAdvertisingViolation ? 1 : 0;

        console.log('Documento encontrado:', latestReport.id, data);
      }

      this.changeDetector.markForCheck();
    } catch (error) {
      console.error('No se pudo consultar el historial de escaneos en Firestore:', error);
      alert('No se pudo cargar el historial de auditorías. Inténtalo de nuevo.');
      this.changeDetector.markForCheck();
    }
  }
}
