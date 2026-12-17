/**
 * Sabrina Domingos Santos (22) não bate ponto, mas aparece no cartão do time da Ana Clara na aba
 * Unidades (employees.show_in_team_unit) em vez de "Sem Ponto". Teste por padrão; --apply grava.
 *   SLACK_BOT_TOKEN= npx tsx scripts/set-sabrina-no-time-clara.ts [--apply]
 */
import 'dotenv/config';
import { getDb, COLLECTIONS } from '../src/models/database';

async function main() {
  const ref = getDb().collection(COLLECTIONS.EMPLOYEES).doc('22');
  const e = (await ref.get()).data();
  if (!e?.name.startsWith('Sabrina Domingos') || e.leader_id !== 9 || e.no_punch_required !== true) throw new Error('Cadastro 22 não confere');
  console.log(`${e.name}: show_in_team_unit ${e.show_in_team_unit ?? false} → true`);
  if (process.argv.includes('--apply')) { await ref.update({ show_in_team_unit: true }); console.log('Gravado'); }
}
main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
