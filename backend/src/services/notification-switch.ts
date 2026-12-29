import { getDb } from '../models/database';

/**
 * Chave geral das notificações do Slack: settings/slack_notifications { paused: true } silencia
 * tudo que o sistema manda por conta própria (lembretes, alertas de atraso/hora extra, avisos de
 * ajuste e de dia sem registro, resumos dos gestores, reforços e avisos de revisão). As respostas a
 * um clique da própria pessoa (botões e modais) continuam funcionando.
 * Lida do banco com cache de 1 min: ligar/desligar não precisa de deploy
 * (scripts/set-slack-notifications.ts).
 */
const TTL_MS = 60_000;
// Até a primeira leitura dar certo, considera pausado: uma falha logo após o deploy não pode soltar avisos
let cached = true;
let cachedAt = 0;

export async function notificationsPaused(): Promise<boolean> {
  if (Date.now() - cachedAt < TTL_MS) return cached;
  try {
    const snap = await getDb().collection('settings').doc('slack_notifications').get();
    cached = snap.exists && snap.data()?.paused === true;
    cachedAt = Date.now();
  } catch (error) {
    // Falha de leitura: mantém o último valor conhecido
    console.error('[notifications] Não consegui ler a chave de notificações:', error);
  }
  return cached;
}
