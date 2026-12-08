import { useState } from 'react';
import { usePermissions } from '@/lib/use-permissions';
import { useNavigate } from 'react-router-dom';
import Icon from '@/components/Icon';
import ConfirmModal from '@/components/ConfirmModal';
import ConfirmRow from '@/components/ConfirmRow';
import { PageSkeleton } from '@/components/SkeletonLoader';
import { useApp } from '@/context/AppContext';
import { removeQuote } from '@/lib/api/quotes';
import { saveQuoteDraft } from '@/lib/api/quote-drafts';
import { fetchLineItems } from '@/lib/api/line-items';
import Page from '@/components/Page';
import QuoteList from '@/components/sales/QuoteList';
import { useCommandIntent } from '@/lib/command-intent';

/**
 * Devis: the list (PRO-165). Quotes are written on their own page, /quotes/new (PRO-185).
 * The client's answer, reminders and PDFs happen in the list itself (lot 3).
 */
export default function QuotesPage() {
  const { writable, deletable } = usePermissions();
  const { showToast, quotes, setQuotes, orgId, loading } = useApp();
  const [duplicating, setDuplicating] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  // The copy just made: it stays in the list (« Brouillons ») with its green line and « Annuler »
  const [copy, setCopy] = useState<{ id: string; from: string } | null>(null);
  const navigate = useNavigate();

  // From the command box (PRO-162): a new quote, maybe for a client
  useCommandIntent(intent => {
    if (intent.command !== 'new-quote' || !writable) return false;
    navigate(intent.client ? `/quotes/new?client=${encodeURIComponent(intent.client)}` : '/quotes/new', { replace: true });
    return 'navigated';
  }, !loading);

  // A new draft with the same client, subject and lines, dated today. No page change and no
  // floating toast: the draft shows in « Brouillons » with a green line whose « Annuler » deletes it.
  async function duplicateQuote(id: string, e?: React.MouseEvent) {
    e?.stopPropagation();
    const quote = quotes.find(q => q.id === id);
    if (!quote || duplicating) return;
    setDuplicating(id);
    try {
      const lines = await fetchLineItems(orgId, { quoteId: id });
      const validDays = Math.max(1, Math.round((Date.parse(quote.valid) - Date.parse(quote.issued)) / 86_400_000)) || 14;
      const issued = new Date().toISOString().slice(0, 10);
      const valid = new Date(Date.now() + validDays * 86_400_000).toISOString().slice(0, 10);
      // The copy and its lines are created together (PRO-183)
      const created = await saveQuoteDraft(orgId, {
        fields: { client: quote.client, subject: quote.subject, issued, valid, discountPct: quote.discountPct ?? 0, amount: quote.amount, notes: quote.notes ?? null },
        lines,
      });
      const newId = created.id;
      setQuotes(prev => prev.some(q => q.id === newId) ? prev : [created, ...prev]);
      setCopy({ id: newId, from: id });
    } catch (err) {
      console.error('[duplicateQuote] failed:', err);
      showToast('Impossible de dupliquer le devis. Veuillez réessayer.', true);
    } finally {
      setDuplicating(null);
    }
  }

  async function undoCopy(newId: string) {
    try {
      await removeQuote(orgId, newId);
    } catch (err) {
      console.error('[undoCopy] failed:', err);
      throw new Error('La copie n’a pas pu être supprimée. Réessayez.');
    }
    setQuotes(prev => prev.filter(q => q.id !== newId));
    setCopy(null);
  }

  function handleDelete(id: string, e?: React.MouseEvent) {
    e?.stopPropagation();
    setDeleteId(id);
  }

  async function confirmDelete() {
    if (!deleteId) return;
    const id = deleteId;
    setDeleteId(null);
    const previous = quotes;
    setQuotes(prev => prev.filter(q => q.id !== id));
    try {
      await removeQuote(orgId, id);
      showToast(`Devis ${id} supprimé`);
    } catch (err) {
      console.error('[removeQuote] failed:', err);
      setQuotes(previous);
      showToast('Erreur lors de la suppression du devis. Veuillez réessayer.', true);
    }
  }

  if (loading) return <PageSkeleton title="Devis" subtitle="Estimations envoyées avant facturation" metrics={0} rows={6} />;

  return (
    <>
      <Page
        title="Devis"
        subtitle="Estimations envoyées avant facturation"
        actions={writable && (
          <button className="btn btn-primary" onClick={() => navigate('/quotes/new')}>
            <Icon name="plus" size={16} />
            Nouveau devis
          </button>
        )}
      >
        <QuoteList
          writable={writable}
          deletable={deletable}
          onOpen={id => navigate(`/quotes/${id}`)}
          onEdit={id => navigate(`/quotes/${id}/edit`)}
          onConvert={q => navigate(`/invoices/new?quote=${encodeURIComponent(q.id)}`)}
          onDuplicate={id => void duplicateQuote(id)}
          onDelete={id => handleDelete(id)}
          duplicating={duplicating !== null}
          notice={copy && {
            quoteId: copy.id,
            node: <ConfirmRow key={copy.id} text={`${copy.id} créé à partir de ${copy.from}`} onUndo={() => undoCopy(copy.id)} onExpire={() => setCopy(null)} />,
          }}
        />
      </Page>
      {deleteId && (
        <ConfirmModal
          title="Supprimer le devis"
          body={`Supprimer le devis ${deleteId} ? Cette action est irréversible.`}
          confirmLabel="Supprimer le devis"
          onConfirm={confirmDelete}
          onClose={() => setDeleteId(null)}
        />
      )}
    </>
  );
}
