/** Rosilene Martins (4): Logística Penedo (líder 2) → Marketing, time da Leidiane (6). Pedido do usuário em 29/12/2026. Teste por padrão; --apply grava. */
import 'dotenv/config';
import * as queries from '../src/models/queries';
import { getDb, COLLECTIONS } from '../src/models/database';

(async () => {
  const ref = getDb().collection(COLLECTIONS.EMPLOYEES).doc('4');
  // city: o cartão Marketing tem duas cidades; sem isso ela perderia os feriados municipais de Penedo
  const change = { leader_id: 6, unit_name: 'Marketing', city: 'Penedo' };
  await getDb().runTransaction(async tx => {
    const d = (await tx.get(ref)).data();
    if (d?.id !== 4 || !/^Rosilene Martins/.test(d.name) || d.leader_id !== 2) throw new Error('Cadastro não confere');
    console.log(d.name, { leader_id: d.leader_id, unit_name: d.unit_name, city: d.city ?? null }, '→', change);
    if (process.argv.includes('--apply')) tx.update(ref, change);
  });
  if (process.argv.includes('--apply')) await queries.logAudit('EMPLOYEE_TRANSFERRED', 'employee', 4, 'Rosilene Martins Da Silva: líder 2 → 6, Logistica Penedo → Marketing');
  const e = (await queries.getAllEmployees()).find(x => x.id === 4)!;
  console.log('no banco:', e.leader_id, e.leader_name, queries.resolveUnitName(e), queries.employeeCity(e), 'gestor com Slack:', !!e.leader_slack_id);
})().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
