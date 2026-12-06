// The dialogs of an organisation's record on /admin (PRO-250): a payment received, the plan, a
// trial, an extension, a suspension. Each saves through one database function and closes.

import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import Icon from '@/components/Icon';
import {
  METHOD_LABEL, PAID_PLANS, addDays, adminErrorMessage, paymentPeriod, subscriptionEnd,
  type AdminOrg, type PaymentMethod,
} from '@/lib/admin';
import { AdminError, adminExtend, adminGrantTrial, adminRecordPayment, adminSetPlan, adminSetSuspended } from '@/lib/api/admin';
import { PLAN_LABELS, PLAN_ORDER, type PlanId } from '@/lib/plans';
import { todayISO } from '@/lib/invoice-status';
import { fmtDay } from '@/lib/admin-format';
import { useDialogFocus } from '@/lib/use-dialog-focus';

export type AdminDialog = 'payment' | 'plan' | 'trial' | 'extend' | 'suspend' | 'resume';

interface Props { org: AdminOrg; onClose: () => void; onSaved: (message: string) => void }

function Shell({ title, sub, submit, danger, busy, error, canSubmit = true, onClose, onSubmit, children }: {
  title: string; sub: string; submit: string; danger?: boolean; busy: boolean; error: string | null; canSubmit?: boolean;
  onClose: () => void; onSubmit: () => void; children: ReactNode;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLFormElement>(null);
  // A field with autoFocus keeps the focus (also across the StrictMode re-run); else the first control has it
  useDialogFocus(dialogRef, { onClose, disabled: busy });
  const send = (e: FormEvent) => { e.preventDefault(); if (!busy && canSubmit) onSubmit(); };

  return (
    <div className="inv-overlay" onClick={() => { if (!busy) onClose(); }}>
      <form ref={dialogRef} className="inv-modal adm-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={e => e.stopPropagation()} onSubmit={send}>
        <div className="inv-modal-head">
          <div>
            <div className="inv-modal-title" id={titleId}>{title}</div>
            <div className="adm-modal-sub">{sub}</div>
          </div>
          <button type="button" className="btn btn-icon" onClick={onClose} disabled={busy} aria-label="Fermer"><Icon name="x" size={16} ariaHidden /></button>
        </div>
        <div className="inv-modal-body">
          {children}
          {error && <p className="adm-error" role="alert">{error}</p>}
        </div>
        <div className="inv-modal-foot">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Annuler</button>
          <button type="submit" className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} disabled={busy || !canSubmit}>{busy ? 'Enregistrement…' : submit}</button>
        </div>
      </form>
    </div>
  );
}

/** Runs a save, shows what the database refused, closes on success. */
function useSave(onSaved: (message: string) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (save: () => Promise<string>) => {
    setBusy(true); setError(null);
    try { onSaved(await save()); }
    catch (err) { setError(adminErrorMessage(err instanceof AdminError ? err.hint : undefined)); setBusy(false); }
  };
  return { busy, error, run };
}

function Choice<T extends string | number>({ label, options, value, onChange }: { label: string; options: { value: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="form-group">
      <div className="form-label">{label}</div>
      <div className="adm-choice" role="group" aria-label={label}>
        {options.map(o => (
          <button key={String(o.value)} type="button" className={`adm-opt${o.value === value ? ' on' : ''}`} aria-pressed={o.value === value} onClick={() => onChange(o.value)}>{o.label}</button>
        ))}
      </div>
    </div>
  );
}

/** A drop-down list with its label. */
function Picker<T extends string | number>({ id, label, options, value, onChange }: { id: string; label: string; options: { value: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="form-group">
      <label className="form-label" htmlFor={id}>{label}</label>
      <select id={id} className="form-input" value={String(value)} onChange={e => onChange(options.find(o => String(o.value) === e.target.value)!.value)}>
        {options.map(o => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
      </select>
    </div>
  );
}

const subOf = (org: AdminOrg) => {
  const end = subscriptionEnd(org);
  return `${org.name} · ${PLAN_LABELS[org.plan]}${end ? `, ${org.planStatus === 'trialing' ? 'essai' : 'payé'} jusqu’au ${fmtDay(end)}` : ''}`;
};
const planOptions = (plans: PlanId[]) => plans.map(p => ({ value: p, label: PLAN_LABELS[p] }));
const parseAmount = (text: string) => Number(text.replace(/[\s\u202f\u00a0]/g, '').replace(',', '.'));

// ── A payment received ──────────────────────────────────────────────────────
const METHODS: PaymentMethod[] = ['mobile_money', 'cheque', 'cash', 'transfer'];
type Length = 1 | 3 | 6 | 12 | 'date';

export function PaymentDialog({ org, onClose, onSaved }: Props) {
  const today = todayISO();
  const id = useId();
  const [plan, setPlan] = useState<PlanId>(org.plan === 'solo' ? 'business' : org.plan);
  const [method, setMethod] = useState<PaymentMethod>('mobile_money');
  const [amount, setAmount] = useState('');
  const [receivedOn, setReceivedOn] = useState(today);
  const [bank, setBank] = useState('');
  const [reference, setReference] = useState('');
  const [length, setLength] = useState<Length>(1);
  const [until, setUntil] = useState('');
  const [note, setNote] = useState('');
  const { busy, error, run } = useSave(onSaved);

  const value = parseAmount(amount);
  const period = paymentPeriod(org, length === 'date' ? { until } : { months: length }, today);
  const validDate = !!receivedOn && receivedOn <= today;
  const ready = value > 0 && validDate && !!period && (length !== 'date' || !!until);
  const continues = period && period.from !== today;

  return (
    <Shell title="Saisir un paiement" sub={subOf(org)} submit="Enregistrer le paiement" busy={busy} error={error} canSubmit={ready} onClose={onClose}
      onSubmit={() => run(async () => {
        const paidUntil = await adminRecordPayment(org.id, {
          plan, method, amount: value, receivedOn, length: length === 'date' ? { until } : { months: length }, reference, bank, note,
        });
        return `Paiement enregistré. ${PLAN_LABELS[plan]} payé jusqu’au ${fmtDay(paidUntil)}.`;
      })}>
      <div className="form-row">
        <Picker id={`${id}-plan`} label="Plan payé" options={planOptions(PAID_PLANS)} value={plan} onChange={setPlan} />
        <Picker id={`${id}-method`} label="Moyen de paiement" options={METHODS.map(m => ({ value: m, label: METHOD_LABEL[m] }))} value={method} onChange={setMethod} />
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label" htmlFor={`${id}-amount`}>Montant reçu (F CFA)</label>
          <input id={`${id}-amount`} className="form-input adm-num" inputMode="numeric" autoFocus value={amount} onChange={e => setAmount(e.target.value)} placeholder="0" />
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor={`${id}-date`}>Reçu le</label>
          <input id={`${id}-date`} className="form-input" type="date" max={today} value={receivedOn} onChange={e => setReceivedOn(e.target.value)} />
        </div>
      </div>
      {method !== 'cash' && (
        <div className="form-row">
          {(method === 'cheque' || method === 'transfer') && (
            <div className="form-group">
              <label className="form-label" htmlFor={`${id}-bank`}>Banque</label>
              <input id={`${id}-bank`} className="form-input" value={bank} onChange={e => setBank(e.target.value)} />
            </div>
          )}
          <div className="form-group">
            <label className="form-label" htmlFor={`${id}-ref`}>{method === 'cheque' ? 'N° du chèque' : method === 'transfer' ? 'Référence du virement' : 'Référence de la transaction'}</label>
            <input id={`${id}-ref`} className="form-input" value={reference} onChange={e => setReference(e.target.value)} />
          </div>
        </div>
      )}
      <div className="form-row">
        <Picker<Length> id={`${id}-length`} label="Ce paiement couvre" value={length} onChange={setLength}
          options={[{ value: 1, label: '1 mois' }, { value: 3, label: '3 mois' }, { value: 6, label: '6 mois' }, { value: 12, label: '12 mois' }, { value: 'date', label: 'Jusqu’à une date' }]} />
        {length === 'date' && (
          <div className="form-group">
            <label className="form-label" htmlFor={`${id}-until`}>Payé jusqu’au</label>
            <input id={`${id}-until`} className="form-input" type="date" min={today} value={until} onChange={e => setUntil(e.target.value)} />
          </div>
        )}
      </div>
      {period ? (
        <p className="adm-result" role="status">
          <b>{PLAN_LABELS[plan]} sera payé jusqu’au {fmtDay(period.to)}.</b>{' '}
          {continues ? `La période commence le ${fmtDay(period.from)}, à la suite de ce qui est déjà payé.` : 'La période commence aujourd’hui.'}
        </p>
      ) : length === 'date' && until ? (
        <p className="adm-error" role="alert">Cette date est avant la fin de ce qui est déjà payé.</p>
      ) : null}
      <div className="form-group">
        <label className="form-label" htmlFor={`${id}-note`}>Note (facultative)</label>
        <input id={`${id}-note`} className="form-input" value={note} onChange={e => setNote(e.target.value)} placeholder="Visible par l’équipe Billio seulement" />
      </div>
    </Shell>
  );
}

// ── The plan, by hand ───────────────────────────────────────────────────────
export function PlanDialog({ org, onClose, onSaved }: Props) {
  const id = useId();
  const [plan, setPlan] = useState<PlanId>(org.plan);
  const [reason, setReason] = useState('');
  const { busy, error, run } = useSave(onSaved);
  const end = subscriptionEnd(org);

  return (
    <Shell title="Changer le plan" sub={subOf(org)} submit="Changer le plan" busy={busy} error={error} canSubmit={plan !== org.plan} onClose={onClose}
      onSubmit={() => run(async () => { await adminSetPlan(org.id, plan, reason); return `Plan changé : ${PLAN_LABELS[plan]}.`; })}>
      <Choice label="Nouveau plan" options={planOptions(PLAN_ORDER)} value={plan} onChange={setPlan} />
      <p className="adm-help">
        {plan === 'solo'
          ? 'En Solo, l’échéance est effacée. Rien n’est supprimé ; la limite de 5 factures émises par mois s’applique.'
          : end ? `L’échéance ne change pas : ${fmtDay(end)}.`
          : 'Sans paiement saisi, ce plan n’a pas d’échéance : il reste actif jusqu’à ce que vous le changiez.'}
      </p>
      <div className="form-group">
        <label className="form-label" htmlFor={`${id}-reason`}>Motif (facultatif)</label>
        <input id={`${id}-reason`} className="form-input" value={reason} onChange={e => setReason(e.target.value)} placeholder="Inscrit au journal" />
      </div>
    </Shell>
  );
}

// ── A trial ─────────────────────────────────────────────────────────────────
export function TrialDialog({ org, onClose, onSaved }: Props) {
  const [plan, setPlan] = useState<PlanId>('business');
  const [days, setDays] = useState(14);
  const { busy, error, run } = useSave(onSaved);
  const until = addDays(todayISO(), days);

  return (
    <Shell title="Accorder un essai" sub={subOf(org)} submit="Accorder l’essai" busy={busy} error={error} onClose={onClose}
      onSubmit={() => run(async () => { await adminGrantTrial(org.id, plan, days); return `Essai ${PLAN_LABELS[plan]} accordé jusqu’au ${fmtDay(until)}.`; })}>
      <Choice label="Plan à l’essai" options={planOptions(PAID_PLANS)} value={plan} onChange={setPlan} />
      <Choice label="Durée" value={days} onChange={setDays} options={[7, 14, 30, 60].map(d => ({ value: d, label: `${d} jours` }))} />
      <p className="adm-result" role="status"><b>Essai jusqu’au {fmtDay(until)}.</b> Ensuite le compte repasse en Solo, sauf paiement saisi.</p>
      {org.plan !== 'solo' && org.planStatus !== 'trialing' && (
        <p className="adm-error" role="alert">Ce compte a un abonnement {PLAN_LABELS[org.plan]} : l’essai le remplace et efface son échéance.</p>
      )}
    </Shell>
  );
}

// ── An extension without a payment ──────────────────────────────────────────
export function ExtendDialog({ org, onClose, onSaved }: Props) {
  const id = useId();
  const today = todayISO();
  const end = subscriptionEnd(org);
  const [until, setUntil] = useState(addDays(end && end > today ? end : today, 30));
  const [reason, setReason] = useState('');
  const { busy, error, run } = useSave(onSaved);

  return (
    <Shell title="Prolonger sans paiement" sub={subOf(org)} submit="Prolonger" busy={busy} error={error} canSubmit={!!until && until >= today} onClose={onClose}
      onSubmit={() => run(async () => { await adminExtend(org.id, until, reason); return `Prolongé jusqu’au ${fmtDay(until)}.`; })}>
      <div className="form-group">
        <label className="form-label" htmlFor={`${id}-until`}>{org.planStatus === 'trialing' ? 'Essai jusqu’au' : 'Actif jusqu’au'}</label>
        <input id={`${id}-until`} className="form-input" type="date" min={today} value={until} onChange={e => setUntil(e.target.value)} autoFocus />
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor={`${id}-reason`}>Motif (facultatif)</label>
        <input id={`${id}-reason`} className="form-input" value={reason} onChange={e => setReason(e.target.value)} placeholder="Inscrit au journal" />
      </div>
      <p className="adm-help">Aucun paiement n’est enregistré. La date remplace l’échéance actuelle.</p>
    </Shell>
  );
}

// ── Suspend, resume ─────────────────────────────────────────────────────────
export function SuspendDialog({ org, onClose, onSaved }: Props) {
  const id = useId();
  const [reason, setReason] = useState('');
  const { busy, error, run } = useSave(onSaved);

  return (
    <Shell title="Suspendre le compte" sub={org.name} submit="Suspendre le compte" danger busy={busy} error={error} canSubmit={reason.trim().length > 0} onClose={onClose}
      onSubmit={() => run(async () => { await adminSetSuspended(org.id, true, reason); return 'Compte suspendu.'; })}>
      <p className="adm-help">
        Les {org.members} membre{org.members > 1 ? 's' : ''} de l’équipe verront « Compte suspendu » à la place de l’app et ne pourront plus rien modifier.
        Les données sont conservées. Vous pourrez réactiver le compte à tout moment.
      </p>
      <div className="form-group">
        <label className="form-label" htmlFor={`${id}-reason`}>Motif, montré au client</label>
        <input id={`${id}-reason`} className="form-input" value={reason} onChange={e => setReason(e.target.value)} autoFocus placeholder="Ex. : chèque impayé" />
      </div>
    </Shell>
  );
}

export function ResumeDialog({ org, onClose, onSaved }: Props) {
  const { busy, error, run } = useSave(onSaved);
  return (
    <Shell title="Réactiver le compte" sub={org.name} submit="Réactiver le compte" busy={busy} error={error} onClose={onClose}
      onSubmit={() => run(async () => { await adminSetSuspended(org.id, false, ''); return 'Compte réactivé.'; })}>
      <p className="adm-help">L’équipe retrouve l’accès à l’app et à ses données, telles qu’elle les a laissées.{org.suspendedReason ? ` Motif de la suspension : ${org.suspendedReason}.` : ''}</p>
    </Shell>
  );
}
