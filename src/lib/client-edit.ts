// « Modifier le client » and its « Annuler » (src/pages/ContactsPage.tsx): the form of a client record, the record's
// fields the form saves, and the values a change replaced (to put them back).

import { clientTypeDef, clientTypeOf, type ClientType } from '@/lib/client-type';
import type { ClientRecord, NewClientForm } from '@/lib/schemas';

/** « — » is how the record stores an empty contact field. */
const blank = (v: string | undefined) => (!v || v === '—' ? '' : v);

/** After the IFU's label: required for PM and PC. */
export const ifuHint = (t: ClientType | undefined) => clientTypeDef(t ?? 'PP').ifuRequired ? '— requis' : '— optionnel';

/** The edit form of a client, as the record has it. */
export function clientForm(cl: ClientRecord): NewClientForm {
  return {
    name: cl.name, contact: blank(cl.contact), email: blank(cl.email), phone: blank(cl.phone), city: blank(cl.city),
    country: cl.country ?? 'Burkina Faso', status: cl.status, ifu: cl.ifu ?? '', rccm: cl.rccm ?? '',
    taxRegime: cl.taxRegime ?? '', fiscalDivision: cl.fiscalDivision ?? '', clientType: clientTypeOf(cl),
  };
}

/** The record's fields the form saves. */
export function clientPatch(form: NewClientForm): Partial<ClientRecord> {
  return {
    name: form.name.trim(), contact: form.contact || '—', email: form.email || '—', phone: form.phone || '—',
    city: form.city || '—', country: form.country || 'Burkina Faso', status: form.status, ifu: form.ifu, rccm: form.rccm,
    taxRegime: form.taxRegime, fiscalDivision: form.fiscalDivision, clientType: form.clientType,
  };
}

/** The record's values of the fields `patch` changes, to put them back on « Annuler » (an empty field as ''). */
export function previousValues(cl: ClientRecord, patch: Partial<ClientRecord>): Partial<ClientRecord> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(patch) as (keyof ClientRecord)[]) {
    out[k] = k === 'clientType' ? clientTypeOf(cl) : (cl[k] ?? '');
  }
  return out as Partial<ClientRecord>;
}

/** Invoices, quotes and payments of a client: a client that has any cannot be deleted, only passed to Inactif. */
export function clientDocumentCount(code: string, data: { invoices: { client: string }[]; quotes: { client: string }[]; payments: { client: string }[] }): number {
  return data.invoices.filter(i => i.client === code).length
    + data.quotes.filter(q => q.client === code).length
    + data.payments.filter(p => p.client === code).length;
}
