// A quote's PDF (« Facture Proforma »), from the Devis list or the quote's page:
// the lines are read when the caller doesn't have them, and the total is
// computed from them as on the page. A quote never carries the stamp (PRO-252).

import { useCallback, useState } from 'react';
import posthog from 'posthog-js';
import { useApp } from '@/context/AppContext';
import { documentImages } from '@/lib/api/branding';
import { fetchLineItems } from '@/lib/api/line-items';
import { downloadBlob } from '@/lib/download';
import { documentTerms } from '@/lib/invoice-editor';
import { renderInvoicePdf } from '@/lib/render-pdf';
import { taxSummary } from '@/lib/tax-groups';
import { paymentMethodsNotReadyMessage, usePaymentMethods } from '@/lib/use-payment-methods';
import { chargesVat } from '@/lib/vat';
import type { LineItem } from '@/lib/schemas';

export interface QuotePdf {
  download: (quoteId: string, lines?: LineItem[]) => Promise<void>;
  /** The quote whose PDF is being made. */
  downloading: string | null;
  /** The payment methods are read: a PDF can be made. */
  ready: boolean;
}

export function useQuotePdf(): QuotePdf {
  const { quotes, clientsMap, orgSettings, invoiceTemplate, orgId, branding, showToast } = useApp();
  const { lines: paymentMethods, status } = usePaymentMethods();
  const [downloading, setDownloading] = useState<string | null>(null);
  const ready = status === 'ready';

  const download = useCallback(async (quoteId: string, known?: LineItem[]) => {
    const quote = quotes.find(q => q.id === quoteId);
    if (!quote || downloading) return;
    if (!ready) { showToast(paymentMethodsNotReadyMessage(status), true); return; }
    setDownloading(quoteId);
    try {
      const lines = known ?? await fetchLineItems(orgId, { quoteId });
      const discountPct = quote.discountPct ?? 0;
      const { total } = taxSummary(lines, discountPct, chargesVat(orgSettings.taxRegime));
      const client = clientsMap[quote.client] ?? { name: quote.client, city: '—', av: 'av-a' };
      const { logo } = await documentImages(branding.logoPath);
      const terms = documentTerms(quote, orgSettings);
      const blob = await renderInvoicePdf({
        logo,
        template: invoiceTemplate,
        invoice: { id: quote.id, subject: quote.subject, client: quote.client, issued: quote.issued, due: quote.valid, amount: total, status: 'pending', discountPct, notes: quote.notes },
        lines,
        client,
        biz: orgSettings,
        title: 'Facture Proforma',
        documentKind: 'devis',
        clientLabel: 'Adressé à',
        paymentTerms: terms.payment,
        paymentMethods,
        deliveryTerms: terms.delivery,
      });
      downloadBlob(blob, `devis-${quote.id.toLowerCase()}.pdf`);
      posthog.capture('quote_pdf_downloaded', { quote_id: quote.id });
    } catch (err) {
      console.error('[downloadQuotePdf] failed:', err);
      showToast('Impossible de générer le PDF. Veuillez réessayer.', true);
    } finally {
      setDownloading(null);
    }
  }, [quotes, downloading, ready, status, showToast, orgId, orgSettings, clientsMap, branding.logoPath, invoiceTemplate, paymentMethods]);

  return { download, downloading, ready };
}
