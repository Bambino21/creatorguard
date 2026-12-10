const REQUIRED_DISCLOSURES: RegExp[] = [
  /#ads?\b/,
  /#patrocinad[oa]s?\b/,
  /\bpatrocinad[oa]s?\b/,
  /#patrocinio\b/,
  /#publicidad(?:pagada)?\b/,
  /\bpublicidad(?:\s+pagada)?\b/,
  /#promo\b/,
  /paid\s+partnership\b/,
  /\bcolaboraci[oó]n\s+pagada\b/,
  /#sponsored\b/,
  /#anuncio\b/,
  /#colab\b/,
  /#colaboracion\b/,
];

const COMMERCIAL_OR_SPONSORSHIP_SIGNALS: RegExp[] = [
  /\bpatrocinad[oa]s?\s+por\b/,
  /\bsponsored\s+by\b/,
  /\bgracias\s+a\b/,
  /\bc[oó]digo\s+de\s+descuento\b/,
  /\bcup[oó]n(?:\s+de\s+descuento)?\b/,
  /\b(?:enlace|link)\s+de\s+afiliad[oa]\b/,
  /\bafiliad[oa]s?\b/,
  /\bcolaboraci[oó]n\s+(?:pagada|comercial)\b/,
  /\b(?:anuncio|publicidad)\s+comercial\b/,
];

const BRAND_OR_PRODUCT_MENTION =
  /\b(?:[Mm]arca|[Pp]roducto|[Mm]odelo|[Rr]eview|[Rr]eseña|[Pp]robando|[Rr]ecomiendo|[Uu]so|[Cc]ompré|[Pp]robé)\s+(?:de\s+)?(?:\p{Lu}[\p{L}\p{N}&.'’+-]*|[\p{Ll}\p{N}&.'’+-]*\p{Lu}[\p{L}\p{N}&.'’+-]*)/u;

const PLATFORM_DOMAINS = [
  'youtube.com',
  'youtu.be',
  'tiktok.com',
  'instagram.com',
  'instagr.am',
  'facebook.com',
  'fb.com',
  'fb.watch',
  'snapchat.com',
  'snap.com',
  'twitter.com',
  'x.com',
  'linktr.ee',
];

export const LEGAL_DISCLOSURE_WARNING =
  'Peligro de multa: el video menciona una marca pero no tiene aviso legal';
export const LEGAL_DISCLOSURE_SUGGESTION =
  'Añade #publicidad o #ad al inicio de la descripción del video.';

export interface LegalDisclosureAssessment {
  legalRisk: boolean;
  mensajeLegal: string | null;
  sugerenciaLegal: string | null;
}

function containsRequiredDisclosure(description: string): boolean {
  const normalizedDescription = description.toLowerCase();
  return REQUIRED_DISCLOSURES.some((disclosure) => disclosure.test(normalizedDescription));
}

function isPlatformDomain(hostname: string): boolean {
  return PLATFORM_DOMAINS.some(
    (domain) => hostname === domain || hostname.endsWith(`.${domain}`),
  );
}

function getDestinationUrl(link: string): URL | null {
  try {
    const parsedUrl = new URL(link);
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      return null;
    }

    if (isPlatformDomain(parsedUrl.hostname.toLowerCase())) {
      const redirectTarget = parsedUrl.searchParams.get('q');
      if (redirectTarget) {
        const destination = new URL(redirectTarget);
        return ['http:', 'https:'].includes(destination.protocol) ? destination : null;
      }
    }

    return parsedUrl;
  } catch {
    return null;
  }
}

function hasExternalBrandLinks(links: string[]): boolean {
  return links.some((link) => {
    const destination = getDestinationUrl(link);
    return destination !== null && !isPlatformDomain(destination.hostname.toLowerCase());
  });
}

function containsCommercialOrBrandMention(description: string): boolean {
  const normalizedDescription = description.toLowerCase();
  return (
    COMMERCIAL_OR_SPONSORSHIP_SIGNALS.some((signal) => signal.test(normalizedDescription)) ||
    BRAND_OR_PRODUCT_MENTION.test(description)
  );
}

export function assessLegalDisclosure(
  description: string,
  links: string[],
): LegalDisclosureAssessment {
  const legalRisk =
    (hasExternalBrandLinks(links) || containsCommercialOrBrandMention(description)) &&
    !containsRequiredDisclosure(description);

  return {
    legalRisk,
    mensajeLegal: legalRisk ? LEGAL_DISCLOSURE_WARNING : null,
    sugerenciaLegal: legalRisk ? LEGAL_DISCLOSURE_SUGGESTION : null,
  };
}

export function hasLegalDisclosureRisk(description: string, links: string[]): boolean {
  return assessLegalDisclosure(description, links).legalRisk;
}
