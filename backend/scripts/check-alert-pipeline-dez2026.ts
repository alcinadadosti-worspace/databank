import 'dotenv/config';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

if (getApps().length === 0) {
  const sa = JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64!, 'base64').toString('utf8'));
  initializeApp({ credential: cert(sa) });
}

// SOMENTE LEITURA — o job diário de alertas (10:00 seg-sáb) rodou desde 05/12? Conta por dia (BRT)
// os envios do Slack e as ações de sistema, e mostra feriados cadastrados no período.
async function main() {
  const db = getFirestore();
  console.log('agora (BRT):', new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }));
  const rows = (await db.collection('audit_log').where('created_at', '>=', '2026-12-05T00:00:00Z').get()).docs.map(d => d.data());
  const byDay = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const a = String(r.action);
    if (!(a.startsWith('SLACK_') || a.startsWith('MANAGER_') || a.startsWith('CHECK_') || a.includes('SYNC') || a.includes('ERROR') || a.includes('REMINDER'))) continue;
    const day = new Date(r.created_at).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    if (!byDay.has(day)) byDay.set(day, new Map());
    byDay.get(day)!.set(a, (byDay.get(day)!.get(a) ?? 0) + 1);
  }
  for (const day of [...byDay.keys()].sort()) {
    console.log(`\n${day}: ${[...byDay.get(day)!.entries()].sort().map(([a, n]) => `${a}=${n}`).join('  ')}`);
  }
  const special = rows.filter(r => ['CHECK_SKIPPED_STALE_DATA', 'MANAGER_DAILY_SUMMARY_ERROR', 'MANAGER_WEEKLY_ALERT_ERROR', 'MANAGER_DAILY_SUMMARIES_SENT'].includes(r.action));
  console.log('\nDetalhes:');
  for (const r of special.sort((a, b) => a.created_at.localeCompare(b.created_at))) console.log(`  ${r.created_at} ${r.action}: ${String(r.details).slice(0, 200)}`);
  const hol = (await db.collection('holidays').get()).docs.map(d => d.data()).filter(h => String(h.date ?? '').startsWith('2026-12'));
  console.log('\nFeriados cadastrados em dez/2026:', hol.map(h => `${h.date} ${h.name ?? ''} ${h.type ?? ''}${h.employee_ids ? ` (municipal, ${h.employee_ids.length} pessoas)` : ''}`).join(' | ') || 'nenhum');
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
