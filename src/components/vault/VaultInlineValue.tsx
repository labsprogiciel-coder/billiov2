// A value of the Coffre's table read by the AI with a doubt (board « Coffre »): highlighted in its cell
// with « à vérifier », and corrected where it is: a click turns it into a field, Entrée saves,
// Échap puts it back as it was. A value the user may not change stays highlighted, not clickable.

import { useState, type KeyboardEvent } from 'react';

interface VaultInlineValueProps {
  /** As shown, e.g. « 45 500 F ». */
  display: string;
  /** What the field starts with: digits for an amount, YYYY-MM-DD for a date. */
  initial: string;
  input: 'amount' | 'date';
  /** Accessible name of the field, e.g. « Montant TTC de Reçu Total ». */
  label: string;
  editable: boolean;
  /** Why what was typed can't be taken, or null. */
  validate: (raw: string) => string | null;
  /** Saves; true when saved. */
  onSave: (raw: string) => Promise<boolean>;
}

export default function VaultInlineValue({ display, initial, input, label, editable, validate, onSave }: VaultInlineValueProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const cancel = () => { setEditing(false); setError(null); setDraft(initial); };
  const save = async () => {
    if (saving) return;
    const why = validate(draft);
    if (why) { setError(why); return; }
    setSaving(true);
    const ok = await onSave(draft);
    setSaving(false);
    if (ok) { setEditing(false); setError(null); }
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); void save(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
  };

  if (editing) {
    return (
      <span className="vault-inline editing">
        <input
          className="form-input vault-inline-input" autoFocus aria-label={label} aria-invalid={!!error || undefined}
          type={input === 'date' ? 'date' : 'text'} inputMode={input === 'amount' ? 'numeric' : undefined}
          value={draft} disabled={saving}
          onChange={e => { setDraft(e.target.value); setError(null); }} onKeyDown={onKey}
        />
        {error && <span className="vault-inline-err" role="alert">{error}</span>}
      </span>
    );
  }

  const body = <><span className="vault-inline-text">{display}</span><span className="vault-inline-tag">à vérifier</span></>;
  if (!editable) return <span className="vault-inline">{body}</span>;
  return (
    <button
      type="button" className="vault-inline"
      aria-label={`${label} : ${display}, lu avec un doute. Corriger`}
      title="Lu par l’IA avec un doute : cliquez pour corriger (Entrée = valider)"
      onClick={() => { setDraft(initial); setEditing(true); }}
    >
      {body}
    </button>
  );
}
