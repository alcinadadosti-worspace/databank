import 'dotenv/config';
import { getDb } from '../src/models/database';
import { resolveUnitName, type Employee } from '../src/models/queries';
// SOMENTE LEITURA — quem não tem unidade (cartão) e o cadastro do Caique (Logística)
async function main() {
  const snap = await getDb().collection('employees').get();
  const emps = snap.docs.map(d => d.data() as Employee);
  for (const e of emps.filter(x => !resolveUnitName(x) || /caique/i.test(x.name)).sort((a, b) => a.name.localeCompare(b.name))) {
    console.log(`${e.id} ${e.name} | leader ${e.leader_id} | unit_name ${e.unit_name ?? '-'} | card ${resolveUnitName(e) ?? '-'} | sem ponto ${e.no_punch_required === true} | admissão ${e.admission_date ?? '-'}`);
  }
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
