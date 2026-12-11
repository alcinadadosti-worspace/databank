import 'dotenv/config';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

if (getApps().length === 0) {
  const sa = JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64!, 'base64').toString('utf8'));
  initializeApp({ credential: cert(sa) });
}

import * as queries from '../src/models/queries';

// SOMENTE LEITURA — dez/2026: o relógio das unidades da Matriz (lista do usuário) ficou sem subir
// batidas. Compara o que a Sólides tem AGORA com o que está no banco (daily_records), mostra de
// qual aparelho vieram e quando chegaram. Leitura direta da Sólides (sem gravar API_READ). Não envia nada.
const TOKEN = process.env.SOLIDES_API_TOKEN!;
const TARGET_CARDS = ['Salão de vendas Penedo', 'Supervisoras de base', 'Supervisoras VD Penedo', 'Dados TI',
  'Financeiro/Administrativo', 'Gente e Cultura', 'Logistica Penedo', 'Marketing'];
const DATES = ['2026-12-04', '2026-12-05', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'];
const START = Date.parse('2026-12-04T03:00:00Z');

const hhmm = (ms: number) => new Date(ms - 3 * 3600e3).toISOString().slice(11, 16);
const brt = (ms: number) => new Date(ms - 3 * 3600e3).toISOString().slice(5, 16).replace('T', ' ');

async function solidesAll(): Promise<any[]> {
  const out: any[] = [];
  for (const status of ['APPROVED', 'PENDING']) {
    let page = 0, total = 1;
    while (page < total) {
      const u = new URL('https://apis.tangerino.com.br/punch/');
      u.searchParams.set('startDate', String(START)); u.searchParams.set('endDate', String(Date.now()));
      u.searchParams.set('page', String(page)); u.searchParams.set('size', '500'); u.searchParams.set('status', status);
      const res = await fetch(u, { headers: { Authorization: TOKEN, Accept: 'application/json' } });
      if (!res.ok) throw new Error(`Sólides ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const j: any = await res.json();
      total = j.totalPages || 1;
      out.push(...(j.content || []));
      page++;
    }
  }
  return out;
}

async function main() {
  const db = getFirestore();
  const nowMs = Date.now();
  console.log(`agora (BRT): ${brt(nowMs)}`);
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

  // Cards como a aba Unidades mostra (quem não bate ponto fica em "Sem Ponto" e sai daqui)
  const units = await queries.getUnitRecords(today);
  const cardOf = new Map<number, string>();
  for (const u of units) for (const e of u.employees) if (!cardOf.has(e.id)) cardOf.set(e.id, u.unit_name);
  const target = new Set([...cardOf].filter(([, c]) => TARGET_CARDS.includes(c)).map(([id]) => id));
  for (const c of TARGET_CARDS) {
    const n = [...cardOf].filter(([id, cc]) => cc === c && target.has(id)).length;
    console.log(`  card ${c}: ${n} pessoa(s)`);
  }

  const employees = await queries.getAllEmployees();
  const empById = new Map(employees.map(e => [e.id, e]));
  const bySolides = new Map(employees.filter(e => e.solides_employee_id).map(e => [String(e.solides_employee_id), e]));
  const byName = new Map(employees.map(e => [e.name.toLowerCase().trim(), e]));

  // Sólides: agrupa como o sync (empregado + data)
  const raw = await solidesAll();
  const grouped = new Map<string, any[]>();
  for (const p of raw) {
    const emp = bySolides.get(String(p.employeeId ?? p.employee?.id)) ??
      byName.get(String(p.employeeName ?? p.employee?.name ?? '').toLowerCase().trim());
    if (!emp) continue;
    const k = `${emp.id}|${p.date}`;
    if (!grouped.has(k)) grouped.set(k, []);
    grouped.get(k)!.push(p);
  }

  // 1) Aparelhos: de onde vêm as batidas das unidades listadas e quando chegaram na Sólides
  type Dev = { marks: number; late: number; lastMark: number; lastArrival: number; maxDelayH: number };
  const devs = new Map<string, Dev>(); // `${device}|${date}|${alvo?}`
  for (const [k, ps] of grouped) {
    const [id, date] = k.split('|');
    if (!DATES.includes(date)) continue;
    const isT = target.has(Number(id));
    for (const p of ps) {
      const marks = [p.dateIn, p.dateOut].filter(Boolean) as number[];
      if (!marks.length) continue;
      const key = `${p.devicedId ?? `(${p.plataform ?? 'sem aparelho'})`}|${date}|${isT ? 'ALVO' : 'outros'}`;
      const d = devs.get(key) ?? { marks: 0, late: 0, lastMark: 0, lastArrival: 0, maxDelayH: 0 };
      const markMax = Math.max(...marks);
      const arrival = Number(p.lastModifiedDate ?? 0);
      const delayH = arrival ? (arrival - markMax) / 3600e3 : 0;
      d.marks += marks.length;
      if (delayH > 2) d.late += marks.length;
      d.lastMark = Math.max(d.lastMark, markMax);
      d.lastArrival = Math.max(d.lastArrival, arrival);
      d.maxDelayH = Math.max(d.maxDelayH, delayH);
      devs.set(key, d);
    }
  }
  console.log('\nAparelho | data | grupo → marcações (chegaram >2h depois) | última marcação | última chegada | maior atraso');
  for (const [k, d] of [...devs].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!k.endsWith('ALVO') && d.late === 0) continue; // outros aparelhos: só se também atrasaram
    const [dev, date, grp] = k.split('|');
    console.log(`  ${dev} | ${date} | ${grp} → ${d.marks} (${d.late}) | ${brt(d.lastMark)} | ${d.lastArrival ? brt(d.lastArrival) : '-'} | ${d.maxDelayH.toFixed(1)}h`);
  }

  // 2) Banco x Sólides (mesma regra do sync: 4 primeiros horários; null não apaga; ajuste manual vence)
  const diffs: string[] = [];
  const perDate = new Map<string, { alvo: number; outros: number; outrosNomes: string[] }>();
  const recordEmp = new Map<number, number>();
  for (const date of DATES) {
    const recs = await queries.getDailyRecordsByDate(date);
    const recBy = new Map(recs.map(r => [r.employee_id, r]));
    for (const r of recs) recordEmp.set(r.id, r.employee_id);
    const stat = { alvo: 0, outros: 0, outrosNomes: [] as string[] };
    const ids = new Set<number>([...target, ...[...grouped.keys()].filter(k => k.endsWith(`|${date}`)).map(k => Number(k.split('|')[0]))]);
    for (const id of ids) {
      const ps = grouped.get(`${id}|${date}`) ?? [];
      const times = [...new Set(ps.flatMap(p => [p.dateIn, p.dateOut]).filter(Boolean) as number[])].sort((a, b) => a - b);
      const sol = [0, 1, 2, 3].map(i => (times[i] ? hhmm(times[i]) : null));
      const rec = recBy.get(id) as any;
      const dbp = [rec?.punch_1 ?? null, rec?.punch_2 ?? null, rec?.punch_3 ?? null, rec?.punch_4 ?? null];
      const manual = new Set<string>(rec?.manual_punches ?? []);
      const changes = sol.some((s, i) => s !== null && !manual.has(`punch_${i + 1}`) && s !== dbp[i]);
      if (!changes) continue;
      const emp = empById.get(id);
      if (target.has(id)) {
        stat.alvo++;
        diffs.push(`  ${date} ${cardOf.get(id)?.padEnd(25)} ${String(id).padStart(3)} ${(emp?.name ?? '?').padEnd(36).slice(0, 36)} banco ${dbp.map(x => x ?? '--').join(' ')} [${rec?.classification ?? '-'}] → Sólides ${sol.map(x => x ?? '--').join(' ')}${manual.size ? ` (manual: ${[...manual].join(',')})` : ''}`);
      } else {
        stat.outros++;
        stat.outrosNomes.push(`${id} ${emp?.name ?? '?'} (${cardOf.get(id) ?? 'sem card'}): ${dbp.map(x => x ?? '--').join(' ')} → ${sol.map(x => x ?? '--').join(' ')}`);
      }
    }
    perDate.set(date, stat);
  }
  console.log('\nRegistros que o re-sync mudaria (banco ≠ Sólides agora):');
  for (const [date, s] of perDate) console.log(`  ${date}: unidades listadas ${s.alvo} | outras ${s.outros}`);
  console.log('\nDetalhe das unidades listadas:');
  diffs.forEach(l => console.log(l));
  for (const [date, s] of perDate) {
    if (s.outros && date !== today) console.log(`\nOutras unidades com diferença em ${date}:\n  ${s.outrosNomes.join('\n  ')}`);
  }

  // 3) Avisos que já saíram nas checagens de 05/12 (dia 04) e 08/12 (dia 07) para quem é das unidades listadas
  console.log('\nAvisos já enviados para as unidades listadas nas checagens das 10:00:');
  for (const [from, to] of [['2026-12-05T12:59:00Z', '2026-12-05T14:30:00Z'], ['2026-12-08T12:59:00Z', '2026-12-08T14:30:00Z']]) {
    const rows = (await db.collection('audit_log').where('created_at', '>=', from).where('created_at', '<=', to).get()).docs.map(d => d.data());
    const sent = rows.filter(r => String(r.action).startsWith('SLACK_') && r.action !== 'SLACK_EMPLOYEE_ALERT');
    const mine = sent.filter(r => {
      const empId = r.entity_type === 'employee' ? Number(r.entity_id) : recordEmp.get(Number(r.entity_id));
      return empId !== undefined && target.has(empId);
    });
    console.log(`  ${from.slice(0, 10)}: ${sent.length} avisos no total, ${mine.length} das unidades listadas`);
    for (const r of mine) {
      const empId = r.entity_type === 'employee' ? Number(r.entity_id) : recordEmp.get(Number(r.entity_id))!;
      console.log(`    ${r.action} → ${empId} ${empById.get(empId)?.name} (${cardOf.get(empId)}): ${String(r.details).slice(0, 90)}`);
    }
  }

  // 4) Sync de produção voltou depois do conserto do Firebase?
  const since = new Date(nowMs - 90 * 60e3).toISOString();
  const recent = (await db.collection('audit_log').where('created_at', '>=', since).get()).docs.map(d => d.data())
    .filter(r => ['SYNC_COMPLETED', 'SYNC_ERROR', 'CHECK_SKIPPED_STALE_DATA'].includes(r.action))
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  console.log(`\nSync de produção nos últimos 90 min: ${recent.map(r => `${brt(Date.parse(r.created_at)).slice(6)} ${r.action === 'SYNC_COMPLETED' ? 'ok' : r.action}`).join(' | ') || '(nada gravado: sem mudanças ou sem rodar)'}`);
  process.exit(0);
}

main().catch(e => { console.error(e); process.exit(1); });
