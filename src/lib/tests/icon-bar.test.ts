import { describe, expect, it, vi } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import IconBar, { IconButton } from '@/components/IconBar';
import { ICONS } from '@/icons';

describe('IconButton', () => {
  const name = (props: Record<string, unknown>) =>
    renderToStaticMarkup(h(IconButton, { icon: 'bell', label: 'Relancer', onClick: vi.fn(), ...props })).match(/aria-label="([^"]*)"/)?.[1];

  it('names the button with its label and what its badge counts', () => {
    expect(name({ badge: { count: 1, label: '1 facture en retard' } })).toBe('Relancer · 1 facture en retard');
    expect(name({ badge: { count: 0, label: '0 facture en retard' } })).toBe('Relancer');
    expect(name({ disabled: true, hint: 'Déjà réglée' })).toBe('Relancer · Déjà réglée');
    expect(name({ hint: 'Déjà réglée' })).toBe('Relancer');
  });

  it('renders a labelled button with a tooltip and a hidden badge count', () => {
    const html = renderToStaticMarkup(h(IconButton, { icon: 'bell', label: 'Relancer', onClick: vi.fn(), badge: { count: 2, label: '2 factures en retard' } }));
    expect(html).toContain('aria-label="Relancer · 2 factures en retard"');
    expect(html).toContain('<span class="ib-badge" aria-hidden="true">2</span>');
    // The tooltip says what the badge counts, as the board draws it
    expect(html).toContain('<span class="ib-tip" aria-hidden="true">Relancer · 2 factures en retard</span>');
  });

  it('stays focusable when disabled and shows the hint as tooltip', () => {
    const html = renderToStaticMarkup(h(IconButton, { icon: 'cash', label: 'Encaisser', onClick: vi.fn(), disabled: true, hint: 'Déjà réglée' }));
    expect(html).toContain('aria-disabled="true"');
    expect(html).not.toMatch(/\sdisabled=""/);
    expect(html).toContain('>Déjà réglée</span>');
  });
});

describe('IconBar', () => {
  it('groups buttons and puts a separator before trailing items', () => {
    const html = renderToStaticMarkup(h(IconBar, {
      label: 'Actions pour FACT-2026-0031',
      trailing: h(IconButton, { icon: 'pencil', label: 'Modifier', onClick: vi.fn() }),
      children: h(IconButton, { icon: 'download', label: 'Télécharger', onClick: vi.fn() }),
    }));
    expect(html).toMatch(/^<div class="ib-bar" role="group" aria-label="Actions pour FACT-2026-0031">/);
    expect(html.indexOf('Télécharger')).toBeLessThan(html.indexOf('ib-sep'));
    expect(html.indexOf('ib-sep')).toBeLessThan(html.indexOf('Modifier'));
  });

  it('has the icons the row actions use', () => {
    for (const name of ['cash', 'receipt', 'bell', 'file-plus', 'download', 'copy', 'pencil', 'history', 'eye', 'trash']) {
      expect(ICONS[name], name).toBeDefined();
    }
  });
});
