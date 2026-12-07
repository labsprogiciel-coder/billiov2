// « À rapprocher » / « Rapproché » on a payment (PRO-175), or its status when it
// isn't completed. An admin or an accountant ticks it once they found the
// payment on the bank or Mobile Money statement; the database stamps who and
// when. The pill gives way to the row's icon button on hover or focus
// (payments.css); saving and the green line live in useReconcileFlow.
import StatusPill from '@/components/sales/StatusPill';
import IconBar, { IconButton } from '@/components/IconBar';
import { PAYMENT_STATUS, RECONCILE_STATUS, reconcileStatus } from '@/lib/sales-tables';
import { fmtDate } from '@/data';
import type { Payment } from '@/lib/schemas';

interface Props {
  payment: Payment;
  /** Ticks it (true) or takes the tick back (false); absent for who may not. */
  onToggle?: (reconciled: boolean) => void;
  /** Another payment is being saved */
  busy?: boolean;
}

export default function ReconcileCell({ payment, onToggle, busy }: Props) {
  const state = reconcileStatus(payment);
  if (state === 'none') return <span className="pl-state"><StatusPill {...PAYMENT_STATUS[payment.status]} /></span>;

  const by = payment.reconciledAt
    ? `Rapproché le ${fmtDate(payment.reconciledAt.slice(0, 10))}${payment.reconciledByName ? ` par ${payment.reconciledByName}` : ''}`
    : undefined;
  return (
    <span className="pl-state" title={by}>
      <StatusPill {...RECONCILE_STATUS[state]} />
      {onToggle && (
        <IconBar label={`Actions pour le paiement ${payment.id}`} className="pl-ib">
          {state === 'to_match'
            ? <IconButton icon="circle-check" label="Rapprocher" onClick={() => onToggle(true)} disabled={busy} hint="Patientez" />
            : <IconButton icon="circle-x" label="Retirer le rapprochement" onClick={() => onToggle(false)} disabled={busy} hint="Patientez" />}
        </IconBar>
      )}
    </span>
  );
}
