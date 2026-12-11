import 'dotenv/config';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
if (getApps().length === 0) {
  const sa = JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64!, 'base64').toString('utf8'));
  initializeApp({ credential: cert(sa) });
}
// SOMENTE LEITURA (count(), ~1 leitura a cada 1000 docs): quantos daily_records o painel do gestor lê
// em 30 dias (getDailyRecordsByLeaderRange busca o período inteiro de todo mundo e filtra em memória)
async function main() {
  const db = getFirestore();
  const c = await db.collection('daily_records').where('date', '>=', '2026-11-10').where('date', '<=', '2026-12-10').count().get();
  const a = await db.collection('audit_log').where('created_at', '>=', '2026-12-09T03:00:00Z').where('created_at', '<', '2026-12-10T03:00:00Z').count().get();
  console.log(`daily_records de 10/11 a 10/12: ${c.data().count}`);
  console.log(`audit_log gravados em 09/12 (BRT): ${a.data().count}`);
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
