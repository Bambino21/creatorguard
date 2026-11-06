import { Injectable } from '@angular/core';

export type Plataforma =
  | 'tiktok'
  | 'youtube'
  | 'instagram'
  | 'facebook'
  | 'snapchat'
  | 'desconocido';

export interface LinkAuditoria {
  id: string;
  url: string;
  plataforma: Plataforma;
  estado: 'PENDIENTE' | 'PROCESANDO' | 'PROCESADO' | 'ERROR';
  resultado?: {
    tieneDisclosure: boolean;
    hashtagsDetectados: string[];
    textoExtraido: string;
  };
}

const PLATFORM_DOMAINS: ReadonlyArray<{
  plataforma: Exclude<Plataforma, 'desconocido'>;
  dominios: readonly string[];
}> = [
  { plataforma: 'tiktok', dominios: ['tiktok.com'] },
  { plataforma: 'youtube', dominios: ['youtube.com', 'youtube-nocookie.com', 'youtu.be'] },
  { plataforma: 'instagram', dominios: ['instagram.com', 'instagr.am'] },
  { plataforma: 'facebook', dominios: ['facebook.com', 'fb.com', 'fb.watch'] },
  { plataforma: 'snapchat', dominios: ['snapchat.com', 'snap.com'] },
];

@Injectable({ providedIn: 'root' })
export class AuditorService {
  obtenerPlataforma(url: string): Plataforma {
    const urlNormalizada = url.trim();
    if (!urlNormalizada) {
      return 'desconocido';
    }

    let hostname: string;
    try {
      const urlCompleta = /^https?:\/\//i.test(urlNormalizada)
        ? urlNormalizada
        : `https://${urlNormalizada}`;
      hostname = new URL(urlCompleta).hostname.toLowerCase().replace(/\.$/, '');
    } catch {
      return 'desconocido';
    }

    for (const { plataforma, dominios } of PLATFORM_DOMAINS) {
      if (
        dominios.some(
          (dominio) => hostname === dominio || hostname.endsWith(`.${dominio}`),
        )
      ) {
        return plataforma;
      }
    }

    return 'desconocido';
  }
}
