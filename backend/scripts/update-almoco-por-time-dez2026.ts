/**
 * Almoço por time (lista do usuário, 29/12/2026) gravado em employees.escala_5x2 da semana: vale mais que a folga da Sólides.
 *   1h ('semana'): times 3, 7, 9, 10, 11, 12, 17, 18, 19, 20 e os próprios gestores que batem ponto
 *   1h36 ('sabado'): times 2, 5, 6 e a Letícia Belo (71)
 * Não mexe em registros nem manda mensagem. Fora: sem ponto, aprendiz, Loja Sustentável.
 *   SLACK_BOT_TOKEN= npx tsx scripts/update-almoco-por-time-dez2026.ts --week=2026-12-28 [--apply --expect=N]
 */
import 'dotenv/config';
import * as queries from '../src/models/queries';
import { getDb, COLLECTIONS } from '../src/models/database';
import { isLojaSustentavelEmployee, isNoLunchEmployee, weekMonday } from '../src/config/constants';

const arg = (n: string) => process.argv.find(a => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const WEEK = arg('week') ?? '';
const TEAMS_1H = new Set([3, 7, 9, 10, 11, 12, 17, 18, 19, 20]), TEAMS_1H36 = new Set([2, 5, 6]);
const PEOPLE_1H = new Set([45, 46, 16, 34, 65]); // Ana Clara, Erick, Gessica, Jordelle e Tomás
const PEOPLE_1H36 = new Set([71]);

async function main() {
  if (process.env.SLACK_BOT_TOKEN) throw new Error('Rode com SLACK_BOT_TOKEN= vazio');
  if (weekMonday(WEEK) !== WEEK) throw new Error('--week precisa ser uma segunda-feira');
  const changes: { id: number; name: string; from: string; to: string }[] = [], out: string[] = [];
  const count: Record<string, number> = { semana: 0, sabado: 0 };
  for (const e of await queries.getAllEmployees()) {
    if (e.no_punch_required || e.is_apprentice || isLojaSustentavelEmployee(e) || isNoLunchEmployee(e)) continue;
    const to = PEOPLE_1H36.has(e.id) ? 'sabado' : PEOPLE_1H.has(e.id) ? 'semana'
      : TEAMS_1H.has(e.leader_id) ? 'semana' : TEAMS_1H36.has(e.leader_id) ? 'sabado' : null;
    if (!to) { out.push(`${e.id} ${e.name}`); continue; }
    count[to]++;
    const from = e.escala_5x2?.[WEEK] ?? '-';
    if (from !== to) changes.push({ id: e.id, name: e.name, from, to });
  }
  changes.sort((a, b) => a.to.localeCompare(b.to) || a.name.localeCompare(b.name));
  console.log(`semana ${WEEK} | 1h = ${count.semana}, 1h36 = ${count.sabado} | mudanças: ${changes.length} | fora da lista: ${out.join(', ') || 'ninguém'}`);
  console.log('→ 1h36:', changes.filter(c => c.to === 'sabado').map(c => c.name).join('; '));
  console.log('→ 1h:', changes.filter(c => c.to === 'semana').map(c => c.name).join('; '));
  if (!process.argv.includes('--apply')) return;
  if (String(changes.length) !== arg('expect')) throw new Error('Quantidade diferente do teste — nada gravado');
  const db = getDb();
  const refs = changes.map(c => db.collection(COLLECTIONS.EMPLOYEES).doc(String(c.id)));
  await db.runTransaction(async tx => {
    const docs = await tx.getAll(...refs);
    docs.forEach((d, i) => {
      if (d.data()?.id !== changes[i].id) throw new Error(`Documento ${changes[i].id} não confere`);
      tx.update(refs[i], { escala_5x2: { ...d.data()!.escala_5x2, [WEEK]: changes[i].to } });
    });
  });
  await queries.logAudit('ESCALA_5X2_APPLIED', 'system', undefined, `Almoço por time, semana ${WEEK}: ${changes.map(c => `${c.id} ${c.from}→${c.to}`).join(', ')}`);
  const after = await db.getAll(...refs);
  console.log(`Conferidos no banco: ${after.filter((d, i) => d.data()!.escala_5x2?.[WEEK] === changes[i].to).length} de ${changes.length}`);
}
main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
