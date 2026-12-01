import { formatCadastralRef } from '@/lib/cadastral';
import { createContext, useContext } from 'react';
import { fmt } from '@/data';
import { getFiscalIdLabel } from '@/lib/ohada';
import { VAT_LABEL, chargesVat, vatOn } from '@/lib/vat';
import { paperBands } from '@/lib/invoice-template';
import { qrMatrix, qrRuns } from '@/lib/certification';
import type { PaymentMethodLine } from '@/lib/payment-methods';

export type PaperLayout   = 'letterhead' | 'classic' | 'band' | 'minimal' | 'sidebar' | 'receipt';
export type PaperDensity  = 'compact' | 'cozy' | 'spacious';
export type TableStyle    = 'plain' | 'tinted' | 'band-h';
export type TotalStyle    = 'plain' | 'filled' | 'ruled';

export interface PaperConfig {
  layout:        PaperLayout;
  color:         string;
  fontFamily:    string;
  density:       PaperDensity;
  tableStyle:    TableStyle;
  totalStyle:    TotalStyle;
  /** Kept for saved templates; the invoice always shows quantities (mandatory). */
  showQty:       boolean;
  /** Kept for saved templates; VAT follows the tax regime. */
  showTax:       boolean;
  /** Kept for saved templates; a discount line appears when the invoice has one. */
  showDiscount:  boolean;
  showSignature: boolean;
  /** QR code « Scanner pour payer » beside the payment methods; only printed with a payment link (paymentQrTarget) */
  showPaymentQr: boolean;
  /** Kept for saved templates; the invoice always shows payment details. */
  showPayment:   boolean;
  footer:        string;
  /** Header and footer in light bands (Classique and Minimal only); on unless switched off */
  bands:         boolean;
  /** The bands' tint, one of BAND_COLORS */
  bandColor:     string;
  /** « Papier à en-tête » only: the client in a frame on the right, instead of « DOIT : » under the title */
  clientBox:     boolean;
}

export interface BizInfo {
  name:            string;
  address:         string;
  city:            string;
  country:         string;
  email:           string;
  phone:           string;
  ifu:             string;
  rccm:            string;
  taxRegime?:      string;
  divisionFiscale?: string;
  /** Cadastral reference of the place of sale (11 digits) */
  cadastralRef?:   string;
}

// ---------------------------------------------------------------------------
// Preview data. The seller and payment methods are the organisation's own;
// the client and lines are an example (a template has no invoice).
// ---------------------------------------------------------------------------
const MOCK_BIZ: BizInfo = {
  name:            'Studio Wend SARL',
  address:         'Av. Kwame Nkrumah',
  city:            'Ouagadougou',
  country:         'Burkina Faso',
  email:           'contact@studiowend.bf',
  phone:           '+226 70 12 34 56',
  ifu:             '00012345 B',
  rccm:            'BF-OUA-2021-B-1234',
  taxRegime:       'RNI',
  divisionFiscale: 'Ouagadougou I',
  cadastralRef:    '01234567890',
};
const MOCK_PAYMENT: PaymentMethodLine[] = [
  { label: 'Orange Money', value: '70 00 00 00' },
  { label: 'Virement bancaire', value: 'BF00 0000 0000 0000' },
];

const CLI = { name: 'Client exemple SARL', city: 'Ouagadougou, Burkina Faso', ifu: '00067890 C', rccm: 'BF-OUA-2020-B-5678', taxRegime: 'RSI', fiscalDivision: 'DCI Ouaga III' };
const CLI_IDS = [`IFU ${CLI.ifu}`, `RCCM ${CLI.rccm}`, CLI.taxRegime, CLI.fiscalDivision];

const longDate = (d: Date) => d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
function sampleInvoice() {
  const issued = new Date();
  const due = new Date(issued);
  due.setDate(due.getDate() + 14);
  return { id: `FACT-${issued.getFullYear()}-0041`, issued: longDate(issued), due: longDate(due), subject: 'Refonte web — phase 2' };
}
const LINES = [
  { desc: 'UI/UX design — phase 2', note: 'Wireframes, hi-fi screens', qty: 1, price: 300_000 },
  { desc: 'Développement front-end', note: 'Build responsive, composants', qty: 8, price: 35_000 },
  { desc: 'AQ & livraison', note: 'Tests, déploiement', qty: 1, price: 80_000 },
];
const SUB = LINES.reduce((s, l) => s + l.qty * l.price, 0);

interface PaperData { biz: BizInfo; showVat: boolean; tax: number; total: number; payLines: PaymentMethodLine[]; paymentTerms: string; logo?: string }
const PaperCtx = createContext<PaperData | null>(null);
const usePaper = () => useContext(PaperCtx)!;

function bizInitials(name: string) {
  const words = name.trim().split(/\s+/);
  return ((words[0]?.[0] ?? '') + (words[1]?.[0] ?? '')).toUpperCase() || '??';
}

/** The organisation's logo (PRO-252), or its initials in the layout's badge. */
function LogoMark({ className }: { className: string }) {
  const { biz, logo } = usePaper();
  return logo
    ? <img className={`${className} tp-logo-img`} src={logo} alt="Logo de l’entreprise" />
    : <div className={className}>{bizInitials(biz.name)}</div>;
}

function bizLines(biz: BizInfo) {
  const fiscalLabel = getFiscalIdLabel(biz.country);
  return {
    addr: [biz.address, biz.city, biz.country].filter(Boolean).join(', '),
    contact: [biz.email, biz.phone].filter(Boolean).join(' · '),
    compliance: [biz.ifu && `${fiscalLabel} ${biz.ifu}`, biz.rccm && `RCCM ${biz.rccm}`, biz.taxRegime, biz.divisionFiscale,
      biz.cadastralRef && `Réf. cadastrale ${formatCadastralRef(biz.cadastralRef)}`]
      .filter(Boolean).join(' · '),
  };
}

function BizMeta({ biz }: { biz: BizInfo }) {
  const { addr, contact, compliance } = bizLines(biz);
  return (
    <>
      {addr && <>{addr}<br /></>}
      {contact && <>{contact}<br /></>}
      {compliance && <span className="tp-compliance-ids-inline">{compliance}</span>}
    </>
  );
}

// ---------------------------------------------------------------------------
// Shared sub-sections: every layout shows all of them, like the PDF
// ---------------------------------------------------------------------------
function ClientIds() {
  return <div className="tp-compliance-ids">{CLI_IDS.map(id => <span key={id}>{id}</span>)}</div>;
}

function ClientBlock() {
  return (
    <>
      <div className="tp-block-label">Facturé à</div>
      <div className="tp-client-name">{CLI.name}</div>
      <div className="tp-client-meta">[PM] Personne morale</div>
      <div className="tp-client-meta">{CLI.city}</div>
      <ClientIds />
    </>
  );
}

function DetailsGrid() {
  const { paymentTerms } = usePaper();
  return (
    <div className="tp-meta-grid">
      <div className="k">Émis le</div><div className="v">{sampleInvoice().issued}</div>
      <div className="k">Échéance</div><div className="v due">{sampleInvoice().due}</div>
      <div className="k">Paiement</div><div className="v">{paymentTerms}</div>
    </div>
  );
}

function Parties() {
  return (
    <div className="tp-parties">
      <div><ClientBlock /></div>
      <div>
        <div className="tp-block-label">Détails</div>
        <DetailsGrid />
      </div>
    </div>
  );
}

function Subject() {
  return <div className="tp-client-meta" style={{ margin: '0 0 10px' }}><b>Objet :</b> {sampleInvoice().subject}</div>;
}

function InvoiceTable({ cfg }: { cfg: PaperConfig }) {
  return (
    <table className={`tp-table ${cfg.tableStyle}`}>
      <thead>
        <tr>
          <th>Description</th>
          <th className="r">Qté</th>
          <th className="r">P.U.</th>
          <th className="r">Montant</th>
        </tr>
      </thead>
      <tbody>
        {LINES.map((l, i) => (
          <tr key={i}>
            <td>
              <div className="tp-li-desc">{l.desc}</div>
              <div className="tp-li-note">{l.note}</div>
            </td>
            <td className="r">{l.qty}</td>
            <td className="r">{fmt(l.price)}</td>
            <td className="r tp-li-amt">{fmt(l.qty * l.price)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Totals({ cfg }: { cfg: PaperConfig }) {
  const { showVat, tax, total } = usePaper();
  return (
    <div className="tp-totals">
      <div className="tp-tot-inner">
        <div className="tp-tot-row"><span>Sous-total HT</span><span>{fmt(SUB)} F CFA</span></div>
        {showVat && <div className="tp-tot-row"><span>{VAT_LABEL}</span><span>{fmt(tax)} F CFA</span></div>}
        {showVat && <div className="tp-tot-row"><span>Total TTC</span><span>{fmt(total)} F CFA</span></div>}
        <div className={`tp-tot-grand ${cfg.totalStyle}`}>
          <span>Total dû</span><span>{fmt(total)} F CFA</span>
        </div>
      </div>
    </div>
  );
}

/**
 * The « Scanner pour payer » QR code, as the PDF prints it beside the payment
 * methods: an example here (the PDF only prints one with a payment link).
 */
function PayQr() {
  const m = qrMatrix('https://billio.app/payer/exemple');
  const quiet = 1;
  const n = m.size + quiet * 2;
  return (
    <div className="tp-pay-qr" aria-label="QR code de paiement (exemple)">
      <svg viewBox={`0 0 ${n} ${n}`} aria-hidden="true">
        <rect width={n} height={n} fill="#ffffff" />
        {qrRuns(m).map(r => <rect key={`${r.x}-${r.y}`} x={r.x + quiet} y={r.y + quiet} width={r.w} height={1} fill="#1a1a1a" />)}
      </svg>
      <span>Scanner pour payer</span>
    </div>
  );
}

function PayNotes({ cfg }: { cfg: PaperConfig }) {
  const { payLines, paymentTerms } = usePaper();
  return (
    <div className="tp-pay-row">
      <div className="tp-pay-methods">
        <div>
          <div className="tp-block-label">Modes de paiement</div>
          <div className="tp-pm-list">
            {payLines.length > 0
              ? payLines.map(m => <div key={m.label} className="tp-pm">{m.label} — {m.value}</div>)
              : <div className="tp-pm">Contactez-nous pour les modalités de paiement.</div>}
          </div>
        </div>
        {cfg.showPaymentQr && <PayQr />}
      </div>
      <div>
        <div className="tp-block-label">Notes</div>
        <div className="tp-notes">Merci pour votre confiance. Conditions de paiement : {paymentTerms}.</div>
      </div>
    </div>
  );
}

function Signature({ cfg }: { cfg: PaperConfig }) {
  if (!cfg.showSignature) return null;
  return (
    <div className="tp-sign">
      <div className="tp-sign-line" />
      <div className="tp-sign-label">Signature autorisée</div>
    </div>
  );
}

function Footer({ cfg }: { cfg: PaperConfig }) {
  return <div className="tp-foot">{cfg.footer.trim() || 'Facture générée via Billio'}</div>;
}

/**
 * Where a certified invoice (SECeF) prints its QR code, SECeF number and
 * transaction code. Shown here as a reserved area; the PDF prints the real
 * elements once the invoice is certified (PRO-137).
 */
function CertArea() {
  return (
    <div className="tp-cert" aria-label="Zone réservée à la certification SECeF">
      <div className="tp-cert-qr" aria-hidden="true">QR</div>
      <div>
        <div className="tp-cert-title">Facture certifiée — SECeF</div>
        <div className="tp-cert-sub">Zone réservée : QR code, n° SECeF et code de la facture, ajoutés à la certification.</div>
      </div>
    </div>
  );
}

function Rest({ cfg }: { cfg: PaperConfig }) {
  return (
    <>
      <Subject />
      <InvoiceTable cfg={cfg} />
      <Totals cfg={cfg} />
      <CertArea />
      <PayNotes cfg={cfg} />
      <Signature cfg={cfg} />
      <Footer cfg={cfg} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Layout-specific bodies
// ---------------------------------------------------------------------------
function ClassicBody({ cfg }: { cfg: PaperConfig }) {
  const { biz, paymentTerms } = usePaper();
  return (
    <>
      <div className="tp-top">
        <div className="tp-biz">
          <LogoMark className="tp-logo" />
          <div>
            <div className="tp-biz-name">{biz.name}</div>
            <div className="tp-biz-meta"><BizMeta biz={biz} /></div>
          </div>
        </div>
        <div className="tp-doc">
          <div className="tp-doc-title">Facture</div>
          <div className="tp-doc-num">#{sampleInvoice().id}</div>
        </div>
      </div>
      <div className="tp-strip">
        <span>Émis le: {sampleInvoice().issued}</span>
        <span>Échéance: {sampleInvoice().due}</span>
        <span>{paymentTerms}</span>
      </div>
      <Parties />
      <Rest cfg={cfg} />
    </>
  );
}

function BandBody({ cfg }: { cfg: PaperConfig }) {
  const { biz } = usePaper();
  const { addr, contact, compliance } = bizLines(biz);
  return (
    <>
      <div className="tp-band">
        <div className="tp-band-left">
          <LogoMark className="tp-band-logo" />
          <div>
            <div className="tp-band-name">{biz.name}</div>
            <div className="tp-band-tag">
              {[addr, contact, compliance].filter(Boolean).map(l => <div key={l}>{l}</div>)}
            </div>
          </div>
        </div>
        <div className="tp-band-right">
          <div className="tp-band-title">Facture</div>
          <div className="tp-band-num">#{sampleInvoice().id}</div>
        </div>
      </div>
      <div className="tp-band-body">
        <Parties />
        <Rest cfg={cfg} />
      </div>
    </>
  );
}

function MinimalBody({ cfg }: { cfg: PaperConfig }) {
  const { biz } = usePaper();
  return (
    <>
      <div className="tp-min-top">
        <div className="tp-doc-title tp-min">FACTURE</div>
        <div className="tp-min-num">#{sampleInvoice().id}</div>
      </div>
      <div className="tp-min-rule" />
      <div className="tp-min-head">
        <div>
          <div className="tp-block-label">{biz.name}</div>
          <div className="tp-client-meta"><BizMeta biz={biz} /></div>
        </div>
        <div>
          <ClientBlock />
          <div style={{ marginTop: 10 }}><DetailsGrid /></div>
        </div>
      </div>
      <Rest cfg={cfg} />
    </>
  );
}

function SidebarBody({ cfg }: { cfg: PaperConfig }) {
  const { biz, total } = usePaper();
  return (
    <div className="tp-side-wrap">
      <div className="tp-aside">
        <LogoMark className="tp-aside-logo" />
        <div className="tp-aside-name">{biz.name}</div>
        <div className="tp-aside-meta"><BizMeta biz={biz} /></div>
        <div className="tp-aside-sep" />
        <div className="tp-aside-label">Total dû</div>
        <div className="tp-aside-total">{fmt(total)}<span>F CFA</span></div>
        <div className="tp-aside-due">Éch. {sampleInvoice().due}</div>
      </div>
      <div className="tp-side-main">
        <div className="tp-side-head">
          <div>
            <div className="tp-doc-title" style={{ fontSize: 22 }}>Facture</div>
            <div className="tp-doc-num">#{sampleInvoice().id}</div>
          </div>
        </div>
        <Parties />
        <Rest cfg={cfg} />
      </div>
    </div>
  );
}

function ReceiptBody({ cfg }: { cfg: PaperConfig }) {
  const { biz, showVat, tax, total } = usePaper();
  const { addr, contact, compliance } = bizLines(biz);
  return (
    <div className="tp-rcpt">
      <div className="tp-rcpt-head">
        <LogoMark className="tp-rcpt-logo" />
        <div className="tp-rcpt-name">{biz.name}</div>
        <div className="tp-rcpt-meta">
          {[addr, contact, compliance].filter(Boolean).map(l => <div key={l} className="tp-compliance-ids-inline">{l}</div>)}
        </div>
      </div>
      <div className="tp-rcpt-divider" />
      <div className="tp-rcpt-row">
        <span className="tp-rcpt-doc">Facture #{sampleInvoice().id}</span>
        <span>{sampleInvoice().issued}</span>
      </div>
      <div style={{ margin: '6px 0' }}><ClientBlock /></div>
      <DetailsGrid />
      <div className="tp-rcpt-divider dashed" />
      {LINES.map((l, i) => (
        <div key={i} className="tp-rcpt-item">
          <div className="tp-rcpt-item-name">{l.desc}</div>
          <div className="tp-rcpt-item-amt">{fmt(l.qty * l.price)} F CFA</div>
          <div className="tp-rcpt-item-sub">Qté {l.qty} × P.U. {fmt(l.price)} F CFA</div>
        </div>
      ))}
      <div className="tp-rcpt-divider" />
      <div className="tp-rcpt-row"><span>Sous-total HT</span><span>{fmt(SUB)} F CFA</span></div>
      {showVat && <div className="tp-rcpt-row"><span>{VAT_LABEL}</span><span>{fmt(tax)} F CFA</span></div>}
      <div className="tp-rcpt-total">
        <span>Total dû</span><span>{fmt(total)} F CFA</span>
      </div>
      <div className="tp-rcpt-divider dashed" />
      <CertArea />
      <PayNotes cfg={cfg} />
      <Signature cfg={cfg} />
      <div className="tp-rcpt-foot">{cfg.footer.trim() || 'Facture générée via Billio'}</div>
    </div>
  );
}

/**
 * « Papier à en-tête »: the letterhead invoice merchants here already use. Seller at the top,
 * a ruled table with its totals inside, the amount in words, the signature on the right and the
 * seller's legal details at the foot of the page.
 */
function LetterheadBody({ cfg }: { cfg: PaperConfig }) {
  const { biz, paymentTerms, payLines, showVat, tax, total } = usePaper();
  const inv = sampleInvoice();
  const { addr, contact, compliance } = bizLines(biz);
  const bank = payLines.find(m => /virement|banc|bank|compte/i.test(m.label));
  const client = (
    <>
      <div className="tp-lh-client-name">{CLI.name.toUpperCase()}</div>
      <div>{CLI.city}</div>
      <div>RCCM : {CLI.rccm} · IFU : {CLI.ifu}</div>
      <div>{CLI.taxRegime} · {CLI.fiscalDivision}</div>
    </>
  );
  const dateBlock = (
    <>
      <div>{biz.city || 'Ouagadougou'}, le {inv.issued}</div>
      <div className="tp-lh-issued">Émise le {inv.issued} à 10 h 42 par l’opérateur</div>
    </>
  );
  return (
    <div className={`tp-lh tp-lh-${cfg.tableStyle} tp-lh-tot-${cfg.totalStyle}`}>
      <div className="tp-lh-head">
        <LogoMark className="tp-lh-logo" />
        <div className="tp-lh-ident">
          <div className="tp-lh-name">{biz.name}</div>
          {addr && <div>{addr}</div>}
          {contact && <div>{contact}</div>}
        </div>
      </div>
      <div className="tp-lh-rule" />

      {cfg.clientBox ? (
        <div className="tp-lh-top">
          <div className="tp-lh-top-left">
            <div className="tp-lh-title">FACTURE N° {inv.id}</div>
            <div className="tp-lh-subject"><u><b>Objet</b></u> : {inv.subject}</div>
          </div>
          <div className="tp-lh-top-right">
            {dateBlock}
            <div className="tp-lh-box"><div className="tp-lh-box-label">Client</div>{client}</div>
          </div>
        </div>
      ) : (
        // Sober model: date at the top right, then the title centred, then the client
        <div className="tp-lh-stack">
          <div className="tp-lh-top-right tp-lh-date">{dateBlock}</div>
          <div className="tp-lh-title tp-lh-title-center">FACTURE N° {inv.id}</div>
          <div className="tp-lh-doit"><div><u><b>DOIT</b></u> :</div><div>{client}</div></div>
          <div className="tp-lh-subject"><u><b>Objet</b></u> : {inv.subject}</div>
        </div>
      )}

      <table className="tp-lh-table">
        <thead>
          <tr><th>Désignation</th><th>Unité</th><th>Qté</th><th>Prix unitaire</th><th>Prix total</th></tr>
        </thead>
        <tbody>
          {LINES.map((l, i) => (
            <tr key={i}>
              <td>{l.desc}<div className="tp-lh-detail">{l.note}</div></td>
              <td className="c">unité</td>
              <td className="c">{l.qty}</td>
              <td className="r">{fmt(l.price)}</td>
              <td className="r">{fmt(l.qty * l.price)}</td>
            </tr>
          ))}
          <tr><td colSpan={4} className="tp-lh-tot-label">Total HTVA</td><td className="r">{fmt(SUB)}</td></tr>
          {showVat && <tr><td colSpan={4} className="tp-lh-tot-label">{VAT_LABEL}</td><td className="r">{fmt(tax)}</td></tr>}
          <tr className="tp-lh-grand"><td colSpan={4} className="tp-lh-tot-label">MONTANT TOTAL {showVat ? 'TTC' : ''}</td><td className="r">{fmt(total)}</td></tr>
        </tbody>
      </table>

      <p className="tp-lh-words">Arrêtée la présente facture à la somme de : <b>le montant en toutes lettres ({fmt(total)}) francs CFA.</b></p>

      <CertArea />

      <div className="tp-lh-bottom">
        <div className="tp-lh-terms">
          <div><b>Paiement</b> : {paymentTerms}, échéance le {inv.due}</div>
          <div><b>Livraison</b> : À convenir</div>
          {payLines.length > 0
            ? payLines.map(m => <div key={m.label}>{m.label} : {m.value}</div>)
            : <div>Contactez-nous pour les modalités de paiement.</div>}
          {cfg.showPaymentQr && <PayQr />}
        </div>
        {cfg.showSignature && (
          <div className="tp-lh-sign">
            <u>Le Responsable</u>
            <div className="tp-lh-sign-space" />
            <b>Nom du signataire</b>
          </div>
        )}
      </div>

      <div className="tp-lh-foot">
        <b>{biz.name}</b>
        {[addr, contact].filter(Boolean).length > 0 && <div>{[addr, contact].filter(Boolean).join(' · ')}</div>}
        {(compliance || bank) && <div>{[compliance, bank && `${bank.label} : ${bank.value}`].filter(Boolean).join(' · ')}</div>}
        {cfg.footer.trim() && <div>{cfg.footer.trim()}</div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------
export default function InvoicePaper({ config, biz, paymentMethods, paymentTerms, logo }: {
  config: PaperConfig;
  /** The organisation's details; an example business when it has no name yet. */
  biz?: BizInfo;
  /** The organisation's payment methods (Paramètres → Paiements). */
  paymentMethods?: PaymentMethodLine[];
  paymentTerms?: string;
  /** The organisation's logo, as a data: URL; its initials when omitted */
  logo?: string;
}) {
  const resolved = biz?.name ? biz : MOCK_BIZ;
  const showVat = chargesVat(resolved.taxRegime);
  const tax = vatOn(SUB, showVat);
  const data: PaperData = {
    biz: resolved, showVat, tax, total: SUB + tax,
    payLines: paymentMethods ?? (biz?.name ? [] : MOCK_PAYMENT),
    paymentTerms: paymentTerms || 'Net 14 jours',
    logo,
  };
  const band = paperBands(config);
  const paperStyle: React.CSSProperties = {
    '--acc': config.color,
    ...(band ? { '--band': band } : {}),
    fontFamily: config.fontFamily,
  } as React.CSSProperties;

  return (
    <PaperCtx.Provider value={data}>
      <div
        className="tp-paper"
        data-layout={config.layout}
        data-density={config.density}
        data-bands={band ? 'on' : undefined}
        style={paperStyle}
      >
        {config.layout === 'letterhead' && <LetterheadBody cfg={config} />}
        {config.layout === 'classic'  && <ClassicBody  cfg={config} />}
        {config.layout === 'band'     && <BandBody     cfg={config} />}
        {config.layout === 'minimal'  && <MinimalBody  cfg={config} />}
        {config.layout === 'sidebar'  && <SidebarBody  cfg={config} />}
        {config.layout === 'receipt'  && <ReceiptBody  cfg={config} />}
      </div>
    </PaperCtx.Provider>
  );
}
