import 'dotenv/config';
import fs from 'fs';
import { getDb } from '../src/models/database';
// SOMENTE LEITURA — travas antes do --apply do lote de férias de dez/2026
async function main() {
  const db = getDb();
  const snap = await db.collection('vacation_schedules').get();
  const rows = snap.docs.map(d => ({ docId: d.id, ...(d.data() as any) }));
  const badId = rows.filter(r => r.docId !== String(r.id));
  const byEmp = new Map<number, number[]>();
  for (const r of rows) byEmp.set(r.employee_id, [...(byEmp.get(r.employee_id) ?? []), r.id]);
  const dup = [...byEmp].filter(([, ids]) => ids.length > 1);
  const maxId = Math.max(...rows.map(r => r.id || 0));
  const counter = (await db.collection('counters').doc('vacation_schedules').get()).data();
  const taken = [];
  for (const id of [122, 123, 124]) if ((await db.collection('vacation_schedules').doc(String(id)).get()).exists) taken.push(id);
  const backup = '../vacation_schedules_backup_2026-12-11.json';
  console.log(`registros: ${snap.size} | id máximo: ${maxId} | contador: ${counter?.value ?? '(não existe)'}`);
  console.log(`doc com número diferente do id: ${badId.length ? badId.map(r => `${r.docId}≠${r.id}`).join(', ') : 'nenhum'}`);
  console.log(`colaborador com 2+ registros: ${dup.length ? dup.map(([e, ids]) => `emp ${e}: ${ids.join('/')}`).join('; ') : 'nenhum'}`);
  console.log(`ids 122-124 já usados: ${taken.length ? taken.join(', ') : 'nenhum'}`);
  console.log(`backup ${backup}: ${fs.existsSync(backup) ? 'JÁ EXISTE' : 'livre'}`);
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
