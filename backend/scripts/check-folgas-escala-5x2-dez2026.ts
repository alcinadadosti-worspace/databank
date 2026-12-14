import 'dotenv/config';
import { getDb } from '../src/models/database';
import { FOLGA_DAY_RULES } from '../src/config/constants';

// SOMENTE LEITURA — folgas já marcadas entre 14/12/2026 e 03/01/2027 (início da escala 5x2).
// Mostra quais caem em dia que a regra nova bloqueia; nada é apagado nem alterado.
const FROM = '2026-12-14';
const TO = '2027-01-03';
const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

async function main() {
  const db = getDb();
  const snap = await db.collection('folgas').where('date', '>=', FROM).where('date', '<=', TO).get();
  const folgas = snap.docs.map(d => d.data() as any)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.employee_id - b.employee_id);

  const empIds = [...new Set(folgas.map(f => Number(f.employee_id)))];
  const empDocs = empIds.length ? await db.getAll(...empIds.map(id => db.collection('employees').doc(String(id)))) : [];
  const names = new Map(empDocs.filter(d => d.exists).map(d => [Number(d.id), String(d.data()!.name)]));
  const leaders = new Map((await db.collection('leaders').get()).docs.map(d => [Number(d.data().id), String(d.data().name)]));

  console.log(`${folgas.length} folga(s) marcada(s) de ${FROM} a ${TO}`);
  let conflicts = 0;
  for (const f of folgas) {
    const weekday = WEEKDAYS[new Date(f.date + 'T12:00:00Z').getUTCDay()];
    const rule = FOLGA_DAY_RULES[f.date];
    const conflict = rule === 'blocked' || (rule === 'compensation_only' && f.is_compensation !== true);
    if (conflict) conflicts++;
    console.log([
      `  #${f.id} ${f.date} (${weekday})`,
      names.get(Number(f.employee_id)) ?? `emp ${f.employee_id} (sem cadastro)`,
      `gestor ${leaders.get(Number(f.leader_id)) ?? f.leader_id}`,
      f.type === 'integral' ? 'integral' : `parcial ${f.hours_off}h`,
      f.notes ? `"${f.notes}"` : '',
      f.created_by ? `por ${f.created_by}` : '',
      conflict ? `<< cai em dia ${rule === 'blocked' ? 'em que todos trabalham (26/12, 28–31/12)' : 'só de compensação'}` : '',
    ].filter(Boolean).join(' | '));
  }
  console.log(`\n${conflicts} folga(s) em dia que a regra nova bloqueia — ficam como estão (nada é apagado)`);
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
