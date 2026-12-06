// One value read on a Coffre document (PRO-193). Read by the model it wears the violet AI style and a « Lu par l'IA » pill; a click turns it
// into a field to correct (Enter saves, Escape cancels). A corrected value shows plain, with who corrected it.

import { useState } from 'react';
import Icon from '@/components/Icon';
import { DOC_KINDS, DOC_KIND_LABEL, type FieldMeta } from '@/lib/vault';

interface ReadFieldProps {
  label: string;
  /** The value as shown; empty when nothing was read. */
  display: string;
  state: 'ocr' | 'ocr-check' | 'user' | 'empty';
  meta?: FieldMeta;
  /** The value as the input starts (YYYY-MM-DD for a date, digits for an amount, a code for the kind). */
  initial: string;
  input: 'text' | 'date' | 'amount' | 'kind';
  editable: boolean;
  onSave: (raw: string) => Promise<boolean>;
}

export default function ReadField({ label, display, state, meta, initial, input, editable, onSave }: ReadFieldProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const ai = state === 'ocr' || state === 'ocr-check';

  const start = () => { setDraft(initial); setEditing(true); };
  const save = async () => {
    if (saving) return;
    if (draft.trim() === initial.trim()) { setEditing(false); return; }
    setSaving(true);
    const ok = await onSave(draft);
    setSaving(false);
    if (ok) setEditing(false);
  };
  // Enter saves from the input; Escape cancels from anywhere in the block (buttons included), never closing the drawer
  const enter = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') { e.preventDefault(); void save(); }
  };
  const escape = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEditing(false); }
  };

  if (editing) {
    return (
      <div className="vault-field editing" onKeyDown={escape}>
        <span className="vault-field-label">{label}</span>
        {input === 'kind' ? (
          <select className="form-input" autoFocus value={draft} onChange={e => setDraft(e.target.value)} onKeyDown={enter} aria-label={label}>
            {DOC_KINDS.map(k => <option key={k} value={k}>{DOC_KIND_LABEL[k]}</option>)}
          </select>
        ) : (
          <input
            className="form-input" autoFocus aria-label={label}
            type={input === 'date' ? 'date' : 'text'}
            inputMode={input === 'amount' ? 'numeric' : undefined}
            value={draft} onChange={e => setDraft(e.target.value)} onKeyDown={enter}
          />
        )}
        <div className="vault-field-actions">
          <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={saving}>{saving ? 'Enregistrement…' : 'Enregistrer'}</button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(false)} disabled={saving}>Annuler</button>
        </div>
      </div>
    );
  }

  // The pill shares the label row so the value keeps the field's full width (the drawer cells are narrow)
  const body = (
    <>
      <span className="vault-field-head">
        <span className="vault-field-label">{label}</span>
        {ai && (
          <span className="vault-ai-pill">
            <Icon name="sparkles" size={12} ariaHidden />
            Lu par l'IA
          </span>
        )}
      </span>
      <span className="vault-field-value">
        {display ? <span className="vault-field-text">{display}</span> : <span className="dt-muted">—</span>}
        {state === 'ocr-check' && <span className="vault-check">à vérifier</span>}
      </span>
      {state === 'user' && meta?.source === 'user' && meta.by_name && (
        <span className="vault-field-note">corrigé par {meta.by_name}</span>
      )}
    </>
  );
  const cls = `vault-field${ai ? ' ai-value' : ''}${state === 'ocr-check' ? ' check' : ''}`;
  return editable ? (
    <button type="button" className={cls} onClick={start} title={ai ? 'Lu automatiquement : cliquez pour corriger' : 'Cliquez pour corriger'}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}
