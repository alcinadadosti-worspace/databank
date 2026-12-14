import 'dotenv/config';
import { getDb } from '../src/models/database';
import { employeeCity, resolveUnitName, type Employee } from '../src/models/queries';

// SOMENTE LEITURA — quem bateu ponto nos feriados municipais de 2026 (dias úteis), por
// cidade/unidade, e se estava na lista do feriado. Serve para ver quais equipes
// trabalham nesses feriados antes de trocar as listas por cidades. Não grava nada.
const DATES: { date: string; holidayIds: number[]; label: string }[] = [
  { date: '2026-06-24', holidayIds: [11], label: 'Comerciário Palmeira (qua)' },
  { date: '2026-06-29', holidayIds: [12], label: 'Comerciário Penedo (seg)' },
  { date: '2026-08-20', holidayIds: [13], label: 'Emancipação Palmeira (qui)' },
  { date: '2026-09-08', holidayIds: [16], label: 'N. Sra. da Penha SSB (ter)' },
  { date: '2026-10-07', holidayIds: [15], label: 'Padroeira de Penedo (qua)' },
];

async function main() {
  const db = getDb();
  const [holSnap, empSnap] = await Promise.all([db.collection('holidays').get(), db.collection('employees').get()]);
  const holidays = new Map(holSnap.docs.map(d => [Number(d.data().id), d.data() as any]));
  const employees = new Map(empSnap.docs.map(d => [Number(d.data().id), d.data() as Employee]));

  for (const { date, holidayIds, label } of DATES) {
    const listed = new Set<number>(holidayIds.flatMap(id => holidays.get(id)?.employee_ids ?? []));
    const snap = await db.collection('daily_records').where('date', '==', date).get();
    const worked = snap.docs.map(d => d.data() as any).filter(r => r.punch_1 || r.punch_2 || r.punch_3 || r.punch_4);
    const byUnit = new Map<string, string[]>();
    for (const r of worked) {
      const e = employees.get(Number(r.employee_id));
      const unit = e ? `${resolveUnitName(e) ?? 'sem unidade'} [${employeeCity(e) ?? '?'}]` : 'removido';
      const name = e ? e.name.split(' ').slice(0, 2).join(' ') : `#${r.employee_id}`;
      const tag = listed.has(Number(r.employee_id)) ? ' (NA LISTA)' : '';
      byUnit.set(unit, [...(byUnit.get(unit) ?? []), `${name}${tag}`]);
    }
    console.log(`\n=== ${date} ${label} — ${worked.length} pessoa(s) bateram ponto (${snap.size} registros) ===`);
    for (const [unit, names] of [...byUnit].sort((a, b) => a[0].localeCompare(b[0]))) {
      console.log(`  ${unit}: ${names.length} — ${names.join(', ')}`);
    }
  }
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
