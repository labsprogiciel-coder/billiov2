// The facts of a client record, one line each (src/lib/client-facts.ts): « Identité », « Fiscal et social »,
// « Contact » and the « Gérant · Banque » line that folds. Each value read on a KYB piece carries its proof (« ✓ RCCM »,
// « ✦ lu »); a difference with the piece frames the line with « Reprendre la pièce », « Garder la fiche » and « Voir la
// pièce » (what the piece says on hover and for screen readers); a value read with a doubt shows under its line
// (« Lu sur l’attestation IFU : 00012345B · à vérifier ») with « Comparer », which opens the small editor of the KYB
// pieces. What was just done on a line (« Reprendre », « Garder la fiche », a value confirmed or corrected) shows
// there as a green line with « Annuler » (src/lib/record-lines.ts).
// « Reprendre » and « Garder » are for those who may edit a client.

import { useEffect, useId, useRef, useState } from 'react';
import Icon from '@/components/Icon';
import { ValueEditor } from '@/components/contacts/KybPieces';
import RecordLines from '@/components/contacts/RecordLines';
import { factSpot, type RecordLine } from '@/lib/record-lines';
import { kybValueLabel } from '@/lib/kyb';
import { takePatch, type ClientFacts, type FactDoubt, type FactRow, type FactTake } from '@/lib/client-facts';
import type { ClientDocumentsApi } from '@/lib/use-client-documents';
import type { ClientRecord } from '@/lib/schemas';

/**
 * The client record's fields a piece fills: returns true when it worked (failures are shown as toasts). `where` is the
 * spot of the record its « Annuler » line shows on (`fact:<row id>`).
 */
export type TakeFromPiece = (patch: Partial<ClientRecord>, where?: string) => Promise<boolean>;

/** Whether « Gérant · Banque » shows open, remembered in the browser (not per client). */
export const PERSON_FOLD_STORAGE_KEY = 'billio.client.gerantBanque';

function loadFold(): boolean | undefined {
  try {
    const v = window.localStorage.getItem(PERSON_FOLD_STORAGE_KEY);
    return v === 'open' ? true : v === 'closed' ? false : undefined;
  } catch {
    return undefined;
  }
}

function saveFold(open: boolean): void {
  try {
    window.localStorage.setItem(PERSON_FOLD_STORAGE_KEY, open ? 'open' : 'closed');
  } catch {
    // private window or storage blocked: the choice lasts for the page only
  }
}

interface Ctx {
  api?: ClientDocumentsApi;
  writable: boolean;
  onTake?: TakeFromPiece;
  lines?: readonly RecordLine[];
  clientCode?: string;
}

export default function ClientIdentity({ facts, api, writable, onTake, lines, clientCode }: {
  facts: ClientFacts;
  /** The KYB pieces (Garder la fiche, Voir la pièce, Comparer); left out without them. */
  api?: ClientDocumentsApi;
  /** May edit the client (« Modifier »): « Reprendre » and « Garder la fiche ». */
  writable: boolean;
  onTake?: TakeFromPiece;
  /** The « Annuler » lines of the record; each shows on its fact line. */
  lines?: readonly RecordLine[];
  clientCode?: string;
}) {
  const ctx: Ctx = { api, writable, onTake, lines, clientCode };
  const anyProof = [...facts.identity, ...facts.fiscal].some(r => r.proof?.kind === 'match');
  return (
    <>
      {facts.identity.length > 0 && (
        <section className="cr-section">
          <div className="cf-head">
            <h3>Identité</h3>
            {anyProof && <span className="cf-legend">✓ = conforme à la pièce</span>}
          </div>
          <dl className="cf-rows">{facts.identity.map(r => <FactLine key={r.id} row={r} ctx={ctx} />)}</dl>
        </section>
      )}

      <section className="cr-section">
        <h3>Fiscal et social</h3>
        <dl className="cf-rows">
          {facts.fiscal.map(r => <FactLine key={r.id} row={r} ctx={ctx} />)}
        </dl>
        {facts.ifuMissing && <div className="cr-warn"><Icon name="alert-triangle" size={13} ariaHidden /> IFU manquant : requis pour facturer ce type de client.</div>}
        {facts.fiscal.length === 0 && !facts.ifuMissing && <p className="dt-muted">Aucune information fiscale.</p>}
      </section>

      {facts.contact.length > 0 && (
        <section className="cr-section">
          <h3>Contact</h3>
          <dl className="cf-rows">{facts.contact.map(r => <FactLine key={r.id} row={r} ctx={ctx} />)}</dl>
        </section>
      )}

      {facts.person && <PersonFold person={facts.person} ctx={ctx} />}
    </>
  );
}

/** « Gérant · Banque »: one line when closed, its values when open. */
function PersonFold({ person, ctx }: { person: NonNullable<ClientFacts['person']>; ctx: Ctx }) {
  const [choice, setChoice] = useState(loadFold);
  const open = choice ?? person.attention;
  const bodyId = useId();
  const toggle = () => { setChoice(!open); saveFold(!open); };
  return (
    <section className="cr-section cf-person">
      <h3>
        <button type="button" className="cr-toggle" aria-expanded={open} aria-controls={bodyId} onClick={toggle}>
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} ariaHidden />
          {person.title}
        </button>
      </h3>
      {!open && (
        <p className="cf-summary" title={person.summary}>
          {person.attention && <span className="cf-flag">À vérifier · </span>}
          {person.summary}
        </p>
      )}
      <div id={bodyId} hidden={!open}>
        {person.rows.length > 0
          ? <dl className="cf-rows">{person.rows.map(r => <FactLine key={r.id} row={r} ctx={ctx} />)}</dl>
          : <p className="dt-muted">{person.summary}</p>}
      </div>
    </section>
  );
}

function FactLine({ row, ctx }: { row: FactRow; ctx: Ctx }) {
  const { api, writable, onTake } = ctx;
  const spot = factSpot(row.id);
  const [busy, setBusy] = useState(false);
  // After an action that removes the button it was taken from, focus stays on this line (not on the page)
  const labelRef = useRef<HTMLElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const focusLine = () => { requestAnimationFrame(() => labelRef.current?.focus()); };
  // The doubt whose editor is open (one at a time), and the « Comparer » buttons that open them, to give the focus back on Escape
  const [openDoubt, setOpenDoubt] = useState<string | null>(null);
  const compareRefs = useRef(new Map<string, HTMLButtonElement>());
  // The open doubt as of the last render, for an editor's close that arrives late (its save still in flight)
  const openRef = useRef<string | null>(openDoubt);
  useEffect(() => { openRef.current = openDoubt; }, [openDoubt]);
  const popId = useId();
  const take = async (t: FactTake) => {
    if (!onTake || busy) return;
    setBusy(true);
    const ok = await onTake(takePatch(t), spot);
    setBusy(false);
    if (ok) focusLine();
  };
  const keep = async (doc: FactDoubt['doc'], key: FactDoubt['key'], value: string) => {
    if (!api || busy) return;
    setBusy(true);
    const ok = await api.keep(doc, key, value, spot);
    setBusy(false);
    if (ok) focusLine();
  };
  const m = row.mismatch;
  // Said to a screen reader and on hover: the box itself only shows the record and its actions
  const diffText = m && `${m.says} ${m.read.value}.`;
  const keptTitle = row.kept && [
    `${row.kept.read.on.charAt(0).toUpperCase()}${row.kept.read.on.slice(1)} indique ${row.kept.read.value}.`,
    `Fiche gardée${row.kept.byName ? ` par ${row.kept.byName}` : ''}${row.kept.at ? ` le ${kybValueLabel('valid_until', row.kept.at.slice(0, 10))}` : ''}.`,
  ].join(' ');
  // A value read with a doubt shows under the line (« Lu sur … · à vérifier »), not here
  const value = row.value;
  const tone = row.tone;
  const doubtKey = (d: FactDoubt) => `${d.doc.docType}-${d.key}`;
  const opened = row.doubts.find(d => doubtKey(d) === openDoubt);

  return (
    <div ref={rowRef} className={`cf-row${m ? ' mismatch' : ''}`} title={diffText || undefined}>
      <dt ref={labelRef} tabIndex={-1}>{row.label}</dt>
      <dd className="cf-main">
        {value && <span className={`cf-value${tone ? ` ${tone}` : ''}`}>{value}</span>}
        {row.proof && (
          <>
            {/* The chip is for the eye (its title on hover); its words are said by the hidden text beside it */}
            <span className={`cf-chip ${row.proof.kind}`} title={row.proof.title} aria-hidden="true">{row.proof.text}</span>
            <span className="sr-only">{`${row.proof.kind === 'match' ? 'Conforme' : 'Lu'} : ${row.proof.title}`}</span>
          </>
        )}
        {keptTitle && (
          <>
            <span className="cf-chip kept" title={keptTitle} aria-hidden="true">fiche gardée</span>
            <span className="sr-only">{`Fiche gardée : ${keptTitle}`}</span>
          </>
        )}
        {row.take && writable && onTake && (
          <button type="button" className="kyb-link cf-take" disabled={busy} onClick={() => { void take(row.take!); }}>
            Reprendre dans la fiche
          </button>
        )}
      </dd>
      {row.info && (
        <dd className="cf-wide cf-info" title={`Lu sur ${row.info.on} : ${row.info.value}`}>Lu sur {row.info.on} : {row.info.value}</dd>
      )}
      {row.doubts.map(d => {
        const k = doubtKey(d);
        const read = `Lu sur ${d.on} : ${d.value}`;
        return (
          <dd key={k} className="cf-wide cf-info cf-doubt">
            <span className="cf-doubt-text" title={`${read} · à vérifier`}>
              {read} · <span className="cf-doubt-flag">à vérifier</span>
            </span>
            {api && (
              <button
                type="button" className="kyb-link cf-compare" aria-label={`Comparer ${d.label} : ${d.value}`}
                aria-expanded={openDoubt === k} aria-controls={openDoubt === k ? popId : undefined} aria-haspopup="dialog"
                ref={el => { if (el) compareRefs.current.set(k, el); else compareRefs.current.delete(k); }}
                onClick={() => setOpenDoubt(o => (o === k ? null : k))}
              >
                Comparer
              </button>
            )}
          </dd>
        );
      })}
      {opened && api && (
        <dd className="cf-wide">
          <ValueEditor
            // one editor per value: its draft never carries over to the other doubt of the line
            key={doubtKey(opened)}
            id={popId} field={{ doc: opened.doc, key: opened.key, label: opened.label }} api={api} writable={writable} where={spot}
            outsideRef={rowRef}
            onClose={how => {
              // A save that ends after the user opened the line's other doubt closes nothing: that editor stays open
              const k = doubtKey(opened);
              if (openRef.current !== k) return;
              const chip = compareRefs.current.get(k);
              openRef.current = null;
              setOpenDoubt(null);
              if (how === 'escape') chip?.focus(); else if (how === 'done') focusLine();
            }}
          />
        </dd>
      )}
      {m && (
        <dd className="cf-wide cf-diff">
          <span className="sr-only">{diffText}</span>
          <span className="cf-diff-actions">
            {writable && onTake && m.take && (
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => { void take(m.take!); }}>Reprendre la pièce</button>
            )}
            {writable && api && (
              <button
                type="button" className="btn btn-sm" disabled={busy}
                onClick={() => { void keep(m.read.doc, m.read.key, m.recordValue); }}
              >
                Garder la fiche
              </button>
            )}
            {api && <button type="button" className="kyb-link" onClick={() => { void api.open(m.read.doc); }}>Voir la pièce</button>}
          </span>
        </dd>
      )}
      {ctx.lines && ctx.clientCode && (
        <RecordLinesAt lines={ctx.lines} clientCode={ctx.clientCode} where={spot} />
      )}
    </div>
  );
}

/** A fact line's « Annuler » lines, across the line. */
function RecordLinesAt({ lines, clientCode, where }: { lines: readonly RecordLine[]; clientCode: string; where: string }) {
  if (!lines.some(l => l.where === where && l.clientCode === clientCode)) return null;
  return <dd className="cf-wide"><RecordLines lines={lines} clientCode={clientCode} where={where} /></dd>;
}
