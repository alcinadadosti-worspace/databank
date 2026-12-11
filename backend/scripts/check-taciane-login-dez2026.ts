import 'dotenv/config';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

if (getApps().length === 0) {
  const sa = JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64!, 'base64').toString('utf8'));
  initializeApp({ credential: cert(sa) });
}

import * as queries from '../src/models/queries';

// SOMENTE LEITURA — por que a Maria Taciane (leader 11) entra no painel do gestor e não
// vê o time nem a unidade (dez/2026). Simula o login por e-mail (routes/leaders.ts) e o
// painel inicial (getUnitRecords + getEmployeesByLeaderId + unitsForManager).
const TARGET = 'maria taciane pereira barbosa';
const CORURIPE_IDS = [62, 63, 112, 113, 124];

async function main() {
  const db = getFirestore();
  const date = process.argv[2] || new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

  // 1) Documentos brutos de leaders com "taciane" (doc id x campo id)
  const rawLeaders = (await db.collection('leaders').get()).docs;
  console.log('leaders com "taciane" (doc bruto):');
  for (const d of rawLeaders) {
    const x = d.data();
    if (`${x.name} ${x.name_normalized ?? ''}`.toLowerCase().includes('taciane')) {
      console.log(`  doc ${d.id}: ${JSON.stringify(x)}`);
    }
  }

  // 2) O que o login por e-mail encontra (primeiro por nome, na ordem orderBy('name'))
  const leaders = await queries.getAllLeaders();
  const matches = leaders.filter(l => l.name.toLowerCase() === TARGET || l.name_normalized?.toLowerCase() === TARGET);
  console.log(`\nLogin tacianep@outlook.com: ${matches.length} líder(es) batem pelo nome → ${matches.map(l => l.id).join(', ') || 'nenhum'}`);
  const login = matches[0];
  console.log(`  token/painel usaria leader id = ${login ? login.id : '(404 Gestor não encontrado)'}`);
  if (!login) { process.exit(0); }

  // 3) Colaboradores ligados à 11, à Coruripe ou ao id do login
  const all = await queries.getAllEmployees();
  const rel = all.filter(e => e.leader_id === 11 || e.secondary_approver_id === 11 || e.leader_id === login.id ||
    e.unit_name === 'Loja Coruripe' || CORURIPE_IDS.includes(e.id) || e.name.toLowerCase().includes('taciane'));
  console.log(`\n${rel.length} colaborador(es) ligados à Taciane/Coruripe:`);
  for (const e of rel.sort((a, b) => a.id - b.id)) {
    console.log(`  emp ${e.id} ${e.name} | leader=${e.leader_id} sec=${e.secondary_approver_id ?? '-'} unit=${e.unit_name ?? '-'} explicit=${queries.explicitUnitNameFor(e) ?? '-'} legacy=${queries.legacyUnitNameFor(e) ?? '-'} noPunch=${e.no_punch_required ?? '-'}`);
  }
  for (const id of CORURIPE_IDS) {
    if (!all.some(e => e.id === id)) console.log(`  ⚠ emp ${id} (Coruripe em 05/12) não existe mais`);
  }

  // 4) Painel inicial, como o frontend monta
  const team = await queries.getEmployeesByLeaderId(login.id);
  const units = await queries.getUnitRecords(date);
  console.log(`\nGET /api/employees/leader/${login.id}: ${team.length} → ${team.map(e => `${e.id} ${e.name}`).join('; ') || '(vazio)'}`);
  const own = units.filter(u => u.leader_id === login.id);
  console.log(`getUnitRecords(${date}) cards com leader_id=${login.id}: ${own.map(u => `${u.unit_name} [${u.employees.map(e => e.name).join(', ')}]`).join(' | ') || '(nenhum)'}`);
  const coru = units.filter(u => u.unit_name === 'Loja Coruripe');
  console.log(`cards "Loja Coruripe": ${coru.map(u => `leader ${u.leader_id}: ${u.employees.length} pessoa(s)`).join(' | ') || '(nenhum)'}`);
  const semPonto = units.find(u => u.leader_id === 0);
  const inSemPonto = semPonto?.employees.filter(e => rel.some(r => r.id === e.id)) ?? [];
  console.log(`no card "Sem Ponto": ${inSemPonto.map(e => `${e.id} ${e.name}`).join('; ') || '(ninguém dela)'}`);

  // 5) Auditoria desde 04/12 (scripts gravam `timestamp`, o painel grava `created_at`)
  const since = '2026-12-04';
  const [byCreated, byTs] = await Promise.all([
    db.collection('audit_log').where('created_at', '>=', since).get(),
    db.collection('audit_log').where('timestamp', '>=', since).get(),
  ]);
  const seen = new Set<string>();
  const logs = [...byCreated.docs, ...byTs.docs].filter(d => !seen.has(d.id) && seen.add(d.id)).map(d => d.data());
  const ids = new Set(rel.map(e => String(e.id)));
  const relevant = logs.filter(l => {
    const txt = JSON.stringify(l).toLowerCase();
    return txt.includes('taciane') || txt.includes('coruripe') || txt.includes('"leader_id":11') ||
      [...ids].some(id => txt.includes(`"employee_id":${id}`) || txt.includes(`employees/${id}`) || txt.includes(`emp ${id} `));
  });
  console.log(`\naudit_log desde ${since}: ${logs.length} registro(s), ${relevant.length} ligados à Taciane/Coruripe:`);
  for (const l of relevant.sort((a, b) => String(a.created_at ?? a.timestamp).localeCompare(String(b.created_at ?? b.timestamp)))) {
    console.log(`  ${l.created_at ?? l.timestamp} ${l.action} por ${l.actor ?? l.user ?? '-'}: ${typeof l.details === 'string' ? l.details : JSON.stringify(l.details ?? l)}`.slice(0, 600));
  }
  process.exit(0);
}

main().catch(e => { console.error(e); process.exit(1); });
