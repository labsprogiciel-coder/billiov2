// The shell of /admin (PRO-250): Billio's own back office. Its bar is a different colour from the
// app's, so it is never mistaken for a customer's account. Only platform admins get in; the
// database checks every call again.

import { Link, NavLink, Navigate, Outlet } from 'react-router-dom';
import Toast from '@/components/Toast';
import { useApp } from '@/context/AppContext';

export default function AdminShell({ onLogout }: { onLogout: () => void }) {
  const { loading, isPlatformAdmin, userInitials, orgId } = useApp();
  if (loading) return null;
  if (!isPlatformAdmin) return <Navigate to="/dashboard" replace />;

  return (
    <div className="app">
      <header className="adm-bar">
        <Link to="/admin" className="adm-brand" aria-label="Billio, admin plateforme">
          <span className="adm-name">Billio</span>
          <span className="adm-tag">Admin plateforme</span>
        </Link>
        <nav className="adm-nav" aria-label="Navigation admin">
          <NavLink to="/admin" className={({ isActive }) => `adm-link${isActive ? ' on' : ''}`}>Entreprises</NavLink>
        </nav>
        {orgId && <Link to="/dashboard" className="adm-back">Retour à mon entreprise</Link>}
        <button type="button" className="adm-out" onClick={onLogout}>Se déconnecter</button>
        <span className="adm-avatar" aria-hidden="true">{userInitials}</span>
      </header>
      <div className="main-rel">
        <Outlet />
        <Toast />
      </div>
    </div>
  );
}
