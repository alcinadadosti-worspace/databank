/** Setor da Leidiane (líder 6): Alta Lideranca → Inteligência Comercial (antigo Marketing). Pedido do usuário em 29/12/2026. Teste por padrão; --apply grava. */
import 'dotenv/config';
import * as queries from '../src/models/queries';
import { getDb, COLLECTIONS } from '../src/models/database';

(async () => {
  const ref = getDb().collection(COLLECTIONS.LEADERS).doc('6');
  const before = (await ref.get()).data();
  if (before?.name !== 'Leidiane Souza') throw new Error('Cadastro não confere');
  console.log(before.name, before.sector, '→ Inteligência Comercial');
  if (!process.argv.includes('--apply')) return;
  await ref.update({ sector: 'Inteligência Comercial' });
  await queries.logAudit('LEADER_SECTOR_CHANGED', 'leader', 6, `${before.sector} → Inteligência Comercial`);
  console.log('no banco:', (await ref.get()).data()?.sector);
})().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
