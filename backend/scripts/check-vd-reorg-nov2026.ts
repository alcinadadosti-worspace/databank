import 'dotenv/config';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

if (getApps().length === 0) {
  const sa = JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64!, 'base64').toString('utf8'));
  initializeApp({ credential: cert(sa) });
}

const db = getFirestore();

// Leitura apenas: estado atual para a reorganização do VD (nov/2026)
const NEEDLES = [
  'erick', 'ana clara', 'gessica', 'géssica', 'jonathan', 'jordelle', 'juliana', 'lays', 'raquele',
  'valesca', 'yasmim', 'yasmin', 'romulo', 'rômulo',
];

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

async function main() {
  const leaders = await db.collection('leaders').get();
  console.log('=== LEADERS ===');
  for (const d of leaders.docs.sort((a, b) => Number(a.id) - Number(b.id))) {
    const x = d.data();
    console.log(`${d.id}\t${x.name}\tsector=${x.sector}\tparent=${x.parent_leader_id}\tslack=${x.slack_id}\tcover=${x.cover_leader_id ?? '-'}`);
  }

  const employees = await db.collection('employees').get();
  console.log(`\n=== EMPLOYEES (${employees.size}) que batem com os nomes ===`);
  for (const d of employees.docs.sort((a, b) => Number(a.id) - Number(b.id))) {
    const x = d.data();
    const n = norm(String(x.name));
    if (NEEDLES.some(k => n.includes(norm(k)))) {
      console.log(`${d.id}\t${x.name}\tleader=${x.leader_id}\tunit=${x.unit_name ?? '-'}\tsab=${x.saturday_minutes ?? '-'}\tslack=${x.slack_id}\tsolides=${x.solides_employee_id}\tnopunch=${x.no_punch_required}\tsec=${x.secondary_approver_id ?? '-'}\talertcover=${x.alert_cover_leader_id ?? '-'}`);
    }
  }

  for (const lid of [1, 3, 4, 7, 9]) {
    const team = employees.docs.filter(d => d.data().leader_id === lid);
    console.log(`\n=== Time leader_id=${lid} (${team.length}) ===`);
    for (const d of team.sort((a, b) => Number(a.id) - Number(b.id))) {
      const x = d.data();
      console.log(`  ${d.id}\t${x.name}\tunit=${x.unit_name ?? '-'}\tsab=${x.saturday_minutes ?? '-'}\tnopunch=${x.no_punch_required}\tsec=${x.secondary_approver_id ?? '-'}`);
    }
  }

  // Quem referencia os líderes 4/7/9 em outros campos
  console.log('\n=== Referências a 4/7/9 em secondary_approver_id / alert_cover_leader_id ===');
  for (const d of employees.docs) {
    const x = d.data();
    if ([4, 7, 9].includes(x.secondary_approver_id) || [4, 7, 9].includes(x.alert_cover_leader_id)) {
      console.log(`  ${d.id}\t${x.name}\tleader=${x.leader_id}\tsec=${x.secondary_approver_id}\talertcover=${x.alert_cover_leader_id}`);
    }
  }
  for (const d of leaders.docs) {
    const x = d.data();
    if ([4, 7, 9].includes(x.cover_leader_id) || [4, 7, 9].includes(x.parent_leader_id)) {
      console.log(`  leaders/${d.id} ${x.name} cover=${x.cover_leader_id} parent=${x.parent_leader_id}`);
    }
  }

  const counters = await db.collection('counters').get();
  console.log('\n=== COUNTERS ===');
  counters.docs.forEach(d => console.log(`${d.id}=${JSON.stringify(d.data())}`));
  const maxEmp = Math.max(...employees.docs.map(d => Number(d.id)).filter(n => !isNaN(n)));
  const maxLead = Math.max(...leaders.docs.map(d => Number(d.id)).filter(n => !isNaN(n)));
  console.log(`max employee doc id=${maxEmp} | max leader doc id=${maxLead}`);
  process.exit(0);
}

main().catch(e => { console.error(e); process.exit(1); });
