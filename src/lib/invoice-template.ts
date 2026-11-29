// Invoice templates: the built-in presets, the shape saved in
// invoice_templates.config, and how a template maps onto the PDF.
//
// The Modèles page previews a template with InvoicePaper; the PDF is drawn by
// InvoicePDF from the same PaperConfig, so both read this file.

import type { PaperConfig, PaperLayout, PaperDensity, TableStyle, TotalStyle } from '@/components/InvoicePaper';

export const LAYOUTS: readonly PaperLayout[] = ['letterhead', 'classic', 'band', 'minimal', 'sidebar', 'receipt'];
const DENSITIES: readonly PaperDensity[] = ['compact', 'cozy', 'spacious'];
const TABLE_STYLES: readonly TableStyle[] = ['plain', 'tinted', 'band-h'];
const TOTAL_STYLES: readonly TotalStyle[] = ['plain', 'filled', 'ruled'];

export const FONT_FAMILIES = {
  jakarta: '"Plus Jakarta Sans", sans-serif',
  grotesk: '"Space Grotesk", sans-serif',
  lora:    '"Lora", Georgia, serif',
  plex:    '"IBM Plex Mono", "Courier New", monospace',
} as const;

/** What the built-in presets other than « Papier à en-tête » start from. */
const BASE_CONFIG: PaperConfig = {
  layout: 'classic', color: '#185FA5',
  fontFamily: FONT_FAMILIES.jakarta,
  density: 'cozy', tableStyle: 'tinted', totalStyle: 'filled',
  showQty: true, showTax: true, showDiscount: false,
  showSignature: false, showPaymentQr: true, showPayment: true, footer: '',
  bands: true, bandColor: '#F3F4F6', clientBox: false,
};

/**
 * The template of an organisation that has not chosen one: « Papier à en-tête », the layout of the
 * invoices merchants here already use (letterhead, ruled table with its totals inside, the
 * amount in words, signature on the right, legal details at the foot of the page).
 */
export const DEFAULT_CONFIG: PaperConfig = {
  ...BASE_CONFIG,
  layout: 'letterhead', color: '#1A1A1A', fontFamily: FONT_FAMILIES.lora,
  tableStyle: 'plain', totalStyle: 'plain', showSignature: true,
};

/** Light tints for the header and footer bands: dark text stays readable on each. */
export const BAND_COLORS: readonly { value: string; label: string }[] = [
  { value: '#F3F4F6', label: 'Gris clair' },
  { value: '#EEF2F7', label: 'Gris bleuté' },
  { value: '#F5F2EB', label: 'Sable' },
  { value: '#EFF4EF', label: 'Vert pâle' },
];

/** The layouts whose header and footer can sit in bands. */
export const BANDED_LAYOUTS: readonly PaperLayout[] = ['classic', 'minimal'];

/** Whether this template draws its header and footer in bands, and their tint. */
export function paperBands(cfg: Pick<PaperConfig, 'layout' | 'bands' | 'bandColor'>): string | null {
  return cfg.bands && BANDED_LAYOUTS.includes(cfg.layout) ? cfg.bandColor : null;
}

export interface TemplatePreset {
  key:     string;
  name:    string;
  purpose: string;
  chips:   string[];
  config:  PaperConfig;
}

export const PRESETS: readonly TemplatePreset[] = [
  // First: the template selected until the organisation picks another
  {
    key: 'letterhead', name: 'Papier à en-tête', purpose: 'Le format habituel : en-tête, tableau quadrillé, mentions en pied de page',
    chips: ['Papier à en-tête', 'Sobre'],
    config: DEFAULT_CONFIG,
  },
  {
    key: 'letterhead-color', name: 'Papier à en-tête couleur', purpose: 'Le même, à la couleur de l’entreprise, client encadré',
    chips: ['Papier à en-tête', 'Couleur'],
    config: { ...DEFAULT_CONFIG, color: '#185FA5', fontFamily: FONT_FAMILIES.jakarta, tableStyle: 'band-h', totalStyle: 'filled', clientBox: true },
  },
  {
    key: 'classic-blue', name: 'Classique Billio', purpose: 'Facture standard tout usage',
    chips: ['Classique', 'Tout usage'],
    config: { ...BASE_CONFIG, layout: 'classic', color: '#185FA5', tableStyle: 'tinted', totalStyle: 'filled' },
  },
  {
    key: 'band-green', name: 'Bandeau Vert', purpose: 'En-tête coloré percutant',
    chips: ['Bandeau', 'Moderne'],
    config: { ...BASE_CONFIG, layout: 'band', color: '#1A7A47', fontFamily: FONT_FAMILIES.grotesk, tableStyle: 'band-h', totalStyle: 'ruled', showSignature: true },
  },
  {
    key: 'minimal-serif', name: 'Minimal Serif', purpose: 'Épuré, idéal pour agences créatives',
    chips: ['Minimal', 'Serif'],
    config: { ...BASE_CONFIG, layout: 'minimal', color: '#334155', fontFamily: FONT_FAMILIES.lora, density: 'spacious', tableStyle: 'plain', totalStyle: 'ruled' },
  },
  {
    key: 'sidebar-violet', name: 'Colonne Violette', purpose: 'Mise en page en deux colonnes',
    chips: ['Colonne', 'Élégant'],
    config: { ...BASE_CONFIG, layout: 'sidebar', color: '#5B2D8E', tableStyle: 'tinted', totalStyle: 'plain' },
  },
  {
    key: 'receipt-teal', name: 'Reçu Teal', purpose: 'Format reçu compact pour petites transactions',
    chips: ['Reçu', 'Compact'],
    config: { ...BASE_CONFIG, layout: 'receipt', color: '#0D7B7B', fontFamily: FONT_FAMILIES.plex, density: 'compact', tableStyle: 'plain', totalStyle: 'plain' },
  },
  {
    key: 'band-orange', name: 'Orange Moderne', purpose: 'Bandeau audacieux pour prestataires',
    chips: ['Bandeau', 'Audacieux'],
    config: { ...BASE_CONFIG, layout: 'band', color: '#C4540A', fontFamily: FONT_FAMILIES.grotesk, tableStyle: 'band-h', totalStyle: 'filled' },
  },
];

const pick = <T extends string>(allowed: readonly T[], v: unknown, fallback: T): T =>
  typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);

/**
 * A PaperConfig from whatever is stored in invoice_templates.config. Unknown
 * or malformed values fall back to the default, so an old or hand-edited row
 * can never break PDF generation.
 */
export function normalizeConfig(raw: unknown): PaperConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_CONFIG;
  const fonts = Object.values(FONT_FAMILIES) as string[];
  return {
    layout:        pick(LAYOUTS, r.layout, d.layout),
    color:         typeof r.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(r.color) ? r.color : d.color,
    fontFamily:    typeof r.fontFamily === 'string' && fonts.includes(r.fontFamily) ? r.fontFamily : d.fontFamily,
    density:       pick(DENSITIES, r.density, d.density),
    tableStyle:    pick(TABLE_STYLES, r.tableStyle, d.tableStyle),
    totalStyle:    pick(TOTAL_STYLES, r.totalStyle, d.totalStyle),
    showQty:       bool(r.showQty, d.showQty),
    showTax:       bool(r.showTax, d.showTax),
    showDiscount:  bool(r.showDiscount, d.showDiscount),
    showSignature: bool(r.showSignature, d.showSignature),
    showPaymentQr: bool(r.showPaymentQr, d.showPaymentQr),
    showPayment:   bool(r.showPayment, d.showPayment),
    footer:        typeof r.footer === 'string' ? r.footer.slice(0, 200) : d.footer,
    // Templates saved before the bands existed get them (the new default look)
    bands:         bool(r.bands, d.bands),
    bandColor:     typeof r.bandColor === 'string' && BAND_COLORS.some(c => c.value === r.bandColor) ? r.bandColor : d.bandColor,
    clientBox:     bool(r.clientBox, d.clientBox),
  };
}

/**
 * What the payment QR code opens on this document, or null when none is
 * printed: switched off in the template, a quote or a credit note, nothing
 * left to pay, or no payment link. Invoices have no payment link until the
 * public payment page exists (PRO-187), so for now none is printed.
 */
export function paymentQrTarget(opts: {
  config: Pick<PaperConfig, 'showPaymentQr'>;
  kind: 'facture' | 'devis' | 'avoir';
  amountDue: number;
  paymentUrl?: string | null;
}): string | null {
  if (!opts.config.showPaymentQr || opts.kind !== 'facture' || opts.amountDue <= 0) return null;
  const url = opts.paymentUrl?.trim();
  return url && /^https:\/\//.test(url) ? url : null;
}

/** Font registered for the PDF (see InvoicePDF), keyed by the CSS family. */
export type PdfFont = 'Jakarta' | 'Grotesk' | 'Lora' | 'Plex';
export function pdfFont(fontFamily: string): PdfFont {
  switch (fontFamily) {
    case FONT_FAMILIES.grotesk: return 'Grotesk';
    case FONT_FAMILIES.lora:    return 'Lora';
    case FONT_FAMILIES.plex:    return 'Plex';
    default:                    return 'Jakarta';
  }
}

/** Spacing multiplier for the PDF, matching the preview's density. */
export function densityScale(d: PaperDensity): number {
  return d === 'compact' ? 0.8 : d === 'spacious' ? 1.25 : 1;
}

/** `hex` mixed with `other` (both #rrggbb); weight is the share of `hex`, like CSS color-mix. */
export function mixHex(hex: string, other: string, weight: number): string {
  const ch = (h: string, i: number) => parseInt(h.slice(1 + i * 2, 3 + i * 2), 16);
  const out = [0, 1, 2].map(i => Math.round(ch(hex, i) * weight + ch(other, i) * (1 - weight)));
  return '#' + out.map(v => v.toString(16).padStart(2, '0')).join('');
}
/** The preview's --acc-tint and --acc-dark (src/index.css). */
export const accentTint = (hex: string) => mixHex(hex, '#ffffff', 0.11);
export const accentDark = (hex: string) => mixHex(hex, '#000000', 0.74);
