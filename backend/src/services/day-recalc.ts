import * as queries from '../models/queries';
import { calculateDailyHoursForEmployee, type PunchSet, type EmployeeScheduleInfo } from './hours-calculator';
import { getSundayShiftMinutes, isLojaSustentavelEmployee, todayInSaoPaulo } from '../config/constants';

export interface DayRecalcResult {
  totalWorkedMinutes: number | null;
  differenceMinutes: number | null;
  classification: string | null;
}

/** Employee data the recalculation needs; `{ id }` alone works for an employee no longer registered. */
export type RecalcEmployee = EmployeeScheduleInfo & { id: number };

/**
 * Recalculates a day after a manual change (gestor/RH edit, adjustment approval,
 * folga/férias change) with the same rules the Sólides sync applies: holidays
 * registered in the panel, vacation, integral folga and partial folga hours.
 * Without this, a manual edit on a partial-folga day turned "Normal" into "Atraso".
 */
export async function recalculateDay(punches: PunchSet, date: string, employee: RecalcEmployee): Promise<DayRecalcResult> {
  const noHours = { totalWorkedMinutes: null, differenceMinutes: null };

  if (!(await isWorkday(date, employee))) return { ...noHours, classification: null };

  if ((await queries.getEmployeesOnVacation(date)).has(employee.id)) {
    return { ...noHours, classification: 'ferias' };
  }

  // Atestado lançado pelo RH: whole days like an integral folga, hours like a partial one
  const leave = (await queries.getMedicalLeaveCoverage(date)).get(employee.id);
  if (leave?.fullDay) return { ...noHours, classification: 'atestado_medico' };

  const folga = (await queries.getEmployeesOnFolga(date)).get(employee.id);
  if (folga?.type === 'integral') return { ...noHours, classification: 'folga' };

  // A municipal holiday the employee is listed on is their day off: labelled Folga,
  // like the 10:00 check does, so a later folga/férias change over the range keeps
  // it instead of reopening it as "Ajuste"
  if ((await queries.getHolidayCoverage(date)).employeeIds.has(employee.id)) {
    return { ...noHours, classification: 'folga' };
  }

  const result = calculateDailyHoursForEmployee(punches, date, employee, {
    minutesOff: (folga?.type === 'partial' ? folga.hours_off * 60 : 0) + (leave?.hoursOff ?? 0) * 60,
  });
  return {
    totalWorkedMinutes: result?.totalWorkedMinutes ?? null,
    differenceMinutes: result?.differenceMinutes ?? null,
    classification: result?.classification ?? null,
  };
}

/** Loja Sustentável works on Sundays, and so does whoever has a sunday_shifts date; everyone else follows the holiday calendar */
async function isWorkday(date: string, employee: RecalcEmployee): Promise<boolean> {
  const isSunday = new Date(date + 'T12:00:00Z').getUTCDay() === 0;
  return (isLojaSustentavelEmployee(employee) && isSunday)
    || getSundayShiftMinutes(employee, date) !== null || await queries.isWorkingDayAsync(date);
}

/**
 * recalculateDay for a manual edit. A past working day still incomplete after the edit goes back to
 * "Ajuste" (or keeps Falta/Sem registro when there are no punches at all): with no classification
 * it vanished from the gestor's pending list, and the 10:00 check never looks at it again.
 */
export async function recalculateEditedDay(
  punches: PunchSet, date: string, employee: RecalcEmployee, previousClassification: string | null | undefined
): Promise<DayRecalcResult> {
  const calc = await recalculateDay(punches, date, employee);
  if (calc.classification || date >= todayInSaoPaulo()) return calc;
  const person = employee as queries.Employee; // `{ id }` alone (no longer registered) reads as the default schedule
  if (!(await isWorkday(date, employee)) || !(await queries.isWorkingDayForEmployee(date, person))) return calc;
  const stored = { date, punch_1: punches.punch1, punch_2: punches.punch2, punch_3: punches.punch3, punch_4: punches.punch4 };
  if (queries.computeMissingPunchesForRecord(stored, { ...person, name: person.name ?? '' }).length === 0) return calc;
  const previous = previousClassification || null;
  if (punches.punch1 || punches.punch2 || punches.punch3 || punches.punch4) {
    return { ...calc, classification: previous === 'atestado_medico' ? previous : 'ajuste' };
  }
  // No punches at all: whoever had them until now is "Sem registro"; a day that never had a label
  // (e.g. a Loja Sustentável rest day) stays without one
  const hadPunches = previous === 'ajuste' || (previous !== null && COMPUTED.has(previous));
  return { ...calc, classification: hadPunches ? 'sem_registro' : previous };
}

/** Classifications the hours calculation produces (as opposed to decisions). */
const COMPUTED = new Set(['normal', 'late', 'overtime']);
/** What recalculateDay returns for a day covered by vacation, integral folga, RH atestado or a municipal holiday listing the employee. */
const COVERED = new Set(['folga', 'ferias', 'atestado_medico']);

/**
 * Re-applies folga/férias/RH atestado to records that already exist in
 * [startDate, endDate] — called when one of them is created, changed or removed,
 * so a day registered after the fact stops showing "Atraso"/"Sem registro" (and a
 * removed folga stops showing "Folga"). Decisions like Falta/Atestado/Ajuste are
 * kept unless an integral folga, vacation or RH atestado now covers the day.
 * `releaseAtestado` (an RH atestado was deleted) also reopens days labelled
 * Atestado — it can't tell them apart from a gestor's Slack decision.
 * Returns how many records changed.
 */
export async function refreshStoredDays(
  employeeId: number, startDate: string, endDate: string,
  options: { releaseAtestado?: boolean } = {}
): Promise<number> {
  const records = await queries.getEmployeeRecordsInRange(employeeId, startDate, endDate);
  if (records.length === 0) return 0;
  const employee: RecalcEmployee = (await queries.getEmployeeById(employeeId)) ?? { id: employeeId };
  const today = todayInSaoPaulo();

  let changed = 0;
  for (const r of records) {
    const calc = await recalculateDay(
      { punch1: r.punch_1, punch2: r.punch_2, punch3: r.punch_3, punch4: r.punch_4 },
      r.date,
      employee
    );

    let next: DayRecalcResult;
    if (calc.classification && COVERED.has(calc.classification)) {
      next = calc;
    } else if (r.classification === 'folga' || r.classification === 'ferias'
      || (options.releaseAtestado && r.classification === 'atestado_medico')) {
      // The folga/vacation that justified this day no longer applies. Today is
      // left open (null) for the sync and the 10:00 check to classify — fixing it
      // as "ajuste" now would stick even after the remaining punches arrive.
      const hasPunches = !!(r.punch_1 || r.punch_2 || r.punch_3 || r.punch_4);
      next = calc.classification || r.date >= today
        ? calc
        : { ...calc, classification: hasPunches ? 'ajuste' : 'sem_registro' };
    } else if (!r.classification || COMPUTED.has(r.classification)) {
      if (!calc.classification && !r.classification) continue; // incomplete punches: nothing better to say
      // Was computed against a shorter journey (partial folga/hours of atestado now removed) and is
      // incomplete for the full one: "Ajuste", or left open today for the punches still to come
      next = calc.classification || r.date >= today || !(await isWorkday(r.date, employee))
        ? calc
        : { ...calc, classification: 'ajuste' };
    } else {
      continue; // gestor decision (falta, atestado, ajuste…) stays
    }

    const same = next.classification === (r.classification ?? null)
      && next.totalWorkedMinutes === (r.total_worked_minutes ?? null)
      && next.differenceMinutes === (r.difference_minutes ?? null);
    if (same) continue;

    await queries.updateDailyRecordPunches(
      r.id, r.punch_1, r.punch_2, r.punch_3, r.punch_4,
      next.totalWorkedMinutes, next.differenceMinutes, next.classification
    );
    changed++;
  }
  return changed;
}

/**
 * refreshStoredDays for folga/férias/atestado routes: the folga/vacation itself is
 * already saved, so a failure here is logged instead of failing the request.
 */
export async function refreshStoredDaysSafe(
  employeeId: number, startDate: string, endDate: string,
  options: { releaseAtestado?: boolean } = {}
): Promise<void> {
  try {
    const changed = await refreshStoredDays(employeeId, startDate, endDate, options);
    if (changed > 0) console.log(`[day-recalc] employee ${employeeId} ${startDate}..${endDate}: ${changed} record(s) updated`);
  } catch (error) {
    console.error(`[day-recalc] Failed to refresh records for employee ${employeeId} ${startDate}..${endDate}:`, error);
  }
}
