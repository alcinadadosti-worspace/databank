/**
 * Lança um domingo trabalhado no cadastro (employees.sunday_shifts). Não manda mensagem.
 *   SLACK_BOT_TOKEN= npx tsx scripts/set-domingo-trabalhado.ts --date=2026-12-20 --minutes=360 --ids=130,131 [--apply]
 */
import 'dotenv/config';
import * as queries from '../src/models/queries';
import { getDb, COLLECTIONS } from '../src/models/database';

const arg = (n: string) => process.argv.find(a => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? '';
const APPLY = process.argv.includes('--apply');

async function main() {
  const date = arg('date'), minutes = Number(arg('minutes')), ids = arg('ids').split(',').map(Number);
  if (process.env.SLACK_BOT_TOKEN) throw new Error('Rode com SLACK_BOT_TOKEN= vazio — recusado');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date + 'T12:00:00Z').getUTCDay() !== 0) throw new Error('A data precisa ser um domingo');
  if (!(minutes > 0)) throw new Error('--minutes inválido');
  console.log(APPLY ? '*** GRAVANDO ***' : '*** TESTE ***');
  for (const id of ids) {
    const e = await queries.getEmployeeById(id);
    if (!e) throw new Error(`Cadastro ${id} não existe`);
    const next = { ...e.sunday_shifts, [date]: minutes };
    console.log(`${id} ${e.name}: ${JSON.stringify(e.sunday_shifts ?? {})} → ${JSON.stringify(next)}`);
    if (APPLY) await getDb().collection(COLLECTIONS.EMPLOYEES).doc(String(id)).update({ sunday_shifts: next });
  }
  if (APPLY) await queries.logAudit('SUNDAY_SHIFT_SET', 'system', undefined, `${date} ${minutes}min: ${ids.join(', ')}`);
}
main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
