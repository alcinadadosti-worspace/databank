/**
 * Escala corrigida do time da Ana Clara (Supervisoras VD Penedo), 14–27/12/2026, informada em 17/12.
 * Troca as folgas "Escala 5x2" lançadas pelo script anterior. Todas são em dia de semana, então a
 * jornada (employees.escala_5x2 = 'semana') não muda. Não manda mensagem.
 *   SLACK_BOT_TOKEN= npx tsx scripts/update-escala-ana-clara-dez2026.ts [--apply]
 */
import 'dotenv/config';
import * as queries from '../src/models/queries';
import { getDb, COLLECTIONS } from '../src/models/database';
import { refreshStoredDays } from '../src/services/day-recalc';

const APPLY = process.argv.includes('--apply');
const ESCALA: [number, string, number[]][] = [
  [33, 'rodrigo', [15, 24]], [79, 'karine', [15, 23]], [25, 'giselle', [14, 22]], [21, 'nathalia', [14, 23]],
  [22, 'sabrina', [17, 21]], [20, 'natali', [16, 22]], [81, 'luciene', [18, 21]], [19, 'kauanne', [16, 21]],
  [82, 'ana luiza', [16, 22]], [23, 'leticia', [14, 23]], [18, 'laís', [17, 24]], [24, 'emanoelle', [18, 24]],
];

async function main() {
  if (process.env.SLACK_BOT_TOKEN) throw new Error('Rode com SLACK_BOT_TOKEN= vazio — recusado');
  console.log(APPLY ? '*** GRAVANDO ***' : '*** TESTE ***');
  const folgas = (await getDb().collection(COLLECTIONS.FOLGAS).where('date', '>=', '2026-12-14').where('date', '<=', '2026-12-27').get())
    .docs.map(d => d.data() as queries.Folga);
  const recs = new Map<string, queries.DailyRecord>();
  for (const d of [14, 15, 16, 17]) for (const r of await queries.getDailyRecordsByDate(`2026-12-${d}`)) recs.set(`${r.employee_id}|${r.date}`, r);
  for (const [id, name, days] of ESCALA) {
    const e = await queries.getEmployeeById(id);
    if (!e || !e.name.toLowerCase().includes(name)) throw new Error(`Cadastro ${id} não confere: ${e?.name}`);
    const want = days.map(d => `2026-12-${d}`);
    const mine = folgas.filter(f => f.employee_id === id);
    const out: string[] = [];
    for (const f of mine.filter(f => !want.includes(f.date))) {
      if (f.notes !== 'Escala 5x2') { out.push(`${f.date} FORA DA LISTA, mantida (${f.notes})`); continue; }
      out.push(`${f.date} apagar`);
      if (APPLY) { await queries.deleteFolga(f.id); await refreshStoredDays(id, f.date, f.date); }
    }
    for (const date of want) {
      if (mine.some(f => f.date === date)) { out.push(`${date} ok`); continue; }
      const r = recs.get(`${id}|${date}`);
      if (r?.punch_1) { out.push(`${date} CONFLITO: bateu ${r.punch_1}`); continue; }
      out.push(`${date} criar`);
      if (APPLY) { await queries.insertFolga(id, e.leader_id, date, 'integral', 8, 'Escala 5x2'); await refreshStoredDays(id, date, date); }
    }
    console.log(`${id} ${e.name}: ${out.join(', ')} | escala ${JSON.stringify(e.escala_5x2)}`);
  }
  if (APPLY) await queries.logAudit('ESCALA_5X2_APPLIED', 'system', undefined, 'Escala corrigida do time da Ana Clara, 14–27/12/2026');
}
main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
