import 'dotenv/config';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

if (getApps().length === 0) {
  const sa = JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64!, 'base64').toString('utf8'));
  initializeApp({ credential: cert(sa) });
}
const db = getFirestore();

// Leitura apenas: auditoria recente (Sandra 32, migrations de deploy, líderes 4/7/9)
async function main() {
  const snap = await db.collection('audit_log').where('created_at', '>=', '2026-11-10').get();
  const rows = snap.docs.map(d => d.data() as any).sort((a, b) => a.created_at.localeCompare(b.created_at));
  console.log(`audit_log desde 10/11: ${rows.length}`);
  for (const r of rows) {
    const txt = `${r.action} ${r.entity_type} ${r.entity_id ?? ''} ${r.details ?? ''}`;
    if (/MIGRATION|sandra|\b32\b|leader|gestor|Erick|Ana Clara|Jonathan|Gessica|Jordelle/i.test(txt)) {
      console.log(`${r.created_at} | ${r.action} | ${r.entity_type} ${r.entity_id ?? ''} | ${String(r.details ?? '').slice(0, 220)}`);
    }
  }
  const mig = await db.collection('audit_log').where('action', '==', 'MIGRATION').get();
  const last = mig.docs.map(d => d.data() as any).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 5);
  console.log('\nÚltimas MIGRATION:');
  last.forEach(r => console.log(`  ${r.created_at} | ${r.details}`));

  // Pendências dos times envolvidos
  const emps = (await db.collection('employees').get()).docs.map(d => d.data() as any);
  const involved = new Set(emps.filter(e => [4, 7, 9].includes(e.leader_id)).map(e => e.id));
  const [adj, just] = await Promise.all([
    db.collection('punch_adjustments').where('status', '==', 'pending').get(),
    db.collection('justifications').where('status', '==', 'pending').get(),
  ]);
  const name = (id: number) => emps.find(e => e.id === id)?.name;
  console.log('\nAjustes pendentes (times 4/7/9):');
  adj.docs.map(d => d.data() as any).filter(a => involved.has(a.employee_id))
    .forEach(a => console.log(`  #${a.id} emp ${a.employee_id} ${name(a.employee_id)} (leader ${emps.find(e => e.id === a.employee_id)?.leader_id}) ${a.date ?? ''} keys=${Object.keys(a).join(',')}`));
  console.log('Justificativas pendentes (times 4/7/9):');
  just.docs.map(d => d.data() as any).filter(j => involved.has(j.employee_id))
    .forEach(j => console.log(`  #${j.id} emp ${j.employee_id} ${name(j.employee_id)} keys=${Object.keys(j).join(',')}`));

  // Quem tem unit_name apontando para os cards envolvidos
  console.log('\nunit_name em cards VD:');
  emps.filter(e => /VD|Supervisoras|Sal[aã]o/i.test(e.unit_name ?? ''))
    .forEach(e => console.log(`  ${e.id} ${e.name} leader=${e.leader_id} unit=${e.unit_name}`));

  // Jonathan: o que existe dele
  const [vs, users] = await Promise.all([
    db.collection('vacation_schedules').where('employee_id', '==', 2).get(),
    db.collection('users').get(),
  ]);
  console.log(`\nJonathan (emp 2) vacation_schedules: ${vs.size}`);
  vs.docs.forEach(v => console.log(`  ${v.id}: ${JSON.stringify(v.data())}`));
  console.log('users com slack dos envolvidos:');
  const slacks = ['U07L4D3EWJW', 'U07KPE840MD', 'U08F9KK0AAG', 'U09G04R3CNP', 'U088986S1L0'];
  users.docs.map(d => d.data() as any).filter(u => slacks.includes(u.slack_id))
    .forEach(u => console.log(`  ${u.id} ${u.name} slack=${u.slack_id} role=${u.role} emp=${u.employee_id} leader=${u.leader_id}`));
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
