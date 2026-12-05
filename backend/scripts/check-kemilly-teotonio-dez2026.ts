import 'dotenv/config';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

// SÓ LEITURA — estado da Kemilly (10) e da Taciane (11) antes de Teotônio virar da Kemilly (dez/2026)
if (getApps().length === 0) {
  const sa = JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64!, 'base64').toString('utf8'));
  initializeApp({ credential: cert(sa) });
}
const db = getFirestore();

async function main() {
  for (const id of ['10', '11']) {
    const l = (await db.collection('leaders').doc(id).get()).data();
    console.log(`leaders/${id}:`, JSON.stringify(l));
  }
  const all = (await db.collection('employees').get()).docs.map(d => ({ doc: d.id, ...d.data() } as any));
  const rel = all.filter(e =>
    [10, 11].includes(e.leader_id) || [10, 11].includes(e.secondary_approver_id) ||
    [10, 11].includes(e.alert_cover_leader_id) || [47, 49].includes(e.id));
  console.log(`\n${rel.length} colaboradores ligados a 10/11:`);
  for (const e of rel.sort((a, b) => (a.leader_id ?? 0) - (b.leader_id ?? 0) || a.id - b.id)) {
    console.log(`  emp ${e.id} (doc ${e.doc}) ${e.name} | leader=${e.leader_id} unit=${e.unit_name ?? '-'} sec=${e.secondary_approver_id ?? '-'} alertCover=${e.alert_cover_leader_id ?? '-'} noPunch=${e.no_punch_required ?? '-'} slack=${e.slack_id ?? '-'} sat=${e.saturday_minutes ?? '-'} sched=${e.schedule_type ?? '-'}`);
  }
  const otherCovers = (await db.collection('leaders').get()).docs.map(d => d.data()).filter(l => l.cover_leader_id != null);
  console.log('\nLíderes com cover_leader_id:', otherCovers.map(l => `${l.id} ${l.name} → ${l.cover_leader_id}`));
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
