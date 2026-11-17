const REQUIRED_DISCLOSURES: RegExp[] = [
  /#ads?\b/,
  /#patrocinio\b/,
  /#publicidad\b/,
  /#publicidadpagada\b/,
  /#promo\b/,
  /\bpatrocinados?\b/,
  /\bsponsored\b/,
  /#anuncio\b/,
  /#colab\b/,
  /#colaboracion\b/,
];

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

export function hasLegalDisclosureRisk(description: string, links: string[]): boolean {
  return hasExternalBrandLinks(links) && !containsRequiredDisclosure(description);
}
