// Regras do calendário de folgas (escala 5x2): só cálculo, sem React.
//
// Escala 5x2 = 2 folgas por semana (de segunda a domingo).
// Contam nas 2: o domingo (e os dias que o cadastro já dá de folga), a folga marcada do
// dia todo, a folga coletiva (02/01) e, na semana do Natal, a folga de 08/12 (WEEK_FOLGA_CREDITS).
// Feriado em dia de trabalho NÃO gasta folga: é descanso a mais. Mas a folga que cai num
// feriado é gasta: conta como 1 das 2 e não volta em outro dia.
// Folga de compensação de horas (banco de horas) e folga parcial não entram nas 2.
import type { CalendarHoliday, Folga, FolgaCalendar } from '@/lib/api';

/** Semanas completas de seg a dom: da semana de 01/12/2026 à de 31/12/2027 */
export const DATA_FROM = '2026-11-30';
export const DATA_TO = '2028-01-02';
/** Meses mostrados: dez/2026 + os 12 meses de 2027 */
export const MONTHS: { year: number; month: number }[] = [
  { year: 2026, month: 11 },
  ...Array.from({ length: 12 }, (_, month) => ({ year: 2027, month })),
];
export const ESCALA_START = '2026-12-14';
/**
 * Enquanto a escala 5x2 não é aprovada, o calendário é só simulação: o gestor clica e monta as
 * folgas para ver como fica, mas nada é salvo daqui (folga de verdade continua na aba Folgas).
 * Depois da aprovação, troque para false: o botão Salvar volta a gravar as folgas.
 */
export const CALENDARIO_EM_SIMULACAO = true;
/**
 * Até 03/01/2027 o domingo é folga obrigatória. Depois, preferencial: para quem trabalha de
 * segunda a sábado, o domingo conta como folga, a não ser que a pessoa tenha 2 folgas em
 * outros dias da semana; aí ela trabalha no domingo.
 */
export const SUNDAY_MANDATORY_UNTIL = '2027-01-03';
export const FOLGAS_POR_SEMANA = 2;
/** Primeira e última segunda-feira da escala da semana */
export const FIRST_MONDAY = '2026-11-30';
export const LAST_MONDAY = '2027-12-27';

export const MONTH_NAMES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
export const WEEKDAY_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
export const WEEKDAY_LONG = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];
/** Semana começando na segunda (0 = domingo) */
export const MONDAY_FIRST = [1, 2, 3, 4, 5, 6, 0];
export const HOLIDAY_TYPE_LABEL: Record<CalendarHoliday['type'], string> = {
  national: 'Nacional', state: 'Estadual', municipal: 'Municipal', company: 'Empresa',
};

export type TeamMember = FolgaCalendar['team'][number];

// ─── Datas (sempre texto AAAA-MM-DD, sem fuso) ─────────────────

export function isoDate(year: number, month: number, day: number): string {
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
export function weekdayOf(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function monthDates(year: number, month: number): string[] {
  const total = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Array.from({ length: total }, (_, i) => isoDate(year, month, i + 1));
}
/** Segunda-feira da semana (semana de seg a dom) */
export function mondayOf(date: string): string {
  const wd = weekdayOf(date);
  return addDays(date, wd === 0 ? -6 : 1 - wd);
}
export function clampMonday(monday: string): string {
  return monday < FIRST_MONDAY ? FIRST_MONDAY : monday > LAST_MONDAY ? LAST_MONDAY : monday;
}
export function weekDates(monday: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}
/** Segundas-feiras das semanas que tocam o mês (linhas da grade do mês) */
export function monthMondays(year: number, month: number): string[] {
  const dates = monthDates(year, month);
  const mondays: string[] = [];
  for (let m = mondayOf(dates[0]); m <= dates[dates.length - 1]; m = addDays(m, 7)) mondays.push(m);
  return mondays;
}
export function monthIndexOf(date: string): number {
  const i = MONTHS.findIndex(m => isoDate(m.year, m.month, 1).slice(0, 7) === date.slice(0, 7));
  return i >= 0 ? i : date < isoDate(MONTHS[0].year, MONTHS[0].month, 1) ? 0 : MONTHS.length - 1;
}
export function shortDate(date: string): string {
  const [, m, d] = date.split('-');
  return `${d}/${m}`;
}
/** "qua 16/12" */
export function dayLabel(date: string): string {
  return `${WEEKDAY_SHORT[weekdayOf(date)].toLowerCase()} ${shortDate(date)}`;
}
export function longDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return `${WEEKDAY_LONG[weekdayOf(date)]}, ${d} de ${MONTH_NAMES[m - 1].toLowerCase()} de ${y}`;
}
export function weekLabel(monday: string): string {
  const sunday = addDays(monday, 6);
  return `${shortDate(monday)} a ${shortDate(sunday)}/${sunday.slice(0, 4)}`;
}
export function firstName(name: string): string {
  return name.split(' ')[0];
}
/** "Ana Maria Souza" → "Ana S." (para colunas estreitas) */
export function shortName(name: string): string {
  const parts = name.trim().split(/\s+/);
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : parts[0];
}

/**
 * Folga de compensação de horas (banco de horas): a marcação nova (is_compensation) ou,
 * nas folgas antigas, sem a marcação, a observação "compensação…" que os gestores usavam
 */
export function isCompensationFolga(f: Folga): boolean {
  if (typeof f.is_compensation === 'boolean') return f.is_compensation;
  return /compensa/i.test(f.notes ?? '');
}

// ─── Situação de cada pessoa em cada dia ───────────────────────

/** Folga escolhida na tela, ainda não salva */
export interface PlannedFolga {
  employee_id: number;
  date: string;
  compensation: boolean;
}

/** O que o clique num dia marca */
export type ClickMode = 'folga' | 'compensation';

export type DayKind =
  | 'not_admitted'      // antes da admissão
  | 'vacation'          // férias
  | 'collective'        // folga coletiva (02/01): conta como 1 das 2
  | 'weekly_off'        // domingo, sábado sem trabalho, folga fixa do cadastro: conta
  | 'sunday_pref'       // a partir de jan/2027: domingo preferencial, conta se a pessoa não tiver 2 folgas em outros dias
  | 'sunday_work'       // a partir de jan/2027: domingo de trabalho (a pessoa tem 2 folgas em outros dias)
  | 'folga'             // folga do dia todo (salva ou nova): conta, menos a de compensação
  | 'partial'           // folga parcial (horas): não é dia de folga
  | 'holiday'           // feriado em dia de trabalho: descanso a mais, não gasta folga
  | 'blocked'           // 26/12 e 28 a 31/12: todos trabalham
  | 'compensation_only' // só folga de compensação (nenhum dia usa hoje)
  | 'work';             // dia de trabalho

export interface PersonDay {
  date: string;
  kind: DayKind;
  /** Texto curto da célula */
  label: string;
  /** Segunda linha da célula (opcional) */
  sub?: string;
  /** Explicação (dica ao passar o mouse) */
  detail: string;
  /** Conta como uma das 2 folgas da semana */
  countsAsOff: boolean;
  /** Não trabalha nesse dia (folga, feriado, férias...) */
  resting: boolean;
  /** Feriado que vale para a pessoa nesse dia (a folga pode ter caído nele) */
  holiday?: CalendarHoliday;
  folga?: Folga;
  planned?: PlannedFolga;
  /** Folga de compensação de horas */
  compensation?: boolean;
}

export type WeekStatus =
  | 'pre'          // semana antes da escala 5x2
  | 'not_employed' // ainda não tinha entrado
  | 'vacation'     // férias na semana: não precisa de folga marcada
  | 'partial_week' // entrou no meio da semana
  | 'missing'      // faltam folgas
  | 'ok'           // 2 folgas
  | 'over';        // mais de 2 folgas

/** Folga tirada antes, que conta numa semana da escala (ex.: 08/12 na semana do Natal) */
export interface WeekCredit {
  date: string;
  label: string;
}

/**
 * 08/12/2026 todo mundo folgou, e essa folga conta como 1 das 2 da semana do Natal (21 a 27/12):
 * a outra é o domingo 27, o Natal (25) é feriado e no sábado 26 todos trabalham.
 * Chave = segunda-feira da semana.
 */
export const WEEK_FOLGA_CREDITS: Readonly<Record<string, WeekCredit>> = {
  '2026-12-21': { date: '2026-12-08', label: 'Folga de 08/12' },
};

export interface WeekCount {
  monday: string;
  days: PersonDay[];
  status: WeekStatus;
  /** Dias que contam nas 2 folgas */
  offDays: PersonDay[];
  /** Folga tirada antes que conta nesta semana (08/12 na semana do Natal) */
  credit?: WeekCredit;
  /** Total que conta nas 2: offDays + a folga tirada antes */
  offCount: number;
  /** Descanso a mais: feriado em dia de trabalho e folga de compensação */
  extraRest: PersonDay[];
  missing: number;
  over: number;
}

export type CellAction =
  | { kind: 'none'; reason: string }   // não dá para marcar
  | { kind: 'info' }                   // folga já salva: mostra os detalhes
  | { kind: 'unplan' }                 // folga nova: o clique desfaz
  | { kind: 'plan'; compensation: boolean; onHoliday: boolean };

export type TeamDayKind = 'blocked' | 'collective' | 'holiday' | 'municipal' | 'compensation_only' | null;

function key(id: number, date: string): string {
  return `${id}|${date}`;
}

export class CalendarModel {
  private holidaysByDate = new Map<string, CalendarHoliday[]>();
  private folgaByKey = new Map<string, Folga>();
  private folgasByDate = new Map<string, Folga[]>();
  private plannedByKey = new Map<string, PlannedFolga>();
  private dayCache = new Map<string, PersonDay>();
  private weekCache = new Map<string, WeekCount>();

  constructor(readonly data: FolgaCalendar, folgas: Folga[], readonly planned: PlannedFolga[] = []) {
    for (const h of data.holidays) {
      // 02/01: o feriado "da empresa" só existe para não sair aviso de falta; aqui é folga coletiva
      if (h.type === 'company' && data.rules[h.date] === 'collective') continue;
      this.holidaysByDate.set(h.date, [...(this.holidaysByDate.get(h.date) ?? []), h]);
    }
    const teamIds = new Set(data.team.map(m => m.id));
    for (const f of folgas) {
      if (!teamIds.has(f.employee_id)) continue;
      this.folgaByKey.set(key(f.employee_id, f.date), f);
      this.folgasByDate.set(f.date, [...(this.folgasByDate.get(f.date) ?? []), f]);
    }
    for (const p of planned) this.plannedByKey.set(key(p.employee_id, p.date), p);
  }

  get team(): TeamMember[] { return this.data.team; }
  memberName(id: number): string { return this.team.find(m => m.id === id)?.name ?? `#${id}`; }

  holidaysOn(date: string): CalendarHoliday[] { return this.holidaysByDate.get(date) ?? []; }
  everyoneHoliday(date: string): CalendarHoliday | undefined { return this.holidaysOn(date).find(h => h.type !== 'municipal'); }
  municipalHolidays(date: string): CalendarHoliday[] { return this.holidaysOn(date).filter(h => h.type === 'municipal'); }
  folgasOn(date: string): Folga[] { return this.folgasByDate.get(date) ?? []; }
  plannedOn(date: string): PlannedFolga[] { return this.planned.filter(p => p.date === date); }
  vacationsOn(date: string) { return this.data.vacations.filter(v => v.start_date <= date && v.end_date >= date); }
  note(date: string): string | undefined { return this.data.notes[date]; }
  rule(date: string) { return this.data.rules[date]; }

  /** Feriado municipal vale para a pessoa: pela cidade (a Loja Sustentável abre) ou pela lista antiga */
  covers(h: CalendarHoliday, m: TeamMember): boolean {
    return (m.municipal_holidays && !!m.city && !!h.cities?.includes(m.city)) || !!h.employee_ids?.includes(m.id);
  }

  /** Feriado que vale para a pessoa nesse dia (de todos ou da cidade dela) */
  holidayFor(m: TeamMember, date: string): CalendarHoliday | undefined {
    return this.everyoneHoliday(date) ?? this.municipalHolidays(date).find(h => this.covers(h, m));
  }

  /** Cor do dia para a equipe toda (mês e ano) */
  teamDayKind(date: string): TeamDayKind {
    const rule = this.rule(date);
    if (rule === 'blocked') return 'blocked';
    if (rule === 'collective') return 'collective';
    if (this.everyoneHoliday(date)) return 'holiday';
    if (this.municipalHolidays(date).length > 0) return 'municipal';
    if (rule === 'compensation_only') return 'compensation_only';
    return null;
  }

  personDay(m: TeamMember, date: string): PersonDay {
    const cacheKey = key(m.id, date);
    const cached = this.dayCache.get(cacheKey);
    if (cached) return cached;
    const day = this.computeDay(m, date);
    this.dayCache.set(cacheKey, day);
    return day;
  }

  private computeDay(m: TeamMember, date: string): PersonDay {
    const base = { date, countsAsOff: false, resting: false };
    if (m.admission_date && date < m.admission_date) {
      return { ...base, kind: 'not_admitted', label: '—', detail: `Ainda não tinha entrado (admissão em ${shortDate(m.admission_date)})` };
    }
    if (this.data.vacations.some(v => v.employee_id === m.id && v.start_date <= date && v.end_date >= date)) {
      return { ...base, kind: 'vacation', label: 'Férias', resting: true, detail: 'De férias' };
    }
    const holiday = this.holidayFor(m, date);
    const rule = this.rule(date);
    const spent = holiday ? `. Caiu no feriado (${holiday.name}): a folga é gasta e não volta em outro dia` : '';

    if (rule === 'collective') {
      return {
        ...base, kind: 'collective', label: 'Coletiva', sub: holiday ? 'no feriado' : undefined,
        countsAsOff: true, resting: true, holiday,
        detail: holiday
          ? `Folga coletiva no ${holiday.name}: a folga de todos caiu no feriado, então conta como 1 das 2 da semana`
          : 'Folga coletiva: conta como 1 das 2 folgas da semana',
      };
    }

    const wd = weekdayOf(date);
    // A partir de jan/2027, para quem trabalha de segunda a sábado, o domingo é preferencial (não fixo)
    const preferredSunday = wd === 0 && date > SUNDAY_MANDATORY_UNTIL
      && m.off_weekdays.length === 1 && m.off_weekdays[0] === 0;
    if (m.off_weekdays.includes(wd) && !preferredSunday) {
      const mandatory = wd === 0 && date >= ESCALA_START && date <= SUNDAY_MANDATORY_UNTIL;
      const label = wd === 0 ? 'Domingo' : wd === 6 ? 'Sem sábado' : 'Folga fixa';
      const why = mandatory ? 'Domingo: folga obrigatória até 03/01, uma das 2 da semana'
        : wd === 0 ? 'Domingo: uma das 2 folgas da semana'
        : wd === 6 ? 'Não trabalha aos sábados (cadastro): uma das 2 folgas da semana'
        : 'Folga fixa do cadastro: uma das 2 folgas da semana';
      return {
        ...base, kind: 'weekly_off', label, sub: holiday ? 'no feriado' : mandatory ? 'obrigatória' : undefined,
        countsAsOff: true, resting: true, holiday, detail: why + spent,
      };
    }

    const folga = this.folgaByKey.get(key(m.id, date));
    const planned = folga ? undefined : this.plannedByKey.get(key(m.id, date));
    if (folga?.type === 'integral' || planned) {
      const compensation = folga ? isCompensationFolga(folga) : !!planned?.compensation;
      const what = planned ? 'Folga nova (ainda não salva)' : 'Folga marcada';
      const notes = folga?.notes ? ` · ${folga.notes}` : '';
      if (compensation) {
        return {
          ...base, kind: 'folga', label: 'Compens.', sub: planned ? 'nova' : undefined,
          resting: true, compensation, folga, planned, holiday,
          detail: `${what} de compensação de horas: é a mais, não entra nas 2 da semana${notes}`,
        };
      }
      return {
        ...base, kind: 'folga', label: 'Folga',
        sub: planned ? (holiday ? 'nova · feriado' : 'nova') : holiday ? 'no feriado' : undefined,
        countsAsOff: true, resting: true, compensation, folga, planned, holiday,
        detail: `${what}: uma das 2 folgas da semana${spent}${notes}`,
      };
    }
    if (folga) {
      return {
        ...base, kind: 'partial', label: `${folga.hours_off}h`, sub: 'parcial', folga,
        detail: `Folga parcial de ${folga.hours_off}h: não conta como dia de folga${folga.notes ? ` · ${folga.notes}` : ''}`,
      };
    }
    if (preferredSunday) {
      // Conta como folga por enquanto; weekCount vira "trabalha" se houver 2 folgas em outros dias
      return {
        ...base, kind: 'sunday_pref', label: 'Domingo', sub: holiday ? 'no feriado' : 'preferencial',
        countsAsOff: true, resting: true, holiday,
        detail: `Domingo: folga preferencial (não obrigatória), conta como 1 das 2 da semana${spent}`,
      };
    }
    if (holiday) {
      return {
        ...base, kind: 'holiday', label: 'Feriado', sub: 'extra', resting: true, holiday,
        detail: `${holiday.name}: feriado é descanso a mais e não gasta folga`,
      };
    }
    if (rule === 'blocked') {
      // Texto do RH para o dia (26/12: a folga de 08/12 já contou; 28 a 31/12: sem folga)
      return { ...base, kind: 'blocked', label: 'Trabalha', detail: this.note(date) ?? 'Todos trabalham: sem folga' };
    }
    if (rule === 'compensation_only') {
      return { ...base, kind: 'compensation_only', label: '', sub: 'só comp.', detail: this.note(date) ?? 'Só folga de compensação de horas' };
    }
    // Feriado de uma cidade que não vale para a pessoa: explica por quê
    const other = this.municipalHolidays(date)[0];
    const otherWhy = other
      ? `. ${other.name} não vale para ${firstName(m.name)}: ${
        !m.municipal_holidays ? 'a Loja Sustentável abre no feriado municipal'
          : m.city ? `a cidade dela é ${m.city}`
          : 'a cidade ainda não foi definida pelo RH'}`
      : '';
    return { ...base, kind: 'work', label: '', detail: `Dia de trabalho${otherWhy}` };
  }

  weekCount(m: TeamMember, monday: string): WeekCount {
    const cacheKey = key(m.id, monday);
    const cached = this.weekCache.get(cacheKey);
    if (cached) return cached;
    const raw = weekDates(monday).map(d => this.personDay(m, d));
    // A folga coletiva ocupa a vaga de folga de quem ainda não tem as 2 fixas do cadastro.
    // Quem já folga sábado e domingo (cadastro) e pega o Natal numa sexta: o Natal é descanso a mais.
    let room = Math.max(0, FOLGAS_POR_SEMANA - raw.filter(d => d.kind === 'weekly_off').length);
    // Folga tirada antes (08/12 na semana do Natal): ocupa uma vaga de quem já trabalhava naquele dia.
    // Quem não trabalha aos sábados já tem sábado e domingo: não precisa dela.
    const creditDef = WEEK_FOLGA_CREDITS[monday];
    const credit = creditDef && room > 0 && (!m.admission_date || m.admission_date <= creditDef.date) ? creditDef : undefined;
    if (credit) room--;
    const withCollective = raw.map((d): PersonDay => {
      if (d.kind !== 'collective') return d;
      if (room > 0) {
        room--;
        return d;
      }
      return {
        ...d, countsAsOff: false, sub: 'extra',
        detail: `${d.holiday ? `${d.holiday.name}, ` : ''}folga coletiva: ${firstName(m.name)} já tem as 2 folgas fixas na semana, então este dia é descanso a mais`,
      };
    });
    // Domingo preferencial (a partir de jan/2027): fica com a vaga que sobrar depois das folgas
    // marcadas. Quem tem 2 folgas em outros dias trabalha no domingo.
    room = Math.max(0, room - withCollective.filter(d => d.kind === 'folga' && d.countsAsOff).length);
    const otherOff = withCollective
      .filter(d => d.countsAsOff && d.kind !== 'sunday_pref')
      .map(d => dayLabel(d.date))
      .join(' e ');
    const days = withCollective.map((d): PersonDay => {
      if (d.kind !== 'sunday_pref') return d;
      if (room > 0) {
        room--;
        return d;
      }
      if (d.holiday) {
        return {
          ...d, kind: 'holiday', label: 'Feriado', sub: 'extra', countsAsOff: false,
          detail: `${d.holiday.name}: ${firstName(m.name)} já tem 2 folgas na semana (${otherOff}), então o feriado é descanso a mais`,
        };
      }
      return {
        ...d, kind: 'sunday_work', label: 'Trabalha', sub: 'domingo', countsAsOff: false, resting: false,
        detail: `${firstName(m.name)} já tem 2 folgas nesta semana (${otherOff}), então trabalha no domingo: a partir de janeiro o domingo é preferencial, não obrigatório. Se também folgar no domingo, clique para marcar a folga (fica 1 a mais)`,
      };
    });
    const employed = days.filter(d => d.kind !== 'not_admitted');
    const offDays = employed.filter(d => d.countsAsOff);
    const offCount = offDays.length + (credit ? 1 : 0);
    const extraRest = employed.filter(d =>
      d.kind === 'holiday' || (d.kind === 'folga' && d.compensation) || (d.kind === 'collective' && !d.countsAsOff));
    let status: WeekStatus;
    if (addDays(monday, 6) < ESCALA_START) status = 'pre';
    else if (employed.length === 0) status = 'not_employed';
    else if (employed.some(d => d.kind === 'vacation')) status = 'vacation';
    else if (employed.length < 7) status = 'partial_week';
    else if (offCount < FOLGAS_POR_SEMANA) status = 'missing';
    else if (offCount > FOLGAS_POR_SEMANA) status = 'over';
    else status = 'ok';
    const result: WeekCount = {
      monday, days, status, offDays, credit, offCount, extraRest,
      missing: status === 'missing' ? FOLGAS_POR_SEMANA - offCount : 0,
      over: status === 'over' ? offCount - FOLGAS_POR_SEMANA : 0,
    };
    this.weekCache.set(cacheKey, result);
    return result;
  }

  /** Resumo da semana da equipe */
  teamWeek(monday: string) {
    const rows = this.team.map(member => ({ member, week: this.weekCount(member, monday) }));
    const count = (s: WeekStatus) => rows.filter(r => r.week.status === s).length;
    return {
      rows,
      is5x2: addDays(monday, 6) >= ESCALA_START,
      ok: count('ok'),
      missing: count('missing'),
      over: count('over'),
      vacation: count('vacation'),
    };
  }

  /** O dia como fica na semana (domingo preferencial e folga coletiva já resolvidos) */
  effectiveDay(m: TeamMember, date: string): PersonDay {
    return this.weekCount(m, mondayOf(date)).days.find(d => d.date === date) ?? this.personDay(m, date);
  }

  /** Domingo em que a pessoa trabalha porque tem 2 folgas em outros dias (a partir de jan/2027) */
  sundayWorkIn(m: TeamMember, monday: string): PersonDay | undefined {
    return this.weekCount(m, monday).days.find(d => d.kind === 'sunday_work');
  }

  /** Quantas pessoas trabalham e descansam no dia */
  dayStats(date: string) {
    let employed = 0;
    let resting = 0;
    for (const m of this.team) {
      const d = this.effectiveDay(m, date);
      if (d.kind === 'not_admitted') continue;
      employed++;
      if (d.resting) resting++;
    }
    return { employed, resting, working: employed - resting };
  }

  cellAction(m: TeamMember, date: string, mode: ClickMode): CellAction {
    const day = this.effectiveDay(m, date);
    switch (day.kind) {
      case 'not_admitted': return { kind: 'none', reason: day.detail };
      case 'vacation': return { kind: 'none', reason: 'De férias' };
      case 'collective': return { kind: 'none', reason: 'Folga coletiva: todos já folgam' };
      case 'weekly_off': return { kind: 'none', reason: `${day.label}: já é folga` };
      case 'sunday_pref':
        return {
          kind: 'none',
          reason: 'o domingo é a folga preferencial e já conta como 1 das 2. Para a pessoa trabalhar no domingo, marque as 2 folgas em outros dias',
        };
      case 'sunday_work': return { kind: 'plan', compensation: mode === 'compensation', onHoliday: false };
      case 'blocked': return { kind: 'none', reason: 'Todos trabalham nesse dia' };
      case 'partial': return { kind: 'info' };
      case 'folga': return day.planned ? { kind: 'unplan' } : { kind: 'info' };
      case 'holiday':
        return mode === 'compensation'
          ? { kind: 'none', reason: 'Feriado: não precisa de compensação' }
          : { kind: 'plan', compensation: false, onHoliday: true };
      case 'compensation_only': return { kind: 'plan', compensation: true, onHoliday: false };
      default: return { kind: 'plan', compensation: mode === 'compensation', onHoliday: false };
    }
  }

  /** Quem ainda falta folga na semana e pode folgar nesse dia (dia de trabalho comum) */
  missingFreeOn(date: string): number[] {
    const monday = mondayOf(date);
    return this.team
      .filter(m => this.effectiveDay(m, date).kind === 'work' && this.weekCount(m, monday).status === 'missing')
      .map(m => m.id);
  }

  /** "domingo 20/12 + folga 17/12" */
  explainOff(week: WeekCount): string {
    const parts = week.offDays.map(d => {
      const what = d.kind === 'weekly_off' || d.kind === 'sunday_pref' ? d.label.toLowerCase()
        : d.kind === 'collective' ? 'folga coletiva'
        : d.planned ? 'folga nova' : 'folga';
      return `${what} ${shortDate(d.date)}${d.holiday ? ' (no feriado)' : ''}`;
    });
    if (week.credit) parts.unshift(`${week.credit.label.toLowerCase()} (já tirada)`);
    return parts.length > 0 ? parts.join(' + ') : 'nenhuma';
  }

  /** "feriado 25/12, compensação 26/12" */
  explainExtra(week: WeekCount): string {
    return week.extraRest
      .map(d => `${d.kind === 'folga' ? 'compensação' : d.kind === 'collective' ? 'folga coletiva' : 'feriado'} ${shortDate(d.date)}`)
      .join(', ');
  }
}
