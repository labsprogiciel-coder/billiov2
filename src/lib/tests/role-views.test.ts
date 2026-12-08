// What each role sees on the invoice list and the invoice page (PRO-174): rendered to HTML for each
// role, with the app's data from the demo set (the new interface, the default since PRO-179).
// No screen may offer an action the database refuses.
import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { UserRole } from '@/lib/permissions';
import type { CreditNote } from '@/lib/schemas';

const state = vi.hoisted(() => ({ role: 'admin' as UserRole }));

vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/lib/features', async (orig) => ({ ...(await orig<typeof import('@/lib/features')>()), ACCOUNTING_ENABLED: true }));
vi.mock('@/context/AppContext', async () => {
  const data = await import('@/data');
  const { DEFAULT_CONFIG } = await import('@/lib/invoice-template');
  const clientsMap = Object.fromEntries(data.INITIAL_CLIENTS.map(c => [c.code, { name: c.name, city: c.city, av: c.av }]));
  const noop = () => {};
  return {
    useApp: () => ({
      invoices: data.INITIAL_INVOICES, payments: data.INITIAL_PAYMENTS, quotes: [], activity: [], products: [], clients: data.INITIAL_CLIENTS, clientsMap,
      setInvoices: noop, setPayments: noop, setQuotes: noop, setActivity: noop, showToast: noop,
      orgId: 'org-1', userId: 'u-1', userRole: state.role, userLabel: 'Test', loading: false,
      orgSettings: { name: 'Studio', taxRegime: 'RNI', country: 'Burkina Faso' }, invoiceTemplate: DEFAULT_CONFIG, plan: 'business', modules: {}, branding: { logoPath: '', stampPath: '' },
    }),
  };
});
const issuedCredit: CreditNote = { id: 'AV-1', invoiceId: 'INV-0041', subject: 'Remise', client: 'TK', issued: '2026-06-02', amount: 1000, reason: 'Geste', status: 'issued', nature: 'RRR', lines: [], discountPct: 0, number: 'AV-2026-0001' };
const draftCredit: CreditNote = { ...issuedCredit, id: 'AV-2', status: 'draft', number: undefined };
vi.mock('@/lib/use-credit-notes', () => ({ useCreditNotes: () => [issuedCredit], useCreditNoteDrafts: () => [draftCredit] }));
vi.mock('@/lib/use-team', () => ({ useTeam: () => [] }));
// « Autres actions » renders its items only once opened: render them, so the tests see every action offered
vi.mock('@/components/MoreMenu', async () => {
  const { createElement: h } = await import('react');
  return { default: ({ label, items }: { label: string; items: { label: string }[] }) =>
    h('div', { 'data-menu': label }, label, items.map(i => h('span', { key: i.label, 'data-menu-item': '' }, i.label))) };
});
vi.mock('@/lib/use-reassign', () => ({ useReassign: () => ({ reassign: async () => true, busy: false }) }));

const ROLES: UserRole[] = ['admin', 'accountant', 'member', 'observer'];

async function renderList(role: UserRole): Promise<string> {
  state.role = role;
  const { default: InvoiceList } = await import('@/components/sales/InvoiceList');
  const writable = role !== 'observer';
  return renderToStaticMarkup(createElement(MemoryRouter, null,
    createElement(InvoiceList, { writable, onOpen: () => {}, onDownload: () => {}, downloading: false })));
}

describe('invoice list per role (PRO-174)', () => {
  it.each(ROLES)('%s', async role => {
    const html = await renderList(role);
    const books = role === 'admin' || role === 'accountant';
    // The « Comptabilité » column and its filter: the roles that post entries
    expect(html.includes('>Comptabilité<'), 'Comptabilité column').toBe(books);
    expect(html.includes('À comptabiliser'), 'À comptabiliser filter').toBe(books);
    // Selecting rows only serves to change the « Responsable »: admins only
    expect(html.includes('type="checkbox"'), 'row checkboxes').toBe(role === 'admin');
    // Members see their own records: no switch to everyone's
    expect(html.includes('Mes factures'), 'own/all switch').toBe(role !== 'member');
    // Encaisser and Relancer from the list: the roles that write
    expect(html.includes('aria-label="Encaisser"'), 'Encaisser').toBe(role !== 'observer');
    expect(html.includes('aria-label="Relancer"'), 'Relancer').toBe(role !== 'observer');
  });
});

async function renderInvoice(role: UserRole, id: string): Promise<string> {
  state.role = role;
  const { default: InvoicePage } = await import('@/pages/InvoicePage');
  return renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [`/invoices/${id}`] },
    createElement(Routes, null, createElement(Route, { path: '/invoices/:id', element: createElement(InvoicePage) }))));
}

describe('invoice page per role (PRO-174)', () => {
  const ISSUED = ROLES.flatMap(role => (['pending', 'overdue'] as const).map(status => [role, status] as const));
  it.each(ISSUED)('%s, on a %s invoice', async (role, status) => {
    const data = await import('@/data');
    const issued = data.INITIAL_INVOICES.find(i => i.status === status)!;
    expect(issued, `a ${status} invoice in the demo set`).toBeDefined();
    const html = await renderInvoice(role, issued.id);
    expect(html).toContain(issued.subject);
    // The title is the reference alone: the lateness is said once, in « À faire » (InvoiceDetail board)
    expect(html).toMatch(/<span class="iv-title">Facture [^<]+<\/span>/);
    expect(html).not.toMatch(/class="iv-title"[^]*?dt-status[^]*?iv-sub/);
    const credits = role === 'admin' || role === 'accountant';
    expect(/Créer un avoir|Émettre un avoir/.test(html), 'credit note').toBe(credits);
    expect(/aria-label="Encaisser[" ]/.test(html), 'record a payment').toBe(role !== 'observer');
    expect(/aria-label="Relancer[" ]/.test(html), 'send a reminder').toBe(role !== 'observer');
    // An issued invoice is corrected with a credit note, never edited (DGI)
    expect(html.includes('Modifier la facture'), 'edit panel').toBe(false);
    expect(/aria-label="Modifier[" ]/.test(html), 'edit button').toBe(false);
    expect(html.includes('<span data-menu-item="">Modifier</span>'), '« Modifier » in Autres actions').toBe(false);
  });

  it.each(ROLES)('%s, on a draft', async role => {
    const data = await import('@/data');
    const draft = data.INITIAL_INVOICES.find(i => i.status === 'draft');
    if (!draft) return;
    const html = await renderInvoice(role, draft.id);
    expect(html.includes('<span data-menu-item="">Supprimer la facture</span>'), 'delete a draft').toBe(role === 'admin');
    expect(/aria-label="Dupliquer[" ]/.test(html), 'duplicate').toBe(role !== 'observer');
    // The same pattern the issued invoice is checked with finds a draft's edit button
    expect(/aria-label="Modifier[" ]/.test(html), 'edit button').toBe(role !== 'observer');
    // A draft is not payable yet
    expect(/aria-label="Encaisser[" ]/.test(html), 'record a payment').toBe(false);
    expect(html.includes('Émettre la facture'), 'issue').toBe(role !== 'observer');
  });
});
