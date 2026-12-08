// The « Pièces KYB » of a client record (PRO-176): the state of the client's KYB pieces on one line (how many were
// received, to check, missing), with « Vérifier », « Demander » and the list of the pieces and their actions. The values
// read on them are shown with the record's own (src/components/contacts/ClientIdentity.tsx); this file also holds the
// small editor of a value read with a doubt (ValueEditor), shared with it.

import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { useNavigate } from 'react-router-dom';
import Icon from '@/components/Icon';
import SendDocumentDialog from '@/components/SendDocumentDialog';
import StatusPill from '@/components/sales/StatusPill';
import { KYB_ACCEPT, kybFileError } from '@/lib/api/client-documents';
import {
  KYB_DATE_KEYS, addMonths, kybItems, kybRequestMessage, kybStateLabel, kybSummary, kybValueLabel, documentsToRequest,
  type ClientDocument, type KybFieldKey, type KybItem, type KybState, type KybValue,
} from '@/lib/kyb';
import { kybDraftValue, kybMissingLine, kybReadingLine, kybReadingNote, kybRereadable } from '@/lib/kyb-panel';
import type { ClientDocumentsApi } from '@/lib/use-client-documents';
import type { ClientType } from '@/lib/client-type';
import type { StatusTone } from '@/lib/sales-tables';
import { todayISO } from '@/lib/invoice-status';
import { contactValue } from '@/lib/share-links';
import RecordLines from '@/components/contacts/RecordLines';
import { KYB_LINES_AT, plural } from '@/lib/record-lines';
import { useDialogFocus } from '@/lib/use-dialog-focus';
import { fmtDate } from '@/data';

export interface KybPermissions { write: boolean; check: boolean; remove: boolean }

const STATE_TONE: Record<KybState, StatusTone> = {
  verified: 'paid', expiring: 'partial', 'to-check': 'wait', expired: 'late', rejected: 'late', missing: 'muted',
};

export default function KybPieces({ client, type, docs, api, can, orgName, coffreUrl }: {
  client: { code: string; name: string; email?: string; phone?: string };
  type: ClientType;
  docs: ClientDocument[];
  api: ClientDocumentsApi;
  can: KybPermissions;
  orgName: string;
  /** The Coffre filtered on this client, when the user may open it. */
  coffreUrl?: string;
}) {
  const navigate = useNavigate();
  const items = kybItems(type, docs, todayISO());
  const summary = kybSummary(items);
  const [uploading, setUploading] = useState<{ docKey?: string; datesOnly?: boolean } | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [rereading, setRereading] = useState(false);
  const listId = useId();
  const toRequest = documentsToRequest(items);
  const missing = kybMissingLine(items);
  const stored = items.filter(i => i.stored);
  const toCheck = items.filter(i => i.state === 'to-check');

  if (items.length === 0) {
    return (
      <section className="cr-section">
        <h3>Pièces KYB</h3>
        <p className="dt-muted">Aucun document demandé pour un client comptant.</p>
      </section>
    );
  }

  const rereadable = kybRereadable(items, api.readingLive);
  // One line: a single missing piece is named, several are counted (their names on hover and in « Demander (n) »)
  const status = [
    ...(summary.complete ? ['Dossier complet'] : []),
    ...(summary.toCheck ? [`${summary.toCheck} à vérifier`] : []),
    ...(missing.missing.length === 1 ? [`Manquante : ${missing.missing[0]}`] : []),
    ...(missing.missing.length > 1 ? [plural(missing.missing.length, 'manquante')] : []),
    ...(missing.expiring.length === 1 ? [`Bientôt expirée : ${missing.expiring[0]}`] : []),
    ...(missing.expiring.length > 1 ? [`${plural(missing.expiring.length, 'bientôt expirée', 'bientôt expirées')}`] : []),
    // A reading under way or to start again shows without opening the list
    ...kybReadingLine(items, api.readingLive),
  ];
  const statusTitle = [
    `${stored.length} sur ${items.length}`,
    ...(summary.complete ? ['Dossier complet'] : []),
    ...(summary.toCheck ? [`${summary.toCheck} à vérifier`] : []),
    ...(missing.missing.length ? [`${missing.missing.length > 1 ? 'Manquantes' : 'Manquante'} : ${missing.missing.join(', ')}`] : []),
    ...(missing.expiring.length ? [`${missing.expiring.length > 1 ? 'Bientôt expirées' : 'Bientôt expirée'} : ${missing.expiring.join(', ')}`] : []),
    ...kybReadingLine(items, api.readingLive),
  ].join(' · ');

  return (
    <section className="cr-section kyb">
      <div className="kyb-head">
        <h3>Pièces KYB</h3>
        {can.write && (
          <button type="button" className="btn btn-sm" onClick={() => setUploading({})}>
            <Icon name="plus" size={13} ariaHidden />Ajouter
          </button>
        )}
      </div>
      <RecordLines lines={api.lines} clientCode={client.code} where={KYB_LINES_AT} />
      <p className={`kyb-status${summary.needsAttention ? ' attention' : ''}`}>
        <span className="kyb-status-text" title={statusTitle}>
          <b title={`${stored.length} pièce${stored.length > 1 ? 's' : ''} reçue${stored.length > 1 ? 's' : ''} sur ${items.length} demandée${items.length > 1 ? 's' : ''}`}>
            {stored.length} sur {items.length}
          </b>
          {status.map(s => <span key={s}> · {s}</span>)}
          {missing.missing.length > 1 && <span className="sr-only"> : {missing.missing.join(', ')}</span>}
        </span>
        {can.write && rereadable.length > 0 && (
          <>
            {' '}
            <button
              type="button" className="kyb-reread" disabled={rereading}
              aria-label={`Relancer la lecture : ${items.filter(i => i.stored && rereadable.includes(i.stored)).map(i => i.doc.label).join(', ')}`}
              onClick={() => {
                setRereading(true);
                void Promise.all(rereadable.map(d => api.reread(d))).finally(() => setRereading(false));
              }}
            >
              Relancer
            </button>
          </>
        )}
      </p>
      {((can.check && toCheck.length > 0) || (can.write && toRequest.length > 0) || stored.length > 0) && (
        <div className="kyb-buttons">
          {can.check && toCheck.length > 0 && (
            <PiecesMenu
              title="pièces à vérifier" trigger={`Vérifier (${toCheck.length})`} pieces={toCheck} can={can} api={api}
              onReplace={item => setUploading({ docKey: item.doc.key })}
              onDates={item => setUploading({ docKey: item.doc.key, datesOnly: true })}
            />
          )}
          {can.write && toRequest.length > 0 && (
            <button type="button" className="btn btn-sm" onClick={() => setRequesting(true)}>
              <Icon name="send" size={13} ariaHidden />Demander ({toRequest.length})
            </button>
          )}
          {stored.length > 0 && (
            <button type="button" className="kyb-link" aria-expanded={listOpen} aria-controls={listId} onClick={() => setListOpen(o => !o)}>
              {listOpen ? 'Masquer les pièces' : stored.length > 1 ? `Voir les ${stored.length} pièces` : 'Voir la pièce'}
            </button>
          )}
        </div>
      )}
      {listOpen && stored.length > 0 && (
        <div id={listId} className="kyb-pieces">
          <ul className="kyb-piece-list">
            {stored.map(item => {
              const note = kybReadingNote(item, api.readingLive);
              const sub = note?.text ?? (item.validUntil ? `jusqu’au ${kybValueLabel('valid_until', item.validUntil)}` : '');
              return (
                <li key={item.doc.key} className="kyb-piece">
                  <span className="kyb-piece-name" title={item.stored!.fileName}>{item.doc.label}</span>
                  <StatusPill label={kybStateLabel(item)} tone={STATE_TONE[item.state]} />
                  <PiecesMenu
                    title={item.doc.label} pieces={[item]} can={can} api={api}
                    rereadable={!!note?.rereadable}
                    onReplace={i => setUploading({ docKey: i.doc.key })}
                    onDates={i => setUploading({ docKey: i.doc.key, datesOnly: true })}
                  />
                  {sub && <span className={`kyb-piece-sub${note?.rereadable ? ' attention' : ''}`}>{sub}</span>}
                </li>
              );
            })}
          </ul>
          {coffreUrl && (
            <a
              className="kyb-link" href={coffreUrl}
              onClick={e => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                e.preventDefault();
                navigate(coffreUrl);
              }}
            >
              Voir dans le Coffre
            </a>
          )}
        </div>
      )}

      {uploading && (
        <KybUploadDialog
          items={items}
          docKey={uploading.docKey}
          datesOnly={uploading.datesOnly}
          onClose={() => setUploading(null)}
          onSave={async ({ docKey, file, issuedOn, expiresOn }) => {
            const s = items.find(i => i.doc.key === docKey)?.stored;
            const ok = uploading.datesOnly && s
              ? await api.setDates(s, { issuedOn, expiresOn })
              : file ? await api.upload({ clientCode: client.code, docType: docKey, file, issuedOn, expiresOn }) : false;
            if (ok) setUploading(null);
          }}
        />
      )}
      {requesting && (
        <SendDocumentDialog
          title="Demander les pièces"
          recipientName={client.name}
          email={contactValue(client.email)}
          phone={contactValue(client.phone)}
          subject={`Documents pour votre dossier client – ${orgName}`}
          message={kybRequestMessage(client.name, orgName, items)}
          onSent={() => {}}
          onClose={() => setRequesting(false)}
        />
      )}
    </section>
  );
}

const DATE_KEYS = KYB_DATE_KEYS as readonly string[];

/**
 * A popover's keyboard and pointer rules: focus goes to its first `first` on opening; Escape closes it and gives the
 * focus back (« escape »); a click or focus outside `outsideRef` closes it where the user went (« away »).
 */
function usePopover(
  outsideRef: RefObject<HTMLElement | null>,
  popRef: RefObject<HTMLElement | null>,
  open: boolean,
  onClose: (how: 'escape' | 'away') => void,
  first: string,
) {
  const latest = useRef(onClose);
  useEffect(() => { latest.current = onClose; });
  useEffect(() => {
    if (!open) return;
    popRef.current?.querySelector<HTMLElement>(first)?.focus();
    const away = (e: Event) => { if (outsideRef.current && !outsideRef.current.contains(e.target as Node)) latest.current('away'); };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      latest.current('escape');
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('focusin', away);
    const root = outsideRef.current;
    root?.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('focusin', away);
      root?.removeEventListener('keydown', key);
    };
  }, [open, outsideRef, popRef, first]);
}

/** A value read with a doubt, for its editor. */
export interface KybDoubtField { doc: ClientDocument; key: KybFieldKey; label: string }

/** The small editor of a value to check: see the piece, confirm the value or correct it. */
export function ValueEditor({ id, field, api, writable, outsideRef, onClose, where }: {
  id: string;
  /** The spot of the record the « Annuler » line of a confirmation or a correction shows on. */
  where?: string;
  field: KybDoubtField;
  api: ClientDocumentsApi;
  writable: boolean;
  /** The value and its editor: a click there does not count as outside. */
  outsideRef: RefObject<HTMLElement | null>;
  onClose: (how: 'escape' | 'away' | 'done') => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // The file the user is reviewing, as it was when the editor opened: a correction is sent for that file only, so a
  // draft can never land on a replacement (the database refuses it with kyb_file_changed)
  const [reviewed] = useState(field.doc);
  const current = reviewed.readValues[field.key] ?? null;
  const [fixing, setFixing] = useState(false);
  const [draft, setDraft] = useState(current === null ? '' : String(current));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  usePopover(outsideRef, ref, true, how => { if (!busy) onClose(how); }, 'button');
  // The file was replaced while the editor was open: close it, the user reviews the new file
  const replaced = field.doc.id !== reviewed.id || field.doc.filePath !== reviewed.filePath;
  const latestClose = useRef(onClose);
  useEffect(() => { latestClose.current = onClose; });
  useEffect(() => { if (replaced && !busy) latestClose.current('away'); }, [replaced, busy]);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (fixing) inputRef.current?.focus(); }, [fixing]);

  const save = async (value: KybValue) => {
    setBusy(true);
    const ok = await api.correct(reviewed, field.key, value, where);
    setBusy(false);
    if (ok) onClose('done');
  };
  const submit = () => {
    const v = kybDraftValue(field.key, draft);
    if (v === undefined) {
      setError(field.key === 'bank_name'
        ? 'Indiquez seulement le nom de la banque, sans numéro de compte.'
        : 'Indiquez seulement les 4 derniers chiffres du compte.');
      return;
    }
    setError(null);
    void save(v);
  };
  const isDate = DATE_KEYS.includes(field.key);
  const numeric = field.key === 'capital' || field.key === 'account_last4';

  return (
    <div ref={ref} id={id} className="kyb-pop" role="dialog" aria-label={`${field.label} : à vérifier`}>
      {fixing ? (
        <form
          className="kyb-pop-form"
          onSubmit={e => { e.preventDefault(); if (!busy) submit(); }}
        >
          <label className="kyb-pop-label" htmlFor={`${id}-in`}>{field.label}</label>
          <input
            ref={inputRef} id={`${id}-in`} className="form-input" disabled={busy}
            type={isDate ? 'date' : 'text'} inputMode={numeric ? 'numeric' : undefined}
            value={draft} onChange={e => { setDraft(e.target.value); setError(null); }}
            aria-invalid={error ? true : undefined}
          />
          {field.key === 'account_last4' && <p className="form-hint">Les 4 derniers chiffres seulement.</p>}
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="kyb-pop-actions">
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? 'Enregistrement…' : 'Enregistrer'}</button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setFixing(false)}>Annuler</button>
          </div>
        </form>
      ) : (
        <>
          <p className="kyb-pop-note">Lu avec un doute : comparez avec la pièce.</p>
          <div className="kyb-pop-actions">
            <button type="button" className="btn btn-sm" onClick={() => { void api.open(field.doc); }}>
              <Icon name="eye" size={13} ariaHidden />Voir la pièce
            </button>
            {writable && (
              <>
                <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => { void save(current); }}>Confirmer</button>
                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setFixing(true)}>Corriger</button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * A menu of piece actions: « Vérifier (n) » over the pieces to check, or « ⋯ » on one piece of the list. Per piece:
 * see it, check it, replace it, fix its dates, read it again (when its reading failed or never ran), delete it.
 */
function PiecesMenu({ title, trigger, pieces, rereadable, can, api, onReplace, onDates }: {
  title: string;
  /** The button's text; « ⋯ » when left out. */
  trigger?: string;
  pieces: KybItem[];
  /** The reading of the piece failed, stopped or never started. */
  rereadable?: boolean;
  can: KybPermissions;
  api: ClientDocumentsApi;
  onReplace: (item: KybItem) => void;
  onDates: (item: KybItem) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  usePopover(rootRef, rootRef, open, how => { setOpen(false); if (how === 'escape') btnRef.current?.focus(); }, '[role="menuitem"]');
  const label = `Pièces : ${title}`;

  const entries = (item: KybItem) => {
    const s = item.stored!;
    const out: { label: string; danger?: boolean; run: () => void }[] = [{ label: 'Voir la pièce', run: () => { void api.open(s); } }];
    if (can.check && s.status !== 'verified') out.push({ label: 'Marquer vérifiée', run: () => { void api.setStatus(s, 'verified'); } });
    if (can.check && s.status !== 'rejected') out.push({ label: 'Refuser', run: () => { void api.setStatus(s, 'rejected'); } });
    if (can.check && s.status !== 'pending') out.push({ label: 'Remettre à vérifier', run: () => { void api.setStatus(s, 'pending'); } });
    if (can.write && rereadable) out.push({ label: 'Relancer la lecture', run: () => { void api.reread(s); } });
    if (can.write) out.push({ label: 'Remplacer le fichier', run: () => onReplace(item) });
    if (can.write) out.push({ label: 'Modifier les dates', run: () => onDates(item) });
    if (can.remove) {
      // At once: its green line in « Pièces KYB » offers « Annuler » for 8 s before the file is deleted
      out.push({ label: 'Supprimer', danger: true, run: () => { void api.remove(s); } });
    }
    return out;
  };

  // A menu: arrows, Home and End move among its items (out of the Tab order); Tab leaves it, from its button
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key === 'Tab') { setOpen(false); btnRef.current?.focus(); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const list = Array.from(rootRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const i = list.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1
      : e.key === 'ArrowDown' ? (i + 1) % list.length : (i - 1 + list.length) % list.length;
    list[next]?.focus();
  };

  return (
    <div className="dt-menu-root kyb-menu-root" ref={rootRef}>
      <button
        ref={btnRef} type="button" className={trigger ? 'btn btn-sm' : 'dt-more-btn kyb-more'}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        aria-label={trigger ? undefined : `Actions : ${title}`} onClick={() => setOpen(o => !o)}
      >
        {trigger ?? <Icon name="dots" size={15} ariaHidden />}
      </button>
      {open && (
        <div id={menuId} className="dt-menu kyb-menu" role="menu" aria-label={label} onKeyDown={onKey}>
          {pieces.map(item => (
            <div key={item.doc.key} role="group" aria-label={item.doc.label} className="kyb-menu-group">
              {pieces.length > 1 && <span className="kyb-menu-title" aria-hidden="true">{item.doc.label}</span>}
              {entries(item).map(it => (
                <button
                  key={it.label} type="button" role="menuitem" tabIndex={-1} className={`dt-mi${it.danger ? ' danger' : ''}`}
                  onClick={() => { setOpen(false); btnRef.current?.focus(); it.run(); }}
                >
                  {it.label}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Add a piece (its type chosen among the client's), replace one (the same type again), or fix its dates. */
function KybUploadDialog({ items, docKey, datesOnly, onSave, onClose }: {
  items: KybItem[];
  /** The piece, when it is known (« Remplacer », « Modifier les dates »). */
  docKey?: string;
  datesOnly?: boolean;
  onSave: (v: { docKey: string; file?: File; issuedOn?: string; expiresOn?: string }) => Promise<void>;
  onClose: () => void;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  // By default, the first piece still to provide
  const [key, setKey] = useState(() => docKey
    ?? items.find(i => i.state === 'missing' || i.state === 'rejected' || i.state === 'expired')?.doc.key
    ?? items[0]!.doc.key);
  const item = items.find(i => i.doc.key === key) ?? items[0]!;
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [issuedOn, setIssuedOn] = useState(datesOnly ? item.stored?.issuedOn ?? '' : '');
  const [expiresOn, setExpiresOn] = useState(datesOnly ? item.stored?.expiresOn ?? '' : '');
  const [busy, setBusy] = useState(false);
  const months = item.doc.validityMonths;
  const computed = !expiresOn && months && issuedOn ? addMonths(issuedOn, months) : null;
  const datesWrong = !!issuedOn && !!expiresOn && expiresOn < issuedOn;

  useDialogFocus(dialogRef, { onClose, disabled: busy, initial: docKey ? 'input' : 'select' });

  const canSave = !busy && !datesWrong && (datesOnly || (!!file && !fileError));
  const title = datesOnly ? `Dates : ${item.doc.label}` : docKey ? `Remplacer : ${item.doc.label}` : 'Ajouter une pièce';

  return (
    <div className="inv-overlay" onClick={() => { if (!busy) onClose(); }}>
      <div ref={dialogRef} className="inv-modal owner-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={e => e.stopPropagation()}>
        <div className="inv-modal-head">
          <div className="inv-modal-title" id={titleId}>{title}</div>
          <button type="button" className="btn btn-icon" onClick={onClose} disabled={busy} aria-label="Fermer"><Icon name="x" size={16} ariaHidden /></button>
        </div>
        <form className="inv-modal-body kyb-form" onSubmit={async e => {
          e.preventDefault();
          if (!canSave) return;
          setBusy(true);
          await onSave({ docKey: key, file: file ?? undefined, issuedOn: issuedOn || undefined, expiresOn: expiresOn || computed || undefined });
          setBusy(false);
        }}>
          {!docKey && (
            <div className="form-group">
              <label className="form-label" htmlFor={`${titleId}-type`}>Pièce</label>
              <select id={`${titleId}-type`} className="form-input" value={key} disabled={busy} onChange={e => setKey(e.target.value)}>
                {items.map(i => (
                  <option key={i.doc.key} value={i.doc.key}>{i.doc.label}{i.stored ? ' (remplace l’actuelle)' : ''}</option>
                ))}
              </select>
            </div>
          )}
          {!datesOnly && (
            <div className="form-group">
              <label className="form-label" htmlFor={`${titleId}-file`}>Fichier (PDF, JPG ou PNG, 10 Mo max.)</label>
              <input id={`${titleId}-file`} type="file" accept={KYB_ACCEPT} className="form-input" disabled={busy} onChange={e => {
                const f = e.target.files?.[0] ?? null;
                setFile(f); setFileError(f ? kybFileError(f) : null);
              }} />
              {fileError && <p className="form-error" role="alert">{fileError}</p>}
              {item.stored && <p className="form-hint">Le nouveau fichier remplace l’actuel, sera lu par l’IA et devra être vérifié.</p>}
            </div>
          )}
          <div className="kyb-dates">
            <div className="form-group">
              <label className="form-label" htmlFor={`${titleId}-issued`}>Date de délivrance</label>
              <input id={`${titleId}-issued`} type="date" className="form-input" value={issuedOn} max={todayISO()} disabled={busy} onChange={e => setIssuedOn(e.target.value)} />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor={`${titleId}-expires`}>Date d’expiration</label>
              <input id={`${titleId}-expires`} type="date" className="form-input" value={expiresOn} min={issuedOn || undefined} disabled={busy} onChange={e => setExpiresOn(e.target.value)} />
            </div>
          </div>
          {datesWrong && <p className="form-error" role="alert">L’expiration doit suivre la délivrance.</p>}
          {months && <p className="form-hint">Valable {months} mois après sa délivrance{computed ? ` : jusqu’au ${fmtDate(computed)}` : ''}, sauf date d’expiration indiquée.</p>}
          <div className="inv-modal-foot kyb-foot">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>Annuler</button>
            <button type="submit" className="btn btn-primary" disabled={!canSave}>{busy ? 'Envoi…' : datesOnly ? 'Enregistrer' : 'Ajouter le document'}</button>
          </div>
        </form>
      </div>
    </div>
  );
}

