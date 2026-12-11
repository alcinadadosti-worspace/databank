/**
 * Re-sincroniza 08/12 (feriado) e 09/12/2026 da Sólides SEM nenhuma notificação, só para as pessoas
 * das unidades da Matriz cujo relógio (REP 00014003750359373) ficou sem subir batidas de 07/12 até
 * 10/12 ~10:50 (tudo chegou de uma vez entre 10:50 e 11:02 de 10/12). O 07/12 já foi re-sincronizado
 * às 11:03 de 10/12 pelo painel; o 09/12 tinha ficado vazio no banco, e a checagem das 10:00 que
 * vai cobrar esse dia pegaria essas pessoas como "sem registro" mesmo tendo batido.
 *
 * Rodar SEMPRE assim (sem token do Slack e em UTC, igual ao Render):
 *   SLACK_BOT_TOKEN= TZ=UTC npx tsx scripts/resync-silent-matriz-dez2026.ts            # teste: mostra o que mudaria
 *   SLACK_BOT_TOKEN= TZ=UTC npx tsx scripts/resync-silent-matriz-dez2026.ts --commit   # grava
 */
import 'dotenv/config';
import { syncPunches } from '../src/jobs/sync-punches';
import * as queries from '../src/models/queries';

const DATES = ['2026-12-08', '2026-12-09'];
const TARGET_CARDS = ['Salão de vendas Penedo', 'Supervisoras de base', 'Supervisoras VD Penedo', 'Dados TI',
  'Financeiro/Administrativo', 'Gente e Cultura', 'Logistica Penedo', 'Marketing'];
const EXPECTED_PEOPLE = 49; // contagem dos cards em 10/12 (check-rep-matriz-dez2026.ts)
const TOKEN = process.env.SOLIDES_API_TOKEN!;
const COMMIT = process.argv.includes('--commit');

const hhmm = (ms: number) => new Date(ms - 3 * 3600e3).toISOString().slice(11, 16);

/** Leitura direta da Sólides (sem gravar API_READ), mesma janela e status do fetchPunches */
async function solidesDay(date: string): Promise<any[]> {
  const [y, m, d] = date.split('-').map(Number);
  const start = Date.UTC(y, m - 1, d, 3, 0, 0), end = Date.UTC(y, m - 1, d, 23, 59, 59) + 3 * 3600e3;
  const out: any[] = [];
  for (const status of ['APPROVED', 'PENDING']) {
    let page = 0, total = 1;
    while (page < total) {
      const u = new URL('https://apis.tangerino.com.br/punch/');
      u.searchParams.set('startDate', String(start)); u.searchParams.set('endDate', String(end));
      u.searchParams.set('page', String(page)); u.searchParams.set('size', '500'); u.searchParams.set('status', status);
      const res = await fetch(u, { headers: { Authorization: TOKEN, Accept: 'application/json' } });
      if (!res.ok) throw new Error(`Sólides ${res.status}: ${(await res.text()).slice(0, 160)}`);
      const j: any = await res.json();
      total = j.totalPages || 1; out.push(...(j.content || [])); page++;
    }
  }
  return out;
}

const fmt = (r: any) => `${[r?.punch_1, r?.punch_2, r?.punch_3, r?.punch_4].map(x => x ?? '--').join(' ')} [${r?.classification ?? '-'}]`;

async function main() {
  // Trava 1: sem token, o bot não consegue mandar nada mesmo que algo tente
  if (process.env.SLACK_BOT_TOKEN) throw new Error('Rode com SLACK_BOT_TOKEN= vazio — recusado');
  // Trava 2: dateToMillis do solides-api assume servidor em UTC (Render); em BRT a janela sairia 3h deslocada
  if (new Date(2026, 11, 9).getTime() !== Date.UTC(2026, 11, 9)) throw new Error('Rode com TZ=UTC — recusado');

  console.log(COMMIT ? '*** MODO COMMIT — vai gravar no Firestore (sem notificações) ***' : '*** TESTE (use --commit para gravar) ***');

  // Pessoas dos cards listados, como a aba Unidades mostra (quem não bate ponto fica em "Sem Ponto")
  const units = await queries.getUnitRecords('2026-12-10');
  const cardOf = new Map<number, string>();
  for (const u of units) for (const e of u.employees) if (!cardOf.has(e.id)) cardOf.set(e.id, u.unit_name);
  const ids = new Set([...cardOf].filter(([, c]) => TARGET_CARDS.includes(c)).map(([id]) => id));
  if (ids.size !== EXPECTED_PEOPLE) throw new Error(`Esperava ${EXPECTED_PEOPLE} pessoas nos cards, achei ${ids.size} — revisar antes`);
  console.log(`${ids.size} pessoas em ${TARGET_CARDS.length} cards`);

  const employees = await queries.getAllEmployees();
  const bySol = new Map(employees.filter(e => e.solides_employee_id).map(e => [String(e.solides_employee_id), e]));
  const byName = new Map(employees.map(e => [e.name.toLowerCase().trim(), e]));

  const touched = new Map<string, number[]>();
  for (const date of DATES) {
    const before = new Map((await queries.getDailyRecordsByDate(date)).map(r => [r.employee_id, r as any]));
    const ps = await solidesDay(date);
    const byEmp = new Map<number, number[]>();
    for (const p of ps) {
      const e = bySol.get(String(p.employeeId ?? p.employee?.id)) ?? byName.get(String(p.employeeName ?? '').toLowerCase().trim());
      if (!e || !ids.has(e.id)) continue;
      const t = byEmp.get(e.id) ?? [];
      for (const x of [p.dateIn, p.dateOut]) if (x) t.push(x);
      byEmp.set(e.id, t);
    }
    console.log(`\n${date}: Sólides tem batidas de ${byEmp.size} dessas pessoas`);
    const list: number[] = [];
    for (const [id, ts] of [...byEmp].sort((a, b) => a[0] - b[0])) {
      const times = [...new Set(ts)].sort((a, b) => a - b).map(hhmm);
      const prev = before.get(id);
      const manual = new Set<string>(prev?.manual_punches ?? []);
      // Mesma regra do sync: 4 primeiros horários; ajuste manual vence; null não apaga
      const next = [0, 1, 2, 3].map(i => manual.has(`punch_${i + 1}`) ? prev[`punch_${i + 1}`] : (times[i] ?? prev?.[`punch_${i + 1}`] ?? null));
      const prevP = [prev?.punch_1, prev?.punch_2, prev?.punch_3, prev?.punch_4].map(x => x ?? null);
      if (next.every((x, i) => x === prevP[i])) continue;
      list.push(id);
      const name = employees.find(e => e.id === id)?.name ?? '?';
      console.log(`  ${String(id).padStart(3)} ${name.padEnd(36).slice(0, 36)} ${cardOf.get(id)?.padEnd(25)} banco ${fmt(prev)} → ${next.map(x => x ?? '--').join(' ')}${times.length > 4 ? `  (Sólides tem ${times.length} horários: ${times.join(' ')})` : ''}`);
    }
    console.log(`  → ${list.length} registro(s) mudariam`);
    touched.set(date, list);
  }

  if (!COMMIT) {
    console.log('\nTravas OK. Nada foi gravado (use --commit).');
    return;
  }

  for (const date of DATES) {
    const list = touched.get(date)!;
    if (list.length === 0) { console.log(`\n${date}: nada a gravar`); continue; }
    const n = await syncPunches(date, { skipNotifications: true, employeeIds: new Set(list) });
    const after = new Map((await queries.getDailyRecordsByDate(date)).map(r => [r.employee_id, r as any]));
    console.log(`\n${date}: Sólides devolveu ${n} pares da empresa; só os ${list.length} abaixo foram tocados`);
    const byClass = new Map<string, number>();
    for (const id of list) {
      const r = after.get(id);
      byClass.set(r?.classification ?? '(vazio)', (byClass.get(r?.classification ?? '(vazio)') ?? 0) + 1);
      console.log(`  ${String(id).padStart(3)} ${(employees.find(e => e.id === id)?.name ?? '?').padEnd(36).slice(0, 36)} ${fmt(r)} alert_sent=${r?.alert_sent ?? 0}`);
    }
    console.log(`  classificação: ${[...byClass].map(([c, k]) => `${c}=${k}`).join(', ')}`);
  }

  await queries.logAudit('ADMIN_BATCH_UPDATE', 'system', undefined,
    `script:resync-silent-matriz-dez2026 — re-sync silencioso (relógio da Matriz 00014003750359373 sem subir batidas de 07/12 a 10/12): ` +
    DATES.map(d => `${d}: ${touched.get(d)!.join(',') || 'nada'}`).join(' | '));
  console.log('\n✓ auditoria gravada');
}

main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
