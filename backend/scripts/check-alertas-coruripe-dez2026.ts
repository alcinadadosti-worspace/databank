import 'dotenv/config';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { WebClient } from '@slack/web-api';

if (getApps().length === 0) {
  const sa = JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64!, 'base64').toString('utf8'));
  initializeApp({ credential: cert(sa) });
}

import * as queries from '../src/models/queries';

// SOMENTE LEITURA — para quem vão os alertas de gestor da Loja Coruripe (dez/2026).
// Mesma regra do envio ("Sem Registro", resumo diário e semanal): getAllEmployees().leader_slack_id
// = alert_cover_leader_id do colaborador > cover_leader_id do líder > slack do líder.
// No Slack só usa métodos de leitura (users.info, conversations.list/history). NÃO envia nada.
const EXPECTED = 'U07L6EAUS75';      // Maria Taciane
const KEMILLY = 'U087HDEARA9';       // cobria a Coruripe até 05/12
const SINCE_ISO = '2026-12-05T13:30:00Z'; // script set-kemilly-teotonio-dez2026 gravou às 13:29 UTC

const brt = (tsSec: number) => new Date(tsSec * 1000).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });

async function main() {
  const db = getFirestore();
  const leaders = await queries.getAllLeaders();
  const bySlack = new Map(leaders.filter(l => l.slack_id).map(l => [l.slack_id as string, l]));
  const l11 = leaders.find(l => l.id === 11)!;
  console.log(`leaders/11 ${l11.name}: slack=${l11.slack_id} cover_leader_id=${(l11 as any).cover_leader_id ?? '(vazio)'}`);

  // 1) Regra real de envio
  const all = await queries.getAllEmployees();
  const coru = all.filter(e => e.leader_id === 11 || queries.resolveUnitName(e) === 'Loja Coruripe');
  console.log(`\nDestino dos alertas de gestor (${coru.length} da Coruripe/time 11):`);
  for (const e of coru) {
    const to = e.leader_slack_id ?? null;
    const who = to ? bySlack.get(to)?.name ?? '(slack não é de nenhum líder)' : '(ninguém)';
    console.log(`  emp ${e.id} ${e.name} | leader=${e.leader_id} alert_cover=${e.alert_cover_leader_id ?? '-'} noPunch=${e.no_punch_required ?? '-'} → ${to} ${who} ${to === EXPECTED ? '✓' : '❌'}`);
  }
  const others = all.filter(e => e.leader_slack_id === EXPECTED && !coru.includes(e));
  console.log(`Outros que também alertam ${EXPECTED}: ${others.map(e => `${e.id} ${e.name} (leader ${e.leader_id})`).join('; ') || 'ninguém'}`);
  const coruNames = coru.map(e => e.name.toLowerCase());

  // 2) O que saiu desde 05/12 (o audit_log não guarda o destinatário)
  const rows = (await db.collection('audit_log').where('created_at', '>=', SINCE_ISO).get()).docs.map(d => d.data());
  const ids = new Set(coru.map(e => e.id));
  const noRec = rows.filter(r => r.action === 'SLACK_NO_RECORD_NOTIFICATION' && ids.has(Number(r.entity_id)));
  const decisions = rows.filter(r => String(r.action).startsWith('MANAGER_SET_') && coruNames.some(n => String(r.details ?? '').toLowerCase().includes(n)));
  const summaries = rows.filter(r => ['MANAGER_DAILY_SUMMARIES_SENT', 'MANAGER_WEEKLY_ALERTS_SENT'].includes(r.action));
  console.log(`\naudit_log desde ${SINCE_ISO}:`);
  console.log(`  "Sem Registro" da Coruripe: ${noRec.length}`);
  for (const r of noRec.sort((a, b) => a.created_at.localeCompare(b.created_at))) console.log(`    ${r.created_at} ${r.details}`);
  console.log(`  decisões tomadas nos botões (Folga/Falta/...) p/ a Coruripe: ${decisions.length}`);
  for (const r of decisions.sort((a, b) => a.created_at.localeCompare(b.created_at))) console.log(`    ${r.created_at} ${r.action} ${r.details}`);
  console.log(`  rodadas de resumo enviadas: ${summaries.map(r => `${r.created_at.slice(0, 16)} ${r.action === 'MANAGER_WEEKLY_ALERTS_SENT' ? 'semanal' : 'diário'} (${r.details})`).join('; ') || 'nenhuma'}`);

  // 3) Slack (somente leitura)
  const token = process.env.SLACK_BOT_TOKEN;
  if (!token) { console.log('\nSem SLACK_BOT_TOKEN no .env: pulei a parte do Slack.'); process.exit(0); }
  const slack = new WebClient(token);
  try {
    const u = await slack.users.info({ user: EXPECTED });
    const p = u.user as any;
    console.log(`\nSlack ${EXPECTED}: nome="${p?.real_name ?? p?.name}" exibido="${p?.profile?.display_name ?? ''}" desativado=${p?.deleted} convidado=${!!(p?.is_restricted || p?.is_ultra_restricted)}`);
  } catch (err: any) {
    console.log(`\nusers.info falhou: ${err?.data?.error ?? err?.message}`);
  }

  let ims: any[] = [];
  try {
    let cursor: string | undefined;
    do {
      const r = await slack.conversations.list({ types: 'im', limit: 1000, cursor });
      ims.push(...(r.channels ?? []));
      cursor = r.response_metadata?.next_cursor || undefined;
    } while (cursor);
  } catch (err: any) {
    console.log(`conversations.list falhou: ${err?.data?.error ?? err?.message} (sem permissão de ler as DMs do bot)`);
    process.exit(0);
  }

  const oldest = String(new Date(SINCE_ISO).getTime() / 1000);
  for (const [slackId, label, onlyCoruripe] of [[EXPECTED, 'Taciane', false], [KEMILLY, 'Kemilly', true]] as const) {
    const im = ims.find(c => c.user === slackId);
    if (!im) { console.log(`\nDM do bot com ${label} (${slackId}): não existe`); continue; }
    try {
      const msgs: any[] = [];
      let cursor: string | undefined;
      do {
        const r = await slack.conversations.history({ channel: im.id, oldest, limit: 200, cursor });
        msgs.push(...(r.messages ?? []));
        cursor = r.response_metadata?.next_cursor || undefined;
      } while (cursor);
      const fromBot = msgs.filter(m => m.bot_id || m.subtype === 'bot_message');
      const mentions = (m: any) => coruNames.some(n => JSON.stringify(m).toLowerCase().includes(n));
      const shown = onlyCoruripe ? fromBot.filter(mentions) : fromBot;
      console.log(`\nDM do bot com ${label} (${slackId}) desde 05/12 13:30 UTC: ${fromBot.length} msg do bot, ${fromBot.filter(mentions).length} citam alguém da Coruripe`);
      for (const m of shown.sort((a, b) => Number(a.ts) - Number(b.ts))) {
        console.log(`    ${brt(Number(m.ts))}  ${String(m.text ?? '').replace(/\s+/g, ' ').slice(0, 110)}`);
      }
    } catch (err: any) {
      console.log(`\nconversations.history (${label}) falhou: ${err?.data?.error ?? err?.message}`);
    }
  }
  process.exit(0);
}

main().catch(e => { console.error(e); process.exit(1); });
