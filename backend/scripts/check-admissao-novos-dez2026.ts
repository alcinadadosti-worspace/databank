import 'dotenv/config';
import { getDb } from '../src/models/database';
// SOMENTE LEITURA — admissão dos cadastros 134-139 (sem vencimento de férias e fora dos PDFs de dez/2026)
async function main() {
  const snap = await getDb().collection('employees').where('id', 'in', [134, 135, 136, 137, 138, 139]).get();
  for (const d of snap.docs.map(x => x.data() as any).sort((a, b) => a.id - b.id))
    console.log(`${d.id} ${d.name} | admissão ${d.admission_date ?? '—'} | ${d.unit_name ?? '—'} | gestor ${d.leader_id} | criado ${String(d.created_at ?? '—').slice(0, 10)}`);
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
