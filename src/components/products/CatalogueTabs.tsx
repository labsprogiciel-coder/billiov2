// Catalogue | Stock: the two pages under « Produits » (PRO-247).

import { NavLink } from 'react-router-dom';
import { useModules } from '@/lib/use-modules';

export default function CatalogueTabs() {
  // Without the stock module there is one page, so no tabs
  if (!useModules().stock) return null;
  return (
    <nav className="pg-tabs" aria-label="Produits">
      <NavLink to="/products" end className={({ isActive }) => `pg-tab${isActive ? ' on' : ''}`}>Catalogue</NavLink>
      <NavLink to="/stock" className={({ isActive }) => `pg-tab${isActive ? ' on' : ''}`}>Stock</NavLink>
    </nav>
  );
}
