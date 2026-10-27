import { NgFor, NgIf } from '@angular/common';
import { ChangeDetectorRef, Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { getApps, initializeApp, type FirebaseOptions } from 'firebase/app';
import {
  addDoc,
  collection,
  getDocs,
  getFirestore,
  limit,
  onSnapshot,
  orderBy,
  query,
  type Unsubscribe,
} from 'firebase/firestore';

const firebaseConfig: FirebaseOptions = {
  apiKey: 'AIzaSyBo9_iLGfS9OXo22DZRuysRtvJD0lug-mo',
  authDomain: 'creatorguard-2f508.firebaseapp.com',
  projectId: 'creatorguard-2f508',
  storageBucket: 'creatorguard-2f508.firebasestorage.app',
};

const firebaseAppName = 'creator-guard-dashboard';

function getCreatorGuardApp() {
  return (
    getApps().find((app) => app.name === firebaseAppName) ??
    initializeApp(firebaseConfig, firebaseAppName)
  );
}

const db = getFirestore(getCreatorGuardApp());

@Component({
  selector: 'app-root',
  imports: [FormsModule, NgFor, NgIf],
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
  watchdogExpectedPrice: any = null;
  watchdogPlatform: string = 'Amazon';
  priceWatchdogResults: any[] = [];
  escucharPreciosEnTiempoReal(): Unsubscribe {
    const preciosQuery = query(
      collection(db, 'solicitudes_precios'),
      orderBy('fecha', 'desc'),
    );

    return onSnapshot(preciosQuery, (snapshot) => {
      this.priceWatchdogResults = snapshot.docs.map((documento) => ({
        id: documento.id,
        ...documento.data(),
      }));
      this.changeDetector.markForCheck();
    });
  }

  async enviarPrecioAlBot(): Promise<void> {
    if (this.watchdogUrl && this.watchdogExpectedPrice !== null) {
      try {
        console.log('Enviando datos al Price Watchdog de Firebase...');

        const solicitudPrecio = {
          urlVideo: this.watchdogUrl,
          precioEsperado: Number(this.watchdogExpectedPrice),
          tiendaPlataforma: this.watchdogPlatform,
          fecha: new Date(),
          status: 'pendiente',
        };

        await addDoc(collection(db, 'solicitudes_precios'), solicitudPrecio);

        console.log('¡Solicitud de Price Watchdog guardada con éxito en Firebase!');
        alert('¡Monitoreo de precio activado con éxito!');

        this.watchdogUrl = '';
        this.watchdogExpectedPrice = null;
        this.changeDetector.markForCheck();
      } catch (error: unknown) {
        console.error('Error al guardar la solicitud de precio en Firestore:', error);
        alert('No se pudo guardar la tarea. Revisa tu conexion a Firebase.');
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
