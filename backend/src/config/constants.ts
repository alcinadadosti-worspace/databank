/** Work schedule constants */
export const WORK_SCHEDULE = {
  /** Expected start time */
  ENTRY_TIME: '08:00',
  /** Lunch break start */
  LUNCH_START: '12:00',
  /** Lunch break end (1h36 de almoço desde 14/12/2026; antes eram 2h, até 14:00). Times com almoço de 1h: hasOneHourLunch */
  LUNCH_END: '13:36',
  /** Expected end time */
  EXIT_TIME: '18:00',
  /** Lunch duration in minutes: 1h36 desde 14/12/2026 (antes 120); 1h nos times de hasOneHourLunch (getLunchMinutes) */
  LUNCH_DURATION_MINUTES: 96,
  /** Expected daily work in minutes (8h) - Monday to Friday */
  EXPECTED_DAILY_MINUTES: 480,
  /** Sábado até 27/12/2026: 4h (08:00–12:00), e o do aprendiz. Desde 28/12/2026 são 6h (SATURDAY_6H_START) */
  EXPECTED_SATURDAY_MINUTES: 240,
  /** Number of expected clock punches per day (weekdays) */
  EXPECTED_PUNCHES: 4,
  /** Number of expected clock punches on Saturday */
  EXPECTED_SATURDAY_PUNCHES: 2,
  /** Tolerance in minutes for late/overtime */
  TOLERANCE_MINUTES: 10,
  /** Threshold that triggers alert (tolerance + 1) */
  ALERT_THRESHOLD_MINUTES: 11,
} as const;

/**
 * Brazilian national holidays (fixed dates)
 * Format: MM-DD
 */
export const FIXED_HOLIDAYS = [
  '01-01', // Confraternizacao Universal
  '04-21', // Tiradentes
  '05-01', // Dia do Trabalho
  '09-07', // Independencia do Brasil
  '10-12', // Nossa Senhora Aparecida
  '11-02', // Finados
  '11-15', // Proclamacao da Republica
  '12-25', // Natal
] as const;

/**
 * Brazilian mobile holidays (varies by year)
 * These need to be calculated or manually updated each year
 * Format: YYYY-MM-DD
 */
export const MOBILE_HOLIDAYS: Record<number, string[]> = {
  2025: [
    '2025-03-03', // Carnaval (segunda)
    '2025-03-04', // Carnaval (terca)
    '2025-04-18', // Sexta-feira Santa
    '2025-06-19', // Corpus Christi
  ],
  2026: [
    '2026-02-16', // Carnaval (segunda)
    '2026-02-17', // Carnaval (terca)
    '2026-04-03', // Sexta-feira Santa
    '2026-06-04', // Corpus Christi
  ],
  2027: [
    '2027-02-08', // Carnaval (segunda)
    '2027-02-09', // Carnaval (terca)
    '2027-03-26', // Sexta-feira Santa
    '2027-05-27', // Corpus Christi
  ],
};

/**
 * Check if a date is a Brazilian national holiday (static list only)
 * For dynamic holidays from database, use isHolidayAsync from queries.ts
 */
export function isHoliday(dateStr: string): boolean {
  const date = new Date(dateStr + 'T12:00:00Z');
  const year = date.getUTCFullYear();
  const monthDay = dateStr.slice(5); // MM-DD

  // Check fixed holidays
  if (FIXED_HOLIDAYS.includes(monthDay as any)) {
    return true;
  }

  // Check mobile holidays for the year
  const mobileHolidays = MOBILE_HOLIDAYS[year] || [];
  if (mobileHolidays.includes(dateStr)) {
    return true;
  }

  return false;
}

/**
 * Check if a date is a working day (not Sunday, not holiday)
 * Uses static holiday list only. For dynamic check, use isWorkingDayAsync
 */
export function isWorkingDay(dateStr: string): boolean {
  const date = new Date(dateStr + 'T12:00:00Z');
  const dayOfWeek = date.getUTCDay(); // 0 = Sunday, 6 = Saturday

  // Sunday - not a working day
  if (dayOfWeek === 0) {
    return false;
  }

  // Check if it's a holiday (static list)
  if (isHoliday(dateStr)) {
    return false;
  }

  return true;
}

// Dynamic holiday check functions will be called from queries.ts
// which has access to the database

/** Names of the static holidays above, for the gestor's calendar */
export const FIXED_HOLIDAY_NAMES: Record<(typeof FIXED_HOLIDAYS)[number], string> = {
  '01-01': 'Confraternização Universal',
  '04-21': 'Tiradentes',
  '05-01': 'Dia do Trabalhador',
  '09-07': 'Independência do Brasil',
  '10-12': 'Nossa Senhora Aparecida',
  '11-02': 'Finados',
  '11-15': 'Proclamação da República',
  '12-25': 'Natal',
};

export const MOBILE_HOLIDAY_NAMES: Record<string, string> = {
  '2025-03-03': 'Carnaval',
  '2025-03-04': 'Carnaval',
  '2025-04-18': 'Sexta-feira Santa',
  '2025-06-19': 'Corpus Christi',
  '2026-02-16': 'Carnaval',
  '2026-02-17': 'Carnaval',
  '2026-04-03': 'Sexta-feira Santa',
  '2026-06-04': 'Corpus Christi',
  '2027-02-08': 'Carnaval',
  '2027-02-09': 'Carnaval',
  '2027-03-26': 'Sexta-feira Santa',
  '2027-05-27': 'Corpus Christi',
};

/** Name of the static holiday on this date (null = not in the static list) */
export function staticHolidayName(dateStr: string): string | null {
  if (MOBILE_HOLIDAY_NAMES[dateStr] && isHoliday(dateStr)) return MOBILE_HOLIDAY_NAMES[dateStr];
  const monthDay = dateStr.slice(5) as (typeof FIXED_HOLIDAYS)[number];
  return FIXED_HOLIDAYS.includes(monthDay) ? FIXED_HOLIDAY_NAMES[monthDay] : null;
}

// ─── Cidades (feriados municipais) ─────────────────────────────

/**
 * Cities of the company's units, all in Alagoas. Since Dec/2026 a municipal holiday
 * covers whoever works in its cities (Holiday.cities), instead of a hand-made list.
 */
export const CITIES = ['Penedo', 'Palmeira dos Índios', 'Coruripe', 'São Sebastião', 'Teotônio Vilela'] as const;
export type City = (typeof CITIES)[number];

export function isCity(value: unknown): value is City {
  return typeof value === 'string' && (CITIES as readonly string[]).includes(value);
}

/**
 * City of each Unidades card (list given by the user on 2026-12-11). Cards with two
 * cities: each person's city is in the registration (employee.city), which the RH
 * sets in the Feriados page — without it they get no municipal holiday.
 */
export const UNIT_CITIES: Record<string, readonly City[]> = {
  'Loja Coruripe': ['Coruripe'],
  'Loja Palmeira dos Indios': ['Palmeira dos Índios'],
  'Loja Penedo': ['Penedo'],
  'Loja Sao Sebastiao': ['São Sebastião'],
  'Loja Sustentável Palmeira': ['Palmeira dos Índios'],
  'Loja Teotonio Vilela': ['Teotônio Vilela'],
  'Salão de vendas Palmeira dos Indios': ['Palmeira dos Índios'],
  'Salão de vendas Penedo': ['Penedo'],
  'Supervisoras de base': ['Penedo', 'Palmeira dos Índios'],
  'Supervisoras VD Palmeira': ['Palmeira dos Índios'],
  'Supervisoras VD Penedo': ['Penedo'],
  'Dados TI': ['Palmeira dos Índios', 'Penedo'],
  'Financeiro/Administrativo': ['Penedo'],
  'Gente e Cultura': ['Penedo'],
  'Logistica Palmeira dos Indios': ['Palmeira dos Índios'],
  'Logistica Penedo': ['Penedo'],
  'Inteligência Comercial': ['Penedo', 'Palmeira dos Índios'],
};

/**
 * Units that open on their city's municipal holidays, so their people get no automatic
 * day off: in 2026 the Loja Sustentável wasn't on the Palmeira lists and worked on
 * 24/06 and 20/08. National/state/company holidays still apply to them.
 */
export const UNITS_OPEN_ON_MUNICIPAL_HOLIDAYS: ReadonlySet<string> = new Set(['Loja Sustentável Palmeira']);

// ─── Escala 5x2 (desde 14/12/2026) ─────────────────────────────

/** First day of the 5x2 schedule (5 working days + 2 days off a week) */
export const ESCALA_5X2_START = '2026-12-14';

/**
 * Folga rules for the end of Dec/2026, agreed with the RH on 2026-12-11 and revised by the
 * user on 2026-12-14:
 * - week of 14–20/12: Sunday 20 off + 1 day the gestor chooses
 * - week of 21–27/12: Christmas (25) is a holiday (rest on top, NOT a folga). The 2 folgas
 *   are 08/12, which everyone already took off and counts as this week's folga (the
 *   calendar credits it), + Sunday 27 — so on Saturday 26 everyone works
 * - 28–31/12: everyone works, no folga at all
 * - 01/01/2027 is a holiday (rest on top, not a folga); 02 and 03/01 are the 2 folgas of
 *   that week (02/01 is also a company holiday in the panel, so nobody gets an absence alert)
 * 5x2 = 2 folgas a week. A holiday on a working day does not use one up (it is rest
 * on top); a folga that falls on a holiday is spent and does not move to another day.
 * 'collective' = the folga of the whole team on that day: counts as 1 of the 2.
 * Only the scheduling of folgas follows these rules; the "Sem registro" answer in
 * Slack (classifying an absence afterwards) does not.
 */
export type FolgaDayRule = 'compensation_only' | 'blocked' | 'collective';

export const FOLGA_DAY_RULES: Readonly<Record<string, FolgaDayRule>> = {
  '2026-12-26': 'blocked',
  '2026-12-28': 'blocked',
  '2026-12-29': 'blocked',
  '2026-12-30': 'blocked',
  '2026-12-31': 'blocked',
  '2027-01-02': 'collective',
};

/** Notes shown on the gestor's calendar */
export const CALENDAR_NOTES: Readonly<Record<string, string>> = {
  '2026-12-14': 'Início da escala 5x2',
  '2026-12-20': 'Folga obrigatória (domingo)',
  '2026-12-21': 'Semana do Natal: a folga de 08/12 conta como 1 das 2; a outra é o domingo 27',
  '2026-12-25': 'Natal: feriado, descanso a mais (não é folga)',
  '2026-12-26': 'Todos trabalham: a folga de 08/12 já contou como folga desta semana',
  '2026-12-27': 'Folga obrigatória (domingo)',
  '2026-12-28': 'Sem folga, a não ser as que já estão na escala da loja',
  '2026-12-29': 'Sem folga, a não ser as que já estão na escala da loja',
  '2026-12-30': 'Sem folga, a não ser as que já estão na escala da loja',
  '2026-12-31': 'Sem folga, a não ser as que já estão na escala da loja',
  '2027-01-01': 'Feriado: descanso a mais (não é folga)',
  '2027-01-02': 'Folga coletiva: conta como 1 das 2 folgas',
  '2027-01-03': 'Folga de todos (domingo)',
  // From here on Sunday is the preferred folga, not a mandatory one (the calendar lets a person
  // work on Sunday when the gestor gives them 2 folgas on other days)
  '2027-01-04': 'A partir desta semana, o domingo é folga preferencial (não obrigatória)',
};

/** Why a range of folgas skipped a day that has a 5x2 rule */
export const FOLGA_RULE_SKIP_REASON: Readonly<Record<FolgaDayRule, string>> = {
  blocked: 'todos trabalham nesse dia (escala 5x2)',
  compensation_only: 'só folga de compensação de horas',
  collective: 'folga coletiva (todos já folgam)',
};

/** Why a folga can't be scheduled on this date (null = it can) */
export function folgaBlockedReason(dateStr: string, isCompensation: boolean): string | null {
  const rule = FOLGA_DAY_RULES[dateStr];
  const day = dateStr.split('-').reverse().slice(0, 2).join('/');
  if (rule === 'blocked') {
    return `Em ${day} todos trabalham (escala 5x2): não dá para marcar folga nesse dia.`;
  }
  if (rule === 'compensation_only' && !isCompensation) {
    return `Em ${day} só vale folga de compensação de horas: marque "Compensação de horas".`;
  }
  if (rule === 'collective') {
    return `Em ${day} é folga coletiva (todos já folgam): não precisa marcar folga.`;
  }
  return null;
}

/**
 * Today's date (YYYY-MM-DD) in São Paulo. new Date().toISOString() is UTC, which
 * is already "tomorrow" from 21:00 BRT on.
 */
export function todayInSaoPaulo(now: Date = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

/** Hora atual (HH:MM) em São Paulo */
export function timeInSaoPaulo(now: Date = new Date()): string {
  return now.toLocaleTimeString('en-GB', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
}

/**
 * Check if a date is Saturday
 */
export function isSaturday(dateStr: string): boolean {
  const date = new Date(dateStr + 'T12:00:00Z');
  return date.getUTCDay() === 6;
}

/**
 * Journey rules can come from the employee's own registration (set by the RH panel
 * when importing from Sólides, or by the Nov/2026 data migration):
 *   saturday_minutes: 240 (Saturday until 12:00) or 360 (until 14:00)
 *   schedule_type:    'padrao' | 'loja_sustentavel' (12h rotation, 2 punches) | 'sem_almoco' (2 punches)
 * A field that is set always wins. When it is missing, the legacy name lists below
 * apply, so anyone registered before these fields existed keeps the same behavior.
 */
export const SCHEDULE_TYPES = ['padrao', 'loja_sustentavel', 'sem_almoco'] as const;
export type ScheduleType = typeof SCHEDULE_TYPES[number];

/** Saturday journeys the panel offers — the Saturday exit reminders exist for exactly these two */
export const SATURDAY_MINUTES_OPTIONS = [240, 360] as const;

/** What the journey rules read from an employee (any employee object fits) */
export interface ScheduleProfile {
  /** Employee id and gestor: the 1h lunch (hasOneHourLunch) goes by team */
  id?: number | null;
  leader_id?: number | null;
  name?: string | null;
  saturday_minutes?: number | null;
  schedule_type?: string | null;
  is_apprentice?: boolean | null;
  works_saturday?: boolean | null;
  /** Escala 5x2 da pessoa por semana (getWeekScale) */
  escala_5x2?: Record<string, string> | null;
  /** Domingos trabalhados: { 'YYYY-MM-DD': minutos } (getSundayShiftMinutes) */
  sunday_shifts?: Record<string, number> | null;
}

/** The rules take the employee (preferred) or, for legacy callers, just the name */
export type ScheduleSubject = ScheduleProfile | string | null | undefined;

function subjectName(subject: ScheduleSubject): string {
  const name = typeof subject === 'string' ? subject : subject?.name;
  return (name ?? '').toLowerCase();
}

function subjectScheduleType(subject: ScheduleSubject): ScheduleType | null {
  if (!subject || typeof subject === 'string') return null;
  const type = subject.schedule_type;
  return type && (SCHEDULE_TYPES as readonly string[]).includes(type) ? type as ScheduleType : null;
}

/**
 * Days before the Sólides admission date (stored when the RH imports someone through
 * the panel) are not working days for that person: no "Sem Registro", no entry
 * reminder, no absence in the unit view. Employees without the field are unaffected.
 */
export function isBeforeAdmission(employee: { admission_date?: string | null } | null | undefined, dateStr: string): boolean {
  const admission = employee?.admission_date;
  return !!admission && /^\d{4}-\d{2}-\d{2}$/.test(admission) && dateStr < admission;
}

/**
 * LEGACY — employees whose Saturday shift ends at 14:00 (360 min) instead of 12:00 (240 min),
 * kept as the fallback for people without `saturday_minutes`. Everyone listed here got
 * `saturday_minutes: 360` in the Nov/2026 migration, so EDITING THIS LIST CHANGES NOTHING
 * for them: change the employee's `saturday_minutes` instead. Do not add names here.
 * Names stored in lowercase-normalized form to match employee.name.toLowerCase().
 */
export const EXTENDED_SATURDAY_EMPLOYEES = new Set([
  // Loja Palmeira dos Indios (under Keliany, leader_id=18)
  'yasmin abilia ferro da silva',
  'maria cicília brito veiga',
  'bruna soares siqueira',
  'edlane silva de lima',
  // Loja Penedo (under Mariane, leader_id=12)
  'deise gislaine silva vitor',
  'anny karoline andrade santos',
  'vitoria regina lúcio da silva',
]);

/**
 * "Loja Sustentável Palmeira" employees with a 2-punch rotation schedule.
 * Only ONE employee works per day (Eduarda and Tayná alternate). Schedule:
 *   Mon-Sat: 09:00–21:00 (720 min)
 *   Sun:     09:00–20:00 (660 min)
 * LEGACY fallback for people without `schedule_type` — both got `schedule_type:
 * 'loja_sustentavel'` in the Nov/2026 migration, so editing this list changes nothing for
 * them: change the employee's `schedule_type` instead. Do not add names here.
 * Names stored in lowercase form to match employee.name.toLowerCase().
 */
export const LOJA_SUSTENTAVEL_EMPLOYEES = new Set([
  'eduarda pereira costa silva',
  'luciene tayná félix da silva',
]);

export function isLojaSustentavelEmployee(subject: ScheduleSubject): boolean {
  const type = subjectScheduleType(subject);
  if (type) return type === 'loja_sustentavel';
  const name = subjectName(subject);
  return !!name && LOJA_SUSTENTAVEL_EMPLOYEES.has(name);
}

/**
 * Get expected work minutes for a Loja Sustentável employee.
 * Sun (0): 09:00–20:00 = 660 min
 * Mon-Sat (1-6): 09:00–21:00 = 720 min
 */
export function getLojaSustentavelExpectedMinutes(dateStr: string): number {
  const dayOfWeek = new Date(dateStr + 'T12:00:00Z').getUTCDay();
  return dayOfWeek === 0 ? 660 : 720;
}

/**
 * Employees who work a straight shift with NO lunch break, punching only twice
 * per weekday (entry and exit). Unlike Loja Sustentável, their expected minutes
 * come from the normal schedule (expected_daily_minutes / schedule_overrides),
 * so only the "1 pair, no lunch deduction" behavior is shared.
 * Currently empty (Juliene Reis, id 121, was dismissed in Oct/2026).
 * LEGACY fallback for people without `schedule_type` ('sem_almoco') — do not add names here.
 * Names stored in lowercase-normalized form to match employee.name.toLowerCase().
 */
export const NO_LUNCH_EMPLOYEES = new Set<string>([]);

export function isNoLunchEmployee(subject: ScheduleSubject): boolean {
  const type = subjectScheduleType(subject);
  if (type) return type === 'sem_almoco';
  const name = subjectName(subject);
  return !!name && NO_LUNCH_EMPLOYEES.has(name);
}

/**
 * Escala 5x2, por pessoa e por semana (employee.escala_5x2: { segunda-feira 'YYYY-MM-DD': tipo }):
 *   'sabado' — folga sábado e domingo: seg–sex 08:00–18:00 com 1h36 de almoço (504)
 *   'semana' — folga domingo e um dia de seg a sex: 08:00–18:00 com 1h de almoço (540) e
 *              sábado 08:00–14:00 (360)
 * As duas fecham 42h. Semana sem escala lançada segue a regra do time (hasOneHourLunch) e o
 * sábado do cadastro. Não vale para aprendiz, Loja Sustentável, "sem almoço" nem para os dias de
 * semana de quem tem schedule_overrides.
 */
export type WeekScale = 'sabado' | 'semana';

/** Dias antes disto (14–16/12) ficam com a regra do time: a escala por pessoa ainda não tinha sido avisada */
export const WEEK_SCALE_START = '2026-12-17';

/** Segunda-feira da semana (seg–dom) da data */
export function weekMonday(dateStr: string): string {
  const d = new Date(dateStr + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

export function getWeekScale(subject: ScheduleSubject, dateStr: string): WeekScale | null {
  if (dateStr < WEEK_SCALE_START || !subject || typeof subject === 'string') return null;
  const scale = subject.escala_5x2?.[weekMonday(dateStr)];
  return scale === 'sabado' || scale === 'semana' ? scale : null;
}

/**
 * Domingo em que a pessoa trabalha (employee.sunday_shifts: { 'YYYY-MM-DD': minutos }), em turno
 * direto com 2 batidas como o sábado — ex.: 08:00–14:00 = 360. null = domingo normal, sem trabalho.
 * A Loja Sustentável tem o rodízio próprio e não usa este campo.
 */
export function getSundayShiftMinutes(subject: ScheduleSubject, dateStr: string): number | null {
  if (!subject || typeof subject === 'string' || isLojaSustentavelEmployee(subject)) return null;
  const minutes = subject.sunday_shifts?.[dateStr];
  if (typeof minutes !== 'number' || !(minutes > 0)) return null;
  return new Date(dateStr + 'T12:00:00Z').getUTCDay() === 0 ? minutes : null;
}

/**
 * Sábado das 08:00 às 14:00 (6h) para todos a partir desta data, no lugar de 08:00–12:00 (pedido de
 * 28/12/2026; o primeiro sábado trabalhado é 09/01/2027, 02/01 é folga coletiva). Vale mesmo para quem
 * tem saturday_minutes 240 no cadastro; sábados anteriores seguem a regra antiga. Não muda: aprendiz,
 * o rodízio da Loja Sustentável e quem não trabalha sábado.
 */
export const SATURDAY_6H_START = '2026-12-28';
export const SATURDAY_6H_MINUTES = 360;

/** Horas de um dia inteiro de folga (a parcial vai até 1h a menos): 8 em dia de semana; no sábado, 4 até 27/12/2026 e 6 depois */
export function getFolgaDayHours(dateStr: string): number {
  if (!isSaturday(dateStr)) return 8;
  return dateStr >= SATURDAY_6H_START ? 6 : 4;
}

/**
 * Return the expected Saturday work minutes for a given employee. From SATURDAY_6H_START on, 360 for
 * everyone but apprentices, the Loja Sustentável rotation (12h, getLojaSustentavelExpectedMinutes) and
 * whoever doesn't work Saturdays. Before it (or without a date): 360 in a week whose folga is
 * on a weekday (escala 5x2, needs the date), otherwise their
 * `saturday_minutes` when set, otherwise 360 (08:00–14:00) for the legacy list
 * and 240 (08:00–12:00) for everyone else.
 */
export function getSaturdayMinutes(subject: ScheduleSubject, dateStr?: string): number {
  const person = subject && typeof subject !== 'string' ? subject : null;
  if (dateStr && dateStr >= SATURDAY_6H_START && person?.works_saturday !== false && !isLojaSustentavelEmployee(subject)) {
    return person?.is_apprentice === true ? WORK_SCHEDULE.EXPECTED_SATURDAY_MINUTES : SATURDAY_6H_MINUTES;
  }
  if (dateStr && getWeekScale(subject, dateStr) === 'semana') return 360; // 08:00–14:00
  if (subject && typeof subject !== 'string') {
    const minutes = subject.saturday_minutes;
    if (typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0) return minutes;
  }
  const name = subjectName(subject);
  if (name && EXTENDED_SATURDAY_EMPLOYEES.has(name)) {
    return 360; // 08:00–14:00
  }
  return WORK_SCHEDULE.EXPECTED_SATURDAY_MINUTES; // 08:00–12:00
}

/** Saturday until 14:00 — these get the 13:50 exit reminder instead of the 11:50 one */
export function hasExtendedSaturday(subject: ScheduleSubject, dateStr?: string): boolean {
  return getSaturdayMinutes(subject, dateStr) > WORK_SCHEDULE.EXPECTED_SATURDAY_MINUTES;
}

/**
 * Almoço de 1h36 (antes 2h) a partir de 14/12/2026. A saída continua às 18:00, então o dia
 * de semana padrão passa de 8h (480) para 8h24 (504). Dias anteriores seguem em 480.
 * Não muda: sábado (sem almoço), aprendiz, Loja Sustentável, jornada "sem almoço" e quem tem
 * horário próprio por dia (schedule_overrides) — esses mantêm a jornada do cadastro.
 * Os times do João Antonio, do Erick Café, da Ana Clara e da Keliany têm almoço de 1h (LUNCH_1H_START, abaixo).
 */
export const LUNCH_1H36_START = '2026-12-14';
export const EXPECTED_DAILY_MINUTES_LUNCH_1H36 = 504;

/** Dia de semana padrão (com almoço): 8h até 13/12/2026, 8h24 a partir de 14/12/2026 */
export function getStandardWeekdayMinutes(dateStr: string): number {
  return dateStr >= LUNCH_1H36_START ? EXPECTED_DAILY_MINUTES_LUNCH_1H36 : WORK_SCHEDULE.EXPECTED_DAILY_MINUTES;
}

/**
 * Almoço de 1h (12:00–13:00) desde 14/12/2026 nos times do João Antonio (líder 3), do Erick Café (7),
 * da Ana Clara (9) e da Keliany (18: Loja Palmeira dos Índios e Loja Sustentável), e para os próprios
 * líderes (Erick e Ana Clara batem ponto no time do Romulo). A saída segue às 18:00, então o dia de
 * semana deles é de 9h (540). A regra segue o time: quem o RH puser num desses times pelo painel passa
 * a ter 1h de almoço; quem sair volta para 1h36. Sábado, aprendiz, o rodízio de 12h da Loja Sustentável
 * (2 batidas, sem almoço), jornada "sem almoço" e horário próprio (schedule_overrides) não mudam.
 */
export const LUNCH_1H_START = '2026-12-14';
export const LUNCH_1H_LEADER_IDS: ReadonlySet<number> = new Set([3, 7, 9, 18]);
/**
 * Cadastros de colaborador dos próprios líderes: João Antonio (1) e Keliany (129) não batem ponto;
 * Ana Clara (45) e Erick Café (46) batem
 */
export const LUNCH_1H_EMPLOYEE_IDS: ReadonlySet<number> = new Set([1, 45, 46, 129]);
/**
 * Lista de times do usuário (29/12/2026), valendo da semana de 28/12/2026 em diante: somam-se Kemilly (10),
 * Taciane (11), Mariane (12), Tomás (17), Gessica (19) e Jordelle (20), e os cadastros da Gessica (16), da
 * Jordelle (34) e do Tomás (65). Seguem com 1h36: Leidiane (6), Carlos Eduardo (5), Alberto (2) e o time do
 * Michaell (13, a Letícia Belo).
 */
export const LUNCH_1H_MORE_TEAMS_START = '2026-12-28';
export const LUNCH_1H_MORE_LEADER_IDS: ReadonlySet<number> = new Set([10, 11, 12, 17, 19, 20]);
export const LUNCH_1H_MORE_EMPLOYEE_IDS: ReadonlySet<number> = new Set([16, 34, 65]);
export const LUNCH_1H_MINUTES = 60;
export const EXPECTED_DAILY_MINUTES_LUNCH_1H = 540;

/**
 * Almoço de 1h nesse dia: a escala 5x2 da pessoa na semana decide (getWeekScale); sem escala
 * lançada, os times do João Antonio, Erick Café, Ana Clara e Keliany (e eles mesmos), desde 14/12/2026,
 * e os de LUNCH_1H_MORE_LEADER_IDS desde 28/12/2026
 */
export function hasOneHourLunch(subject: ScheduleSubject, dateStr: string): boolean {
  if (dateStr < LUNCH_1H_START || !subject || typeof subject === 'string') return false;
  const scale = getWeekScale(subject, dateStr);
  if (scale) return scale === 'semana';
  const inList = (leaders: ReadonlySet<number>, people: ReadonlySet<number>) =>
    (subject.leader_id != null && leaders.has(Number(subject.leader_id)))
    || (subject.id != null && people.has(Number(subject.id)));
  return inList(LUNCH_1H_LEADER_IDS, LUNCH_1H_EMPLOYEE_IDS)
    || (dateStr >= LUNCH_1H_MORE_TEAMS_START && inList(LUNCH_1H_MORE_LEADER_IDS, LUNCH_1H_MORE_EMPLOYEE_IDS));
}

/** Minutos de almoço do dia (lembrete de volta do almoço): 1h nos times acima, 1h36 para os demais */
export function getLunchMinutes(subject: ScheduleSubject, dateStr: string): number {
  return hasOneHourLunch(subject, dateStr) ? LUNCH_1H_MINUTES : WORK_SCHEDULE.LUNCH_DURATION_MINUTES;
}

/**
 * Get expected work minutes for a given date
 * Returns 0 for non-working days, employee-specific minutes for Saturday, and for weekdays
 * 480 (8h) until 13/12/2026 / 504 (8h24, almoço de 1h36) from 14/12/2026 — or 540 (9h, almoço
 * de 1h) in the teams of hasOneHourLunch
 */
export function getExpectedMinutes(
  dateStr: string,
  isApprentice: boolean = false,
  apprenticeMinutes: number = 240,
  employee?: ScheduleSubject,
  scheduleOverrides?: Record<string, number>,
): number {
  const sundayShift = getSundayShiftMinutes(employee, dateStr);
  if (sundayShift !== null) return sundayShift;

  if (!isWorkingDay(dateStr)) {
    return 0;
  }

  if (isSaturday(dateStr)) {
    if (isApprentice) return Math.min(apprenticeMinutes, WORK_SCHEDULE.EXPECTED_SATURDAY_MINUTES);
    return getSaturdayMinutes(employee, dateStr);
  }

  // Per-employee day-of-week override (e.g., 9h Mon-Thu, 8h Fri)
  const hasOverrides = !!scheduleOverrides && Object.keys(scheduleOverrides).length > 0;
  if (scheduleOverrides) {
    const dow = String(new Date(dateStr + 'T12:00:00Z').getUTCDay());
    if (scheduleOverrides[dow] !== undefined) return scheduleOverrides[dow];
  }

  if (isApprentice) return apprenticeMinutes;
  // Horário próprio ou sem almoço: o almoço de 1h36 (ou de 1h) não muda a jornada do cadastro
  if (hasOverrides || isNoLunchEmployee(employee)) return WORK_SCHEDULE.EXPECTED_DAILY_MINUTES;
  // Almoço de 1h com saída às 18:00 (times do João Antonio, Erick Café, Ana Clara e Keliany): 9h
  if (hasOneHourLunch(employee, dateStr)) return EXPECTED_DAILY_MINUTES_LUNCH_1H;
  return getStandardWeekdayMinutes(dateStr);
}

/** The justification whose button opens the "send your medical certificate" modal */
export const MEDICAL_CERTIFICATE_REASON = 'Atestado médico';

/** Justification options for lateness */
export const LATE_JUSTIFICATIONS = [
  MEDICAL_CERTIFICATE_REASON,
  'Ajuste de horas',
  'Compensação de horas',
  'Esquecimento',
  'Máquina de ponto indisponível',
] as const;

/** Justification options for overtime */
export const OVERTIME_JUSTIFICATIONS = [
  'Estava em reunião',
  'Inventário',
  'Troca de vitrine',
  'Ação de vendas',
  'Gestor ordenou sair mais tarde',
] as const;

export type LateJustification = typeof LATE_JUSTIFICATIONS[number];
export type OvertimeJustification = typeof OVERTIME_JUSTIFICATIONS[number];
export type Justification = LateJustification | OvertimeJustification;

/** Hour classification */
export type HourClassification = 'normal' | 'late' | 'overtime';

/** Classifications set by manager via Slack buttons (absence decisions, not hour anomalies) */
export const ABSENCE_CLASSIFICATIONS = [
  'folga', 'falta', 'aparelho_danificado', 'atestado_medico', 'outros', 'sem_registro',
] as const;

/** Avisos do Slack desligados de 18/12 a 29/12/2026: ao religar, o usuário pediu só de 28/12 em diante */
export const ALERTS_FROM = '2026-12-28';
