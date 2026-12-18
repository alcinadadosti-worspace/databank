/**
 * Liga/desliga todas as notificações automáticas do Slack (settings/slack_notifications). Vale em ~1 min
 * no servidor, sem deploy. Não manda mensagem.
 *   npx tsx scripts/set-slack-notifications.ts            # mostra o estado
 *   npx tsx scripts/set-slack-notifications.ts --off      # desativa
 *   npx tsx scripts/set-slack-notifications.ts --on       # reativa
 */
import 'dotenv/config';
import { getDb } from '../src/models/database';
import { logAudit } from '../src/models/queries';

async function main() {
  const ref = getDb().collection('settings').doc('slack_notifications');
  const now = (await ref.get()).data();
  console.log('Estado atual:', now?.paused === true ? 'DESATIVADAS' : 'ativas', now?.changed_at ?? '');
  const off = process.argv.includes('--off'), on = process.argv.includes('--on');
  if (off === on) return;
  await ref.set({ paused: off, changed_at: new Date().toISOString() });
  await logAudit(off ? 'SLACK_NOTIFICATIONS_PAUSED' : 'SLACK_NOTIFICATIONS_RESUMED', 'system', undefined, 'Chave geral das notificações do Slack');
  console.log('Gravado:', (await ref.get()).data());
}
main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
