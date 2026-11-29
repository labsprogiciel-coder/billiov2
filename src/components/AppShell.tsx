import { lazy, Suspense } from 'react';
import { Link, Outlet } from 'react-router-dom';
import TopNav from '@/components/TopNav';
import Icon from '@/components/Icon';
import Toast from '@/components/Toast';
import { useApp } from '@/context/AppContext';
import { ASSISTANT_ENABLED } from '@/lib/features';
import { useModules } from '@/lib/use-modules';

// Its own chunk, and only built when the assistant is switched on: with the
// flag off the import is dropped, so CopilotKit adds nothing to the app or its
// offline cache
const Assistant = ASSISTANT_ENABLED ? lazy(() => import('@/components/Assistant')) : null;

export default function AppShell({ onLogout }: { onLogout: () => void }) {
  const { userRole, loading, suspended, isPlatformAdmin, orgSettings } = useApp();
  const { assistant } = useModules();

  // Billio suspended the organisation (PRO-250): nothing opens but the way out. The database
  // refuses its writes too. /admin has its own shell, so a platform admin still reaches it.
  if (!loading && suspended) {
    return (
      <div className="app">
        <main className="suspended" role="alert">
          <Icon name="alert-triangle" size={28} ariaHidden />
          <h1>Compte suspendu</h1>
          <p>
            L’accès de {orgSettings.name || 'votre entreprise'} à Billio est suspendu.
            {suspended.reason ? <> Motif : {suspended.reason}.</> : null} Vos données sont conservées, rien n’est supprimé.
          </p>
          <p>Pour rétablir l’accès, contactez l’équipe Billio.</p>
          <div className="suspended-actions">
            {isPlatformAdmin && <Link className="btn" to="/admin">Admin plateforme</Link>}
            <button type="button" className="btn btn-primary" onClick={onLogout}>Se déconnecter</button>
          </div>
        </main>
        <Toast />
      </div>
    );
  }

  return (
    <div className="app">
      <TopNav onLogout={onLogout} />
      <div className="main-rel">
        {/* Observers (PRO-174): every page opens, nothing changes */}
        {!loading && userRole === 'observer' && (
          <div className="readonly-banner" role="status">
            <Icon name="eye" size={14} ariaHidden /> <b>Lecture seule</b> · vous pouvez tout consulter et exporter.
          </div>
        )}
        <Outlet />
        {Assistant && assistant && <Suspense fallback={null}><Assistant /></Suspense>}
        <Toast />
      </div>
    </div>
  );
}
