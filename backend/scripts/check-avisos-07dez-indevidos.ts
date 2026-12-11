import 'dotenv/config';
import * as queries from '../src/models/queries';
// SOMENTE LEITURA — os 40 avisos de 08/12 (sobre 07/12) às unidades da Matriz: como o 07/12 ficou
// depois que as batidas do relógio chegaram (sync das 11:03 de 10/12)
const MISSING = [45, 82, 92, 8, 119, 9, 56, 24, 95, 16, 132, 17, 25, 133, 68, 69, 79, 19, 126, 18, 23, 71, 10, 81, 3, 91, 66, 20, 21, 73, 33, 4, 122, 32, 108, 118, 94];
const NO_RECORD = [44, 102, 29];
async function main() {
  const recs = new Map((await queries.getDailyRecordsByDate('2026-12-07')).map(r => [r.employee_id, r as any]));
  const emps = new Map((await queries.getAllEmployees()).map(e => [e.id, e.name]));
  const done = (r: any) => ['normal', 'late', 'overtime'].includes(r?.classification);
  for (const [label, ids] of [['Ponto Incompleto', MISSING], ['Sem Registro', NO_RECORD]] as const) {
    const ok = ids.filter(id => done(recs.get(id)));
    const still = ids.filter(id => !done(recs.get(id)));
    console.log(`${label}: ${ids.length} enviados → ${ok.length} indevidos (dia completo agora), ${still.length} continuam incompletos:`);
    for (const id of still) { const r = recs.get(id); console.log(`   ${id} ${emps.get(id)}: ${[r?.punch_1, r?.punch_2, r?.punch_3, r?.punch_4].map(x => x ?? '--').join(' ')} [${r?.classification ?? '-'}]`); }
  }
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
