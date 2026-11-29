// Catalogue | Stock: the two pages under « Produits » (PRO-247).

import { NavLink } from 'react-router-dom';

export default function CatalogueTabs() {
  return (
    <nav className="pg-tabs" aria-label="Produits">
      <NavLink to="/products" end className={({ isActive }) => `pg-tab${isActive ? ' on' : ''}`}>Catalogue</NavLink>
      <NavLink to="/stock" className={({ isActive }) => `pg-tab${isActive ? ' on' : ''}`}>Stock</NavLink>
    </nav>
  );
}
