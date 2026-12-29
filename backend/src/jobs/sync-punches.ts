import { fetchPunches, SolidesPunchRecord } from '../services/solides-api';
import { shouldAlert, CalculationResult, calculateDailyHoursForEmployee } from '../services/hours-calculator';
import { ALERTS_FROM, WORK_SCHEDULE, HourClassification, isSaturday, getExpectedMinutes, getSundayShiftMinutes, isLojaSustentavelEmployee, getLojaSustentavelExpectedMinutes, isNoLunchEmployee, todayInSaoPaulo, timeInSaoPaulo } from '../config/constants';
import { shortDayOpenUntil, singlePeriodEndsDay } from '../services/short-day';
import * as queries from '../models/queries';
import { sendEmployeeAlert } from '../slack/bot';
import { notificationsPaused } from '../services/notification-switch';
import { env } from '../config/env';

/**
 * Convert epoch milliseconds to "HH:MM" time string (Sao Paulo -3).
 */
function millisToTime(millis: number): string {
  const date = new Date(millis);
  // Tangerino stores in UTC, display in Sao Paulo (-3)
  const hours = date.getUTCHours() - 3;
  const adjustedHours = hours < 0 ? hours + 24 : hours;
  const minutes = date.getUTCMinutes();
  return `${String(adjustedHours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

export interface SyncOptions {
  skipNotifications?: boolean;
  /** Only touch these employees (e.g. a gestor syncing just their own team) */
  employeeIds?: ReadonlySet<number>;
}

/**
 * Classifications that record a decision (gestor via Slack, the 10:00 check's
 * "ajuste", vacation/folga). A re-sync with the same punches must not replace
 * them with the computed late/overtime/normal; new punches from Sólides (e.g. RH
 * fixed the missing one) do get recalculated.
 */
/** Fim do expediente em dia útil (jornada até 18:00) */
const WEEKDAY_CLOSES_AT = '18:00';
const DECISION_CLASSIFICATIONS = new Set([
  'ajuste', 'folga', 'falta', 'aparelho_danificado', 'atestado_medico', 'outros', 'ferias',
]);

type PrevRecord = {
  punch_1: string | null; punch_2: string | null; punch_3: string | null; punch_4: string | null;
  total_worked_minutes: number | null; difference_minutes: number | null; classification: string | null;
};

/**
 * Calls upsertDailyRecord only when it would actually modify the stored record,
 * mirroring its null-preserve semantics (a null never overwrites a stored value).
 * The sync runs every 5 minutes and most records change only a few times a day,
 * so skipping no-op upserts avoids one Firestore read + one write per employee/run.
 * Returns true when a write happened.
 */
async function upsertIfChanged(
  prev: PrevRecord | undefined,
  employeeId: number,
  date: string,
  punch1: string | null, punch2: string | null, punch3: string | null, punch4: string | null,
  totalWorkedMinutes: number | null, differenceMinutes: number | null, classification: string | null
): Promise<boolean> {
  if (prev) {
    const unchanged =
      (punch1 ?? prev.punch_1 ?? null) === (prev.punch_1 ?? null) &&
      (punch2 ?? prev.punch_2 ?? null) === (prev.punch_2 ?? null) &&
      (punch3 ?? prev.punch_3 ?? null) === (prev.punch_3 ?? null) &&
      (punch4 ?? prev.punch_4 ?? null) === (prev.punch_4 ?? null) &&
      (totalWorkedMinutes ?? prev.total_worked_minutes ?? null) === (prev.total_worked_minutes ?? null) &&
      (differenceMinutes ?? prev.difference_minutes ?? null) === (prev.difference_minutes ?? null) &&
      (classification ?? prev.classification ?? null) === (prev.classification ?? null);
    if (unchanged) return false;
  }
  await queries.upsertDailyRecord(
    employeeId, date, punch1, punch2, punch3, punch4,
    totalWorkedMinutes, differenceMinutes, classification
  );
  return true;
}

/**
 * Sync clock punches from Sólides API (READ-ONLY).
 *
 * Tangerino structure: each record = 1 entry/exit pair.
 * A full day = 2 records (morning + afternoon).
 *
 * Record 1: dateIn = entrada, dateOut = saida almoco
 * Record 2: dateIn = retorno almoco, dateOut = saida final
 *
 * Returns how many punch records Sólides sent for the day (0 = nothing arrived).
 */
export async function syncPunches(targetDate?: string, options?: SyncOptions): Promise<number> {
  const skipNotifications = options?.skipNotifications ?? false;
  // São Paulo date: the cron runs until 23:55 BRT, and the UTC date made every run
  // from 21:00 on sync the (empty) next day — Loja Sustentável's 21:00 exits only
  // arrived via the next morning's silent catch-up, so no alert was ever sent
  const today = targetDate || todayInSaoPaulo();
  console.log(`[sync] Starting punch sync for ${today}`);

  try {
    const punchData = await fetchPunches(today, today);

    if (!punchData || punchData.length === 0) {
      console.log('[sync] No punch data received');
      return 0;
    }

    // Group punches by employee + date
    const grouped = new Map<string, SolidesPunchRecord[]>();
    for (const punch of punchData) {
      const key = `${punch.employeeId}_${punch.date}`;
      if (!grouped.has(key)) {
        grouped.set(key, []);
      }
      grouped.get(key)!.push(punch);
    }

    // Get folgas and RH atestados for today (fetched once, used per employee)
    const onFolga = await queries.getEmployeesOnFolga(today);
    const onLeave = await queries.getMedicalLeaveCoverage(today);
    const onVacation = await queries.getEmployeesOnVacation(today);

    // Existing records for the day — needed to preserve manually corrected punches
    const existingRecords = await queries.getDailyRecordsByDate(today);
    const existingByEmployee = new Map(existingRecords.map(r => [r.employee_id, r]));

    // Get all employees for matching
    const employees = await queries.getAllEmployees();
    const employeeBySolidesId = new Map<string, typeof employees[0]>();
    const employeeByName = new Map<string, typeof employees[0]>();

    for (const emp of employees) {
      if (emp.solides_employee_id) {
        employeeBySolidesId.set(emp.solides_employee_id, emp);
      }
      employeeByName.set(emp.name.toLowerCase().trim(), emp);
    }

    let processed = 0;
    let changed = 0;

    for (const [key, punches] of grouped) {
      const [solidesEmpId, date] = key.split('_');
      const firstPunch = punches[0];

      // Match employee
      let employee = employeeBySolidesId.get(solidesEmpId);
      if (!employee && firstPunch.employeeName) {
        employee = employeeByName.get(firstPunch.employeeName.toLowerCase().trim());
      }
      if (!employee) continue;
      if (options?.employeeIds && !options.employeeIds.has(employee.id)) continue;

      // Link Sólides ID if not yet linked
      if (!employee.solides_employee_id) {
        await queries.updateEmployeeSolidesId(employee.id, solidesEmpId);
      }

      // Collect all individual timestamps from all records
      const allTimestamps: number[] = [];
      for (const p of punches) {
        if (p.dateIn) allTimestamps.push(p.dateIn);
        if (p.dateOut) allTimestamps.push(p.dateOut);
      }

      // Sort chronologically and deduplicate
      const uniqueTimes = [...new Set(allTimestamps)].sort((a, b) => a - b);

      // Assign to punch1-4 in chronological order
      let punch1 = uniqueTimes[0] ? millisToTime(uniqueTimes[0]) : null; // Entrada
      let punch2 = uniqueTimes[1] ? millisToTime(uniqueTimes[1]) : null; // Saida almoco
      let punch3 = uniqueTimes[2] ? millisToTime(uniqueTimes[2]) : null; // Retorno almoco
      let punch4 = uniqueTimes[3] ? millisToTime(uniqueTimes[3]) : null; // Saida final

      // Manually corrected fields (admin/manager edit, approved adjustment) win
      // over Sólides data — otherwise every 5-min sync would silently revert them.
      const existing = existingByEmployee.get(employee.id);
      const manualFields = new Set<string>(
        existing && existing.date === date ? existing.manual_punches ?? [] : []
      );
      if (manualFields.has('punch_1')) punch1 = existing!.punch_1;
      if (manualFields.has('punch_2')) punch2 = existing!.punch_2;
      if (manualFields.has('punch_3')) punch3 = existing!.punch_3;
      if (manualFields.has('punch_4')) punch4 = existing!.punch_4;

      // Stored record for this exact date, used to skip no-op writes below
      const prevRecord = existing && existing.date === date ? existing : undefined;

      const isLojasSustentavel = isLojaSustentavelEmployee(employee);
      const isNoLunch = isNoLunchEmployee(employee);
      const isSundayDate = new Date(date + 'T12:00:00Z').getUTCDay() === 0;

      // Turno de domingo lançado no cadastro (sunday_shifts): dia de trabalho, 2 batidas
      const worksThisSunday = getSundayShiftMinutes(employee, date) !== null;

      // Skip non-working days (Loja Sustentável employees work on Sundays). A municipal
      // holiday the employee is listed on counts as a holiday for them: no "Atraso" alert.
      const workingDay = ((isLojasSustentavel && isSundayDate) || worksThisSunday || await queries.isWorkingDayAsync(date))
        && !(await queries.getHolidayCoverage(date)).employeeIds.has(employee.id);
      if (!workingDay) {
        // Still save the punches but don't calculate/classify
        if (await upsertIfChanged(prevRecord, employee.id, date, punch1, punch2, punch3, punch4, null, null, null)) changed++;
        processed++;
        continue;
      }

      // On vacation — save punches but classify as férias, no alerts (same order as recalculateDay)
      if (onVacation.has(employee.id)) {
        if (await upsertIfChanged(prevRecord, employee.id, date, punch1, punch2, punch3, punch4, null, null, 'ferias')) changed++;
        processed++;
        continue;
      }

      // Whole-day atestado lançado pelo RH — save punches but classify as atestado, no alerts
      const leave = onLeave.get(employee.id);
      if (leave?.fullDay) {
        if (await upsertIfChanged(prevRecord, employee.id, date, punch1, punch2, punch3, punch4, null, null, 'atestado_medico')) changed++;
        processed++;
        continue;
      }

      // Skip integral folga — save punches but classify as folga, no alerts
      const folgaRecord = onFolga.get(employee.id);
      if (folgaRecord?.type === 'integral') {
        if (await upsertIfChanged(prevRecord, employee.id, date, punch1, punch2, punch3, punch4, null, null, 'folga')) changed++;
        processed++;
        continue;
      }

      // Calculate using epoch millis from API records (handles cross-midnight)
      // Saturday: only need 1 pair, Apprentices: custom schedule
      // Loja Sustentável: 1 pair, Mon-Sat 720 min, Sun 660 min
      const isApprentice = employee.is_apprentice === true;
      const isSat = isSaturday(date);

      // Get expected minutes; reduce for partial folga and hour-based RH atestado
      let expectedMinutes: number;
      if (isLojasSustentavel) {
        expectedMinutes = getLojaSustentavelExpectedMinutes(date);
      } else {
        expectedMinutes = getExpectedMinutes(date, isApprentice, employee.expected_daily_minutes || 240, employee, employee.schedule_overrides);
      }
      const minutesOff = (folgaRecord?.type === 'partial' ? folgaRecord.hours_off * 60 : 0) + (leave?.hoursOff ?? 0) * 60;
      expectedMinutes = Math.max(0, expectedMinutes - minutesOff);

      // Saturday, apprentices, Loja Sustentável, and no-lunch employees only need 1 complete pair; regular weekdays need 2
      const minPairs = (isSat || worksThisSunday || isApprentice || isLojasSustentavel || isNoLunch) ? 1 : 2;

      let result: CalculationResult | null = null;
      if (manualFields.size > 0) {
        // Epoch pairs from Sólides no longer reflect the stored punches after a
        // manual correction — recalculate from the merged punch strings, exactly
        // like the edit endpoints do, so the numbers never flip back and forth.
        result = calculateDailyHoursForEmployee(
          { punch1, punch2, punch3, punch4 },
          date,
          employee,
          { minutesOff }
        );
      } else {
        const completePairs = punches.filter(p => p.dateIn && p.dateOut);
        let totalMs = 0;
        for (const pair of completePairs) {
          totalMs += pair.dateOut! - pair.dateIn;
        }
        const totalWorkedMinutes = Math.round(totalMs / 60000);
        // Shortened day (partial folga / hour-based atestado): one period that already
        // covers the shorter journey is the whole day. A shorter one may just be the
        // morning, so it waits for the rest instead of alerting "Atraso" at lunch time.
        const coversShortenedDay = minutesOff > 0 && completePairs.length >= 1
          && (totalWorkedMinutes >= expectedMinutes - WORK_SCHEDULE.TOLERANCE_MINUTES
            || (punches.length === 1 && singlePeriodEndsDay(date, minutesOff, todayInSaoPaulo())));
        if (completePairs.length >= minPairs || coversShortenedDay) {
          const differenceMinutes = totalWorkedMinutes - expectedMinutes;
          let classification: HourClassification;
          if (Math.abs(differenceMinutes) <= WORK_SCHEDULE.TOLERANCE_MINUTES) {
            classification = 'normal';
          } else if (differenceMinutes < 0) {
            classification = 'late';
          } else {
            classification = 'overtime';
          }
          result = { totalWorkedMinutes, differenceMinutes, classification, isComplete: true };
        }
      }

      // Dia de turno direto (1 par basta): uma batida sem par é uma saída que falta, e um único período
      // curto, hoje, pode ser só a parte antes da pausa — sem isso saía "Atraso" ao meio-dia de sábado
      const beforeToday = (time: string) => date === todayInSaoPaulo() && timeInSaoPaulo() < time;
      if (result && minPairs === 1) {
        const punchCount = [punch1, punch2, punch3, punch4].filter(Boolean).length;
        const openUntil = shortDayOpenUntil(isLojasSustentavel, isSat);
        const stillOpen = punchCount === 2 && result.classification === 'late' && beforeToday(openUntil);
        if (punchCount % 2 !== 0 || stillOpen) result = null;
      } else if (result?.classification === 'late' && (beforeToday(WEEKDAY_CLOSES_AT)
        || (date === todayInSaoPaulo() && punches.some(p => p.dateIn && !p.dateOut)))) {
        // Dia útil: saiu no meio da tarde e pode voltar (ou já voltou e ainda não bateu a saída)
        result = null;
      }

      // null keeps the stored value (upsertDailyRecord never overwrites with null,
      // so a punch that comes back null also counts as unchanged)
      const punchesUnchanged = !!prevRecord
        && (punch1 ?? prevRecord.punch_1 ?? null) === (prevRecord.punch_1 ?? null)
        && (punch2 ?? prevRecord.punch_2 ?? null) === (prevRecord.punch_2 ?? null)
        && (punch3 ?? prevRecord.punch_3 ?? null) === (prevRecord.punch_3 ?? null)
        && (punch4 ?? prevRecord.punch_4 ?? null) === (prevRecord.punch_4 ?? null);
      const keepDecision = punchesUnchanged
        && !!prevRecord?.classification && DECISION_CLASSIFICATIONS.has(prevRecord.classification);
      if (await upsertIfChanged(
        prevRecord, employee.id, date, punch1, punch2, punch3, punch4,
        result?.totalWorkedMinutes ?? null,
        result?.differenceMinutes ?? null,
        keepDecision ? null : (result?.classification ?? null)
      )) changed++;

      // Send alert if threshold exceeded (skip if silent sync).
      // no_punch_required employees are off the punch radar: keep saving their
      // record for hours tracking, but never alert them even if Sólides has punches.
      if (!skipNotifications && date >= ALERTS_FROM && !keepDecision && !employee.no_punch_required && !prevRecord?.alert_sent && result && shouldAlert(result.differenceMinutes) && result.classification !== 'normal'
        && !(await notificationsPaused())) {
        const record = await queries.getDailyRecord(employee.id, date);
        if (record && !record.alert_sent) {
          // Only send if Slack is configured AND the employee has a Slack account.
          // Without the slack_id check the DM is impossible, sendEmployeeAlert bails
          // out and alert_sent stays 0 — so every sync (5 min) retried the same
          // record forever. Treat "no slack_id" like "no Slack configured".
          if (env.SLACK_BOT_TOKEN && env.SLACK_BOT_TOKEN.startsWith('xoxb-') && employee.slack_id) {
            await sendEmployeeAlert(
              employee.slack_id,
              employee.name,
              date,
              result.totalWorkedMinutes,
              result.differenceMinutes,
              result.classification as 'late' | 'overtime',
              record.id
            );
          } else {
            // Mark alert as sent anyway to avoid re-processing
            await queries.markAlertSent(record.id);
            console.log(`[sync] ALERT (no Slack): ${employee.name} - ${result.classification} ${result.differenceMinutes}min`);
          }
        }
      }

      processed++;
    }

    // Only write an audit entry when something actually changed — the sync runs
    // every 5 minutes and no-op entries just grow the audit collection.
    if (changed > 0) {
      await queries.logAudit('SYNC_COMPLETED', 'system', undefined,
        `Synced ${punchData.length} punches for ${processed} employees (${changed} updated) on ${today}`);
    }
    console.log(`[sync] Completed. ${punchData.length} punches, ${processed} employees, ${changed} updated`);
    return punchData.length;
  } catch (error) {
    console.error('[sync] Error syncing punches:', error);
    await queries.logAudit('SYNC_ERROR', 'system', undefined, String(error));
    // Re-throw so manual syncs report the failure instead of "concluída com 0 erros"
    // (every caller — scheduler, admin and gestor sync — already catches it)
    throw error;
  }
}
