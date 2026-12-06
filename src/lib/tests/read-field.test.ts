import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReadField from '@/components/vault/ReadField';

// Phase 5.3: an AI-read value is marked by a « Lu par l'IA » pill, not a coloured side stripe.
const render = (state: 'ocr' | 'ocr-check' | 'user' | 'empty') => renderToStaticMarkup(createElement(ReadField, {
  label: 'Montant', display: '12 000 FCFA', state, initial: '12000', input: 'amount', editable: true,
  onSave: async () => true,
}));

describe('ReadField', () => {
  it.each(['ocr', 'ocr-check'] as const)('shows the « Lu par l\'IA » pill on a value read by the model (%s)', state => {
    const html = render(state);
    expect(html).toContain('vault-ai-pill');
    expect(html).toMatch(/Lu par l(&#x27;|')IA/);
    expect(html).toContain('ai-value');
  });

  it('puts the pill in the label row so the value keeps the full width', () => {
    const html = render('ocr-check');
    expect(html).toMatch(/<span class="vault-field-head"><span class="vault-field-label">Montant<\/span><span class="vault-ai-pill">/);
    expect(html).toMatch(/<span class="vault-field-value"><span class="vault-field-text">12 000 FCFA<\/span><span class="vault-check">/);
  });

  it('keeps « à vérifier » on a value to check', () => {
    expect(render('ocr-check')).toContain('à vérifier');
    expect(render('ocr')).not.toContain('à vérifier');
  });

  it.each(['user', 'empty'] as const)('shows no pill on a value not read by the model (%s)', state => {
    const html = render(state);
    expect(html).not.toContain('vault-ai-pill');
    expect(html).not.toMatch(/Lu par l/);
    expect(html).not.toContain('ai-value');
  });
});
