import 'dotenv/config';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

if (getApps().length === 0) {
  const sa = JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64!, 'base64').toString('utf8'));
  initializeApp({ credential: cert(sa) });
}

// SOMENTE LEITURA — SYNC_ERROR / SYNC_COMPLETED desde 08/12 12:00 UTC: mensagens agrupadas e horários (BRT)
async function main() {
  const db = getFirestore();
  const rows = (await db.collection('audit_log').where('created_at', '>=', '2026-12-08T12:00:00Z').get()).docs.map(d => d.data());
  console.log(`${rows.length} registros lidos`);
  const t = (iso: string) => new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const groups = new Map<string, string[]>();
  for (const r of rows.filter(r => ['SYNC_ERROR', 'SYNC_COMPLETED', 'CHECK_SKIPPED_STALE_DATA'].includes(r.action))) {
    const msg = `${r.action} ${String(r.details ?? '').replace(/\d{4}-\d{2}-\d{2}/g, 'DATA').replace(/\d+/g, 'N').slice(0, 160)}`;
    if (!groups.has(msg)) groups.set(msg, []);
    groups.get(msg)!.push(r.created_at);
  }
  for (const [msg, times] of groups) {
    times.sort();
    console.log(`\n[${times.length}x] ${msg}\n   primeiro ${t(times[0])} | último ${t(times[times.length - 1])}`);
  }
  const ok = rows.filter(r => r.action === 'SYNC_COMPLETED').map(r => r.created_at).sort();
  console.log(`\nSYNC_COMPLETED: ${ok.map(t).join(' | ')}`);
  const errs = rows.filter(r => r.action === 'SYNC_ERROR').sort((a, b) => a.created_at.localeCompare(b.created_at));
  console.log('\nExemplos de SYNC_ERROR (3 primeiros e 3 últimos):');
  for (const r of [...errs.slice(0, 3), ...errs.slice(-3)]) console.log(`  ${t(r.created_at)} ${r.entity_type}:${r.entity_id ?? '-'} ${String(r.details).slice(0, 220)}`);
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
