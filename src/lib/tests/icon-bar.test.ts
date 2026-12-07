import { describe, expect, it, vi } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import IconBar, { IconButton } from '@/components/IconBar';
import { ICONS } from '@/icons';
import { fitRowActions, iconTone, TONED_ICONS } from '@/lib/icon-tone';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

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
    for (const name of ['cash', 'receipt', 'bell', 'file-plus', 'download', 'copy', 'pencil', 'history', 'eye', 'trash', 'box-plus', 'check', 'x', 'arrow-right', 'edit', 'dots']) {
      expect(ICONS[name], name).toBeDefined();
    }
  });
});

describe('icon colour by action family', () => {
  it('maps each action to the family the board gives it', () => {
    // Argent ou stock qui rentre
    for (const i of ['cash', 'box-plus', 'package', 'check']) expect(iconTone(i), i).toBe('pay');
    // À relancer
    expect(iconTone('bell')).toBe('warn');
    // Refuser, supprimer
    for (const i of ['x', 'trash']) expect(iconTone(i), i).toBe('danger');
    // Créer, modifier, avancer
    for (const i of ['file-plus', 'edit', 'pencil', 'arrow-right', 'receipt-minus']) expect(iconTone(i), i).toBe('brand');
    // Consulter, exporter, « ⋯ »
    for (const i of ['download', 'eye', 'history', 'copy', 'dots']) expect(iconTone(i), i).toBe('neutral');
    expect(iconTone('unknown-icon')).toBe('neutral');
  });

  it('gives a family to every icon the app passes to an IconButton or a row action', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) { if (f !== 'tests') walk(p); } else if (p.endsWith('.tsx')) files.push(p);
      }
    };
    walk(join(__dirname, '..', '..'));
    const used = new Set<string>();
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      if (!/IconButton|IconAction/.test(src)) continue;
      for (const m of src.matchAll(/<IconButton[^>]*?\sicon="([a-z0-9-]+)"/gs)) used.add(m[1]);
      for (const m of src.matchAll(/\{[^{}]*\bicon: '([a-z0-9-]+)'[^{}]*\blabel: '/g)) used.add(m[1]);
    }
    expect(used.size).toBeGreaterThan(10);
    for (const i of used) {
      expect(TONED_ICONS[i], `${i} has no family`).toBeDefined();
      expect(ICONS[i], `${i} is not an icon`).toBeDefined();
    }
  });

  it('colours the icon from its name, `tone` and `danger` winning', () => {
    const cls = (props: Record<string, unknown>) =>
      renderToStaticMarkup(h(IconButton, { icon: 'cash', label: 'Encaisser', onClick: vi.fn(), ...props })).match(/class="([^"]*)"/)?.[1];
    expect(cls({})).toBe('ib-btn tone-pay');
    expect(cls({ icon: 'bell' })).toBe('ib-btn tone-warn');
    expect(cls({ icon: 'download' })).toBe('ib-btn tone-neutral');
    expect(cls({ icon: 'trash', danger: true })).toBe('ib-btn tone-danger');
    expect(cls({ icon: 'download', danger: true })).toBe('ib-btn tone-danger');
    expect(cls({ icon: 'download', tone: 'brand' })).toBe('ib-btn tone-brand');
  });
});

describe('fitRowActions', () => {
  const a = (key: string, extra: { forward?: boolean; danger?: boolean } = {}): { key: string; forward?: boolean; danger?: boolean } => ({ key, ...extra });
  const keys = (r: { visible: { key: string }[]; menu: { key: string }[] }) => [r.visible.map(x => x.key), r.menu.map(x => x.key)];

  it('keeps up to 3 actions visible, Supprimer included', () => {
    expect(keys(fitRowActions([a('edit'), a('pdf'), a('del', { danger: true })]))).toEqual([['edit', 'pdf', 'del'], []]);
  });

  it('beyond 3, keeps the 2 that move the row forward and puts the rest in « ⋯ », Supprimer last', () => {
    const r = fitRowActions([a('del', { danger: true }), a('rem'), a('acc', { forward: true }), a('inv'), a('dec', { forward: true }), a('pdf')]);
    expect(keys(r)).toEqual([['acc', 'dec'], ['rem', 'inv', 'pdf', 'del']]);
  });

  it('without forward actions, keeps the first ones', () => {
    expect(keys(fitRowActions([a('x'), a('y'), a('z'), a('w')]))).toEqual([['x', 'y'], ['z', 'w']]);
    expect(keys(fitRowActions([a('x'), a('y'), a('z'), a('w')], 4))).toEqual([['x', 'y', 'z', 'w'], []]);
  });
});
