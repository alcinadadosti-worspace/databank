import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

if (getApps().length === 0) {
  const sa = JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64!, 'base64').toString('utf8'));
  initializeApp({ credential: cert(sa) });
}
const db = getFirestore();

/**
 * Reorganização do Canal VD — 2026-11-25. Cada líder mantém o próprio leader id e assume o time
 * seguinte (o id segue a pessoa: login, histórico de aprovações e Slack continuam certos):
 *  - Erick (7)      ← time do Jonathan (4), menos o Salão → card 'Supervisoras VD Palmeira'
 *  - Ana Clara (9)  ← time do Erick (7), menos a Gessica  → card 'Supervisoras VD Penedo'
 *  - Gessica (19, NOVA líder) ← time da Ana Clara (9)    → card 'Salão de vendas Penedo'
 *  - Jordelle (20, NOVA líder) ← Juliana, Lays, Raquele, Valesca, Yasmim (do 4)
 *                                                          → card 'Salão de vendas Palmeira dos Indios'
 *  - Gessica (emp 16) e Jordelle (emp 34) passam a ser colaboradoras do Rômulo (leader 1), como a
 *    Ana Clara (45) e o Erick (46), cada uma no próprio card via unit_name.
 *  - Jonathan: cadastro (emp 2) e vencimento de férias removidos, como nos desligamentos; leaders/4
 *    NÃO é apagado (histórico) — fica oculto pelo HIDDEN_LEADER_IDS e o e-mail sai de MANAGER_EMAILS.
 * Ajustes pendentes, folgas e alertas seguem o leader_id do colaborador. Nada aqui manda Slack.
 * Cards, logins e o ocultamento do 4 só valem após o deploy do backend.
 *
 * Uso: npx tsx scripts/apply-vd-reorg-nov2026.ts                                  (simulação)
 *      npx tsx scripts/apply-vd-reorg-nov2026.ts --commit --backup=arquivo.json
 */
const COMMIT = process.argv.includes('--commit');
const BACKUP = process.argv.find(a => a.startsWith('--backup='))?.slice('--backup='.length);

const ROMULO = 1;
const JONATHAN = { leader: 4, employee: 2, name: 'Jonathan Henrique da Conceição Silva' };
const ERICK = { leader: 7, employee: 46, name: 'Erick Café Santos Júnior', card: 'Supervisoras VD Palmeira' };
const ANA_CLARA = { leader: 9, employee: 45, name: 'Ana Clara de Matos Chagas', card: 'Supervisoras VD Penedo' };
const GESSICA = {
  leader: 19, employee: 16, name: 'Gessica Aparecida Dos Santos', slack_id: 'U09G04R3CNP', card: 'Salão de vendas Penedo',
};
const JORDELLE = {
  leader: 20, employee: 34, name: 'Jordelle Meygre Costa De Oliveira', slack_id: 'U088986S1L0',
  card: 'Salão de vendas Palmeira dos Indios',
};
const NEW_LEADERS = [GESSICA, JORDELLE];

// Times esperados hoje (lidos em 25/11/2026). Se mudou, aborta.
const TEAM_4_TO_ERICK = [35, 36, 38, 78, 100];          // Edna, Danielle, Luan, Bruna Candido, Marília
const TEAM_4_TO_JORDELLE = [39, 41, 53, 99, 110];       // Yasmim Da Rocha, Raquele, Valesca, Lays, Juliana
const TEAM_7_TO_ANA = [18, 19, 20, 21, 22, 23, 25, 32, 33, 79, 81, 82];
const TEAM_9_TO_GESSICA = [68, 69, 92, 94, 102, 117, 118, 132];
const EXPECTED_TEAMS: Record<number, number[]> = {
  [JONATHAN.leader]: [JORDELLE.employee, ...TEAM_4_TO_ERICK, ...TEAM_4_TO_JORDELLE],
  [ERICK.leader]: [GESSICA.employee, ...TEAM_7_TO_ANA],
  [ANA_CLARA.leader]: TEAM_9_TO_GESSICA,
};

/** employee id → { de, para } do leader_id e o unit_name final (undefined = não mexe) */
type Change = { from: number | null; to: number | null; unit_name?: string | null; label: string };
const CHANGES = new Map<number, Change>();
TEAM_4_TO_ERICK.forEach(id => CHANGES.set(id, { from: 4, to: ERICK.leader, label: 'Jonathan → Erick' }));
TEAM_4_TO_JORDELLE.forEach(id => CHANGES.set(id, { from: 4, to: JORDELLE.leader, label: 'Jonathan → Jordelle' }));
TEAM_7_TO_ANA.forEach(id => CHANGES.set(id, { from: 7, to: ANA_CLARA.leader, label: 'Erick → Ana Clara' }));
TEAM_9_TO_GESSICA.forEach(id => CHANGES.set(id, { from: 9, to: GESSICA.leader, label: 'Ana Clara → Gessica' }));
CHANGES.set(GESSICA.employee, { from: 7, to: ROMULO, unit_name: GESSICA.card, label: 'Gessica vira líder (colaboradora do Rômulo)' });
CHANGES.set(JORDELLE.employee, { from: 4, to: ROMULO, unit_name: JORDELLE.card, label: 'Jordelle vira líder (colaboradora do Rômulo)' });
CHANGES.set(ERICK.employee, { from: ROMULO, to: ROMULO, unit_name: ERICK.card, label: 'Erick: card próprio renomeado' });
CHANGES.set(ANA_CLARA.employee, { from: ROMULO, to: ROMULO, unit_name: ANA_CLARA.card, label: 'Ana Clara: card próprio' });

const norm = (s: any) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const sameSet = (a: number[], b: number[]) => JSON.stringify([...a].sort((x, y) => x - y)) === JSON.stringify([...b].sort((x, y) => x - y));

/** Sólides, só leitura: procura pelo nome nas listas de ativos e demitidos */
async function solidesByName(fragment: string): Promise<string> {
  const found: string[] = [];
  for (const showFired of ['false', 'true']) {
    const url = new URL('https://employer.tangerino.com.br/employee/find-all');
    url.searchParams.set('page', '0');
    url.searchParams.set('size', '500');
    url.searchParams.set('showFired', showFired);
    const res = await fetch(url.toString(), { headers: { Authorization: process.env.SOLIDES_API_TOKEN!, Accept: 'application/json' } });
    if (!res.ok) return `Sólides indisponível (HTTP ${res.status})`;
    const data: any = await res.json();
    (data.content || []).filter((e: any) => norm(e.name).includes(fragment))
      .forEach((e: any) => found.push(`${e.id} ${e.name} fired=${e.fired} (lista showFired=${showFired})`));
  }
  return found.join(' | ') || 'não encontrado';
}

async function main() {
  console.log(COMMIT ? '*** MODO COMMIT — vai gravar no Firestore ***\n' : '*** SIMULAÇÃO (use --commit --backup=arquivo.json para gravar) ***\n');
  if (COMMIT && !BACKUP) { console.log('❌ --commit exige --backup=arquivo.json'); process.exit(1); }

  // 1) Pré-condições
  let abort = false;
  const fail = (msg: string) => { console.log(`❌ ${msg}`); abort = true; };

  const leaders = (await db.collection('leaders').get()).docs.map(d => ({ docId: d.id, ...d.data() } as any));
  const leader = (id: number) => leaders.find(l => l.docId === String(id));
  if (leader(ROMULO)?.name !== 'Romulo Jose Santos Lisboa') fail(`leaders/1 não é o Rômulo: ${JSON.stringify(leader(ROMULO))}`);
  for (const l of [JONATHAN, ERICK, ANA_CLARA]) {
    if (leader(l.leader)?.name !== l.name) fail(`leaders/${l.leader} não é ${l.name}: ${JSON.stringify(leader(l.leader))}`);
  }
  for (const n of NEW_LEADERS) {
    if (leader(n.leader)) fail(`leaders/${n.leader} JÁ EXISTE: ${JSON.stringify(leader(n.leader))}`);
    const clash = leaders.filter(l => l.slack_id === n.slack_id || norm(l.name) === norm(n.name));
    if (clash.length) fail(`${n.name} já aparece como líder: ${clash.map(l => l.docId).join(',')}`);
  }
  const pointing = leaders.filter(l => [4, 7, 9].includes(l.cover_leader_id) || l.parent_leader_id === 4);
  if (pointing.length) fail(`líderes com cobertura/pai em 4/7/9: ${pointing.map(l => l.docId).join(',')}`);

  const employees = (await db.collection('employees').get()).docs.map(d => ({ docId: d.id, ...d.data() } as any));
  const emp = (id: number) => employees.find(e => e.docId === String(id));
  for (const [lid, expected] of Object.entries(EXPECTED_TEAMS)) {
    const actual = employees.filter(e => e.leader_id === Number(lid)).map(e => e.id);
    if (!sameSet(actual, expected)) fail(`time do leader ${lid} mudou: hoje [${actual.sort((a, b) => a - b).join(',')}], esperado [${[...expected].sort((a, b) => a - b).join(',')}]`);
  }
  for (const [id, c] of CHANGES) {
    const e = emp(id);
    if (!e) { fail(`employees/${id} não existe`); continue; }
    if (e.leader_id !== c.from) fail(`employees/${id} ${e.name} está no leader ${e.leader_id}, esperado ${c.from}`);
    if (c.unit_name === undefined && e.unit_name) fail(`employees/${id} ${e.name} tem unit_name "${e.unit_name}" (ficaria preso no card antigo)`);
  }
  for (const p of [GESSICA, JORDELLE, ERICK, ANA_CLARA]) {
    const e = emp(p.employee);
    if (e && e.name !== p.name) fail(`employees/${p.employee} é "${e.name}", esperado "${p.name}"`);
  }
  for (const n of NEW_LEADERS) {
    if (emp(n.employee)?.slack_id !== n.slack_id) fail(`employees/${n.employee} slack ${emp(n.employee)?.slack_id}, esperado ${n.slack_id}`);
  }
  const jon = emp(JONATHAN.employee);
  if (!jon) fail(`employees/${JONATHAN.employee} (Jonathan) não existe`);
  else if (jon.name !== JONATHAN.name) fail(`employees/${JONATHAN.employee} é "${jon.name}"`);
  const refs = employees.filter(e => [4, 7, 9].includes(e.secondary_approver_id) || [4, 7, 9].includes(e.alert_cover_leader_id));
  if (refs.length) fail(`colaboradores com substituto/desvio em 4/7/9: ${refs.map(e => `${e.id} ${e.name}`).join(' | ')}`);

  const jonSchedules = await db.collection('vacation_schedules').where('employee_id', '==', JONATHAN.employee).get();
  const [pendAdj, pendJust] = await Promise.all([
    db.collection('punch_adjustments').where('status', '==', 'pending').get(),
    db.collection('justifications').where('status', '==', 'pending').get(),
  ]);

  if (abort) { console.log('\nPré-condição falhou. Nada foi gravado.'); process.exit(1); }
  console.log('Pré-condições OK ✓\n');

  // 2) O que vai mudar
  const leaderName = (id: number | null) => id === GESSICA.leader ? GESSICA.name : id === JORDELLE.leader ? JORDELLE.name : (leader(id ?? -1)?.name ?? String(id));
  for (const n of NEW_LEADERS) {
    console.log(`CRIAR leaders/${n.leader}: ${n.name} | slack ${n.slack_id} | parent 1 (Rômulo) | setor Canal VD | card '${n.card}'`);
  }
  const groups = new Map<string, number[]>();
  for (const [id, c] of CHANGES) groups.set(c.label, [...(groups.get(c.label) ?? []), id]);
  for (const [label, ids] of groups) {
    console.log(`\n${label}:`);
    for (const id of ids) {
      const e = emp(id)!; const c = CHANGES.get(id)!;
      const unit = c.unit_name === undefined ? '' : ` | unit_name "${e.unit_name ?? '-'}" → "${c.unit_name}"`;
      const lead = c.from === c.to ? '' : ` | leader ${c.from} → ${c.to} (${leaderName(c.to)})`;
      console.log(`  [${id}] ${e.name}${lead}${unit}`);
    }
  }
  console.log(`\nREMOVER employees/${JONATHAN.employee} ${jon.name} | leader ${jon.leader_id} | slack ${jon.slack_id} | solides ${jon.solides_employee_id}`);
  console.log(`  vencimentos de férias removidos: ${jonSchedules.size}`);
  jonSchedules.docs.forEach(v => console.log(`    vacation_schedule ${v.id}: ${JSON.stringify(v.data())}`));
  console.log(`  Sólides (por nome): ${await solidesByName('jonathan henrique')}`);
  console.log(`  leaders/4 mantido p/ histórico (oculto e sem login após o deploy). Histórico (ponto, folgas, ajustes) fica.`);

  const movingIds = new Set([...CHANGES.keys()]);
  const adj = pendAdj.docs.map(d => d.data() as any).filter(a => movingIds.has(a.employee_id));
  const just = pendJust.docs.map(d => d.data() as any).filter(j => movingIds.has(j.employee_id));
  const pendLine = (a: any) => `#${a.id} ${emp(a.employee_id)?.name} → ${leaderName(CHANGES.get(a.employee_id)!.to)}`;
  console.log(`\nPendências que mudam de gestor: ${adj.length} ajuste(s), ${just.length} justificativa(s)`);
  adj.forEach(a => console.log(`  ajuste ${pendLine(a)}`));
  just.forEach(j => console.log(`  justificativa ${pendLine(j)}`));
  const jonPend = pendAdj.docs.map(d => d.data() as any).filter(a => a.employee_id === JONATHAN.employee).length;
  if (jonPend) console.log(`  ⚠ ${jonPend} ajuste(s) pendente(s) do próprio Jonathan ficam sem cadastro`);

  if (!COMMIT) { console.log('\nSIMULAÇÃO: nada gravado.'); process.exit(0); }

  // 3) Backup e gravação (uma transação, que relê e confere tudo antes de gravar)
  const backupPath = path.resolve(BACKUP!);
  fs.writeFileSync(backupPath, JSON.stringify({
    taken_at: new Date().toISOString(),
    employees: [...[...CHANGES.keys()].map(id => emp(id)), jon],
    vacation_schedules: jonSchedules.docs.map(d => ({ docId: d.id, ...d.data() })),
    leaders: [ROMULO, JONATHAN.leader, ERICK.leader, ANA_CLARA.leader].map(id => leader(id)),
  }, null, 2), { flag: 'wx' });
  console.log(`\n✓ backup: ${backupPath}`);

  const now = new Date().toISOString();
  await db.runTransaction(async (tx) => {
    const counterRef = db.collection('counters').doc('leaders');
    const empRefs = [...CHANGES.keys()].map(id => db.collection('employees').doc(String(id)));
    const jonRef = db.collection('employees').doc(String(JONATHAN.employee));
    const newLeaderRefs = NEW_LEADERS.map(n => db.collection('leaders').doc(String(n.leader)));
    const snaps = await tx.getAll(counterRef, jonRef, ...newLeaderRefs, ...empRefs);
    const [counter, jonSnap, ...rest] = snaps;
    const newLeaderSnaps = rest.slice(0, NEW_LEADERS.length);
    const empSnaps = rest.slice(NEW_LEADERS.length);

    if (!jonSnap.exists) throw new Error('employees/2 sumiu entre a simulação e a gravação');
    newLeaderSnaps.forEach((s, i) => { if (s.exists) throw new Error(`leaders/${NEW_LEADERS[i].leader} passou a existir`); });
    empSnaps.forEach(s => {
      const c = CHANGES.get(Number(s.id))!;
      if (s.data()?.leader_id !== c.from) throw new Error(`employees/${s.id} mudou de gestor (${s.data()?.leader_id}) — abortado`);
    });

    NEW_LEADERS.forEach((n, i) => tx.create(newLeaderRefs[i], {
      id: n.leader, name: n.name, name_normalized: n.name.toLowerCase(), slack_id: n.slack_id,
      parent_leader_id: ROMULO, sector: 'Canal VD', created_at: now,
    }));
    for (const ref of empRefs) {
      const c = CHANGES.get(Number(ref.id))!;
      const update: Record<string, unknown> = {};
      if (c.from !== c.to) update.leader_id = c.to;
      if (c.unit_name !== undefined) update.unit_name = c.unit_name;
      tx.update(ref, update);
    }
    jonSchedules.docs.forEach(v => tx.delete(v.ref));
    tx.delete(jonRef);
    const cur = counter.exists ? (counter.data()!.value as number) : 0;
    tx.set(counterRef, { value: Math.max(cur, ...NEW_LEADERS.map(n => n.leader)) });
  });
  console.log('✓ transação gravada');

  await db.collection('audit_log').add({
    action: 'ADMIN_BATCH_UPDATE',
    entity_type: 'leader',
    entity_id: ROMULO,
    details: 'Reorganização do Canal VD: Erick (7) assume as Supervisoras VD Palmeira (time do Jonathan); ' +
      'Ana Clara (9) as Supervisoras VD Penedo (time do Erick); Gessica (nova líder 19) o Salão de vendas Penedo; ' +
      'Jordelle (nova líder 20) o Salão de vendas Palmeira dos Indios (Juliana, Lays, Raquele, Valesca, Yasmim). ' +
      `Jonathan (leader 4) sai: employee 2 e ${jonSchedules.size} vencimento(s) de férias removidos. Script apply-vd-reorg-nov2026.`,
    created_at: now,
  });
  console.log('✓ auditoria gravada');

  // 4) Ler de volta
  console.log('\n=== Verificação pós-gravação ===');
  for (const n of NEW_LEADERS) {
    console.log(`leaders/${n.leader}: ${JSON.stringify((await db.collection('leaders').doc(String(n.leader)).get()).data())}`);
  }
  const after = (await db.collection('employees').get()).docs.map(d => d.data() as any);
  for (const lid of [ROMULO, JONATHAN.leader, ERICK.leader, ANA_CLARA.leader, GESSICA.leader, JORDELLE.leader]) {
    const team = after.filter(e => e.leader_id === lid);
    console.log(`  leader ${lid} (${leaderName(lid)}): ${team.length} → ${team.map(e => `${e.id}${e.unit_name ? `[${e.unit_name}]` : ''}`).join(', ')}`);
  }
  console.log(`  employees/2 existe? ${(await db.collection('employees').doc('2').get()).exists}`);
  console.log(`  counters/leaders = ${(await db.collection('counters').doc('leaders').get()).data()?.value}`);
  console.log('\nConcluído. Fazer o deploy do backend em seguida (reinicia e limpa o cache de 30 min).');
  process.exit(0);
}

main().catch(e => { console.error('Erro:', e); process.exit(1); });
