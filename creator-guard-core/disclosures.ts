const REQUIRED_DISCLOSURES = [/#publicidad\b/i, /#ad\b/i, /#patrocinio\b/i, /\[patrocinado\]/i];

function containsRequiredDisclosure(description: string): boolean {
  return REQUIRED_DISCLOSURES.some((disclosure) => disclosure.test(description));
}

function hasExternalBrandLinks(links: string[]): boolean {
  return links.some((link) => {
    const parsedUrl = new URL(link);
    const redirectTarget = parsedUrl.searchParams.get('q');
    const destination =
      redirectTarget && parsedUrl.hostname.endsWith('youtube.com')
        ? new URL(redirectTarget)
        : parsedUrl;
    const hostname = destination.hostname.toLowerCase();

    return (
      hostname !== 'youtube.com' && !hostname.endsWith('.youtube.com') && hostname !== 'youtu.be'
    );
  });
}

export function hasLegalDisclosureRisk(description: string, links: string[]): boolean {
  return hasExternalBrandLinks(links) && !containsRequiredDisclosure(description);
}
