/**
 * Almoço da semana pela folga que está na Sólides (regra do usuário, 28/12/2026):
 *   folga em um dia de seg a sex (+ domingo) → 'semana' (1h); folga sábado e domingo → 'sabado' (1h36).
 * Só grava employees.escala_5x2 da semana pedida, e só de quem está diferente. Não mexe em folgas,
 * registros de ponto nem manda mensagem. Fora: aprendiz, sem ponto, 12x36 e escala sem as folgas acima.
 *
 *   SLACK_BOT_TOKEN= npx tsx scripts/update-escala-pela-solides.ts --week=2026-12-28            # teste
 *   SLACK_BOT_TOKEN= npx tsx scripts/update-escala-pela-solides.ts --week=2026-12-28 --apply --expect=18
 */
import 'dotenv/config';
import * as queries from '../src/models/queries';
import { getDb, COLLECTIONS } from '../src/models/database';
import { getLunchMinutes, isLojaSustentavelEmployee, isNoLunchEmployee, weekMonday, type WeekScale } from '../src/config/constants';

const arg = (n: string) => process.argv.find(a => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const WEEK = arg('week') ?? '';
const APPLY = process.argv.includes('--apply');

async function get(path: string): Promise<any> {
  const r = await fetch('https://employer.tangerino.com.br' + path, { headers: { Authorization: process.env.SOLIDES_API_TOKEN!, Accept: 'application/json' } });
  if (!r.ok) throw new Error(`Sólides ${r.status} em ${path.split('?')[0]}`);
  return r.json();
}

function weekScale(schedule: any): WeekScale | null {
  const days = new Map<number, any>((schedule.workScheduleTimetableList ?? []).map((t: any) => [t.day, t])); // 1 = domingo
  if (days.has(1)) return null;
  const worked = [2, 3, 4, 5, 6].filter(d => days.has(d));
  if (!worked.length || worked.some(d => days.get(d).startShift2 == null)) return null; // meio período
  if (days.has(7)) return worked.length === 4 ? 'semana' : null;
  return worked.length === 5 ? 'sabado' : null;
}

async function main() {
  if (process.env.SLACK_BOT_TOKEN) throw new Error('Rode com SLACK_BOT_TOKEN= vazio');
  if (!/^\d{4}-\d\d-\d\d$/.test(WEEK) || weekMonday(WEEK) !== WEEK) throw new Error('--week precisa ser uma segunda-feira');
  const people = new Map<number, any>();
  for (let p = 0; ; p++) {
    const j = await get(`/employee/find-all?page=${p}&size=100`);
    for (const e of j.content) people.set(e.id, e);
    if (j.last || !j.content.length) break;
  }
  const db = getDb();
  const bySolides = new Map((await queries.getAllEmployees()).map(e => [String(e.solides_employee_id), e]));
  const wed = Date.parse(WEEK + 'T12:00:00Z') + 2 * 86_400_000;
  const count = { semana: 0, sabado: 0 };
  const changes: { id: number; name: string; from: string | null; to: WeekScale }[] = [];
  const skipped: string[] = [];
  const list = [...people.values()];
  for (let i = 0; i < list.length; i += 6) {
    await Promise.all(list.slice(i, i + 6).map(async s => {
      const schedule = await get(`/employee-work-schedule/${s.id}?date=${wed}`);
      const to = weekScale(schedule);
      const e = bySolides.get(String(s.id));
      if (!to || !e || e.no_punch_required || e.is_apprentice || isLojaSustentavelEmployee(e) || isNoLunchEmployee(e)) {
        skipped.push(`${s.name} (${schedule.name}${e ? '' : ', fora do cadastro ativo'})`);
        return;
      }
      count[to]++;
      const from = e.escala_5x2?.[WEEK] ?? null;
      if (from !== to) changes.push({ id: e.id, name: e.name, from: from ?? `time (${getLunchMinutes(e, WEEK)} min)`, to });
    }));
  }
  console.log(`${APPLY ? '*** GRAVANDO ***' : '*** TESTE ***'} semana ${WEEK} | Sólides: 1h = ${count.semana}, 1h36 = ${count.sabado}`);
  changes.sort((a, b) => a.to.localeCompare(b.to) || a.name.localeCompare(b.name));
  for (const c of changes) console.log(`  ${c.id} ${c.name}: ${c.from} → ${c.to} (${c.to === 'semana' ? '1h' : '1h36'})`);
  console.log(`Mudanças: ${changes.length}\nFora da regra (${skipped.length}): ${skipped.sort().join('; ')}`);
  if (!APPLY) return;
  if (String(changes.length) !== arg('expect')) throw new Error('Quantidade diferente do teste (--expect) — nada gravado');
  await db.runTransaction(async tx => {
    const refs = changes.map(c => db.collection(COLLECTIONS.EMPLOYEES).doc(String(c.id)));
    const docs = await tx.getAll(...refs);
    docs.forEach((d, i) => tx.update(refs[i], { escala_5x2: { ...d.data()!.escala_5x2, [WEEK]: changes[i].to } }));
  });
  await queries.logAudit('ESCALA_5X2_APPLIED', 'system', undefined, `Pela Sólides, semana ${WEEK}: ${changes.map(c => `${c.id} ${c.from}→${c.to}`).join(', ')}`);
  const after = await db.getAll(...changes.map(c => db.collection(COLLECTIONS.EMPLOYEES).doc(String(c.id))));
  console.log(`Conferidos no banco: ${after.filter((d, i) => d.data()!.escala_5x2?.[WEEK] === changes[i].to).length} de ${changes.length}`);
}
main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
