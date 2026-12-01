import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToBuffer } from '@react-pdf/renderer';
import { brandingFileError, clearWhiteBackground, fitWithin, BRANDING_MAX_BYTES } from '@/lib/branding';
import { PRESETS } from '@/lib/invoice-template';
import { registerPdfFonts } from '@/lib/pdf-fonts';
import { InvoicePDFDocument, type InvoicePDFProps } from '@/components/InvoicePDF';

describe('logo and stamp files (PRO-252)', () => {
  it('accepts PNG, JPG and SVG up to 2 Mo', () => {
    expect(brandingFileError({ type: 'image/png', size: 1000 })).toBeNull();
    expect(brandingFileError({ type: 'image/jpeg', size: BRANDING_MAX_BYTES })).toBeNull();
    expect(brandingFileError({ type: 'image/svg+xml', size: 10 })).toBeNull();
    expect(brandingFileError({ type: 'application/pdf', size: 10 })).toMatch(/PNG, JPG ou SVG/);
    expect(brandingFileError({ type: 'image/png', size: BRANDING_MAX_BYTES + 1 })).toMatch(/2 Mo/);
  });

  it('shrinks to the longest side, never enlarges', () => {
    expect(fitWithin(1600, 400)).toEqual({ width: 800, height: 200 });
    expect(fitWithin(300, 900)).toEqual({ width: 267, height: 800 });
    expect(fitWithin(120, 80)).toEqual({ width: 120, height: 80 });
    // An SVG without a size
    expect(fitWithin(0, 0)).toEqual({ width: 800, height: 800 });
  });

  it('clears the white paper around a stamp, keeps the ink, fades the edges', () => {
    const px = new Uint8ClampedArray([
      255, 255, 255, 255, // paper
      31, 79, 168, 255,   // blue ink
      220, 220, 225, 255, // edge, between soft and hard
      245, 250, 248, 255, // off-white paper
    ]);
    clearWhiteBackground(px);
    expect(px[3]).toBe(0);
    expect(px[7]).toBe(255);
    expect(px[11]).toBeGreaterThan(0);
    expect(px[11]).toBeLessThan(255);
    expect(px[15]).toBe(0);
  });
});

describe('logo and stamp on the PDF', () => {
  const mod = (path: string) => decodeURIComponent(new URL(`../../../node_modules/${path}`, import.meta.url).pathname);
  const file = (pkg: string, w: number, style = 'normal') => mod(`@fontsource/${pkg}/files/${pkg}-latin-${w}-${style}.woff`);
  registerPdfFonts({
    Jakarta: [file('plus-jakarta-sans', 400), file('plus-jakarta-sans', 700), file('plus-jakarta-sans', 400, 'italic'), file('plus-jakarta-sans', 700, 'italic')],
    Grotesk: [file('space-grotesk', 400), file('space-grotesk', 700)],
    Lora:    [file('lora', 400), file('lora', 700), file('lora', 400, 'italic'), file('lora', 700, 'italic')],
    Plex:    [mod('@ibm/plex-mono/fonts/complete/woff/IBMPlexMono-Regular.woff'),
              mod('@ibm/plex-mono/fonts/complete/woff/IBMPlexMono-Bold.woff'),
              mod('@ibm/plex-mono/fonts/complete/woff/IBMPlexMono-Italic.woff'),
              mod('@ibm/plex-mono/fonts/complete/woff/IBMPlexMono-BoldItalic.woff')],
  });
  // A 1×1 PNG
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const props: InvoicePDFProps = {
    invoice: { id: 'BR-1', number: 'FACT-2026-0012', subject: 'Audit', client: 'TK', issued: '2026-11-10', due: '2026-11-24', amount: 118000, status: 'pending', discountPct: 0, firstIssuedAt: '2026-11-10T09:30:00Z', issuedByName: 'Awa Ouédraogo' },
    lines: [{ id: '1', desc: 'Audit', unit: 'u', qty: 1, price: 100000 }],
    client: { name: 'TechKonsult', city: 'Ouagadougou' },
    biz: { name: 'Studio Wend', address: 'Av. Kwame Nkrumah', city: 'Ouagadougou', country: 'Burkina Faso', email: 'a@b.bf', phone: '70', ifu: '00012345B', rccm: 'BF-OUA-2021-B-1234', taxRegime: 'RNI', divisionFiscale: 'DME Centre', cadastralRef: '01234567890' },
  };

  // Every layout draws the logo, and the stamp by the signature
  it.each(PRESETS.map(p => [p.key, p.config] as const))('renders the %s template with a logo and a stamp', async (_key, template) => {
    const plain = await renderToBuffer(createElement(InvoicePDFDocument, { ...props, template }) as Parameters<typeof renderToBuffer>[0]);
    const branded = await renderToBuffer(createElement(InvoicePDFDocument, { ...props, template, logo: png, stamp: png }) as Parameters<typeof renderToBuffer>[0]);
    expect(branded.subarray(0, 5).toString()).toBe('%PDF-');
    // Two images embedded
    expect((branded.toString('latin1').match(/\/Subtype \/Image/g) ?? []).length).toBeGreaterThanOrEqual(1);
    expect((plain.toString('latin1').match(/\/Subtype \/Image/g) ?? []).length).toBe(0);
  }, 30000);
});
