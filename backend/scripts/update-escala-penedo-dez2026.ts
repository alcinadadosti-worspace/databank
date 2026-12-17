/**
 * Escala 5x2 da Loja Penedo, 13/12/2026–03/01/2027, informada em 17/12. Domingos não precisam de folga
 * lançada; 02/01 é feriado da empresa. Também reduz a hora extra indevida de 14–16/12 (almoço de 1h:
 * 540); ninguém passa a Atraso. Não manda mensagem.
 *   SLACK_BOT_TOKEN= npx tsx scripts/update-escala-penedo-dez2026.ts [--apply]
 */
import 'dotenv/config';
import * as queries from '../src/models/queries';
import { getDb, COLLECTIONS } from '../src/models/database';
import { refreshStoredDays } from '../src/services/day-recalc';
import { calculateDailyHours } from '../src/services/hours-calculator';

const APPLY = process.argv.includes('--apply');
const ESCALA: [number, string, number[]][] = [
  [130, 'vitoria', [16, 22]], [131, 'yasmim', [17, 21]], [64, 'anny', [18]],
];
// Anny não tem folga de seg a sáb em 21–26/12: trabalha no sábado 26, então fica com a jornada 'semana'
const SCALE = { '2026-12-14': 'semana', '2026-12-21': 'semana', '2026-12-28': 'sabado' };

async function main() {
  if (process.env.SLACK_BOT_TOKEN) throw new Error('Rode com SLACK_BOT_TOKEN= vazio — recusado');
  console.log(APPLY ? '*** GRAVANDO ***' : '*** TESTE ***');
  const folgas = (await getDb().collection(COLLECTIONS.FOLGAS).where('date', '>=', '2026-12-14').where('date', '<=', '2027-01-03').get())
    .docs.map(d => d.data() as queries.Folga);
  const recs = new Map<string, queries.DailyRecord>();
  for (const d of [13, 14, 15, 16, 17]) for (const r of await queries.getDailyRecordsByDate(`2026-12-${d}`)) recs.set(`${r.employee_id}|${r.date}`, r);
  for (const [id, name, days] of ESCALA) {
    const e = await queries.getEmployeeById(id);
    if (!e || !e.name.toLowerCase().includes(name)) throw new Error(`Cadastro ${id} não confere: ${e?.name}`);
    console.log(`${id} ${e.name} | escala atual ${JSON.stringify(e.escala_5x2)}`);
    const want = days.map(d => `2026-12-${d}`);
    for (const f of folgas.filter(f => f.employee_id === id && !want.includes(f.date))) console.log(`  FORA DA LISTA, mantida: ${f.date} (${f.notes})`);
    for (const date of want) {
      const r = recs.get(`${id}|${date}`);
      if (folgas.some(f => f.employee_id === id && f.date === date)) console.log(`  folga ${date} ok`);
      else if (r?.punch_1) console.log(`  folga ${date} CONFLITO: bateu ${r.punch_1}`);
      else {
        console.log(`  folga ${date} criar`);
        if (APPLY) { await queries.insertFolga(id, e.leader_id, date, 'integral', 8, 'Escala 5x2'); await refreshStoredDays(id, date, date); }
      }
    }
    if (APPLY) await getDb().collection(COLLECTIONS.EMPLOYEES).doc(String(id)).update({ escala_5x2: { ...e.escala_5x2, ...SCALE } });
    for (const d of [13, 14, 15, 16, 17]) {
      const date = `2026-12-${d}`;
      const r = recs.get(`${id}|${date}`);
      if (!r) continue;
      const line = `  ${date}: ${[r.punch_1, r.punch_2, r.punch_3, r.punch_4].map(p => p ?? '-').join(' ')} ${r.classification ?? '-'} ${r.difference_minutes ?? ''}`;
      const c = d >= 14 && d <= 16 && r.classification === 'overtime'
        ? calculateDailyHours({ punch1: r.punch_1, punch2: r.punch_2, punch3: r.punch_3, punch4: r.punch_4 }, { date, employee: e, expectedMinutes: 540 }) : null;
      if (!c || c.classification === 'late' || c.differenceMinutes >= r.difference_minutes!) { console.log(line); continue; }
      console.log(`${line} → ${c.classification} ${c.differenceMinutes}`);
      if (APPLY) await queries.updateDailyRecordPunches(r.id, r.punch_1, r.punch_2, r.punch_3, r.punch_4, c.totalWorkedMinutes, c.differenceMinutes, c.classification);
    }
  }
  if (APPLY) await queries.logAudit('ESCALA_5X2_APPLIED', 'system', undefined, 'Escala da Loja Penedo, 13/12/2026–03/01/2027');
}
main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
