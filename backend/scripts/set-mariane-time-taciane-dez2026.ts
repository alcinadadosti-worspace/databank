/**
 * Mariane Santos Sousa (48) passa da Leidiane (6) para a Maria Taciane (11), pedido do usuário em
 * 17/12/2026. Usa a validação do "Trocar gestor" do RH. Ela continua gestora da Loja Penedo (líder 12).
 * Não manda mensagem. Teste por padrão; --apply grava.
 */
import 'dotenv/config';
import { getDb, COLLECTIONS } from '../src/models/database';
import * as queries from '../src/models/queries';
import { buildEmployeeTransfer, type TransferEmployee } from '../src/services/employee-admin';

async function main() {
  if (process.env.SLACK_BOT_TOKEN) throw new Error('Rode com SLACK_BOT_TOKEN= vazio — recusado');
  const ref = getDb().collection(COLLECTIONS.EMPLOYEES).doc('48');
  const e = (await ref.get()).data() as TransferEmployee;
  if (!e?.name.startsWith('Mariane Santos')) throw new Error('Cadastro 48 não confere');
  const leaders = await queries.getAllLeaders();
  const t = leaders.find(l => l.id === 11);
  console.log('Taciane:', t?.slack_id, 'desvio de alertas:', t?.cover_leader_id ?? 'nenhum');
  const check = buildEmployeeTransfer({ leader_id: 11, unit_name: 'Loja Coruripe' }, {
    employee: e, leaders, hiddenLeaderIds: [], unitChoices: queries.unitChoicesForLeader, resolveUnit: queries.resolveUnitName,
  });
  console.log(`antes: líder ${e.leader_id}`, JSON.stringify(check));
  if (!check.ok) throw new Error(check.error);
  if (process.argv.includes('--apply')) {
    await ref.update({ ...check.update });
    await queries.logAudit('EMPLOYEE_TRANSFERRED', 'employee', 48, `${e.name}: Leidiane Souza → Maria Taciane (card ${check.card_before} → ${check.card_after})`);
    const n = (await ref.get()).data()!;
    console.log('Gravado: líder', n.leader_id, '| cartão', queries.resolveUnitName(n as any), '| bate ponto', !n.no_punch_required);
  }
}
main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
