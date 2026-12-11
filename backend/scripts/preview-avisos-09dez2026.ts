import 'dotenv/config';
import * as queries from '../src/models/queries';
import { isLojaSustentavelEmployee, isNoLunchEmployee } from '../src/config/constants';
import { shouldAlert } from '../src/services/hours-calculator';

// SOMENTE LEITURA — prévia dos avisos de 09/12/2026 que não saíram (sync falhou desde 09:15 de 09/12 e a
// checagem das 10:00 de 10/12 foi pulada). Mesma ordem de um dia normal:
//   1) sync do dia: ATRASO / HORA EXTRA ao colaborador (dia completo, |diferença| >= 11 min, alert_sent=0)
//   2) checagem das 10:00 (checkPreviousDayRecords): Sem Registro (gestor), Ponto Incompleto,
//      1º ponto após 10:00, ponto antes do último após 17:00 (colaborador)
//   3) resumo do dia ao gestor (sendDailyManagerSummaries)
// Também conta o atraso/hora extra de 07/12 que ficou sem sair (o dia da Matriz só completou em 10/12).
// Não envia nada e não grava nada.
const DATE = '2026-12-09';
const TOKEN = process.env.SOLIDES_API_TOKEN!;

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

async function main() {
  const employees = await queries.getAllEmployees();
  const empById = new Map(employees.map(e => [e.id, e]));
  const leaders = await queries.getAllLeaders();
  const leaderBySlack = new Map(leaders.filter(l => l.slack_id).map(l => [l.slack_id as string, l.name]));
  const cardOf = new Map<number, string>();
  for (const u of await queries.getUnitRecords(DATE)) for (const e of u.employees) if (!cardOf.has(e.id)) cardOf.set(e.id, u.unit_name);
  const label = (id: number) => `${String(id).padStart(3)} ${(empById.get(id)?.name ?? '?').slice(0, 34).padEnd(34)} ${(cardOf.get(id) ?? '').slice(0, 26).padEnd(26)}`;
  const noSlack = (id: number) => (empById.get(id)?.slack_id ? '' : '  (SEM SLACK: não recebe)');

  const records = await queries.getDailyRecordsByDate(DATE);
  const recBy = new Map(records.map(r => [r.employee_id, r as any]));
  const inSolides = await solidesEmployeeIds(DATE);

  // 1) ATRASO / HORA EXTRA (o sync só passa por quem tem batida na Sólides no dia)
  const alerts = records.filter((r: any) => {
    const e = empById.get(r.employee_id);
    return e && !e.no_punch_required && e.solides_employee_id && inSolides.has(String(e.solides_employee_id))
      && ['late', 'overtime'].includes(r.classification ?? '') && shouldAlert(r.difference_minutes ?? 0) && !r.alert_sent;
  }).sort((a: any, b: any) => a.employee_id - b.employee_id);
  console.log(`1) ATRASO / HORA EXTRA de ${DATE} ao colaborador: ${alerts.length}`);
  for (const r of alerts as any[]) console.log(`   ${label(r.employee_id)} ${r.classification === 'late' ? 'ATRASO    ' : 'HORA EXTRA'} ${r.difference_minutes > 0 ? '+' : ''}${r.difference_minutes} min${noSlack(r.employee_id)}`);

  // 2) Checagem das 10:00 (réplica de checkPreviousDayRecords, sem gravar)
  const isSat = new Date(DATE + 'T12:00:00Z').getUTCDay() === 6;
  const onVacation = await queries.getEmployeesOnVacation(DATE);
  const onFolga = await queries.getEmployeesOnFolga(DATE);
  const onLeave = await queries.getMedicalLeaveCoverage(DATE);
  const prevDate = '2026-12-08';
  const semRegistro: string[] = [], incompleto: string[] = [], depois10: string[] = [], depois17: string[] = [];
  for (const e of employees) {
    if (e.no_punch_required) continue;
    if (onVacation.has(e.id) || onLeave.get(e.id)?.fullDay) continue;
    const folga = onFolga.get(e.id);
    if (folga?.type === 'integral') continue;
    if (!(await queries.isWorkingDayForEmployee(DATE, e))) continue;
    if (isLojaSustentavelEmployee(e) && (await queries.getDailyRecord(e.id, prevDate))?.punch_1) continue;
    const r = recBy.get(e.id);
    const minutesOff = (folga?.type === 'partial' ? folga.hours_off * 60 : 0) + (onLeave.get(e.id)?.hoursOff ?? 0) * 60;
    if (minutesOff > 0 && ['normal', 'late', 'overtime'].includes(r?.classification)) continue;
    const punches = [r?.punch_1, r?.punch_2, r?.punch_3, r?.punch_4];
    const count = punches.filter(Boolean).length;
    const twoPunch = e.is_apprentice || e.is_intern || isLojaSustentavelEmployee(e) || isNoLunchEmployee(e);
    const expected = twoPunch ? 2 : (isSat ? 2 : 4);
    if (count === 0) {
      const to = e.leader_slack_id ? leaderBySlack.get(e.leader_slack_id) ?? e.leader_slack_id : null;
      semRegistro.push(`   ${label(e.id)} → gestor ${to ?? '(SEM SLACK: não envia)'}`);
      continue;
    }
    if (count < expected) {
      incompleto.push(`   ${label(e.id)} ${punches.map(p => p ?? '--').join(' ')}${noSlack(e.id)}`);
      continue;
    }
    if (!e.is_apprentice && !e.is_intern && r.punch_1 > '10:00') {
      depois10.push(`   ${label(e.id)} 1º ponto ${r.punch_1}${noSlack(e.id)}`);
      continue;
    }
    const beforeLast = (isSat || twoPunch) ? [r.punch_1] : [r.punch_1, r.punch_2, r.punch_3];
    const late = beforeLast.find((p: string | null) => p && p > '17:00');
    if (late) depois17.push(`   ${label(e.id)} ponto às ${late}${noSlack(e.id)}`);
  }
  console.log(`\n2) Checagem das 10:00 de ${DATE}:`);
  console.log(`   Sem Registro (DM ao gestor com botões Folga/Falta/...): ${semRegistro.length}`); semRegistro.forEach(l => console.log(l));
  console.log(`   Ponto Incompleto (DM ao colaborador): ${incompleto.length}`); incompleto.forEach(l => console.log(l));
  console.log(`   1º ponto após 10:00 (DM ao colaborador): ${depois10.length}`); depois10.forEach(l => console.log(l));
  console.log(`   Ponto após 17:00 antes do último (DM ao colaborador): ${depois17.length}`); depois17.forEach(l => console.log(l));

  // 3) Resumo do dia a cada gestor (registros de quem bate ponto, agrupados pelo destino do alerta)
  const groups = new Map<string, number>();
  for (const r of records as any[]) {
    const e = empById.get(r.employee_id);
    if (!e || e.no_punch_required || !e.leader_id) continue;
    const to = e.leader_slack_id ? leaderBySlack.get(e.leader_slack_id) ?? e.leader_slack_id : '(SEM SLACK: não envia)';
    groups.set(to, (groups.get(to) ?? 0) + 1);
  }
  console.log(`\n3) Resumo do dia ${DATE} ao gestor: ${groups.size} gestor(es)`);
  for (const [to, n] of [...groups].sort()) console.log(`   ${to}: ${n} registro(s)`);

  // Extra: ATRASO / HORA EXTRA de 07/12 que ficou sem sair
  const recs07 = await queries.getDailyRecordsByDate('2026-12-07');
  const pend07 = (recs07 as any[]).filter(r => {
    const e = empById.get(r.employee_id);
    return e && !e.no_punch_required && ['late', 'overtime'].includes(r.classification ?? '') && shouldAlert(r.difference_minutes ?? 0) && !r.alert_sent;
  });
  console.log(`\nExtra: ATRASO / HORA EXTRA de 2026-12-07 sem enviar: ${pend07.length}`);
  for (const r of pend07.sort((a, b) => a.employee_id - b.employee_id)) console.log(`   ${label(r.employee_id)} ${r.classification === 'late' ? 'ATRASO    ' : 'HORA EXTRA'} ${r.difference_minutes > 0 ? '+' : ''}${r.difference_minutes} min${noSlack(r.employee_id)}`);
  process.exit(0);
}

main().catch(e => { console.error(e); process.exit(1); });
