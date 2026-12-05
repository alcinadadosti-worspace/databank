import 'dotenv/config';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

if (getApps().length === 0) {
  const sa = JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64!, 'base64').toString('utf8'));
  initializeApp({ credential: cert(sa) });
}

const db = getFirestore();
const COMMIT = process.argv.includes('--commit');

// Dez/2026: a Kemilly (leader 10) passa a ser a gestora da Loja Teotônio Vilela, além da
// São Sebastião, e deixa de ser substituta da Maria Taciane (leader 11), que voltou e
// fica com a Loja Coruripe.
//  - Teotônio: leader_id 11 → 10; secondary_approver_id (10) sai (agora é o próprio
//    leader_id). unit_name 'Loja Teotonio Vilela' continua: desde o deploy deste commit
//    esse card é da Kemilly (UNIT_OPTIONS_BY_LEADER[10]).
//  - Coruripe: secondary_approver_id (10) sai; leader_id continua 11.
//  - leaders/11.cover_leader_id (10) sai: os alertas da Coruripe voltam para a Taciane.
//    Os de Teotônio vão para a Kemilly pelo leader_id.
// Substitui set-store-secondary-approvers-oct2026.ts e set-taciane-cover-kemilly.ts.
// Rodar com --commit logo antes do push: o código antigo não acha o card de Teotônio
// para leader_id=10, e o deploy reinicia o servidor e zera o cache de 30 min.
const TACIANE_ID = 11;
const KEMILLY_ID = 10;

const TEOTONIO: Record<number, string> = {
  50: 'Camille Kauane Da Silva Nunes',
  51: 'Eliene Da Silva Santos',
  106: 'Shayane Ferreira',
  120: 'Jayane da Silva Dias',
};
const CORURIPE: Record<number, string> = {
  62: 'Bruna Rayane Oliveira dos Santos',
  63: 'Ana Paula Amaral Santos Ismerim',
  112: 'Evellyn Vitória Nunes Santos',
  113: 'Caroline Leite dos Santos',
  124: 'Rayanne Maria dos Santos Moca',
};

type Update = { id: string; label: string; data: Record<string, unknown> };

async function main() {
  console.log(COMMIT ? '*** MODO COMMIT — vai gravar no Firestore ***' : '*** DRY-RUN (use --commit para gravar) ***');
  let abort = false;
  const updates: Update[] = [];

  const leaders = new Map((await db.collection('leaders').get()).docs.map(d => [d.id, d.data()]));
  const kemilly = leaders.get(String(KEMILLY_ID));
  const taciane = leaders.get(String(TACIANE_ID));
  if (!kemilly?.name?.toLowerCase().includes('kemilly') || !kemilly.slack_id) {
    console.log(`❌ leaders/${KEMILLY_ID} não é a Kemilly ou está sem slack_id: ${JSON.stringify(kemilly)}`); abort = true;
  }
  if (!taciane?.name?.toLowerCase().includes('taciane') || !taciane.slack_id) {
    console.log(`❌ leaders/${TACIANE_ID} não é a Taciane ou está sem slack_id: ${JSON.stringify(taciane)}`); abort = true;
  }

  const check = async (id: number, name: string, unit: string) => {
    const x = (await db.collection('employees').doc(String(id)).get()).data();
    if (!x) { console.log(`  ❌ employees/${id} não existe`); abort = true; return null; }
    if (x.name !== name) { console.log(`  ❌ employees/${id} é "${x.name}", esperado "${name}"`); abort = true; }
    if (x.leader_id !== TACIANE_ID) { console.log(`  ❌ employees/${id} (${name}) está com leader_id=${x.leader_id}, esperado ${TACIANE_ID}`); abort = true; }
    if (x.unit_name !== unit) { console.log(`  ❌ employees/${id} (${name}) está com unit_name=${x.unit_name}, esperado ${unit}`); abort = true; }
    const sec = x.secondary_approver_id ?? null;
    if (sec !== null && sec !== KEMILLY_ID) { console.log(`  ❌ employees/${id} (${name}) tem secondary_approver_id=${sec}, esperado ${KEMILLY_ID} ou vazio`); abort = true; }
    if (x.alert_cover_leader_id != null) { console.log(`  ❌ employees/${id} (${name}) tem alert_cover_leader_id=${x.alert_cover_leader_id}`); abort = true; }
    return x;
  };

  console.log(`\nLoja Teotonio Vilela → ${kemilly?.name} (leader ${KEMILLY_ID})`);
  for (const [id, name] of Object.entries(TEOTONIO)) {
    const x = await check(Number(id), name, 'Loja Teotonio Vilela');
    if (!x) continue;
    console.log(`  employees/${id} ${x.name}: leader_id ${x.leader_id} → ${KEMILLY_ID}; secondary_approver_id ${x.secondary_approver_id ?? '(vazio)'} → (removido)`);
    updates.push({ id, label: `emp ${id} leader 11→10`, data: { leader_id: KEMILLY_ID, secondary_approver_id: FieldValue.delete() } });
  }

  console.log(`\nLoja Coruripe → fica com ${taciane?.name} (leader ${TACIANE_ID}), sem a Kemilly`);
  for (const [id, name] of Object.entries(CORURIPE)) {
    const x = await check(Number(id), name, 'Loja Coruripe');
    if (!x) continue;
    if ((x.secondary_approver_id ?? null) === null) { console.log(`  employees/${id} ${x.name}: já sem secondary_approver_id`); continue; }
    console.log(`  employees/${id} ${x.name}: secondary_approver_id ${x.secondary_approver_id} → (removido)`);
    updates.push({ id, label: `emp ${id} sem secundário`, data: { secondary_approver_id: FieldValue.delete() } });
  }

  // Ninguém pode ficar para trás: todo o time 11 e todo mundo com a Kemilly de substituta
  const listed = new Set([...Object.keys(TEOTONIO), ...Object.keys(CORURIPE)]);
  const all = (await db.collection('employees').get()).docs;
  const leftovers = all.filter(d => !listed.has(d.id) && (
    d.data().leader_id === TACIANE_ID || d.data().secondary_approver_id === KEMILLY_ID ||
    d.data().secondary_approver_id === TACIANE_ID || d.data().alert_cover_leader_id === KEMILLY_ID));
  if (leftovers.length) {
    console.log('\n❌ Fora do script e ligados à Taciane/Kemilly (revisar antes):');
    leftovers.forEach(d => console.log(`  employees/${d.id} ${d.data().name} leader=${d.data().leader_id} sec=${d.data().secondary_approver_id ?? '-'}`));
    abort = true;
  }

  console.log(`\nleaders/${TACIANE_ID}: cover_leader_id ${taciane?.cover_leader_id ?? '(vazio)'} → (removido)`);
  if (taciane && taciane.cover_leader_id != null && taciane.cover_leader_id !== KEMILLY_ID) {
    console.log(`  ❌ cover_leader_id=${taciane.cover_leader_id}, esperado ${KEMILLY_ID}`); abort = true;
  }
  const clearCover = taciane?.cover_leader_id != null;

  if (abort) { console.log('\nProblema detectado. Nada foi gravado.'); process.exit(1); }
  if (updates.length === 0 && !clearCover) { console.log('\nNada a mudar.'); process.exit(0); }
  if (!COMMIT) {
    console.log(`\nDRY-RUN: ${updates.length} colaborador(es)${clearCover ? ' + leaders/11' : ''} mudariam. Nada gravado. Rode novamente com --commit.`);
    process.exit(0);
  }

  const batch = db.batch();
  for (const u of updates) batch.update(db.collection('employees').doc(u.id), u.data);
  if (clearCover) batch.update(db.collection('leaders').doc(String(TACIANE_ID)), { cover_leader_id: FieldValue.delete() });
  await batch.commit();
  console.log(`\n✓ ${updates.length} colaborador(es)${clearCover ? ' + leaders/11' : ''} gravados`);

  await db.collection('audit_log').add({
    action: 'ADMIN_BATCH_UPDATE',
    actor: 'script:set-kemilly-teotonio-dez2026',
    timestamp: new Date().toISOString(),
    details: 'Kemilly (10) assume a Loja Teotonio Vilela e deixa de cobrir a Taciane (11): ' +
      updates.map(u => u.label).join(', ') + (clearCover ? ', leaders/11 sem cover_leader_id' : ''),
  });
  console.log('✓ auditoria gravada');

  console.log('\n=== Verificação ===');
  for (const id of [...Object.keys(TEOTONIO), ...Object.keys(CORURIPE)]) {
    const x = (await db.collection('employees').doc(id).get()).data()!;
    console.log(`  employees/${id} ${x.name} → leader_id=${x.leader_id}, unit_name=${x.unit_name}, secondary_approver_id=${x.secondary_approver_id ?? '(vazio)'}`);
  }
  const t = (await db.collection('leaders').doc(String(TACIANE_ID)).get()).data()!;
  console.log(`  leaders/${TACIANE_ID} ${t.name} → cover_leader_id=${t.cover_leader_id ?? '(vazio)'}`);
  process.exit(0);
}

main().catch(e => { console.error(e); process.exit(1); });
