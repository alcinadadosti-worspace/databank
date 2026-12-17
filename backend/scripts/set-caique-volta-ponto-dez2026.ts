/**
 * Caique dos Santos da Silva (15, Logística Palmeira, líder Alberto/2) bate ponto desde 01/12/2026, mas
 * estava com no_punch_required=true, que silencia os avisos para ele e para o gestor. Não manda mensagem:
 * o token do Slack só é usado para ler se as contas estão ativas. Teste por padrão; --apply grava.
 */
import 'dotenv/config';
import { getDb, COLLECTIONS } from '../src/models/database';
import { logAudit } from '../src/models/queries';

async function slackStatus(id: string): Promise<string> {
  const r = await fetch(`https://slack.com/api/users.info?user=${id}`, { headers: { Authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}` } });
  const j = await r.json() as any;
  return j.ok ? `${j.user.real_name} — ${j.user.deleted ? 'DESATIVADA' : 'ativa'}` : `erro ${j.error}`;
}

async function main() {
  const ref = getDb().collection(COLLECTIONS.EMPLOYEES).doc('15');
  const e = (await ref.get()).data();
  if (!e?.name.toLowerCase().startsWith('caique') || e.leader_id !== 2) throw new Error('Cadastro 15 não confere');
  console.log('Slack Caique:', await slackStatus(e.slack_id));
  console.log('Slack Alberto:', await slackStatus('U07KXEJU338'));
  console.log(`${e.name}: no_punch_required ${e.no_punch_required} → false`);
  if (process.argv.includes('--apply')) {
    await ref.update({ no_punch_required: false });
    await logAudit('EMPLOYEE_UPDATED', 'employee', 15, 'no_punch_required true → false: voltou a receber avisos de ponto');
    console.log('Gravado:', (await ref.get()).data()?.no_punch_required);
  }
}
main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
