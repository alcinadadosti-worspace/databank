import {
  cityOptionsFor, employeeCity, getHolidayCoverage, isHoliday, isWorkingDayForEmployee, getFolgaCalendar,
  resolveUnitName, UNIT_OPTIONS_BY_LEADER,
} from '../../models/queries';
import {
  UNIT_CITIES, CITIES, folgaBlockedReason, staticHolidayName, FOLGA_DAY_RULES, FOLGA_RULE_SKIP_REASON,
} from '../../config/constants';

// Municipal holidays by city (Dec/2026 model) next to an old-style list on the same date
const mockHolidays = [
  { id: 1, date: '2026-10-07', name: 'Padroeira de Penedo', type: 'municipal', recurring: true, cities: ['Penedo'] },
  { id: 2, date: '2026-06-24', name: 'Dia do Comerciário- Palmeira', type: 'municipal', recurring: true, cities: ['Palmeira dos Índios'] },
  { id: 3, date: '2026-06-29', name: 'Dia do Comerciário- Penedo', type: 'municipal', recurring: true, employee_ids: [6] },
  { id: 4, date: '2026-06-29', name: 'Feriado de Penedo', type: 'municipal', recurring: true, cities: ['Penedo'] },
  { id: 5, date: '2026-12-25', name: 'Natal', type: 'national', recurring: true },
  { id: 6, date: '2026-11-20', name: 'Conciência Negra', type: 'national', recurring: true },
  { id: 7, date: '2027-01-02', name: 'Folga coletiva (escala 5x2)', type: 'company', recurring: false },
  { id: 8, date: '2026-05-16', name: 'Emancipação de Coruripe', type: 'municipal', recurring: true, cities: ['Coruripe'] },
];

const mockEmployees = [
  { id: 1, name: 'Ana Penedo', leader_id: 12 },                                   // Loja Penedo
  { id: 2, name: 'Bia Nova', leader_id: 12, admission_date: '2026-12-07' },       // hired after the holidays were registered
  { id: 3, name: 'Caio Palmeira', leader_id: 20 },                                // Salão de vendas Palmeira
  { id: 4, name: 'Duda TI', leader_id: 5, city: 'Penedo' },                       // Dados TI: two cities, RH set Penedo
  { id: 5, name: 'Edu TI', leader_id: 5 },                                        // Dados TI without a city
  { id: 6, name: 'Fabi Coruripe', leader_id: 11, unit_name: 'Loja Coruripe' },
  { id: 7, name: 'Gil Transferido', leader_id: 12, city: 'Palmeira dos Índios' }, // old city left over from a transfer
  { id: 8, name: 'Hugo Sem Card', leader_id: 99, city: 'Coruripe' },
  { id: 9, name: 'Iris Sem Nada', leader_id: 99 },
  { id: 10, name: 'Julia Sustentavel', leader_id: 18, unit_name: 'Loja Sustentável Palmeira' }, // opens on municipal holidays
  { id: 11, name: 'Lara Loja Palmeira', leader_id: 18, unit_name: 'Loja Palmeira dos Indios' },
];

const mockLeaders = [12, 20, 5, 11, 18, 99].map(id => ({ id, name: `Gestor ${id}`, slack_id: null }));

const mockVacations = [
  { id: 1, employee_id: 1, start_date: '2027-01-10', end_date: '2027-02-08', days: 30 },
  { id: 2, employee_id: 3, start_date: '2027-03-01', end_date: '2027-03-30', days: 30 }, // another team
  { id: 3, employee_id: 2, start_date: '2026-01-05', end_date: '2026-02-03', days: 30 }, // already over
];

jest.mock('../../models/database', () => {
  const rows = (name: string): any[] => (({
    holidays: mockHolidays, employees: mockEmployees, leaders: mockLeaders, vacations: mockVacations,
  } as Record<string, any[]>)[name] ?? []);
  const snap = (list: any[]) => ({ docs: list.map(r => ({ id: String(r.id), data: () => r })) });
  return {
    COLLECTIONS: { HOLIDAYS: 'holidays', EMPLOYEES: 'employees', LEADERS: 'leaders', VACATIONS: 'vacations' },
    getNextId: jest.fn(),
    getDb: () => ({
      collection: (name: string) => ({
        orderBy: () => ({ get: async () => snap(rows(name)) }),
        where: (field: string, op: string, value: unknown) => ({
          get: async () => snap(rows(name).filter(r => (op === '>=' ? r[field] >= (value as string) : r[field] === value))),
        }),
      }),
    }),
  };
});

const byId = (id: number) => mockEmployees.find(e => e.id === id)! as any;

describe('cidade de cada pessoa', () => {
  it('every card of the app has its city', () => {
    const cards = new Set<string>([...Object.values(UNIT_OPTIONS_BY_LEADER).flat(), 'Inteligência Comercial']);
    for (const leaderId of [2, 3, 5, 7, 9, 12, 13, 17, 19, 20]) {
      const card = resolveUnitName({ name: '', leader_id: leaderId });
      expect(card).not.toBeNull();
      cards.add(card!);
    }
    for (const card of cards) {
      expect(UNIT_CITIES[card]?.length).toBeGreaterThan(0);
      for (const city of UNIT_CITIES[card]) expect(CITIES).toContain(city);
    }
  });

  it('one-city card: the card decides; two cities: the registration', () => {
    expect(employeeCity(byId(1))).toBe('Penedo');
    expect(employeeCity(byId(3))).toBe('Palmeira dos Índios');
    expect(employeeCity(byId(6))).toBe('Coruripe');
    expect(cityOptionsFor(byId(4))).toEqual(['Palmeira dos Índios', 'Penedo']);
    expect(employeeCity(byId(4))).toBe('Penedo');
    expect(employeeCity(byId(5))).toBeNull();
  });

  it("a city that isn't the card's (after a transfer) doesn't count", () => {
    expect(employeeCity(byId(7))).toBe('Penedo');
  });

  it('no card: only the registration, if it is a known city', () => {
    expect(employeeCity(byId(8))).toBe('Coruripe');
    expect(employeeCity(byId(9))).toBeNull();
    expect(employeeCity({ name: 'X', leader_id: 99, city: 'Maceió' })).toBeNull();
  });
});

describe('feriado municipal por cidade', () => {
  it("covers whoever works in the city, new hires included, and isn't for everyone", async () => {
    const c = await getHolidayCoverage('2027-10-07');
    expect(c.everyone).toBe(false);
    expect([...c.employeeIds].sort()).toEqual([1, 2, 4, 7]);
    expect(await isHoliday('2027-10-07')).toBe(false);
  });

  it("the Loja Sustentável opens on its city's holiday; the other Palmeira store closes", async () => {
    const c = await getHolidayCoverage('2027-06-24');
    expect([...c.employeeIds].sort((a, b) => a - b)).toEqual([3, 11]);
    expect(await isWorkingDayForEmployee('2027-06-24', byId(10))).toBe(true);
    expect(employeeCity(byId(10))).toBe('Palmeira dos Índios');
  });

  it('the old list and the city holiday on the same date add up', async () => {
    expect([...(await getHolidayCoverage('2027-06-29')).employeeIds].sort()).toEqual([1, 2, 4, 6, 7]);
  });

  it('is a day off only for those people', async () => {
    expect(await isWorkingDayForEmployee('2027-10-07', byId(1))).toBe(false);
    expect(await isWorkingDayForEmployee('2027-10-07', byId(4))).toBe(false);
    expect(await isWorkingDayForEmployee('2027-10-07', byId(3))).toBe(true);
    expect(await isWorkingDayForEmployee('2027-10-07', byId(5))).toBe(true); // RH hasn't set the city
  });
});

describe('calendário do gestor', () => {
  it("shows everyone's holidays once, the team's city ones, the 5x2 notes and the team's vacations", async () => {
    const cal = await getFolgaCalendar(12, '2026-12-01', '2027-12-31');
    expect(cal.cities).toEqual(['Penedo']);

    const on = (date: string) => cal.holidays.filter(h => h.date === date);
    expect(on('2026-12-25')).toEqual([{ date: '2026-12-25', name: 'Natal', type: 'national' }]); // panel + static list
    expect(on('2027-12-25')).toHaveLength(1);
    expect(on('2027-01-01')[0].name).toBe('Confraternização Universal');
    expect(on('2027-01-02')[0]).toEqual({ date: '2027-01-02', name: 'Folga coletiva (escala 5x2)', type: 'company' });
    expect(on('2027-02-08')[0].name).toBe('Carnaval');
    expect(on('2027-11-20')[0].name).toBe('Conciência Negra');
    expect(on('2027-10-07')).toEqual([{ date: '2027-10-07', name: 'Padroeira de Penedo', type: 'municipal', cities: ['Penedo'] }]);
    expect(on('2027-06-29').map(h => h.name)).toEqual(['Feriado de Penedo']); // the old list has no one of this team
    expect(on('2027-06-24')).toEqual([]); // Palmeira
    expect(on('2027-05-16')).toEqual([]); // Coruripe
    expect(cal.holidays.every(h => h.date >= '2026-12-01' && h.date <= '2027-12-31')).toBe(true);

    expect(cal.notes['2026-12-14']).toBe('Início da escala 5x2');
    expect(cal.notes['2026-12-21']).toMatch(/folga de 08\/12 conta como 1 das 2/);
    expect(cal.notes['2026-12-25']).toMatch(/Natal: feriado, descanso a mais \(não é folga\)/);
    expect(cal.notes['2026-12-26']).toMatch(/Todos trabalham: a folga de 08\/12 já contou/);
    expect(cal.notes['2027-01-01']).toMatch(/Feriado: descanso a mais \(não é folga\)/);
    expect(cal.notes['2027-01-04']).toMatch(/domingo é folga preferencial/);
    expect(cal.rules).toEqual({
      '2026-12-26': 'blocked',
      '2026-12-28': 'blocked', '2026-12-29': 'blocked', '2026-12-30': 'blocked', '2026-12-31': 'blocked',
      '2027-01-02': 'collective',
    });
    expect(cal.vacations).toEqual([
      { employee_id: 1, employee_name: 'Ana Penedo', start_date: '2027-01-10', end_date: '2027-02-08' },
    ]);
    expect(cal.team).toEqual([
      { id: 1, name: 'Ana Penedo', city: 'Penedo', off_weekdays: [0], admission_date: null, municipal_holidays: true },
      { id: 2, name: 'Bia Nova', city: 'Penedo', off_weekdays: [0], admission_date: '2026-12-07', municipal_holidays: true },
      { id: 7, name: 'Gil Transferido', city: 'Penedo', off_weekdays: [0], admission_date: null, municipal_holidays: true },
    ]);
  });

  it('two-city team: the city each person has, both while the RH has not set it', async () => {
    const cal = await getFolgaCalendar(5, '2027-01-01', '2027-12-31');
    expect(cal.cities).toEqual(['Palmeira dos Índios', 'Penedo']);
    expect(cal.holidays.some(h => h.date === '2027-06-24')).toBe(true);
    expect(cal.holidays.some(h => h.date === '2027-10-07')).toBe(true);
    expect(cal.rules).toEqual({ '2027-01-02': 'collective' }); // only the rules inside the range
  });

  it("the Loja Sustentável team still sees its city's holidays, flagged as working them", async () => {
    const cal = await getFolgaCalendar(18, '2027-01-01', '2027-12-31');
    expect(cal.cities).toEqual(['Palmeira dos Índios']);
    expect(cal.holidays.some(h => h.date === '2027-06-24')).toBe(true);
    expect(cal.team.map(m => [m.id, m.municipal_holidays])).toEqual([[10, false], [11, true]]);
  });

  it('an old-style list shows up for the team of someone on it', async () => {
    const cal = await getFolgaCalendar(11, '2027-01-01', '2027-12-31');
    expect(cal.cities).toEqual(['Coruripe']);
    expect(cal.holidays.filter(h => h.date === '2027-06-29')).toEqual([
      { date: '2027-06-29', name: 'Dia do Comerciário- Penedo', type: 'municipal', employee_ids: [6] },
    ]);
    expect(cal.holidays.some(h => h.date === '2027-05-16')).toBe(true);
  });
});

describe('regras de folga de dezembro/2026 (escala 5x2)', () => {
  it('28 to 31/12: no folga at all', () => {
    for (const date of ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31']) {
      expect(folgaBlockedReason(date, false)).toMatch(/todos trabalham/);
      expect(folgaBlockedReason(date, true)).toMatch(/todos trabalham/);
    }
  });

  it('26/12: everyone works (the 08/12 day off already counted), not even compensation', () => {
    expect(folgaBlockedReason('2026-12-26', false)).toMatch(/todos trabalham/);
    expect(folgaBlockedReason('2026-12-26', true)).toMatch(/todos trabalham/);
  });

  it('25/12 and 01/01 are holidays, not folga coletiva: a folga there is allowed (and spent)', () => {
    expect(FOLGA_DAY_RULES['2026-12-25']).toBeUndefined();
    expect(FOLGA_DAY_RULES['2027-01-01']).toBeUndefined();
    expect(folgaBlockedReason('2026-12-25', false)).toBeNull();
  });

  it('02/01: everyone is already off (folga coletiva), no folga of one person', () => {
    expect(folgaBlockedReason('2027-01-02', false)).toMatch(/folga coletiva/);
    expect(folgaBlockedReason('2027-01-02', true)).toMatch(/folga coletiva/);
  });

  it('every rule has a reason for the range of folgas', () => {
    for (const rule of Object.values(FOLGA_DAY_RULES)) {
      expect(FOLGA_RULE_SKIP_REASON[rule]).toBeTruthy();
    }
  });

  it('other days are free, holidays included (a folga that falls on one is spent)', () => {
    for (const date of ['2026-12-15', '2026-12-22', '2026-12-27', '2027-01-01', '2027-01-04', '2027-04-21', '2027-12-28']) {
      expect(folgaBlockedReason(date, false)).toBeNull();
    }
  });
});

describe('nomes dos feriados da lista fixa', () => {
  it('fixed and mobile ones, only in their year', () => {
    expect(staticHolidayName('2027-12-25')).toBe('Natal');
    expect(staticHolidayName('2027-02-09')).toBe('Carnaval');
    expect(staticHolidayName('2027-03-26')).toBe('Sexta-feira Santa');
    expect(staticHolidayName('2027-05-27')).toBe('Corpus Christi');
    expect(staticHolidayName('2027-03-27')).toBeNull();
    expect(staticHolidayName('2028-02-08')).toBeNull();
  });
});
