// The « Dossier KYB » of a client record (PRO-176): the information read by the AI on the client's KYB pieces,
// grouped by theme (src/lib/kyb-panel.ts), not the files (they live in the Coffre). Each group folds to a one-line
// summary; a value to check opens a small editor to confirm or correct it; the pieces are checked from the
// group's source line. Collapsible; the section opens by itself when something needs doing.

import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { useNavigate } from 'react-router-dom';
import Icon from '@/components/Icon';
import SendDocumentDialog from '@/components/SendDocumentDialog';
import { KYB_ACCEPT, kybFileError } from '@/lib/api/client-documents';
import {
  KYB_DATE_KEYS, addMonths, kybRequestMessage, kybSummary, kybSummaryLabel, documentsToRequest,
  type ClientDocument, type KybItem, type KybValue,
} from '@/lib/kyb';
import {
  kybDraftValue, kybGroupOpen, kybMissingLine, kybPanel, loadKybGroupChoices, saveKybGroupChoices,
  type KybPanelGroup, type KybPanelRow,
} from '@/lib/kyb-panel';
import type { ClientDocumentsApi } from '@/lib/use-client-documents';
import type { ClientType } from '@/lib/client-type';
import { todayISO } from '@/lib/invoice-status';
import { contactValue } from '@/lib/share-links';
import { useDialogFocus } from '@/lib/use-dialog-focus';
import { fmtDate } from '@/data';

export interface KybPermissions { write: boolean; check: boolean; remove: boolean }

const browserStorage = (): Storage | undefined => {
  try { return typeof window === 'undefined' ? undefined : window.localStorage; } catch { return undefined; }
};

export default function KybSection({ client, type, docs, api, can, orgName, coffreUrl }: {
  client: { code: string; name: string; email?: string; phone?: string; ifu?: string; rccm?: string };
  type: ClientType;
  docs: ClientDocument[];
  api: ClientDocumentsApi;
  can: KybPermissions;
  orgName: string;
  /** The Coffre filtered on this client, when the user may open it. */
  coffreUrl?: string;
}) {
  const navigate = useNavigate();
  const today = todayISO();
  const { items, groups } = kybPanel(type, docs, { ifu: client.ifu, rccm: client.rccm }, today, api.readingLive);
  const summary = kybSummary(items);
  // Something needs doing: a piece (to check, expired, missing), a value read to check, or a difference with the record
  const valuesToCheck = groups.some(g => g.key !== 'ecart' && g.attention);
  const ecart = groups.some(g => g.key === 'ecart');
  const attention = summary.needsAttention || valuesToCheck || ecart;
  const stateLine = [
    summary.complete ? 'Dossier complet' : kybSummaryLabel(summary),
    ...(valuesToCheck && !summary.needsAttention ? ['informations à vérifier'] : []),
    ...(ecart ? ['écart avec la fiche'] : []),
  ].join(' · ');
  // Opens by itself when something needs doing (per client)
  const [open, setOpen] = useState(attention);
  const [shownFor, setShownFor] = useState(client.code);
  if (shownFor !== client.code) { setShownFor(client.code); setOpen(attention); }
  const [choices, setChoices] = useState(() => loadKybGroupChoices(browserStorage()));
  const [uploading, setUploading] = useState<{ docKey?: string; datesOnly?: boolean } | null>(null);
  const [requesting, setRequesting] = useState(false);
  const bodyId = useId();
  const toRequest = documentsToRequest(items);
  const missing = kybMissingLine(items);

  const toggleGroup = (g: KybPanelGroup) => {
    const next = { ...choices, [g.key]: !kybGroupOpen(g, choices) };
    setChoices(next);
    saveKybGroupChoices(browserStorage(), next);
  };

  if (items.length === 0) {
    return (
      <section className="cr-section">
        <h3>Dossier KYB</h3>
        <p className="dt-muted">Aucun document demandé pour un client comptant.</p>
      </section>
    );
  }

  const aiOn = groups.findIndex(g => g.key !== 'ecart' && g.rows.length > 0);

  return (
    <section className="cr-section kyb">
      <div className="kyb-head">
        <h3>
          <button type="button" className="cr-toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(o => !o)}>
            <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} ariaHidden />
            Dossier KYB
          </button>
        </h3>
        {can.write && (
          <button type="button" className="btn btn-sm" onClick={() => setUploading({})}>
            <Icon name="plus" size={13} ariaHidden />Ajouter une pièce
          </button>
        )}
      </div>
      {!open && (
        <p className={`kyb-state${attention ? ' attention' : ''}`}>{stateLine}</p>
      )}
      {open && (
        <div id={bodyId} className="kyb-body">
          {groups.map((g, i) => (
            <KybGroup
              key={g.key}
              group={g}
              open={kybGroupOpen(g, choices)}
              ai={i === aiOn}
              can={can}
              api={api}
              onToggle={() => toggleGroup(g)}
              onReplace={item => setUploading({ docKey: item.doc.key })}
              onDates={item => setUploading({ docKey: item.doc.key, datesOnly: true })}
            />
          ))}

          {(missing.missing.length > 0 || missing.expiring.length > 0 || (can.write && toRequest.length > 0) || coffreUrl) && (
            <div className="kyb-foot-block">
              {missing.missing.length > 0 && (
                <p className="kyb-missing"><b>{missing.missing.length > 1 ? 'Manquantes' : 'Manquante'} :</b> {missing.missing.join(', ')}</p>
              )}
              {missing.expiring.length > 0 && (
                <p className="kyb-missing"><b>Bientôt expirée{missing.expiring.length > 1 ? 's' : ''} :</b> {missing.expiring.join(', ')}</p>
              )}
              {((can.write && toRequest.length > 0) || coffreUrl) && (
                <div className="kyb-buttons">
                  {can.write && toRequest.length > 0 && (
                    <button type="button" className="btn btn-sm" onClick={() => setRequesting(true)}>
                      <Icon name="send" size={13} ariaHidden />Demander les pièces ({toRequest.length})
                    </button>
                  )}
                  {coffreUrl && (
                    <a
                      className="btn btn-sm" href={coffreUrl}
                      onClick={e => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                        e.preventDefault();
                        navigate(coffreUrl);
                      }}
                    >
                      <Icon name="arrow-up-right" size={13} ariaHidden />Voir dans le Coffre
                    </a>
                  )}
                </div>
              )}
            </div>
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
            const stored = items.find(i => i.doc.key === docKey)?.stored;
            const ok = uploading.datesOnly && stored
              ? await api.setDates(stored, { issuedOn, expiresOn })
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

function KybGroup({ group, open, ai, can, api, onToggle, onReplace, onDates }: {
  group: KybPanelGroup;
  open: boolean;
  /** Carries the « Lu par l’IA » pill (once per section). */
  ai: boolean;
  can: KybPermissions;
  api: ClientDocumentsApi;
  onToggle: () => void;
  onReplace: (item: KybItem) => void;
  onDates: (item: KybItem) => void;
}) {
  const bodyId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const rereadable = group.source.filter(p => p.rereadable).flatMap(p => p.items);
  const toCheck = can.check && group.pieces.some(i => i.state === 'to-check');

  return (
    <div className={`kyb-group${group.key === 'ecart' ? ' ecart' : ''}`}>
      <div className="kyb-group-head">
        <button ref={toggleRef} type="button" className="kyb-group-toggle" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={13} ariaHidden />
          {group.key === 'ecart' && <Icon name="alert-triangle" size={13} ariaHidden className="kyb-warn-ico" />}
          {group.title}
        </button>
        {ai && (
          <span className="vault-ai-pill">
            <Icon name="sparkles" size={12} ariaHidden />
            Lu par l’IA
          </span>
        )}
      </div>
      {!open && (
        <p className="kyb-group-summary" title={group.attention ? `${group.summary} · à vérifier` : group.summary}>
          {group.attention && group.key !== 'ecart' && <span className="kyb-group-flag">À vérifier · </span>}
          {group.summary}
        </p>
      )}
      <div id={bodyId} className="kyb-group-body" hidden={!open}>
        {group.rows.length > 0 && (
          <dl className="kyb-rows">
            {group.rows.map(r => (
              <KybRowView
                key={r.id}
                row={r}
                editing={editing === r.id}
                onEdit={() => setEditing(r.id)}
                onDone={() => setEditing(null)}
                onSaved={() => toggleRef.current?.focus()}
                api={api}
                writable={can.write}
              />
            ))}
          </dl>
        )}
        <div className="kyb-source">
          <span className="kyb-source-text">{group.sourceText}</span>
          {can.write && rereadable.length > 0 && (
            <button type="button" className="kyb-link" onClick={() => { for (const i of rereadable) if (i.stored) void api.reread(i.stored); }}>
              Relancer
            </button>
          )}
          {group.pieces.length > 0 && (
            <PiecesMenu
              title={group.title}
              pieces={group.pieces}
              highlight={toCheck}
              can={can}
              api={api}
              onReplace={onReplace}
              onDates={onDates}
            />
          )}
        </div>
      </div>
    </div>
  );
}

const DATE_KEYS = KYB_DATE_KEYS as readonly string[];

/** One value; a value to check is a button opening its small editor. */
function KybRowView({ row, editing, onEdit, onDone, onSaved, api, writable }: {
  row: KybPanelRow;
  editing: boolean;
  onEdit: () => void;
  onDone: () => void;
  /** After a value is confirmed or corrected: the value is no longer a button, so the focus goes elsewhere. */
  onSaved: () => void;
  api: ClientDocumentsApi;
  writable: boolean;
}) {
  const popId = useId();
  const btnRef = useRef<HTMLButtonElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const value = row.tone === 'check' ? `${row.value} · à vérifier` : row.value;
  return (
    <div className="kyb-kv" ref={rowRef}>
      <dt>{row.label}</dt>
      <dd>
        {row.field ? (
          <button
            ref={btnRef} type="button" className="kyb-value check" aria-expanded={editing} aria-controls={editing ? popId : undefined}
            aria-haspopup="dialog" onClick={() => (editing ? onDone() : onEdit())}
          >
            {value}
          </button>
        ) : (
          <span className={`kyb-value ${row.tone}`}>{value}</span>
        )}
        {editing && row.field && (
          <ValueEditor
            id={popId}
            field={row.field}
            api={api}
            writable={writable}
            outsideRef={rowRef}
            onClose={how => { onDone(); if (how === 'done') onSaved(); else if (how === 'escape') btnRef.current?.focus(); }}
          />
        )}
      </dd>
    </div>
  );
}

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

/** The small editor of a value to check: see the piece, confirm the value or correct it. */
function ValueEditor({ id, field, api, writable, outsideRef, onClose }: {
  id: string;
  field: NonNullable<KybPanelRow['field']>;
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
    const ok = await api.correct(reviewed, field.key, value);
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

/** « Vérifier » (or « ⋯ ») on a group's source line: per piece, see it, check it, replace it, delete it. */
function PiecesMenu({ title, pieces, highlight, can, api, onReplace, onDates }: {
  title: string;
  pieces: KybItem[];
  highlight: boolean;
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
    if (can.write) out.push({ label: 'Remplacer le fichier', run: () => onReplace(item) });
    if (can.write) out.push({ label: 'Modifier les dates', run: () => onDates(item) });
    if (can.remove) {
      out.push({ label: 'Supprimer', danger: true, run: () => { if (window.confirm(`Supprimer « ${item.doc.label} » de ce dossier ?`)) void api.remove(s); } });
    }
    return out;
  };

  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const list = Array.from(rootRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const i = list.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    list[e.key === 'ArrowDown' ? (i + 1) % list.length : (i - 1 + list.length) % list.length]?.focus();
  };

  return (
    <div className="dt-menu-root kyb-menu-root" ref={rootRef}>
      <button
        ref={btnRef} type="button" className={highlight ? 'kyb-link' : 'dt-more-btn kyb-more'}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        aria-label={highlight ? `Vérifier les pièces : ${title}` : label} onClick={() => setOpen(o => !o)}
      >
        {highlight ? 'Vérifier' : <Icon name="dots" size={15} ariaHidden />}
      </button>
      {open && (
        <div id={menuId} className="dt-menu kyb-menu" role="menu" aria-label={label} onKeyDown={onKey}>
          {pieces.map(item => (
            <div key={item.doc.key} role="group" aria-label={item.doc.label} className="kyb-menu-group">
              <span className="kyb-menu-title" aria-hidden="true">{item.doc.label}</span>
              {entries(item).map(it => (
                <button
                  key={it.label} type="button" role="menuitem" className={`dt-mi${it.danger ? ' danger' : ''}`}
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

