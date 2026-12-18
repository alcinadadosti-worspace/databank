/**
 * Mariane (48) responde à Taciane (11), mas lidera a Loja Penedo: o cartão volta para "Loja Penedo".
 * Só rodar com o commit 459b693 no ar. Teste por padrão; --apply grava.
 */
import 'dotenv/config';
import { getDb, COLLECTIONS } from '../src/models/database';
import * as queries from '../src/models/queries';

async function main() {
  const ref = getDb().collection(COLLECTIONS.EMPLOYEES).doc('48');
  const e = (await ref.get()).data() as any;
  if (!e?.name.startsWith('Mariane Santos') || e.leader_id !== 11) throw new Error('Cadastro 48 não confere');
  console.log(`cartão: ${e.unit_name} → Loja Penedo (resolve para ${queries.resolveUnitName({ ...e, unit_name: 'Loja Penedo' })})`);
  if (process.argv.includes('--apply')) {
    await ref.update({ unit_name: 'Loja Penedo' });
    await queries.logAudit('EMPLOYEE_TRANSFERRED', 'employee', 48, `${e.name}: card ${e.unit_name} → Loja Penedo (segue com Maria Taciane)`);
    const n = (await ref.get()).data() as any;
    console.log('Gravado: líder', n.leader_id, '| cartão', queries.resolveUnitName(n));
  }
}
main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
