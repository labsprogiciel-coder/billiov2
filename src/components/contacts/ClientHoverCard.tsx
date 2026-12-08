// The client's initials before its name in the Contacts list (lot 3). Hovering
// or focusing the avatar shows a small card without opening the record: name ·
// ville · statut, « Solde dû » with the late part, paid against invoiced this
// year, the average delay to pay against the terms, the last invoice, and the
// two small buttons Relancer and « + Encaissement ».
//
// The card is a non-modal dialog right after the avatar in the page (so Tab
// goes from the avatar into its buttons), drawn `position: fixed` where it fits
// in the window: under the avatar, or above it near the bottom, never cut at
// the sides. It goes away on Escape (focus back on the avatar), when the mouse
// leaves both, or when the focus leaves both.

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { clientInitials, fmt } from '@/data';
import { cardPosition, clientCard } from '@/lib/client-list';
import type { ClientRow } from '@/lib/client-table';
import './ClientHoverCard.css';

/** Delay before the card shows on hover, and before it goes once the mouse left, in ms. */
const HOVER_OPEN_MS = 250;
const HOVER_CLOSE_MS = 150;

export interface ClientHoverCardProps {
  client: ClientRow;
  year: number;
  /** The payment terms in days, null when unknown. */
  termDays: number | null;
  today: string;
  /** The client's record is open beside the list. */
  selected?: boolean;
  /** Absent for who may not act: the card then has no buttons. */
  actions?: {
    /** Reminds the late invoice due first. */
    onRemind: () => void;
    /** A reminder is being prepared: the button waits. */
    remindBusy?: boolean;
    /** Opens the payment dialog on the client's open invoices. */
    onPay: () => void;
  };
}

export default function ClientHoverCard({ client, year, termDays, today, selected, actions }: ClientHoverCardProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const rootRef = useRef<HTMLSpanElement>(null);
  const avRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Escape gives the focus back to the avatar: that focus must not reopen the card
  const returningFocus = useRef(false);
  const cardId = useId();

  const clearTimer = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } };
  const later = (fn: () => void, ms: number) => { clearTimer(); timer.current = setTimeout(fn, ms); };
  const show = useCallback(() => { clearTimer(); setOpen(true); }, []);
  const hide = useCallback(() => { clearTimer(); setOpen(false); setPos(null); }, []);
  useEffect(() => clearTimer, []);

  const place = useCallback(() => {
    const av = avRef.current, card = cardRef.current;
    if (!av || !card) return;
    const a = av.getBoundingClientRect();
    setPos(cardPosition(a, { width: card.offsetWidth, height: card.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }));
  }, []);
  useLayoutEffect(() => { if (open) place(); }, [open, place]);

  useEffect(() => {
    if (!open) return;
    // Escape closes it even when it was opened by the mouse; the page moving takes it along
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const inside = rootRef.current?.contains(document.activeElement);
      hide();
      if (inside) {
        returningFocus.current = true;
        avRef.current?.focus();
        returningFocus.current = false;
      }
    };
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open, hide, place]);

  const card = open ? clientCard(client, { year, termDays, today }) : null;
  const label = `Aperçu de ${client.name}`;
  const act = (fn: () => void) => () => { hide(); fn(); };
  const style: CSSProperties = pos ? { top: pos.top, left: pos.left } : { top: 0, left: 0, visibility: 'hidden' };

  return (
    <span
      ref={rootRef}
      className="chc"
      onMouseEnter={() => (open ? show() : later(show, HOVER_OPEN_MS))}
      onMouseLeave={() => later(hide, HOVER_CLOSE_MS)}
      onFocus={() => { if (!returningFocus.current) show(); }}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hide(); }}
    >
      <button
        ref={avRef}
        type="button"
        className={`chc-av${selected ? ' on' : ''}`}
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? cardId : undefined}
        aria-describedby={open ? cardId : undefined}
        // Opens, never toggles: the focus that comes with the click already opened it
        onClick={show}
      >
        <span aria-hidden="true">{clientInitials(client.name)}</span>
      </button>
      {card && (
        <div
          ref={cardRef}
          id={cardId}
          role="dialog"
          aria-label={label}
          className="chc-card"
          style={style}
          // A click in the card is not a click on the row (that opens the record)
          onClick={e => e.stopPropagation()}
        >
          <div className="chc-head" title={[card.name, card.city, card.status.label].filter(Boolean).join(' · ')}>
            <b className="chc-name">{card.name}</b>
            {card.city && <span className="chc-grey"> · {card.city}</span>}
            <span className="chc-grey"> · </span>
            <span className={`chc-status ${card.status.tone}`}>{card.status.label}</span>
          </div>
          <div className="chc-bal">
            <span className="chc-grey">Solde dû</span>
            <b className="chc-amt">{fmt(card.balance)}</b>
            <span className="chc-unit">F&nbsp;CFA</span>
            {card.latePill
              ? <span className="chc-pill late">{card.latePill}</span>
              : card.balance > 0 ? <span className="chc-grey">à jour</span>
              : card.balance === 0 ? <span className="chc-grey">rien à encaisser</span> : null}
          </div>
          <span className="chc-line chc-grey" title={card.paidLine}>{card.paidLine}</span>
          {card.delay
            ? <span className="chc-line">Délai moyen <b>{card.delay.avg}</b>{card.delay.terms && <span className="chc-grey"> · {card.delay.terms}</span>}</span>
            : <span className="chc-line chc-grey">Aucun règlement sur 12 mois</span>}
          {card.last
            ? <span className="chc-line" title={`Dernière facture ${card.last.ref} · ${card.last.ago}`}>Dernière facture <b>{card.last.ref}</b> <span className="chc-grey">· {card.last.ago}</span></span>
            : <span className="chc-line chc-grey">Aucune facture émise</span>}
          {actions && (
            <div className="chc-bar" role="group" aria-label={`Actions pour ${client.name}`}>
              <CardButton
                text="Relancer" onClick={act(actions.onRemind)}
                disabled={!client.oldestLate || actions.remindBusy}
                note={!client.oldestLate ? 'Aucune facture en retard'
                  : actions.remindBusy ? 'Relance en préparation…'
                  : client.lateInvoices > 1 ? `${client.lateInvoices} factures en retard` : '1 facture en retard'}
              />
              <CardButton
                text="+ Encaissement" name="Encaissement" onClick={act(actions.onPay)}
                disabled={client.openInvoices === 0} note={client.openInvoices === 0 ? 'Aucune facture à encaisser' : undefined}
              />
            </div>
          )}
        </div>
      )}
    </span>
  );
}

/** One of the card's two small text buttons (board: 12px/600, 4px 9px). `note` says why it is
 *  inactive, or what it acts on; it is part of the accessible name and the tooltip. */
function CardButton({ text, name = text, onClick, disabled, note }: {
  text: string; name?: string; onClick: () => void; disabled?: boolean; note?: string;
}) {
  const full = note ? `${name} · ${note}` : name;
  return (
    <button
      type="button"
      className="btn btn-sm chc-btn"
      aria-label={full}
      title={note ? full : undefined}
      // aria-disabled, not disabled: the button stays focusable so its reason can be read
      aria-disabled={disabled || undefined}
      onClick={() => { if (!disabled) onClick(); }}
    >
      {text}
    </button>
  );
}
