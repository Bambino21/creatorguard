import { describe, expect, it, vi } from 'vitest';
import { parsePublicHttpUrl, validatePublicHttpUrl } from '../url-validation';

describe('parsePublicHttpUrl', () => {
  it.each(['file:///etc/passwd', 'ftp://example.com', 'javascript:alert(1)'])(
    'rejects non-HTTP protocols: %s',
    (url) => {
      expect(() => parsePublicHttpUrl(url)).toThrow('Solo se permiten URLs');
    },
  );

  it.each([
    'http://localhost/',
    'http://service.localhost/',
    'http://metadata/',
    'http://metadata.google.internal/',
    'http://127.0.0.1/',
    'http://10.2.3.4/',
    'http://172.16.0.1/',
    'http://172.31.255.254/',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/',
    'http://[::ffff:7f00:1]/',
    'http://[::ffff:a00:1]/',
    'http://[::ffff:c0a8:101]/',
    'http://[fc00::1]/',
    'http://[fe80::1]/',
  ])('rejects private or internal destinations: %s', (url) => {
    expect(() => parsePublicHttpUrl(url)).toThrow();
  });

  it('rejects URLs containing embedded credentials', () => {
    expect(() => parsePublicHttpUrl('https://user:pass@example.com/')).toThrow(
      'No se permiten credenciales',
    );
  });
});

describe('validatePublicHttpUrl', () => {
  it('rejects a public-looking hostname that resolves to a private address', async () => {
    const dnsLookup = vi.fn().mockResolvedValue([{ address: '10.20.30.40', family: 4 }]);

    await expect(
      validatePublicHttpUrl('https://attacker.example/', dnsLookup),
    ).rejects.toThrow('resuelve a una dirección IP privada');
    expect(dnsLookup).toHaveBeenCalledWith('attacker.example');
  });

  it('allows a hostname resolving only to public addresses', async () => {
    const dnsLookup = vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);

    await expect(
      validatePublicHttpUrl('https://example.com/product', dnsLookup),
    ).resolves.toMatchObject({ hostname: 'example.com', protocol: 'https:' });
  });

  it('fails closed when the hostname cannot be resolved', async () => {
    await expect(
      validatePublicHttpUrl('https://unresolved.example/', vi.fn().mockRejectedValue(new Error())),
    ).rejects.toThrow('No se pudo resolver el destino');
  });
});
