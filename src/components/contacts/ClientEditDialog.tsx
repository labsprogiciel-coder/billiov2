// « Modifier le client » (from « ⋯ » on the record): the record's fields in a dialog over the page, like the payment
// and reminder dialogs. No figures here: the record's « Paiements » block carries them.

import { useId, useRef, useState } from 'react';
import Icon from '@/components/Icon';
import FiscalDivisionSelect from '@/components/FiscalDivisionSelect';
import { getFiscalIdLabel, OHADA_COUNTRY_NAMES } from '@/lib/ohada';
import { CLIENT_TYPES, clientTypeDef, type ClientType } from '@/lib/client-type';
import { useDialogFocus } from '@/lib/use-dialog-focus';
import { ifuHint } from '@/lib/client-edit';
import type { ClientStatus, NewClientForm } from '@/lib/schemas';
import './client-edit.css';

/** Type select (DGI client types); the IFU is required for PM and PC. */
export function ClientTypeSelect({ id, value, onChange, disabled }: { id?: string; value: ClientType; onChange: (t: ClientType) => void; disabled?: boolean }) {
  return (
    <select id={id} className="form-input" value={value} disabled={disabled} onChange={e => onChange(e.target.value as ClientType)}>
      {CLIENT_TYPES.filter(t => t.code !== 'CC').map(t => <option key={t.code} value={t.code}>{t.label}</option>)}
      {value === 'CC' && <option value="CC">{clientTypeDef('CC').label}</option>}
    </select>
  );
}

export default function ClientEditDialog({ name, initial, onSave, onClose }: {
  /** The client's name as saved, for the title. */
  name: string;
  initial: NewClientForm;
  /** Returns true when saved (the dialog then closes); an error is shown by the caller. */
  onSave: (form: NewClientForm) => Promise<boolean>;
  onClose: () => void;
}) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [form, setForm] = useState<NewClientForm>(initial);
  const [busy, setBusy] = useState(false);
  useDialogFocus(ref, { onClose, disabled: busy, initial: 'input' });
  const set = <K extends keyof NewClientForm>(k: K, v: NewClientForm[K]) => setForm(f => ({ ...f, [k]: v }));
  const text = (k: 'name' | 'contact' | 'email' | 'phone' | 'city', label: string, type = 'text') => (
    <div className="form-group">
      <label className="form-label" htmlFor={`${id}-${k}`}>{label}</label>
      <input
        id={`${id}-${k}`} className="form-input" type={type} value={form[k]} disabled={busy} required={k === 'name'}
        onChange={e => set(k, e.target.value)}
      />
    </div>
  );
  const optional = <span className="ce-optional">— optionnel</span>;

  return (
    <div className="inv-overlay" onClick={() => { if (!busy) onClose(); }}>
      <div
        ref={ref} className="inv-modal ce-dialog" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`}
        onClick={e => e.stopPropagation()}
      >
        <div className="inv-modal-head">
          <div className="inv-modal-title" id={`${id}-title`} title={`Modifier ${name}`}>
            <Icon name="edit" size={16} ariaHidden />
            <span className="ce-title">Modifier {name}</span>
          </div>
          <button type="button" className="btn btn-icon" onClick={onClose} disabled={busy} aria-label="Fermer"><Icon name="x" size={16} ariaHidden /></button>
        </div>
        <form
          className="ce-form"
          onSubmit={async e => {
            e.preventDefault();
            if (busy || !form.name.trim()) return;
            setBusy(true);
            const ok = await onSave(form);
            setBusy(false);
            if (ok) onClose();
          }}
        >
          <div className="inv-modal-body ce-body">
            {text('name', 'Raison sociale')}
            <div className="ce-grid">
              {text('contact', 'Contact principal')}
              {text('phone', 'Téléphone', 'tel')}
              {text('email', 'E-mail', 'email')}
              {text('city', 'Ville')}
              <div className="form-group">
                <label className="form-label" htmlFor={`${id}-country`}>Pays</label>
                <select id={`${id}-country`} className="form-input" value={form.country} disabled={busy} onChange={e => set('country', e.target.value)}>
                  {OHADA_COUNTRY_NAMES.map(c => <option key={c}>{c}</option>)}
                </select>
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor={`${id}-status`}>Statut</label>
                <select id={`${id}-status`} className="form-input" value={form.status} disabled={busy} onChange={e => set('status', e.target.value as ClientStatus)}>
                  <option value="active">Actif</option>
                  <option value="lead">Prospect</option>
                  <option value="inactive">Inactif</option>
                </select>
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor={`${id}-type`}>Type de client</label>
                <ClientTypeSelect id={`${id}-type`} value={form.clientType ?? 'PP'} disabled={busy} onChange={t => set('clientType', t)} />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor={`${id}-ifu`}>
                  {getFiscalIdLabel(form.country)} <span className="ce-optional">{ifuHint(form.clientType)}</span>
                </label>
                <input id={`${id}-ifu`} className="form-input" placeholder="00012345 B" value={form.ifu} disabled={busy} onChange={e => set('ifu', e.target.value)} />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor={`${id}-rccm`}>RCCM {optional}</label>
                <input id={`${id}-rccm`} className="form-input" placeholder="BF-OUA-2021-B-1234" value={form.rccm} disabled={busy} onChange={e => set('rccm', e.target.value)} />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor={`${id}-regime`}>Régime fiscal {optional}</label>
                <input id={`${id}-regime`} className="form-input" placeholder="RNI, RSI…" value={form.taxRegime} disabled={busy} onChange={e => set('taxRegime', e.target.value)} />
              </div>
            </div>
            <div className="form-group">
              <label className="form-label">Division fiscale {optional}</label>
              <FiscalDivisionSelect value={form.fiscalDivision} onChange={v => set('fiscalDivision', v)} />
            </div>
          </div>
          <div className="inv-modal-foot">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>Annuler</button>
            <button type="submit" className="btn btn-primary" disabled={busy || !form.name.trim()}>
              <Icon name="check" size={15} ariaHidden />{busy ? 'Enregistrement…' : 'Enregistrer'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
