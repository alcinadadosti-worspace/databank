import { WORK_SCHEDULE, HourClassification, isSaturday, isWorkingDay, isHoliday, getExpectedMinutes, getSaturdayMinutes, getSundayShiftMinutes, isLojaSustentavelEmployee, getLojaSustentavelExpectedMinutes, isNoLunchEmployee, todayInSaoPaulo, type ScheduleProfile } from '../config/constants';
import { shortDayWorkedMinutes, singlePeriodEndsDay } from './short-day';

export interface PunchSet {
  punch1: string | null; // Entry
  punch2: string | null; // Lunch out (or exit on Saturday)
  punch3: string | null; // Lunch return
  punch4: string | null; // Exit
}

export interface CalculationResult {
  totalWorkedMinutes: number;
  differenceMinutes: number;
  classification: HourClassification;
  isComplete: boolean;
}

export interface CalculationOptions {
  date?: string;             // Date in YYYY-MM-DD format (to check Saturday/holiday)
  isApprentice?: boolean;    // Apprentice has different hours
  expectedMinutes?: number;  // Override expected minutes
  employeeName?: string | null; // Legacy: employee name for the per-employee schedule lists
  employee?: ScheduleProfile | null; // Preferred over employeeName: the registration fields win over the name lists
  scheduleOverrides?: Record<string, number>; // Per-day expected minutes override: key = JS day-of-week ('0'=Sun...'6'=Sat)
  minutesOff?: number;       // Partial folga: subtracted from the resolved expected minutes
}

/**
 * Parse a time string "HH:MM" or "HH:MM:SS" to minutes from midnight.
 */
function timeToMinutes(time: string): number {
  const parts = time.split(':');
  return parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10);
}

/**
 * Calculate work hours from clock punches.
 *
 * Weekdays (Mon-Fri):
 *   Requires 4 punches
 *   Morning = punch2 - punch1
 *   Afternoon = punch4 - punch3
 *   Total = Morning + Afternoon
 *   Expected = 480 min (8h) until 13/12/2026; 504 min (8h24, almoço de 1h36) from 14/12/2026;
 *   540 min (9h, almoço de 1h) in the teams of hasOneHourLunch
 *   (getExpectedMinutes / getStandardWeekdayMinutes)
 *
 * Saturdays:
 *   Requires 2 punches (entry and exit); with the break punched too, 4
 *   Total = sum of the periods (short-day.ts)
 *   Expected = 240 min (4h) until 27/12/2026; 360 min (6h, 08:00–14:00) from 28/12/2026 (getSaturdayMinutes)
 *
 * Classification:
 *   - |difference| <= 10 → normal
 *   - difference < -10 → late (worked less)
 *   - difference > 10 → overtime (worked more)
 */
export function calculateDailyHours(punches: PunchSet, options?: CalculationOptions): CalculationResult | null {
  const date = options?.date;
  const isApprentice = options?.isApprentice ?? false;
  const subject = options?.employee ?? options?.employeeName;
  const isLojasSustentavel = isLojaSustentavelEmployee(subject);
  const isNoLunch = isNoLunchEmployee(subject);
  const sundayShift = date ? getSundayShiftMinutes(subject, date) : null;

  // Loja Sustentável employees work on Sundays but not on holidays
  if (date && isLojasSustentavel) {
    if (isHoliday(date)) return null;
  } else if (date && sundayShift === null && !isWorkingDay(date)) {
    return null;
  }

  // Loja Sustentável Palmeira: 2-punch schedule (09:00-21:00 Mon-Sat, 09:00-20:00 Sun)
  const minutesOff = options?.minutesOff ?? 0;

  if (isLojasSustentavel) {
    const totalWorkedMinutes = shortDayWorkedMinutes(punches.punch1, punches.punch2, punches.punch3, punches.punch4);
    if (totalWorkedMinutes === null) return null;
    const expectedMins = Math.max(0, (options?.expectedMinutes !== undefined
      ? options.expectedMinutes
      : (date ? getLojaSustentavelExpectedMinutes(date) : 720)) - minutesOff);
    const differenceMinutes = totalWorkedMinutes - expectedMins;
    let classification: HourClassification;
    if (Math.abs(differenceMinutes) <= WORK_SCHEDULE.TOLERANCE_MINUTES) classification = 'normal';
    else if (differenceMinutes < 0) classification = 'late';
    else classification = 'overtime';
    return { totalWorkedMinutes, differenceMinutes, classification, isComplete: true };
  }

  // Determine if it's Saturday
  const isSat = date ? isSaturday(date) : false;

  // Get expected minutes
  let expectedMinutes: number;
  if (sundayShift !== null) {
    expectedMinutes = sundayShift;
  } else if (isSat) {
    // Saturday: use per-employee schedule (6h / 14:00 since 28/12/2026)
    expectedMinutes = getSaturdayMinutes(subject, date);
  } else if (options?.expectedMinutes !== undefined) {
    expectedMinutes = options.expectedMinutes;
  } else if (date) {
    expectedMinutes = getExpectedMinutes(date, isApprentice, 240, subject, options?.scheduleOverrides);
  } else {
    expectedMinutes = WORK_SCHEDULE.EXPECTED_DAILY_MINUTES;
  }
  expectedMinutes = Math.max(0, expectedMinutes - minutesOff);

  // Saturday, worked Sunday, Apprentice, or no-lunch employee: only need entry and exit (plus the break, if punched)
  if (isSat || sundayShift !== null || isApprentice || isNoLunch) {
    const totalWorkedMinutes = shortDayWorkedMinutes(punches.punch1, punches.punch2, punches.punch3, punches.punch4);
    if (totalWorkedMinutes === null) return null;
    const differenceMinutes = totalWorkedMinutes - expectedMinutes;

    let classification: HourClassification;
    if (Math.abs(differenceMinutes) <= WORK_SCHEDULE.TOLERANCE_MINUTES) {
      classification = 'normal';
    } else if (differenceMinutes < 0) {
      classification = 'late';
    } else {
      classification = 'overtime';
    }

    return {
      totalWorkedMinutes,
      differenceMinutes,
      classification,
      isComplete: true,
    };
  }

  // Weekday shortened by a partial folga or an hour-based atestado: a single period
  // that already covers the shorter journey is the whole day (e.g. works the morning,
  // doctor in the afternoon). A shorter single period stays incomplete — at lunch
  // time that's just the morning, and an "Atraso" then would alert mid-day.
  if (minutesOff > 0 && punches.punch1 && punches.punch2 && !punches.punch3 && !punches.punch4) {
    const totalWorkedMinutes = timeToMinutes(punches.punch2) - timeToMinutes(punches.punch1);
    const differenceMinutes = totalWorkedMinutes - expectedMinutes;
    const short = differenceMinutes < -WORK_SCHEDULE.TOLERANCE_MINUTES;
    if (short && !singlePeriodEndsDay(date, minutesOff, todayInSaoPaulo())) return null;
    return {
      totalWorkedMinutes,
      differenceMinutes,
      classification: short ? 'late' : differenceMinutes <= WORK_SCHEDULE.TOLERANCE_MINUTES ? 'normal' : 'overtime',
      isComplete: true,
    };
  }

  // Weekdays: need all 4 punches
  if (!punches.punch1 || !punches.punch2 || !punches.punch3 || !punches.punch4) {
    return null;
  }

  const p1 = timeToMinutes(punches.punch1);
  const p2 = timeToMinutes(punches.punch2);
  const p3 = timeToMinutes(punches.punch3);
  const p4 = timeToMinutes(punches.punch4);

  // Morning period: entry to lunch out
  const morningMinutes = p2 - p1;
  // Afternoon period: lunch return to exit
  const afternoonMinutes = p4 - p3;

  const totalWorkedMinutes = morningMinutes + afternoonMinutes;
  const differenceMinutes = totalWorkedMinutes - expectedMinutes;

  let classification: HourClassification;

  if (Math.abs(differenceMinutes) <= WORK_SCHEDULE.TOLERANCE_MINUTES) {
    classification = 'normal';
  } else if (differenceMinutes < 0) {
    classification = 'late';
  } else {
    classification = 'overtime';
  }

  return {
    totalWorkedMinutes,
    differenceMinutes,
    classification,
    isComplete: true,
  };
}

/** Minimal employee shape needed to recalculate a day's hours. */
export interface EmployeeScheduleInfo {
  /** id and gestor decide the 1h lunch (hasOneHourLunch): pass the whole employee */
  id?: number;
  leader_id?: number | null;
  name?: string | null;
  is_apprentice?: boolean;
  expected_daily_minutes?: number;
  schedule_overrides?: Record<string, number>;
  works_saturday?: boolean | null;
  saturday_minutes?: number | null;
  schedule_type?: string | null;
  escala_5x2?: Record<string, string> | null;
  sunday_shifts?: Record<string, number> | null;
}

/**
 * Recalculate a day's hours from punch strings for a specific employee.
 * Single source of truth for every manual-edit path (admin edit, manager edit,
 * punch-adjustment approval, sync recalc of manually-edited records).
 *
 * expectedMinutes is only forced for apprentices (their custom daily minutes);
 * for everyone else calculateDailyHours must resolve it from the date so that
 * schedule_overrides, Loja Sustentável and Saturday schedules apply — passing
 * expectedMinutes explicitly would short-circuit all of those.
 */
export function calculateDailyHoursForEmployee(
  punches: PunchSet,
  date: string,
  employee?: EmployeeScheduleInfo | null,
  extra?: { minutesOff?: number },
): CalculationResult | null {
  const isApprentice = employee?.is_apprentice === true;
  const forceApprenticeMinutes = isApprentice && !employee?.schedule_overrides;
  return calculateDailyHours(punches, {
    date,
    isApprentice,
    ...(forceApprenticeMinutes ? { expectedMinutes: employee?.expected_daily_minutes || 240 } : {}),
    employeeName: employee?.name,
    employee: employee ?? null,
    scheduleOverrides: employee?.schedule_overrides,
    minutesOff: extra?.minutesOff,
  });
}

/**
 * Check if a record should trigger an alert.
 * Returns true if |difference| >= ALERT_THRESHOLD_MINUTES (11).
 */
export function shouldAlert(differenceMinutes: number): boolean {
  return Math.abs(differenceMinutes) >= WORK_SCHEDULE.ALERT_THRESHOLD_MINUTES;
}

/**
 * Format minutes to "Xh Ymin" display string.
 */
export function formatMinutes(minutes: number): string {
  const absMinutes = Math.abs(minutes);
  const hours = Math.floor(absMinutes / 60);
  const mins = absMinutes % 60;

  if (hours === 0) return `${mins}min`;
  if (mins === 0) return `${hours}h`;
  return `${hours}h ${mins}min`;
}

/**
 * Format classification for display.
 */
export function classificationLabel(classification: HourClassification | string): string {
  switch (classification) {
    case 'normal': return 'Normal';
    case 'late': return 'Atraso';
    case 'overtime': return 'Hora Extra';
    case 'ajuste': return 'Ajuste';
    case 'folga': return 'Folga';
    case 'falta': return 'Falta';
    case 'ferias': return 'Férias';
    case 'aparelho_danificado': return 'Aparelho Danificado';
    case 'atestado_medico': return 'Atestado Médico';
    case 'outros': return 'Outros';
    case 'sem_registro': return 'Sem Registro';
    default: return classification;
  }
}
