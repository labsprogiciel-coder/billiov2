// « Émettre la facture ? » / « Émettre l'avoir ? » with the company stamp checkbox (PRO-252).
// Shown only when the organisation has a stamp: without one, issuing goes straight on as before.
// The box is ticked every time; unticking it applies to this document only.

import { useEffect, useState } from 'react';
import Icon from '@/components/Icon';
import { useBrandingImage } from '@/lib/use-branding';

interface Props {
  kind: 'facture' | 'avoir';
  stampPath: string;
  client: string;
  /** The total, formatted */
  amount: string;
  issuer: string;
  onConfirm: (stamped: boolean) => void;
  onClose: () => void;
}

export default function IssueStampDialog({ kind, stampPath, client, amount, issuer, onConfirm, onClose }: Props) {
  const [stamped, setStamped] = useState(true);
  const stamp = useBrandingImage(stampPath);
  const invoice = kind === 'facture';

  useEffect(() => {
    const fn = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, [onClose]);

  return (
    <div className="inv-overlay" onClick={onClose}>
      <div className="inv-modal issue-modal" role="dialog" aria-modal="true" aria-labelledby="issue-modal-title" onClick={e => e.stopPropagation()}>
        <div className="inv-modal-head">
          <div className="inv-modal-title" id="issue-modal-title">{invoice ? 'Émettre la facture ?' : 'Émettre l’avoir ?'}</div>
          <button className="btn btn-icon" onClick={onClose} aria-label="Fermer"><Icon name="x" size={16} ariaHidden /></button>
        </div>
        <div className="inv-modal-body">
          <p className="issue-modal-lead">
            {invoice
              ? 'Elle recevra son numéro et ne pourra plus être modifiée. Une erreur se corrige ensuite par un avoir.'
              : 'Il recevra son numéro et ne pourra plus être modifié.'}
          </p>
          <dl className="issue-modal-facts">
            <dt>Client</dt><dd>{client}</dd>
            <dt>{invoice ? 'Montant' : 'Montant de l’avoir'}</dt><dd>{amount}</dd>
            <dt>{invoice ? 'Émise par' : 'Émis par'}</dt><dd>{issuer}</dd>
          </dl>
          <label className={`issue-stamp${stamped ? ' on' : ''}`}>
            <input type="checkbox" checked={stamped} onChange={e => setStamped(e.target.checked)} />
            <span className="issue-stamp-text">
              <strong>Apposer le cachet de l’entreprise</strong>
              <span>Il s’imprime dans la zone « Le Responsable », sur le PDF et à l’impression.</span>
            </span>
            <span className="issue-stamp-thumb" aria-hidden="true">{stamp ? <img src={stamp} alt="" /> : null}</span>
          </label>
          <p className="issue-modal-note">Cochée par défaut ; décochez-la pour ce document seulement.</p>
        </div>
        <div className="inv-modal-foot">
          <button className="btn" onClick={onClose}>Annuler</button>
          <button className="btn btn-primary" onClick={() => onConfirm(stamped)}>{invoice ? 'Émettre la facture' : 'Émettre l’avoir'}</button>
        </div>
      </div>
    </div>
  );
}
