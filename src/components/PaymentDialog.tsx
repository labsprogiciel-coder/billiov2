// « Fenêtre d'encaissement »: the one dialog that records a payment on an
// invoice, wherever it is opened from. Given an invoice it encashes that one;
// given only a list of open invoices it starts with a « Facture » picker.

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import Icon from '@/components/Icon';
import { fmt } from '@/data';
import { useDialogFocus } from '@/lib/use-dialog-focus';
import { daysOverdue, todayISO } from '@/lib/invoice-status';
import {
  initialPaymentValues, netReceived, paymentFormError, readAmount, suggestedVatWithholding,
  PAY_METHODS, PAY_METHOD_LABEL, PAY_REF_PLACEHOLDER, type PaymentFormValues,
} from '@/lib/payment-form';
import { calculateServiceWithholding, SERVICE_WITHHOLDING_RATE_LABEL, SERVICE_WITHHOLDING_THRESHOLD } from '@/lib/tax-bf';
import type { PayMethod, ServiceWithholdingScenario } from '@/lib/schemas';
import './payment-dialog.css';

/** « 450 000 » → « 450000 »: the amount field shows its digits grouped. */
const digitsOf = (text: string) => text.replace(/[\s\u00a0\u202f]/g, '');

/** What the withholdings need to know about the invoice (absent: no « Retenues » section). */
export interface PaymentWithholdingInfo {
  /** The organisation charges VAT: the client may keep 30 % of it */
  chargesVat: boolean;
  /** The VAT on the invoice */
  vatAmount: number;
  /** Net amount before tax, for the services withholding (Art.207/212) */
  netHT: number;
  /** The client's withholding scenario, when known */
  scenario?: ServiceWithholdingScenario;
}

export interface PaymentDialogInvoice {
  id: string;
  /** Number shown to people (FAC-…) */
  ref: string;
  clientName: string;
  /** What is left to pay, in F CFA */
  balance: number;
  /** Due date (YYYY-MM-DD): « en retard de N j » once past */
  due?: string;
  /** Days late as the row that opened the dialog says it (wins over `due`), so both agree */
  daysLate?: number;
  /** For the « Retenues » section; when absent, `loadWithholding` is asked for it */
  withholding?: PaymentWithholdingInfo;
}

export interface PaymentDialogValues extends PaymentFormValues {
  invoiceId: string;
}

interface Props {
  /** The invoice to encash; without it the dialog asks which one, from `invoices` */
  invoice?: PaymentDialogInvoice;
  /** Open invoices for the picker mode */
  invoices?: PaymentDialogInvoice[];
  /** Saves the payment; a rejection is shown in the dialog, which stays open */
  onSubmit: (values: PaymentDialogValues) => Promise<void>;
  onClose: () => void;
  /**
   * Reads the « Retenues » info of an invoice that came without it (from its lines), so the
   * section shows wherever the dialog is opened from. Undefined or a failure: no section.
   */
  loadWithholding?: (invoiceId: string) => Promise<PaymentWithholdingInfo | undefined>;
}

export default function PaymentDialog({ invoice, invoices = [], onSubmit, onClose, loadWithholding }: Props) {
  const titleId = useId();
  const fieldId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const picking = !invoice;

  const [pickedId, setPickedId] = useState('');
  const current = invoice ?? invoices.find(i => i.id === pickedId);
  const balance = current?.balance ?? 0;

  const [values, setValues] = useState<PaymentFormValues>(() => initialPaymentValues(invoice?.balance ?? 0, todayISO()));
  const [amountText, setAmountText] = useState(() => (invoice && invoice.balance > 0 ? fmt(invoice.balance) : ''));
  const [withholdOpen, setWithholdOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useDialogFocus(dialogRef, {
    onClose,
    disabled: busy,
    initial: picking ? '[data-pay-invoice]' : '[data-pay-amount]',
  });

  const set = <K extends keyof PaymentFormValues>(key: K, value: PaymentFormValues[K]) => {
    setValues(v => ({ ...v, [key]: value }));
    setError(null);
  };

  const pickInvoice = (id: string) => {
    setPickedId(id);
    const next = invoices.find(i => i.id === id);
    const nextBalance = next?.balance ?? 0;
    setValues(v => ({ ...v, amount: nextBalance, tvaRetenue: 0, serviceWithholding: 0 }));
    setAmountText(nextBalance > 0 ? fmt(nextBalance) : '');
    setWithholdOpen(false);
    setError(null);
  };

  // Withholding info read for invoices that came without it (null: read, none to show)
  const [loaded, setLoaded] = useState<Record<string, PaymentWithholdingInfo | null>>({});
  const toLoad = current && !current.withholding && loadWithholding && !(current.id in loaded) ? current.id : null;
  useEffect(() => {
    if (!toLoad || !loadWithholding) return;
    let live = true;
    const keep = (w: PaymentWithholdingInfo | null) => { if (live) setLoaded(m => ({ ...m, [toLoad]: w })); };
    loadWithholding(toLoad).then(w => keep(w ?? null), err => { console.error('[loadWithholding]', err); keep(null); });
    return () => { live = false; };
  }, [toLoad, loadWithholding]);

  const wh = current?.withholding ?? (current ? loaded[current.id] ?? undefined : undefined);
  const vatSuggestion = wh?.chargesVat ? suggestedVatWithholding(wh.vatAmount) : 0;
  const belowThreshold = wh ? wh.netHT < SERVICE_WITHHOLDING_THRESHOLD : true;
  const serviceSuggestion = wh?.scenario ? calculateServiceWithholding(wh.netHT, wh.scenario) : null;
  const withheld = values.tvaRetenue > 0 || values.serviceWithholding > 0;
  const lateDays = current?.daysLate ?? (current?.due ? daysOverdue(current.due) : 0);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!current) { setError('Choisissez la facture à encaisser.'); return; }
    const problem = paymentFormError(values, {
      balance,
      vatAmount: wh?.chargesVat ? wh.vatAmount : undefined,
      today:     todayISO(),
    });
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ ...values, ref: values.ref.trim(), invoiceId: current.id });
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Le paiement n’a pas été enregistré. Réessayez.');
    } finally {
      setBusy(false);
    }
  };

  const close = () => { if (!busy) onClose(); };

  return (
    <div className="inv-overlay" onClick={close}>
      <div
        ref={dialogRef}
        className="inv-modal pay-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={current ? `${fieldId}-sub` : undefined}
        onClick={e => e.stopPropagation()}
      >
        <form onSubmit={submit} noValidate>
          <div className="inv-modal-head">
            <div>
              <div className="inv-modal-title" id={titleId}>
                {current ? `Encaisser ${current.ref}` : 'Encaisser une facture'}
              </div>
              {current && (
                <div className="pay-dialog-sub" id={`${fieldId}-sub`}>
                  {current.clientName} · reste dû <b>{fmt(balance)} F CFA</b>
                  {lateDays > 0 && <> · <span className="pay-dialog-late">en retard de {lateDays} j</span></>}
                </div>
              )}
            </div>
            <button type="button" className="pay-dialog-close" onClick={close} disabled={busy} aria-label="Fermer">
              <Icon name="x" size={16} ariaHidden />
            </button>
          </div>

          <div className="inv-modal-body">
            {picking && (
              <div className="form-group pay-dialog-field">
                <label className="form-label" htmlFor={`${fieldId}-invoice`}>Facture</label>
                <select
                  id={`${fieldId}-invoice`}
                  data-pay-invoice
                  className="form-input"
                  value={pickedId}
                  onChange={e => pickInvoice(e.target.value)}
                >
                  <option value="">Choisir une facture ouverte…</option>
                  {invoices.map(inv => (
                    <option key={inv.id} value={inv.id}>
                      {inv.ref} — {inv.clientName} (reste {fmt(inv.balance)} F CFA)
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="pay-dialog-grid">
              <div className="form-group pay-dialog-field">
                <label className="form-label" htmlFor={`${fieldId}-method`}>Moyen de paiement</label>
                <select
                  id={`${fieldId}-method`}
                  className="form-input"
                  value={values.method}
                  onChange={e => set('method', e.target.value as PayMethod)}
                >
                  {PAY_METHODS.map(m => <option key={m} value={m}>{PAY_METHOD_LABEL[m]}</option>)}
                </select>
              </div>
              <div className="form-group pay-dialog-field">
                <label className="form-label" htmlFor={`${fieldId}-amount`}>Montant reçu</label>
                <div className="input-affix pay-dialog-amount">
                  {/* Text, not number: the amount reads grouped (« 450 000 »), with no spinner */}
                  <input
                    id={`${fieldId}-amount`}
                    data-pay-amount
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    value={amountText}
                    placeholder="0"
                    onChange={e => { setAmountText(e.target.value); set('amount', readAmount(digitsOf(e.target.value))); }}
                    onBlur={() => { const n = readAmount(digitsOf(amountText)); setAmountText(n > 0 ? fmt(n) : ''); }}
                  />
                  <span className="suffix">F CFA</span>
                </div>
              </div>
              <div className="form-group pay-dialog-field">
                <label className="form-label" htmlFor={`${fieldId}-ref`}>Référence</label>
                <input
                  id={`${fieldId}-ref`}
                  className="form-input"
                  type="text"
                  value={values.ref}
                  placeholder={PAY_REF_PLACEHOLDER[values.method]}
                  onChange={e => set('ref', e.target.value)}
                />
              </div>
              <div className="form-group pay-dialog-field">
                <label className="form-label" htmlFor={`${fieldId}-date`}>Date</label>
                <input
                  id={`${fieldId}-date`}
                  className="form-input"
                  type="date"
                  max={todayISO()}
                  value={values.date}
                  onChange={e => set('date', e.target.value)}
                />
              </div>
            </div>

            {wh && (
              <div className="pay-dialog-withhold">
                <button
                  type="button"
                  className="pay-dialog-disclosure"
                  aria-expanded={withholdOpen}
                  aria-controls={`${fieldId}-withhold`}
                  onClick={() => setWithholdOpen(o => !o)}
                >
                  <span className="pay-dialog-caret" aria-hidden="true">›</span>
                  Retenues (TVA 30 %, 5 % prestations)
                  {!withholdOpen && withheld && <span className="pay-dialog-withhold-total">−{fmt(values.tvaRetenue + values.serviceWithholding)} F</span>}
                </button>
                <div id={`${fieldId}-withhold`} className="pay-dialog-withhold-body" hidden={!withholdOpen}>
                  {wh.chargesVat && (
                    <div className="form-group pay-dialog-field">
                      <div className="pay-dialog-label-row">
                        <label className="form-label" htmlFor={`${fieldId}-tva`}>Retenue TVA (30 % = {fmt(vatSuggestion)} F)</label>
                        <button type="button" className="pay-dialog-apply" onClick={() => set('tvaRetenue', vatSuggestion)}>
                          Appliquer 30 %
                        </button>
                      </div>
                      <input
                        id={`${fieldId}-tva`}
                        className="form-input"
                        type="number"
                        min={0}
                        max={wh.vatAmount}
                        value={values.tvaRetenue || ''}
                        placeholder="0"
                        onChange={e => set('tvaRetenue', Math.min(wh.vatAmount, readAmount(e.target.value)))}
                      />
                    </div>
                  )}
                  <div className="form-group pay-dialog-field">
                    <div className="pay-dialog-label-row">
                      <label className="form-label" htmlFor={`${fieldId}-service`}>Retenue à la source services (Art.207/212)</label>
                      {serviceSuggestion !== null && !belowThreshold && wh.scenario && (
                        <button type="button" className="pay-dialog-apply" onClick={() => set('serviceWithholding', serviceSuggestion)}>
                          Appliquer {SERVICE_WITHHOLDING_RATE_LABEL[wh.scenario]} ({fmt(serviceSuggestion)} F)
                        </button>
                      )}
                    </div>
                    {belowThreshold ? (
                      <div className="pay-dialog-note">
                        Montant HT sous le seuil de {fmt(SERVICE_WITHHOLDING_THRESHOLD)} F — pas de retenue requise (Art.208.3)
                      </div>
                    ) : (
                      <input
                        id={`${fieldId}-service`}
                        className="form-input"
                        type="number"
                        min={0}
                        value={values.serviceWithholding || ''}
                        placeholder={serviceSuggestion !== null ? `Suggéré : ${fmt(serviceSuggestion)} F` : '0'}
                        onChange={e => set('serviceWithholding', readAmount(e.target.value))}
                      />
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Only when it adds something to the amount field: a partial payment, or withholdings */}
            {current && ((values.amount > 0 && values.amount < balance) || withheld) && (
              <div className="pay-dialog-summary">
                <div>
                  Montant reçu : <b>{fmt(values.amount)} F CFA</b>
                  {values.amount > 0 && values.amount < balance && <> · reste ensuite {fmt(balance - values.amount)} F CFA</>}
                </div>
                {values.tvaRetenue > 0 && <div className="pay-dialog-vat">TVA retenue (4449) : −{fmt(values.tvaRetenue)} F</div>}
                {values.serviceWithholding > 0 && <div className="pay-dialog-service">Ret. services (4091) : −{fmt(values.serviceWithholding)} F</div>}
                {withheld && <div className="pay-dialog-net">Vous recevrez : {fmt(netReceived(values))} F CFA</div>}
              </div>
            )}

            {error && <p className="pay-dialog-error" role="alert">{error}</p>}
          </div>

          <div className="inv-modal-foot">
            <button type="button" className="btn" onClick={close} disabled={busy}>Annuler</button>
            <button type="submit" className="btn btn-primary" disabled={busy} aria-busy={busy || undefined}>
              {busy ? 'Enregistrement…' : 'Valider l’encaissement'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
