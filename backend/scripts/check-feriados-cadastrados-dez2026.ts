import 'dotenv/config';
import { getDb } from '../src/models/database';
// SOMENTE LEITURA — feriados cadastrados no painel (coleção holidays)
async function main() {
  const snap = await getDb().collection('holidays').get();
  const rows = snap.docs.map(d => d.data() as any).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  console.log(`${rows.length} feriado(s) no banco`);
  for (const h of rows) console.log(`  #${h.id} ${h.date} ${h.recurring ? '(todo ano)' : '           '} ${String(h.type).padEnd(9)} ${h.name}${h.employee_ids?.length ? ` — ${h.employee_ids.length} colaborador(es): ${h.employee_ids.join(',')}` : ''}`);
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
