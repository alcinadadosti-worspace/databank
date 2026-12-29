import * as queries from '../models/queries';
import { sendManagerWeeklySummary, sendManagerDailySummary, sendNoRecordNotification, sendMissingPunchNotification, sendLateStartNotification, sendLatePunchNotification } from '../slack/bot';
import { getSundayShiftMinutes, WORK_SCHEDULE, isLojaSustentavelEmployee, isNoLunchEmployee } from '../config/constants';
import { syncPunches } from './sync-punches';

/**
 * Re-sync the given dates from Sólides (no notifications) before a check or
 * summary that reads daily_records. If Sólides is down — or sends nothing for a
 * working day — the stored records are stale and the check would blame people
 * for punches that never arrived (21/10/2026: the punch API returned 500 from
 * 16:00 and the next 10:00 check sent 72 false "Ponto Incompleto" DMs).
 * Returns false when the run must be skipped.
 *
 * allowEmpty: a day with no punches at all (e.g. a local holiday missing from
 * the calendar) only blocks the daily check, which would flag everyone as "sem
 * registro"; in the weekly summary that day simply has no rows.
 */
async function hasFreshPunchData(dates: string[], context: string, allowEmpty = false): Promise<boolean> {
  for (const date of dates) {
    let reason: string | null = null;
    try {
      const punches = await syncPunches(date, { skipNotifications: true });
      if (punches === 0 && !allowEmpty) reason = `Sólides não retornou nenhum ponto para ${date}`;
    } catch (error) {
      reason = `sync de ${date} falhou: ${String(error)}`;
    }
    if (reason) {
      console.error(`[${context}] Skipping — ${reason}`);
      await queries.logAudit('CHECK_SKIPPED_STALE_DATA', 'system', undefined, `${context}: ${reason}`);
      return false;
    }
  }
  return true;
}

/** Avisos desligados de 18/12 a 29/12/2026: ao religar, o usuário pediu só de 28/12 em diante (nada anterior nos resumos) */
export const ALERTS_FROM = '2026-12-28';

/** Classifications the sync computes from complete punches (as opposed to decisions) */
const COMPUTED_CLASSIFICATIONS = new Set(['normal', 'late', 'overtime']);

// Cache of employees on vacation for specific dates
const vacationCache = new Map<string, Set<number>>();

async function getEmployeesOnVacationForDate(date: string): Promise<Set<number>> {
  if (!vacationCache.has(date)) {
    vacationCache.set(date, await queries.getEmployeesOnVacation(date));
  }
  return vacationCache.get(date)!;
}

// Cache of employees on folga for specific dates
const folgaCache = new Map<string, Map<number, queries.Folga>>();

async function getEmployeesOnFolgaForDate(date: string): Promise<Map<number, queries.Folga>> {
  if (!folgaCache.has(date)) {
    folgaCache.set(date, await queries.getEmployeesOnFolga(date));
  }
  return folgaCache.get(date)!;
}

// Cache of RH atestados for specific dates
const leaveCache = new Map<string, Map<number, queries.MedicalLeaveCoverage>>();

async function getMedicalLeaveCoverageForDate(date: string): Promise<Map<number, queries.MedicalLeaveCoverage>> {
  if (!leaveCache.has(date)) {
    leaveCache.set(date, await queries.getMedicalLeaveCoverage(date));
  }
  return leaveCache.get(date)!;
}

/**
 * Check previous day's records for issues and send appropriate notifications.
 * This runs at 08:00 Mon-Sat.
 * - Sends notifications to EMPLOYEES about missing punches, late starts
 * - Sends notifications to MANAGERS only for "no record" decisions (folga/falta/aparelho)
 */
export async function checkPreviousDayRecords(): Promise<void> {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const date = yesterday.toISOString().split('T')[0];
  const dateObj = new Date(date + 'T12:00:00Z');
  const isSaturday = dateObj.getUTCDay() === 6;

  console.log(`[end-of-day-check] Checking records for ${date} (Saturday: ${isSaturday})`);

  // Fresh coverage every run: a folga/atestado registered after an earlier run (or a
  // manual re-run) must not be checked against stale data and alert anyway
  vacationCache.clear();
  folgaCache.clear();
  leaveCache.clear();

  try {
    const allEmployees = await queries.getAllEmployees();
    const records = await queries.getDailyRecordsByDate(date);
    const recordsByEmpId = new Map(records.map(r => [r.employee_id, r]));
    const onVacation = await getEmployeesOnVacationForDate(date);
    const onFolga = await getEmployeesOnFolgaForDate(date);
    const onLeave = await getMedicalLeaveCoverageForDate(date);

    for (const employee of allEmployees) {
      // Skip employees who don't punch
      if (employee.no_punch_required) continue;

      // Skip employees on vacation - they don't need to punch and shouldn't receive notifications
      if (onVacation.has(employee.id)) {
        const record = recordsByEmpId.get(employee.id);
        if (record && !record.classification) {
          await queries.updateRecordClassification(record.id, 'ferias');
        }
        continue;
      }

      // Skip employees on a whole-day RH atestado - no punches expected
      if (onLeave.get(employee.id)?.fullDay) {
        const record = recordsByEmpId.get(employee.id);
        if (record && !record.classification) {
          await queries.updateRecordClassification(record.id, 'atestado_medico');
        }
        continue;
      }

      // Skip employees on integral folga - no punches expected
      const folgaRecord = onFolga.get(employee.id);
      if (folgaRecord?.type === 'integral') {
        const record = recordsByEmpId.get(employee.id);
        if (record && !record.classification) {
          await queries.updateRecordClassification(record.id, 'folga');
        }
        continue;
      }

      // Check if employee should work on this day
      const shouldWork = await queries.isWorkingDayForEmployee(date, employee);
      if (!shouldWork) {
        // If they have a record anyway, mark it as folga
        const record = recordsByEmpId.get(employee.id);
        if (record && !record.classification) {
          await queries.updateRecordClassification(record.id, 'folga');
        }
        continue;
      }

      // For Loja Sustentável rotation: skip the resting employee (they worked the previous day)
      if (isLojaSustentavelEmployee(employee)) {
        const prevDateObj = new Date(dateObj.getTime());
        prevDateObj.setUTCDate(prevDateObj.getUTCDate() - 1);
        const prevDateStr = prevDateObj.toISOString().split('T')[0];
        const prevRecord = await queries.getDailyRecord(employee.id, prevDateStr);
        if (prevRecord?.punch_1) {
          // Worked the previous day → resting today → no alerts
          continue;
        }
        // Nobody worked the previous day (store closed): the rotation is told by who punched today
        if (countPunches(recordsByEmpId.get(employee.id)) === 0) {
          const others = allEmployees.filter(e => e.id !== employee.id && isLojaSustentavelEmployee(e));
          const someoneWorked = others.some(e => countPunches(recordsByEmpId.get(e.id)) > 0);
          if (someoneWorked) {
            let closedBefore = true;
            for (const other of others) {
              if ((await queries.getDailyRecord(other.id, prevDateStr))?.punch_1) { closedBefore = false; break; }
            }
            if (closedBefore) continue;
          }
        }
      }

      const record = recordsByEmpId.get(employee.id);

      // Day shortened by a partial folga or an hour-based atestado that the sync already
      // computed against the shorter journey (and alerted if it was short): skipping lunch
      // punches or arriving after 10:00 is expected that day, so no "ajuste" DM
      const minutesOff = (folgaRecord?.type === 'partial' ? folgaRecord.hours_off * 60 : 0)
        + (onLeave.get(employee.id)?.hoursOff ?? 0) * 60;
      if (minutesOff > 0 && record?.classification && COMPUTED_CLASSIFICATIONS.has(record.classification)) {
        continue;
      }

      const punchCount = countPunches(record);
      // Sábado ou turno de domingo lançado no cadastro: entrada e saída
      const isShortDay = isSaturday || getSundayShiftMinutes(employee, date) !== null;

      // Case 1: No record or no punches → sem_registro, notify manager
      if (punchCount === 0) {
        if (record) {
          await queries.updateRecordClassification(record.id, 'sem_registro');
        }
        await sendNoRecordNotification(employee, date);
        continue;
      }

      // Case 2: Incomplete punches (on a straight shift, also a break return without the exit) → ajuste, notify employee
      const missingPunches = record ? queries.computeMissingPunchesForRecord(record, employee) : [];
      if (missingPunches.length > 0) {
        if (record) {
          await queries.updateRecordClassification(record.id, 'ajuste');
          await sendMissingPunchNotification(employee, record, date, missingPunches);
        }
        continue;
      }

      // Case 3: First punch after 10:00 (regular employees only) → ajuste, notify employee
      if (!employee.is_apprentice && !employee.is_intern && record?.punch_1 && record.punch_1 > '10:00') {
        await queries.updateRecordClassification(record.id, 'ajuste');
        await sendLateStartNotification(employee, record, date);
        continue;
      }

      // Case 4: Any non-last punch after 17:00 → ajuste, notify employee
      // For weekdays: check punch_1, punch_2, punch_3 (punch_4 is the last)
      // For Saturdays, apprentices, or Loja Sustentável: check punch_1 only (punch_2 is the last)
      if (record) {
        const isTwoPunch = isShortDay || employee.is_apprentice || employee.is_intern || isLojaSustentavelEmployee(employee) || isNoLunchEmployee(employee);
        const punchesBeforeLast = isTwoPunch
          ? [record.punch_1]
          : [record.punch_1, record.punch_2, record.punch_3];

        const latePunch = punchesBeforeLast.find(p => p && p > '17:00');
        if (latePunch) {
          await queries.updateRecordClassification(record.id, 'ajuste');
          await sendLatePunchNotification(employee, record, date, latePunch);
          continue;
        }
      }
    }

    console.log(`[end-of-day-check] Completed for ${date}`);
  } catch (error) {
    console.error('[end-of-day-check] Error:', error);
    await queries.logAudit('END_OF_DAY_CHECK_ERROR', 'system', undefined, String(error));
  }
}

/**
 * Nobody checks Saturday at 10:00 (Monday's check looks at Sunday), so a forgotten Saturday exit had no
 * label and never reached the gestor's "sem ajuste" list. Labels it "Ajuste" WITHOUT any Slack message.
 */
export async function labelIncompletePunches(date: string): Promise<number> {
  const employees = new Map((await queries.getAllEmployees()).map(e => [e.id, e]));
  let labelled = 0;
  for (const record of await queries.getDailyRecordsByDate(date)) {
    const employee = employees.get(record.employee_id);
    if (!employee || employee.no_punch_required || record.classification || countPunches(record) === 0) continue;
    if (!(await queries.isWorkingDayForEmployee(date, employee))) continue;
    if (queries.computeMissingPunchesForRecord(record, employee).length === 0) continue;
    await queries.updateRecordClassification(record.id, 'ajuste');
    labelled++;
  }
  if (labelled > 0) console.log(`[incomplete-punches] ${date}: ${labelled} record(s) labelled "ajuste"`);
  return labelled;
}

function countPunches(record: queries.DailyRecord | undefined): number {
  if (!record) return 0;
  return [record.punch_1, record.punch_2, record.punch_3, record.punch_4].filter(Boolean).length;
}

/**
 * Run daily checks at 08:00 Mon-Sat.
 * - Sends notifications to employees (missing punches, late starts).
 * - Sends daily summary to managers about previous day's records.
 * - Manager "no record" decisions are still sent daily.
 */
export async function runDailyChecks(): Promise<void> {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const date = yesterday.toISOString().split('T')[0];

  if (date < ALERTS_FROM) return;

  const workingDay = await queries.isWorkingDayAsync(date);
  const yesterdayDow = new Date(date + 'T12:00:00Z').getUTCDay();
  // Loja Sustentável employees work on Sundays, so run checks for Sundays too
  const lojaSustentavelSunday = !workingDay && yesterdayDow === 0;

  if (!workingDay && !lojaSustentavelSunday) {
    console.log(`[daily-check] Skipping ${date} - not a working day`);
    return;
  }

  // No employee or manager notification from stale data
  if (!(await hasFreshPunchData([date], 'daily-check'))) return;

  // Run the end-of-day checks (sends notifications to employees and managers for no-record)
  await checkPreviousDayRecords();

  // Send daily summary to managers (only for regular working days)
  if (workingDay) {
    await sendDailyManagerSummaries(date);
  }

  console.log(`[daily-check] Completed for ${date}`);
}

/**
 * Send daily summary to each manager with their team's records from the specified date.
 */
async function sendDailyManagerSummaries(date: string): Promise<void> {
  console.log(`[daily-manager-summary] Sending summaries for ${date}`);

  try {
    const allRecords = await queries.attachJustifications(await queries.getDailyRecordsByDate(date));
    // Exclude no-punch-required employees — they are off the punch radar and
    // must not appear in the manager's daily summary.
    const records = allRecords.filter(r => !r.no_punch_required);

    if (records.length === 0) {
      console.log('[daily-manager-summary] No records for this date');
      return;
    }

    // Group records by leader + alert recipient (alert_cover_leader_id can send
    // part of a team to a different slack_id)
    const byLeader = new Map<string, {
      leaderName: string;
      leaderSlackId: string | null;
      records: typeof records;
    }>();

    for (const record of records) {
      const leaderId = (record as any).leader_id;
      if (!leaderId) continue;

      const key = `${leaderId}|${(record as any).leader_slack_id}`;
      if (!byLeader.has(key)) {
        byLeader.set(key, {
          leaderName: (record as any).leader_name || 'Sem Nome',
          leaderSlackId: (record as any).leader_slack_id,
          records: [],
        });
      }
      byLeader.get(key)!.records.push(record);
    }

    // Send summary to each leader
    for (const [_leaderId, data] of byLeader) {
      await sendManagerDailySummary(
        data.leaderSlackId,
        data.leaderName,
        date,
        data.records.map(r => ({
          employee_name: (r as any).employee_name || 'Desconhecido',
          classification: r.classification || 'normal',
          difference_minutes: r.difference_minutes || 0,
          justification_reason: (r as any).justification_reason,
        }))
      );
    }

    await queries.logAudit('MANAGER_DAILY_SUMMARIES_SENT', 'system', undefined, `Date: ${date}`);
    console.log(`[daily-manager-summary] Completed for ${date}`);
  } catch (error) {
    console.error('[daily-manager-summary] Error:', error);
    await queries.logAudit('MANAGER_DAILY_SUMMARY_ERROR', 'system', undefined, String(error));
  }
}

/**
 * Send weekly summary to managers every Friday at 08:00.
 * Includes all records from Mon-Thu of current week + Fri-Sat of previous week.
 */
export async function sendWeeklyManagerAlerts(): Promise<void> {
  console.log('[weekly-alert] Starting weekly manager summary');

  try {
    // Calculate date range: last 7 days (Mon-Sat of the past week ending today)
    const today = new Date();
    const dates: string[] = [];

    // Go back 7 days to cover the full work week
    for (let i = 1; i <= 7; i++) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const dateStr = d.toISOString().split('T')[0];
      const dayOfWeek = d.getDay();

      // Skip Sundays (0)
      if (dayOfWeek !== 0 && dateStr >= ALERTS_FROM) {
        const isWorkingDay = await queries.isWorkingDayAsync(dateStr);
        if (isWorkingDay) {
          dates.push(dateStr);
        }
      }
    }

    if (dates.length === 0) {
      console.log('[weekly-alert] No working days in the past week');
      return;
    }

    dates.sort(); // Sort chronologically
    console.log(`[weekly-alert] Collecting records for dates: ${dates.join(', ')}`);

    // Re-sync the whole week so a day missed during an outage is fixed (or the
    // summary is skipped) instead of reaching managers with missing punches
    if (!(await hasFreshPunchData(dates, 'weekly-alert', true))) return;

    // Collect all records for the week
    const allRecords: queries.DailyRecord[] = [];
    for (const date of dates) {
      const records = await queries.attachJustifications(await queries.getDailyRecordsByDate(date));
      // Exclude no-punch-required employees from the weekly manager summary.
      allRecords.push(...records.filter(r => !r.no_punch_required));
    }

    if (allRecords.length === 0) {
      console.log('[weekly-alert] No records for the past week');
      return;
    }

    // Group records by leader + alert recipient (alert_cover_leader_id can send
    // part of a team to a different slack_id)
    const byLeader = new Map<string, {
      leaderName: string;
      leaderSlackId: string | null;
      records: typeof allRecords;
    }>();

    for (const record of allRecords) {
      const key = `${(record as any).leader_id}|${(record as any).leader_slack_id}`;
      if (!byLeader.has(key)) {
        byLeader.set(key, {
          leaderName: (record as any).leader_name,
          leaderSlackId: (record as any).leader_slack_id,
          records: [],
        });
      }
      byLeader.get(key)!.records.push(record);
    }

    // Send weekly summary to each leader
    for (const [_leaderId, data] of byLeader) {
      await sendManagerWeeklySummary(
        data.leaderSlackId,
        data.leaderName,
        dates[0], // start date
        dates[dates.length - 1], // end date
        data.records.map(r => ({
          employee_name: (r as any).employee_name,
          date: r.date,
          classification: r.classification || 'normal',
          difference_minutes: r.difference_minutes || 0,
          justification_reason: (r as any).justification_reason,
        }))
      );
    }

    await queries.logAudit('MANAGER_WEEKLY_ALERTS_SENT', 'system', undefined, `Week ending ${dates[dates.length - 1]}`);
    console.log(`[weekly-alert] Completed for week ending ${dates[dates.length - 1]}`);
  } catch (error) {
    console.error('[weekly-alert] Error:', error);
    await queries.logAudit('MANAGER_WEEKLY_ALERT_ERROR', 'system', undefined, String(error));
  }
}

// Keep backwards compatibility alias
export const sendDailyManagerAlerts = runDailyChecks;
