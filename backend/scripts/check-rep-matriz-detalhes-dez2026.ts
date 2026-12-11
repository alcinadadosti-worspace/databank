import 'dotenv/config';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
if (getApps().length === 0) {
  const sa = JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64!, 'base64').toString('utf8'));
  initializeApp({ credential: cert(sa) });
}
import * as queries from '../src/models/queries';

// SOMENTE LEITURA — (1) quem sincronizou 07/12 hoje; (2) 04/12 e 07/12 dia a dia (janela igual à do sync)
// para os que divergiram; (3) como ficou a classificação de 07/12 de quem levou "Ponto Incompleto";
// (4) de qual unidade é o outro relógio que atrasou (…393564).
const TOKEN = process.env.SOLIDES_API_TOKEN!;
const hhmm = (ms: number) => new Date(ms - 3 * 3600e3).toISOString().slice(11, 16);
async function day(date: string) {
  const [y, m, d] = date.split('-').map(Number);
  const start = Date.UTC(y, m - 1, d, 3, 0, 0), end = Date.UTC(y, m - 1, d, 23, 59, 59) + 3 * 3600e3;
  const out: any[] = [];
  for (const status of ['APPROVED', 'PENDING']) {
    let page = 0, total = 1;
    while (page < total) {
      const u = new URL('https://apis.tangerino.com.br/punch/');
      u.searchParams.set('startDate', String(start)); u.searchParams.set('endDate', String(end));
      u.searchParams.set('page', String(page)); u.searchParams.set('size', '500'); u.searchParams.set('status', status);
      const j: any = await (await fetch(u, { headers: { Authorization: TOKEN, Accept: 'application/json' } })).json();
      total = j.totalPages || 1; out.push(...(j.content || [])); page++;
    }
  }
  return out;
}
async function main() {
  const db = getFirestore();
  const rows = (await db.collection('audit_log').where('created_at', '>=', '2026-12-10T13:45:00Z').get()).docs.map(d => d.data());
  console.log('Syncs/gravações de hoje desde 10:45:');
  for (const r of rows.filter(r => /SYNC|MANUAL|ADMIN/.test(String(r.action))).sort((a, b) => a.created_at.localeCompare(b.created_at)))
    console.log(`  ${new Date(Date.parse(r.created_at) - 3 * 3600e3).toISOString().slice(11, 19)} ${r.action} ${r.entity_type}:${r.entity_id ?? '-'} ${String(r.details).slice(0, 150)}`);

  const emps = await queries.getAllEmployees();
  const bySol = new Map(emps.filter(e => e.solides_employee_id).map(e => [String(e.solides_employee_id), e]));
  const check = async (date: string, ids: number[]) => {
    const ps = await day(date);
    const recs = new Map((await queries.getDailyRecordsByDate(date)).map(r => [r.employee_id, r as any]));
    console.log(`\n${date} dia a dia (${ps.length} pares na Sólides):`);
    for (const id of ids) {
      const e = emps.find(x => x.id === id)!;
      const mine = ps.filter(p => bySol.get(String(p.employeeId))?.id === id);
      const times = [...new Set(mine.flatMap(p => [p.dateIn, p.dateOut]).filter(Boolean))].sort((a: any, b: any) => a - b).map((t: any) => hhmm(t));
      const r = recs.get(id);
      console.log(`  ${id} ${e.name}: banco ${[r?.punch_1, r?.punch_2, r?.punch_3, r?.punch_4].map(x => x ?? '--').join(' ')} [${r?.classification ?? '-'}] manual=${JSON.stringify(r?.manual_punches ?? [])} | Sólides ${times.join(' ') || '(nada)'} | aparelhos ${[...new Set(mine.map(p => p.devicedId ?? p.plataform))].join(',')}`);
    }
    return ps;
  };
  await check('2026-12-04', [94, 126, 66, 71, 91, 7]);
  // 07/12: quem levou "Ponto Incompleto" (amostra) — como está hoje
  const p07 = await check('2026-12-07', [45, 82, 92, 16, 3, 10, 44, 102, 29]);
  // Outro relógio que atrasou: quem bate nele
  const other = p07.filter(p => String(p.devicedId) === '00014003750393564');
  const cards = new Map<number, string>();
  for (const u of await queries.getUnitRecords('2026-12-10')) for (const e of u.employees) cards.set(e.id, u.unit_name);
  const who = [...new Set(other.map(p => bySol.get(String(p.employeeId))?.id).filter(Boolean))] as number[];
  console.log(`\nRelógio 00014003750393564 em 07/12: ${who.map(id => `${id} ${emps.find(e => e.id === id)?.name} (${cards.get(id)})`).join('; ')}`);
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
