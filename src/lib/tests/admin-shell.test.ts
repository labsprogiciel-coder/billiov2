// A suspended organisation (PRO-250) sees one screen instead of the app; /admin lets in platform
// admins only.
import { describe, expect, it, vi } from 'vitest';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const state = vi.hoisted(() => ({ suspended: null as { reason: string } | null, isPlatformAdmin: false, loading: false }));

vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/components/TopNav', () => ({ default: () => 'TOPNAV' }));
vi.mock('@/components/Toast', () => ({ default: () => null }));
vi.mock('@/context/AppContext', () => ({
  useApp: () => ({
    userRole: 'admin', loading: state.loading, suspended: state.suspended, isPlatformAdmin: state.isPlatformAdmin,
    orgSettings: { name: 'Imprimerie du Sahel' }, modules: {}, userInitials: 'SW', orgId: 'org-1',
  }),
}));

import AppShell from '@/components/AppShell';
import AdminShell from '@/components/admin/AdminShell';

const h = createElement;
const render = (shell: ComponentType<{ onLogout: () => void }>, path: string) => renderToStaticMarkup(
  h(MemoryRouter, { initialEntries: [path] },
    h(Routes, null,
      h(Route, { element: h(shell, { onLogout: () => {} }) }, h(Route, { path, element: 'PAGE' })),
      h(Route, { path: '/dashboard', element: 'DASHBOARD' }))));

describe('a suspended organisation', () => {
  it('opens the app when it is not suspended', () => {
    Object.assign(state, { suspended: null, isPlatformAdmin: false, loading: false });
    const html = render(AppShell, '/invoices');
    expect(html).toContain('TOPNAV');
    expect(html).toContain('PAGE');
    expect(html).not.toContain('Compte suspendu');
  });

  it('sees the reason and the way out, not the app', () => {
    Object.assign(state, { suspended: { reason: 'Chèque impayé' }, isPlatformAdmin: false });
    const html = render(AppShell, '/invoices');
    expect(html).toContain('Compte suspendu');
    expect(html).toContain('Imprimerie du Sahel');
    expect(html).toContain('Motif : Chèque impayé.');
    expect(html).toContain('Se déconnecter');
    expect(html).not.toContain('TOPNAV');
    expect(html).not.toContain('PAGE');
    expect(html).not.toContain('Admin plateforme');
  });

  it('still offers /admin to a platform admin', () => {
    Object.assign(state, { suspended: { reason: '' }, isPlatformAdmin: true });
    const html = render(AppShell, '/invoices');
    expect(html).toContain('href="/admin"');
    expect(html).not.toContain('Motif');
  });
});

describe('/admin', () => {
  it('sends anyone else back to the app', () => {
    Object.assign(state, { suspended: null, isPlatformAdmin: false, loading: false });
    // A redirect: nothing of /admin is drawn (the static render doesn't follow it)
    const html = render(AdminShell, '/admin');
    expect(html).not.toContain('PAGE');
    expect(html).not.toContain('Admin plateforme');
  });

  it('shows nothing until it knows who is asking', () => {
    Object.assign(state, { isPlatformAdmin: false, loading: true });
    expect(render(AdminShell, '/admin')).toBe('');
  });

  it('opens for a platform admin, even of a suspended organisation', () => {
    Object.assign(state, { suspended: { reason: 'x' }, isPlatformAdmin: true, loading: false });
    const html = render(AdminShell, '/admin');
    expect(html).toContain('Admin plateforme');
    expect(html).toContain('PAGE');
  });
});
