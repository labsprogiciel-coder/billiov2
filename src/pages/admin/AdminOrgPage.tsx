// /admin/:orgId (PRO-250): one organisation. Its subscription, the payments received, its
// modules, its team and what Billio did on it.

import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import Page from '@/components/Page';
import { SummaryStrip } from '@/components/DataTable';
import { ExtendDialog, PaymentDialog, PlanDialog, ResumeDialog, SuspendDialog, TrialDialog, type AdminDialog } from '@/components/admin/AdminDialogs';
import { useApp } from '@/context/AppContext';
import { AdminError, adminSetModule, fetchAdminOrg } from '@/lib/api/admin';
import {
  METHOD_LABEL, MODULE_KEYS, MODULE_LABEL, ORG_STATE_CLASS, ROLE_LABELS, adminErrorMessage, daysBetween, logText, stateText, subscriptionEnd,
  type AdminOrgRecord, type ModuleKey,
} from '@/lib/admin';
import { ACCOUNTING_ENABLED, ASSISTANT_ENABLED } from '@/lib/features';
import { PLAN_LABELS, hasFeature } from '@/lib/plans';
import { todayISO } from '@/lib/invoice-status';
import { fmtAgo, fmtDay, fmtMoment } from '@/lib/admin-format';

/** What a module is for an organisation when Billio hasn't forced it: the build, then the plan. */
function moduleDefault(key: ModuleKey, record: AdminOrgRecord): boolean {
  if (key === 'stock') return true;
  if (key === 'accounting') return ACCOUNTING_ENABLED && hasFeature(record.org.effectivePlan, 'accounting_syscohada');
  return ASSISTANT_ENABLED;
}

export default function AdminOrgPage() {
  const { orgId = '' } = useParams();
  const navigate = useNavigate();
  const { showToast } = useApp();
  const [record, setRecord] = useState<AdminOrgRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<AdminDialog | null>(null);
  const [savingModule, setSavingModule] = useState<ModuleKey | null>(null);

  const load = useCallback(() => {
    setError(null);
    return fetchAdminOrg(orgId)
      .then(setRecord)
      .catch(err => setError(adminErrorMessage(err instanceof AdminError ? err.hint : undefined)));
  }, [orgId]);
  useEffect(() => { setRecord(null); void load(); }, [load]);

  const back = { label: 'Retour aux entreprises', onClick: () => navigate('/admin') };
  if (!record) {
    return <Page title="Entreprise" back={back} status={error ? 'error' : 'loading'} skeleton={{ variant: 'default', metrics: 4, rows: 6 }} errorMessage={error} onRetry={() => void load()} />;
  }

  const { org, usage, team, payments, log } = record;
  const today = todayISO();
  const end = subscriptionEnd(org);
  const left = end ? daysBetween(today, end) : null;
  const saved = (message: string) => { setDialog(null); showToast(message); void load(); };

  const toggleModule = async (key: ModuleKey, on: boolean) => {
    setSavingModule(key);
    try {
      // Back to the default rather than a forced value when they agree: the plan keeps deciding
      await adminSetModule(org.id, key, on === moduleDefault(key, record) ? null : on);
      await load();
    } catch (err) {
      showToast(adminErrorMessage(err instanceof AdminError ? err.hint : undefined), true);
    } finally {
      setSavingModule(null);
    }
  };

  const identity = [org.ifu && `IFU ${org.ifu}`, org.rccm && `RCCM ${org.rccm}`, [org.city, org.country].filter(Boolean).join(', '), org.createdAt && `inscrite le ${fmtDay(org.createdAt.slice(0, 10))}`].filter(Boolean).join(' · ');
  const dialogProps = { org, onClose: () => setDialog(null), onSaved: saved };

  return (
    <>
      <Page
        title={<>{org.name} <span className={`dt-status ${ORG_STATE_CLASS[org.state]}`}>{stateText(org, today)}</span></>}
        documentTitle={org.name}
        subtitle={identity || undefined}
        back={back}
        actions={<>
          {org.suspendedAt
            ? <button className="btn" onClick={() => setDialog('resume')}>Réactiver le compte</button>
            : <button className="btn btn-danger" onClick={() => setDialog('suspend')}>Suspendre le compte</button>}
          <button className="btn" onClick={() => setDialog('plan')}>Changer le plan</button>
          <button className="btn btn-primary" onClick={() => setDialog('payment')}>Saisir un paiement</button>
        </>}
      >
        {org.suspendedAt && (
          <p className="adm-banner" role="status">
            <b>Compte suspendu depuis le {fmtDay(org.suspendedAt.slice(0, 10))}.</b>{org.suspendedReason ? ` Motif : ${org.suspendedReason}.` : ''} L’équipe ne peut plus rien modifier.
          </p>
        )}
        <SummaryStrip items={[
          { label: 'Factures émises ce mois', value: org.invoicesMonth, note: `${org.invoicesTotal.toLocaleString('fr-FR')} depuis l’inscription` },
          { label: 'Devis ce mois', value: usage.quotesMonth },
          { label: 'Clients', value: usage.clients.toLocaleString('fr-FR') },
          { label: 'Dernière activité', value: org.lastActivity ? fmtAgo(org.lastActivity) : '—' },
        ]} />

        <div className="adm-cols">
          <div className="adm-main">
            <section className="adm-card" aria-labelledby="adm-pay">
              <div className="adm-card-head">
                <h2 id="adm-pay">Paiements d’abonnement</h2>
                <button type="button" className="dt-linkcell" onClick={() => setDialog('payment')}>Saisir un paiement</button>
              </div>
              {payments.length === 0 ? <p className="adm-empty">Aucun paiement saisi.</p> : (
                <div className="adm-scroll">
                  <table className="adm-table">
                    <thead><tr><th scope="col">Reçu le</th><th scope="col">Plan</th><th scope="col">Moyen</th><th scope="col" className="num">Montant (F CFA)</th><th scope="col">Période payée</th></tr></thead>
                    <tbody>
                      {payments.map(p => (
                        <tr key={p.id}>
                          <td>{fmtDay(p.receivedOn)}</td>
                          <td>{PLAN_LABELS[p.plan] ?? p.plan}</td>
                          <td>{METHOD_LABEL[p.method] ?? p.method}{(p.bank || p.reference) && <span className="dt-sub">{[p.bank, p.reference].filter(Boolean).join(' · ')}</span>}{p.note && <span className="dt-sub">{p.note}</span>}</td>
                          <td className="num">{p.amount.toLocaleString('fr-FR')}</td>
                          <td>du {fmtDay(p.periodFrom)} au {fmtDay(p.periodTo)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="adm-card" aria-labelledby="adm-team">
              <div className="adm-card-head"><h2 id="adm-team">Équipe</h2><span className="dt-muted">{team.length} membre{team.length > 1 ? 's' : ''}</span></div>
              {team.length === 0 ? <p className="adm-empty">Aucun membre.</p> : (
                <div className="adm-scroll">
                  <table className="adm-table">
                    <thead><tr><th scope="col">Membre</th><th scope="col">Rôle</th><th scope="col">Dernière connexion</th></tr></thead>
                    <tbody>
                      {team.map(m => (
                        <tr key={m.userId}>
                          <td><b>{m.name || m.email}</b>{m.name && <span className="dt-sub">{m.email}</span>}</td>
                          <td>{ROLE_LABELS[m.role] ?? m.role}</td>
                          <td>{m.lastSignInAt ? fmtAgo(m.lastSignInAt) : <span className="dt-muted">jamais</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="adm-card" aria-labelledby="adm-log">
              <div className="adm-card-head"><h2 id="adm-log">Journal des actions admin</h2></div>
              {log.length === 0 ? <p className="adm-empty">Aucune action de l’équipe Billio sur ce compte.</p> : (
                <ul className="adm-log">
                  {log.map(l => <li key={l.id}>{logText(l)}<span className="dt-sub">{fmtMoment(l.at)}{l.adminName ? ` · par ${l.adminName}` : ''}</span></li>)}
                </ul>
              )}
            </section>
          </div>

          <aside className="adm-side">
            <section className="adm-card" aria-labelledby="adm-sub">
              <div className="adm-card-head"><h2 id="adm-sub">Abonnement</h2></div>
              <dl className="adm-kv">
                <div><dt>Plan</dt><dd>{PLAN_LABELS[org.plan]}{org.effectivePlan !== org.plan && <span className="dt-sub">compte comme {PLAN_LABELS[org.effectivePlan]} aujourd’hui</span>}</dd></div>
                <div><dt>{org.planStatus === 'trialing' ? 'Essai jusqu’au' : 'Payé jusqu’au'}</dt><dd>{end ? fmtDay(end) : org.plan === 'solo' ? '—' : 'Sans échéance'}</dd></div>
                {left !== null && <div><dt>{left >= 0 ? 'Reste' : 'Échu depuis'}</dt><dd>{Math.abs(left)} jour{Math.abs(left) > 1 ? 's' : ''}</dd></div>}
                <div><dt>Dernier paiement</dt><dd>{payments[0] ? fmtDay(payments[0].receivedOn) : '—'}</dd></div>
              </dl>
              <div className="adm-card-actions">
                {org.plan !== 'solo' && <button className="btn" onClick={() => setDialog('extend')}>Prolonger</button>}
                <button className="btn" onClick={() => setDialog('trial')}>Accorder un essai</button>
              </div>
              <p className="adm-help">À l’échéance, le compte repasse en Solo. Rien n’est supprimé.</p>
            </section>

            <section className="adm-card" aria-labelledby="adm-mod">
              <div className="adm-card-head"><h2 id="adm-mod">Modules</h2></div>
              <ul className="adm-modules">
                {MODULE_KEYS.map(key => {
                  const forced = org.modules[key];
                  const on = forced ?? moduleDefault(key, record);
                  // The assistant is only in builds made with it: it can be switched off here, not on
                  const unavailable = key === 'assistant' && !ASSISTANT_ENABLED;
                  return (
                    <li key={key}>
                      <div>
                        <b>{MODULE_LABEL[key].name}</b>
                        <span className="dt-sub">{MODULE_LABEL[key].help}</span>
                        <span className="dt-sub">{unavailable ? 'Pas encore disponible dans cette version' : forced === undefined ? (key === 'stock' ? 'Activé par défaut' : on ? 'Activé, selon le plan' : 'Désactivé, selon le plan') : forced ? 'Activé par Billio, quel que soit le plan' : 'Désactivé par Billio'}</span>
                      </div>
                      <button type="button" role="switch" aria-checked={on && !unavailable} aria-label={MODULE_LABEL[key].name} className={`adm-switch${on && !unavailable ? ' on' : ''}`}
                        disabled={savingModule !== null || unavailable} onClick={() => void toggleModule(key, !on)}><span /></button>
                    </li>
                  );
                })}
              </ul>
              <p className="adm-help">Chaque changement est inscrit au journal. L’équipe le voit à sa prochaine ouverture de l’app.</p>
            </section>

            <section className="adm-card" aria-labelledby="adm-contact">
              <div className="adm-card-head"><h2 id="adm-contact">Contact</h2></div>
              <dl className="adm-kv">
                <div><dt>Propriétaire</dt><dd>{team.find(m => m.role === 'owner')?.name || '—'}</dd></div>
                <div><dt>E-mail</dt><dd>{org.email || team.find(m => m.role === 'owner')?.email || '—'}</dd></div>
                <div><dt>Téléphone</dt><dd>{org.phone || '—'}</dd></div>
              </dl>
            </section>
          </aside>
        </div>
      </Page>

      {dialog === 'payment' && <PaymentDialog {...dialogProps} />}
      {dialog === 'plan' && <PlanDialog {...dialogProps} />}
      {dialog === 'trial' && <TrialDialog {...dialogProps} />}
      {dialog === 'extend' && <ExtendDialog {...dialogProps} />}
      {dialog === 'suspend' && <SuspendDialog {...dialogProps} />}
      {dialog === 'resume' && <ResumeDialog {...dialogProps} />}
    </>
  );
}
