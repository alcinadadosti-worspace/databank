/**
 * Envia os avisos de 09/12/2026 que não saíram: o sync falhou desde 09:15 de 09/12 (cota do Firestore)
 * e a checagem das 10:00 de 10/12 foi pulada. Usa as MESMAS funções de envio do servidor, com a data
 * 2026-12-09 nas mensagens. Manda só o que a prévia (preview-avisos-09dez2026.ts) mostrou e o usuário
 * aprovou em 10/12, na ordem de um dia normal:
 *   1) ATRASO / HORA EXTRA pelo próprio syncPunches, restrito à lista: 33 (a prévia tinha 34; sem a Edlane 115)
 *   2) checagem das 10:00: 10 Sem Registro (gestor) + 6 Ponto Incompleto (colaborador).
 *      Edlane (115): sem DM (pareamento da Sólides atravessa o dia, +686 min); o registro fica 'ajuste'
 *      como o sistema faria, para o RH corrigir.
 *   3) resumo do dia a cada gestor (15)
 * Recalcula tudo na hora e ABORTA sem enviar nada se a lista mudou desde a prévia ou se 09/12 já teve
 * envio. Não liga o modo socket (só a API web): os botões continuam sendo atendidos pelo servidor.
 * Não muda código, agenda nem nada além dos registros de 09/12.
 *
 *   TZ=UTC npx tsx scripts/send-avisos-09dez2026.ts            # confere (não envia)
 *   TZ=UTC npx tsx scripts/send-avisos-09dez2026.ts --commit   # envia
 */
import 'dotenv/config';
import * as queries from '../src/models/queries';
import { syncPunches } from '../src/jobs/sync-punches';
import { getSlackApp, sendNoRecordNotification, sendMissingPunchNotification, sendManagerDailySummary } from '../src/slack/bot';
import { isLojaSustentavelEmployee, isNoLunchEmployee } from '../src/config/constants';
import { shouldAlert } from '../src/services/hours-calculator';
import { getDb } from '../src/models/database';

const DATE = '2026-12-09';
const COMMIT = process.argv.includes('--commit');
const TOKEN = process.env.SOLIDES_API_TOKEN!;
const SKIP_DM = new Set([115]); // Edlane: sem DM

// Listas da prévia aprovada (10/12)
const EXP_ALERTS = [4, 8, 12, 14, 16, 19, 20, 24, 32, 44, 46, 50, 55, 56, 66, 69, 73, 78, 92, 94, 95, 106, 108, 112, 114, 115, 117, 118, 131, 132, 133, 134, 135, 136];
const EXP_SEM_REGISTRO = [6, 34, 51, 71, 96, 109, 124, 130, 138, 139];
const EXP_INCOMPLETO = [3, 10, 54, 97, 119, 122];
const EXP_DEPOIS10: number[] = [];
const EXP_DEPOIS17 = [115];
const EXP_GESTORES = 15;

const same = (a: number[], b: number[]) => a.length === b.length && [...a].sort((x, y) => x - y).every((v, i) => v === [...b].sort((x, y) => x - y)[i]);

// Cópia de getMissingPunches (manager-daily-alert.ts, não exportada)
function getMissingPunches(record: any, isSaturday: boolean, employee: any): string[] {
  const missing: string[] = [];
  if (!record.punch_1) missing.push('Entrada');
  const isTwoPunch = isSaturday || (employee && (isLojaSustentavelEmployee(employee) || isNoLunchEmployee(employee)));
  if (isTwoPunch) {
    if (!record.punch_2) missing.push('Saída');
  } else {
    if (!record.punch_2) missing.push('Intervalo');
    if (!record.punch_3) missing.push('Retorno');
    if (!record.punch_4) missing.push('Saída');
  }
  return missing;
}

async function solidesEmployeeIds(date: string): Promise<Set<string>> {
  const [y, m, d] = date.split('-').map(Number);
  const start = Date.UTC(y, m - 1, d, 3, 0, 0), end = Date.UTC(y, m - 1, d, 23, 59, 59) + 3 * 3600e3;
  const ids = new Set<string>();
  for (const status of ['APPROVED', 'PENDING']) {
    let page = 0, total = 1;
    while (page < total) {
      const u = new URL('https://apis.tangerino.com.br/punch/');
      u.searchParams.set('startDate', String(start)); u.searchParams.set('endDate', String(end));
      u.searchParams.set('page', String(page)); u.searchParams.set('size', '500'); u.searchParams.set('status', status);
      const j: any = await (await fetch(u, { headers: { Authorization: TOKEN, Accept: 'application/json' } })).json();
      total = j.totalPages || 1; for (const p of j.content || []) ids.add(String(p.employeeId ?? p.employee?.id)); page++;
    }
  }
  return ids;
}

/** Mesma seleção da prévia (réplica de checkPreviousDayRecords + condição de alerta do sync) */
async function select() {
  const employees = await queries.getAllEmployees();
  const empById = new Map(employees.map(e => [e.id, e]));
  const records = await queries.getDailyRecordsByDate(DATE);
  const recBy = new Map(records.map(r => [r.employee_id, r as any]));
  const inSolides = await solidesEmployeeIds(DATE);
  const alerts = (records as any[]).filter(r => {
    const e = empById.get(r.employee_id);
    return e && !e.no_punch_required && e.solides_employee_id && inSolides.has(String(e.solides_employee_id))
      && ['late', 'overtime'].includes(r.classification ?? '') && shouldAlert(r.difference_minutes ?? 0) && !r.alert_sent;
  }).map(r => r.employee_id);

  const isSat = new Date(DATE + 'T12:00:00Z').getUTCDay() === 6;
  const onVacation = await queries.getEmployeesOnVacation(DATE);
  const onFolga = await queries.getEmployeesOnFolga(DATE);
  const onLeave = await queries.getMedicalLeaveCoverage(DATE);
  const semRegistro: number[] = [], incompleto: number[] = [], depois10: number[] = [], depois17: number[] = [];
  for (const e of employees) {
    if (e.no_punch_required) continue;
    if (onVacation.has(e.id) || onLeave.get(e.id)?.fullDay) continue;
    const folga = onFolga.get(e.id);
    if (folga?.type === 'integral') continue;
    if (!(await queries.isWorkingDayForEmployee(DATE, e))) continue;
    if (isLojaSustentavelEmployee(e) && (await queries.getDailyRecord(e.id, '2026-12-08'))?.punch_1) continue;
    const r = recBy.get(e.id);
    const minutesOff = (folga?.type === 'partial' ? folga.hours_off * 60 : 0) + (onLeave.get(e.id)?.hoursOff ?? 0) * 60;
    if (minutesOff > 0 && ['normal', 'late', 'overtime'].includes(r?.classification)) continue;
    const count = [r?.punch_1, r?.punch_2, r?.punch_3, r?.punch_4].filter(Boolean).length;
    const twoPunch = e.is_apprentice || e.is_intern || isLojaSustentavelEmployee(e) || isNoLunchEmployee(e);
    const expected = twoPunch ? 2 : (isSat ? 2 : 4);
    if (count === 0) { semRegistro.push(e.id); continue; }
    if (count < expected) { if (r) incompleto.push(e.id); continue; }
    if (!e.is_apprentice && !e.is_intern && r.punch_1 > '10:00') { depois10.push(e.id); continue; }
    const beforeLast = (isSat || twoPunch) ? [r.punch_1] : [r.punch_1, r.punch_2, r.punch_3];
    if (beforeLast.find((p: string | null) => p && p > '17:00')) depois17.push(e.id);
  }
  return { empById, recBy, alerts, semRegistro, incompleto, depois10, depois17, isSat };
}

async function main() {
  // Trava 1: dateToMillis do solides-api assume servidor em UTC (Render)
  if (new Date(2026, 11, 9).getTime() !== Date.UTC(2026, 11, 9)) throw new Error('Rode com TZ=UTC — recusado');
  // Trava 2: Slack configurado (senão as funções de envio saem caladas sem mandar nada)
  if (!getSlackApp()) throw new Error('Slack não configurado no .env — nada seria enviado; recusado');
  // Trava 3: 09/12 ainda não teve checagem nem resumo (evita mandar em dobro)
  // (a checagem de 09/12 só poderia rodar a partir de 10/12 00:00 BRT)
  const sent = (await getDb().collection('audit_log').where('created_at', '>=', '2026-12-10T03:00:00Z').get())
    .docs.map(d => d.data())
    .filter(r => ['MANAGER_DAILY_SUMMARIES_SENT', 'SLACK_NO_RECORD_NOTIFICATION', 'SLACK_MISSING_PUNCH_NOTIFICATION'].includes(r.action)
      && String(r.details ?? '').includes(DATE));
  if (sent.length) throw new Error(`09/12 já tem ${sent.length} envio(s) no audit_log (${sent[0].action} ${sent[0].created_at}) — recusado`);

  console.log(COMMIT ? '*** MODO ENVIO — vai mandar no Slack ***' : '*** CONFERÊNCIA (use --commit para enviar) ***');
  const s = await select();
  const checks: [string, number[], number[]][] = [
    ['ATRASO/HORA EXTRA', s.alerts, EXP_ALERTS], ['Sem Registro', s.semRegistro, EXP_SEM_REGISTRO],
    ['Ponto Incompleto', s.incompleto, EXP_INCOMPLETO], ['1º ponto após 10:00', s.depois10, EXP_DEPOIS10],
    ['Ponto após 17:00', s.depois17, EXP_DEPOIS17],
  ];
  let ok = true;
  for (const [name, got, exp] of checks) {
    const good = same(got, exp);
    if (!good) ok = false;
    console.log(`  ${good ? '✓' : '❌'} ${name}: ${got.length} (prévia ${exp.length})${good ? '' : ` → agora ${[...got].sort((a, b) => a - b).join(',')}`}`);
  }
  if (!ok) { console.log('\nA lista mudou desde a prévia. Nada foi enviado.'); process.exit(1); }

  const alertIds = s.alerts.filter(id => !SKIP_DM.has(id));
  console.log(`\nVai enviar: ${alertIds.length} ATRASO/HORA EXTRA + ${s.semRegistro.length} Sem Registro + ${s.incompleto.length} Ponto Incompleto + resumos; Edlane (115) sem DM, registro → 'ajuste'`);
  if (!COMMIT) { console.log('\nTravas OK. Nada foi enviado (use --commit).'); process.exit(0); }

  const startISO = new Date().toISOString();

  // 1) ATRASO / HORA EXTRA — o próprio sync, com notificações, só para a lista
  console.log('\n1) ATRASO / HORA EXTRA');
  await syncPunches(DATE, { employeeIds: new Set(alertIds) });

  // 2) Checagem das 10:00 (mesmos passos de checkPreviousDayRecords)
  console.log('\n2) Checagem das 10:00');
  for (const id of s.semRegistro) {
    const e = s.empById.get(id)!; const r = s.recBy.get(id);
    if (r) await queries.updateRecordClassification(r.id, 'sem_registro');
    await sendNoRecordNotification(e, DATE);
  }
  for (const id of s.incompleto) {
    const e = s.empById.get(id)!; const r = s.recBy.get(id)!;
    await queries.updateRecordClassification(r.id, 'ajuste');
    await sendMissingPunchNotification(e, r, DATE, getMissingPunches(r, s.isSat, e));
  }
  for (const id of s.depois17) {
    const r = s.recBy.get(id)!;
    await queries.updateRecordClassification(r.id, 'ajuste');
    if (!SKIP_DM.has(id)) throw new Error('inesperado: só a Edlane estava nessa lista');
  }

  // 3) Resumo do dia (mesmos passos de sendDailyManagerSummaries)
  console.log('\n3) Resumos');
  const all = await queries.attachJustifications(await queries.getDailyRecordsByDate(DATE));
  const records = all.filter((r: any) => !r.no_punch_required);
  const byLeader = new Map<string, { leaderName: string; leaderSlackId: string | null; records: any[] }>();
  for (const record of records as any[]) {
    if (!record.leader_id) continue;
    const key = `${record.leader_id}|${record.leader_slack_id}`;
    if (!byLeader.has(key)) byLeader.set(key, { leaderName: record.leader_name || 'Sem Nome', leaderSlackId: record.leader_slack_id, records: [] });
    byLeader.get(key)!.records.push(record);
  }
  if (byLeader.size !== EXP_GESTORES) console.log(`  (aviso: ${byLeader.size} grupos, a prévia tinha ${EXP_GESTORES})`);
  for (const [, d] of byLeader) {
    await sendManagerDailySummary(d.leaderSlackId, d.leaderName, DATE, d.records.map(r => ({
      employee_name: r.employee_name || 'Desconhecido',
      classification: r.classification || 'normal',
      difference_minutes: r.difference_minutes || 0,
      justification_reason: r.justification_reason,
    })));
  }
  await queries.logAudit('MANAGER_DAILY_SUMMARIES_SENT', 'system', undefined, `Date: ${DATE}`);
  await queries.logAudit('ADMIN_BATCH_UPDATE', 'system', undefined,
    `script:send-avisos-09dez2026 — envio atrasado dos avisos de ${DATE} (sync parado por cota do Firestore + relógio da Matriz): ` +
    `${alertIds.length} atraso/hora extra, ${s.semRegistro.length} sem registro, ${s.incompleto.length} ponto incompleto, ${byLeader.size} resumos; Edlane 115 sem DM ('ajuste')`);

  // Conferência pelo audit_log (só é gravado quando o Slack aceitou a mensagem)
  const recIds = new Set([...s.recBy.values()].map((r: any) => r.id));
  const after = (await getDb().collection('audit_log').where('created_at', '>=', startISO).get()).docs.map(d => d.data());
  const empAlerts = after.filter(r => r.action === 'SLACK_EMPLOYEE_ALERT' && recIds.has(Number(r.entity_id))).length;
  const noRec = after.filter(r => r.action === 'SLACK_NO_RECORD_NOTIFICATION' && String(r.details).includes(DATE)).length;
  const missing = after.filter(r => r.action === 'SLACK_MISSING_PUNCH_NOTIFICATION' && String(r.details).includes(DATE)).length;
  console.log(`\nConfirmado pelo Slack: ${empAlerts}/${alertIds.length} atraso/hora extra, ${noRec}/${s.semRegistro.length} sem registro, ${missing}/${s.incompleto.length} ponto incompleto (resumos: ver linhas "Manager summary sent")`);
  process.exit(0);
}

main().catch(e => { console.error(e); process.exit(1); });
