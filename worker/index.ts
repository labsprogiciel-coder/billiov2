// Billio's Cloudflare Worker. Static files (the app) are served by the assets
// binding; only /api/* runs this code (wrangler.toml: run_worker_first).
//
// /api/copilotkit: the CopilotKit runtime for the in-app assistant. It calls
// Anthropic with the ANTHROPIC_API_KEY secret, which never reaches the browser,
// and only answers users who are signed in to Billio (their Supabase token is
// checked first), so nobody else can spend the key.
//
// /api/pay/*, /api/paygate/webhook: online payments through Paygate (worker/paygate.ts).
//
// /api/documents/:id/read: the Coffre's automatic reading of a document with Workers AI (worker/documents.ts, PRO-193).
//
// /api/kyb/:id/read: the automatic reading of a client's KYB document, the same way (worker/kyb.ts).

import { BuiltInAgent, CopilotRuntime, createCopilotRuntimeHandler } from '@copilotkit/runtime/v2';
import { handleDocuments, type DocumentsEnv } from './documents';
import { handleKyb } from './kyb';
import { handlePaygate, type PaygateEnv } from './paygate';
import { supabaseUser } from './supabase';

export interface Env extends PaygateEnv, DocumentsEnv {
  ASSETS: Fetcher;
  /** Secret, set on the Worker (Settings → Variables and Secrets) */
  ANTHROPIC_API_KEY: string;
  /** Public Supabase project URL (wrangler.toml [vars]) */
  SUPABASE_URL: string;
  /** Optional: Anthropic model id, e.g. claude-sonnet-5-5 */
  ASSISTANT_MODEL?: string;
}

const PROMPT = `Tu es l'assistant de gestion de Billio, une application de facturation pour les entreprises du Burkina Faso.
Tu aides le dirigeant ou le gestionnaire de l'entreprise : suivi des factures et des encaissements, clients en retard de paiement, priorités de relance, chiffre d'affaires, et questions sur les mentions obligatoires des factures (DGI, facture normalisée).
Réponds en français, de façon brève et concrète, avec les montants en F CFA (espace comme séparateur de milliers).
Appuie-toi uniquement sur les données fournies dans le contexte de l'application. Si une information manque, dis-le au lieu de l'inventer.
Tu ne peux pas modifier les données : propose plutôt l'action à faire dans Billio, ou utilise les outils mis à ta disposition (par exemple ouvrir une facture).
Pour les questions fiscales ou juridiques précises, rappelle de vérifier auprès d'un comptable ou de la DGI.`;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/api/copilotkit' || url.pathname.startsWith('/api/copilotkit/')) {
      if (!env.ANTHROPIC_API_KEY) return json(503, { error: 'assistant_not_configured' });
      if (request.method !== 'OPTIONS' && !(await supabaseUser(request, env))) {
        return json(401, { error: 'not_signed_in' });
      }
      // Built per request: Workers forbid random values (thread ids) at module scope
      const runtime = new CopilotRuntime({
        agents: {
          default: new BuiltInAgent({
            model: `anthropic:${env.ASSISTANT_MODEL || 'claude-sonnet-5-5'}`,
            apiKey: env.ANTHROPIC_API_KEY,
            prompt: PROMPT,
            maxSteps: 4,
          }),
        },
      });
      return createCopilotRuntimeHandler({ runtime, basePath: '/api/copilotkit' })(request);
    }

    // online payments by PI-SPI through Paygate, and the public payment page (worker/paygate.ts)
    const pay = await handlePaygate(request, env, url);
    if (pay) return pay;

    // automatic reading of the Coffre's documents (worker/documents.ts)
    const docs = await handleDocuments(request, env, url);
    if (docs) return docs;

    // automatic reading of the clients' KYB documents (worker/kyb.ts)
    const kyb = await handleKyb(request, env, url);
    if (kyb) return kyb;

    if (url.pathname.startsWith('/api/')) return json(404, { error: 'not_found' });
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
