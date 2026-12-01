// Paramètres › Entreprise › « Logo et cachet » (PRO-252). Saved at once, no « Enregistrer ».
// Only administrators change them (the database checks it too). The stamp is never offered for
// download on its own: it is only drawn on issued invoices and credit notes that asked for it.

import { useRef, useState } from 'react';
import { useApp } from '@/context/AppContext';
import { usePermissions } from '@/lib/use-permissions';
import { useBrandingImage } from '@/lib/use-branding';
import { removeBranding, uploadBranding } from '@/lib/api/branding';
import { BRANDING_ACCEPT, BrandingError, brandingFileError, type BrandingKind } from '@/lib/branding';

const TEXT: Record<BrandingKind, { title: string; aside: string; hint: [string, string]; foot: string; alt: string; added: string; removed: string }> = {
  logo: {
    title: 'Logo', aside: 'Tous les membres le voient',
    hint: ['PNG, JPG ou SVG · 2 Mo max.', 'Fond transparent conseillé.'],
    foot: 'Sans logo, vos documents affichent les initiales de l’entreprise.',
    alt: 'Logo de l’entreprise', added: 'Logo enregistré', removed: 'Logo retiré',
  },
  stamp: {
    title: 'Cachet de l’entreprise', aside: 'Administrateurs seulement',
    hint: ['Photo ou scan du tampon.', 'Le fond blanc est retiré automatiquement.'],
    foot: 'Proposé à chaque émission de facture ou d’avoir.',
    alt: 'Cachet de l’entreprise', added: 'Cachet enregistré', removed: 'Cachet retiré',
  },
};

function BrandingTile({ kind }: { kind: BrandingKind }) {
  const { orgId, branding, setBranding, showToast } = useApp();
  const { managesOrg } = usePermissions();
  const path = kind === 'logo' ? branding.logoPath : branding.stampPath;
  const image = useBrandingImage(path);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const t = TEXT[kind];
  const key = kind === 'logo' ? 'logoPath' : 'stampPath';

  async function onFile(file: File | undefined) {
    if (input.current) input.current.value = '';
    if (!file || busy) return;
    const err = brandingFileError(file);
    if (err) { showToast(err, true); return; }
    setBusy(true);
    try {
      const newPath = await uploadBranding(orgId, kind, file);
      setBranding(b => ({ ...b, [key]: newPath }));
      showToast(t.added);
    } catch (e) {
      console.error('[uploadBranding]', e);
      showToast(e instanceof BrandingError ? e.message : 'L’image n’a pas pu être enregistrée. Réessayez.', true);
    } finally {
      setBusy(false);
    }
  }

  async function onRemove() {
    if (busy) return;
    setBusy(true);
    try {
      await removeBranding(orgId, kind);
      setBranding(b => ({ ...b, [key]: '' }));
      showToast(t.removed);
    } catch (e) {
      console.error('[removeBranding]', e);
      showToast('L’image n’a pas pu être retirée. Réessayez.', true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="brand-tile" aria-labelledby={`brand-${kind}-title`}>
      <div className="brand-tile-head">
        <h3 id={`brand-${kind}-title`}>{t.title}</h3>
        <span className={kind === 'stamp' ? 'brand-badge' : 'brand-aside'}>{t.aside}</span>
      </div>
      <div className="brand-tile-row">
        <div className={`brand-preview${kind === 'stamp' ? ' brand-preview-checker' : ''}`}>
          {image
            ? <img src={image} alt={t.alt} />
            : <span className="brand-empty">{path ? 'Chargement…' : kind === 'logo' ? 'Aucun logo' : 'Aucun cachet'}</span>}
        </div>
        <div className="brand-actions">
          <div className="brand-buttons">
            <button type="button" className="btn" onClick={() => input.current?.click()} disabled={!managesOrg || busy}>
              {busy ? 'Envoi…' : path ? 'Remplacer' : 'Importer'}
            </button>
            {path && <button type="button" className="btn brand-remove" onClick={() => void onRemove()} disabled={!managesOrg || busy}>Retirer</button>}
          </div>
          <div className="brand-hint">{t.hint[0]}<br />{t.hint[1]}</div>
          <input ref={input} type="file" accept={BRANDING_ACCEPT} hidden onChange={e => void onFile(e.target.files?.[0])} aria-label={`Choisir ${kind === 'logo' ? 'le logo' : 'le cachet'}`} />
        </div>
      </div>
      <div className="brand-foot">{t.foot}</div>
    </section>
  );
}

export function BrandingCard() {
  return (
    <div className="s-card" style={{ marginTop: 16 }}>
      <div className="s-card-head">
        <div className="s-card-title">Logo et cachet</div>
        <div className="s-card-desc">Le logo s’imprime en haut de vos documents. Le cachet s’imprime dans la zone « Le Responsable » des factures et avoirs émis, jamais sur les devis.</div>
      </div>
      <div className="s-card-body brand-grid">
        <BrandingTile kind="logo" />
        <BrandingTile kind="stamp" />
      </div>
    </div>
  );
}
