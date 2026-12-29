import * as queries from '../../models/queries';
import { fetchPunches } from '../../services/solides-api';
import { syncPunches } from '../../jobs/sync-punches';

jest.mock('../../services/solides-api', () => ({ fetchPunches: jest.fn() }));
jest.mock('../../slack/bot', () => ({ sendEmployeeAlert: jest.fn() }));
// The real one reads Firestore over the network: slow machines hit the 5s test timeout
jest.mock('../../services/notification-switch', () => ({ notificationsPaused: async () => false }));
jest.mock('../../models/queries', () => ({
  getEmployeesOnFolga: jest.fn(),
  getMedicalLeaveCoverage: jest.fn(),
  getEmployeesOnVacation: jest.fn(),
  getDailyRecordsByDate: jest.fn(),
  getAllEmployees: jest.fn(),
  updateEmployeeSolidesId: jest.fn(),
  isWorkingDayAsync: jest.fn(),
  getHolidayCoverage: jest.fn(),
  upsertDailyRecord: jest.fn(),
  getDailyRecord: jest.fn(),
  markAlertSent: jest.fn(),
  logAudit: jest.fn(),
}));

const q = queries as jest.Mocked<typeof queries>;
const fetchMock = fetchPunches as jest.MockedFunction<typeof fetchPunches>;
const DATE = '2026-10-13'; // Tuesday

// 08:00–12:00 and 13:00–17:00 BRT as epoch millis (UTC+3h)
const at = (hhmm: string) => Date.parse(`${DATE}T${hhmm}:00Z`) + 3 * 3600 * 1000;
function fullDay(solidesId: string) {
  return [
    { id: `${solidesId}a`, employeeId: solidesId, employeeName: '', date: DATE, dateIn: at('08:00'), dateOut: at('12:00'), type: 0, status: 'APPROVED' },
    { id: `${solidesId}b`, employeeId: solidesId, employeeName: '', date: DATE, dateIn: at('13:00'), dateOut: at('16:00'), type: 0, status: 'APPROVED' },
  ];
}

beforeEach(() => {
  jest.resetAllMocks();
  q.getEmployeesOnFolga.mockResolvedValue(new Map());
  q.getMedicalLeaveCoverage.mockResolvedValue(new Map());
  q.getEmployeesOnVacation.mockResolvedValue(new Set());
  q.isWorkingDayAsync.mockResolvedValue(true);
  q.getHolidayCoverage.mockResolvedValue({ everyone: false, employeeIds: new Set() });
  q.getAllEmployees.mockResolvedValue([
    { id: 1, name: 'Ana', solides_employee_id: 's1' },
    { id: 2, name: 'Bia', solides_employee_id: 's2' },
  ] as any);
});

it('a gestor sync only touches their own team', async () => {
  fetchMock.mockResolvedValue([...fullDay('s1'), ...fullDay('s2')]);
  q.getDailyRecordsByDate.mockResolvedValue([]);

  await syncPunches(DATE, { skipNotifications: true, employeeIds: new Set([2]) });

  expect(q.upsertDailyRecord).toHaveBeenCalledTimes(1);
  expect(q.upsertDailyRecord.mock.calls[0][0]).toBe(2);
});

it("a re-sync with the same punches keeps the gestor's decision instead of recomputing Atraso", async () => {
  fetchMock.mockResolvedValue(fullDay('s1')); // 7h worked → would be "late"
  q.getDailyRecordsByDate.mockResolvedValue([
    { id: 10, employee_id: 1, date: DATE, punch_1: '08:00', punch_2: '12:00', punch_3: '13:00', punch_4: '16:00', classification: 'ajuste', total_worked_minutes: null, difference_minutes: null, alert_sent: 0 },
  ] as any);

  await syncPunches(DATE, { skipNotifications: true });

  const call = q.upsertDailyRecord.mock.calls[0];
  expect(call[0]).toBe(1);
  expect(call[8]).toBeNull(); // classification null = keep stored 'ajuste'
});

it('new punches from Sólides (e.g. RH fixed the missing one) are recalculated even over a decision', async () => {
  fetchMock.mockResolvedValue(fullDay('s1'));
  q.getDailyRecordsByDate.mockResolvedValue([
    { id: 10, employee_id: 1, date: DATE, punch_1: '08:00', punch_2: null, punch_3: null, punch_4: null, classification: 'ajuste', total_worked_minutes: null, difference_minutes: null, alert_sent: 0 },
  ] as any);

  await syncPunches(DATE, { skipNotifications: true });

  expect(q.upsertDailyRecord.mock.calls[0][8]).toBe('late');
});

it('without a decision the computed classification is written', async () => {
  fetchMock.mockResolvedValue(fullDay('s1'));
  q.getDailyRecordsByDate.mockResolvedValue([]);

  await syncPunches(DATE, { skipNotifications: true });

  expect(q.upsertDailyRecord.mock.calls[0][8]).toBe('late');
});

it('after 21:00 BRT the automatic sync still fetches TODAY (São Paulo), not tomorrow (UTC)', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  jest.setSystemTime(new Date('2026-10-16T00:30:00Z')); // 21:30 BRT on 10/15
  try {
    fetchMock.mockResolvedValue([]);
    await syncPunches(undefined, { skipNotifications: true });
    expect(fetchMock).toHaveBeenCalledWith('2026-10-15', '2026-10-15');
  } finally {
    jest.useRealTimers();
  }
});

it('reports a Sólides failure instead of finishing as success', async () => {
  fetchMock.mockRejectedValue(new Error('Sólides API error 503'));
  await expect(syncPunches(DATE, { skipNotifications: true })).rejects.toThrow('503');
  expect(q.logAudit).toHaveBeenCalledWith('SYNC_ERROR', 'system', undefined, expect.stringContaining('503'));
});

it('a whole-day RH atestado saves the punches as atestado_medico and never alerts', async () => {
  fetchMock.mockResolvedValue(fullDay('s1')); // 7h worked → would be "late"
  q.getDailyRecordsByDate.mockResolvedValue([]);
  q.getMedicalLeaveCoverage.mockResolvedValue(new Map([[1, { fullDay: true, hoursOff: 0 }]]));

  await syncPunches(DATE); // notifications on: the alert path must not even be reached

  const call = q.upsertDailyRecord.mock.calls[0];
  expect(call[0]).toBe(1);
  expect(call[8]).toBe('atestado_medico');
  expect(q.getDailyRecord).not.toHaveBeenCalled();
});

it('a municipal holiday the employee is listed on: punches saved, no Atraso, no alert; the rest of the team works normally', async () => {
  fetchMock.mockResolvedValue([...fullDay('s1'), ...fullDay('s2')]); // 7h each → would be "late"
  q.getDailyRecordsByDate.mockResolvedValue([]);
  q.getHolidayCoverage.mockResolvedValue({ everyone: false, employeeIds: new Set([1]) });

  await syncPunches(DATE); // notifications on: the alert path must not be reached for Ana

  const byEmployee = new Map(q.upsertDailyRecord.mock.calls.map(c => [c[0], c.slice(6)]));
  expect(byEmployee.get(1)).toEqual([null, null, null]);
  expect(byEmployee.get(2)).toEqual([420, -60, 'late']);
  expect(q.getDailyRecord).not.toHaveBeenCalledWith(1, DATE);
});

it('RH atestado hours come off the expected day (7h worked + 1h atestado = normal)', async () => {
  fetchMock.mockResolvedValue(fullDay('s1'));
  q.getDailyRecordsByDate.mockResolvedValue([]);
  q.getMedicalLeaveCoverage.mockResolvedValue(new Map([[1, { fullDay: false, hoursOff: 1 }]]));

  await syncPunches(DATE, { skipNotifications: true });

  expect(q.upsertDailyRecord.mock.calls[0].slice(6)).toEqual([420, 0, 'normal']);
});

it('a 4h atestado: the morning alone is the whole day (normal); with 1h off it waits for the afternoon', async () => {
  const morning = [{ id: 's1a', employeeId: 's1', employeeName: '', date: DATE, dateIn: at('08:00'), dateOut: at('12:00'), type: 0, status: 'APPROVED' }];
  fetchMock.mockResolvedValue(morning);
  q.getDailyRecordsByDate.mockResolvedValue([]);

  q.getMedicalLeaveCoverage.mockResolvedValue(new Map([[1, { fullDay: false, hoursOff: 4 }]]));
  await syncPunches(DATE, { skipNotifications: true });
  expect(q.upsertDailyRecord.mock.calls[0].slice(6)).toEqual([240, 0, 'normal']);

  q.upsertDailyRecord.mockClear();
  q.getMedicalLeaveCoverage.mockResolvedValue(new Map([[1, { fullDay: false, hoursOff: 1 }]]));
  await syncPunches(DATE, { skipNotifications: true });
  expect(q.upsertDailyRecord.mock.calls[0].slice(6)).toEqual([null, null, null]); // not "Atraso" at lunch time
});

it('on vacation: punches saved as férias, never an alert', async () => {
  fetchMock.mockResolvedValue(fullDay('s1'));
  q.getDailyRecordsByDate.mockResolvedValue([]);
  q.getEmployeesOnVacation.mockResolvedValue(new Set([1]));
  await syncPunches(DATE);
  expect(q.upsertDailyRecord.mock.calls[0].slice(6)).toEqual([null, null, 'ferias']);
  expect(q.getDailyRecord).not.toHaveBeenCalled();
});

describe('days still in progress', () => {
  const SATURDAY = '2027-01-09';
  function pairs(date: string, ...times: [string, string | null][]) {
    const ms = (t: string) => Date.parse(`${date}T${t}:00Z`) + 3 * 3600 * 1000;
    return times.map(([a, b], i) => ({ id: `p${i}`, employeeId: 's1', employeeName: '', date, dateIn: ms(a), dateOut: b ? ms(b) : null, type: 0, status: 'APPROVED' })) as any;
  }
  async function run(date: string, nowBrt: string, ...times: [string, string | null][]) {
    jest.setSystemTime(new Date(Date.parse(`${date}T${nowBrt}:00Z`) + 3 * 3600 * 1000));
    fetchMock.mockResolvedValue(pairs(date, ...times));
    q.getDailyRecordsByDate.mockResolvedValue([]);
    await syncPunches(date, { skipNotifications: true });
    return q.upsertDailyRecord.mock.calls[0].slice(2, 9);
  }
  beforeEach(() => { jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] }); });
  afterEach(() => jest.useRealTimers());

  it('weekday: leaving mid-afternoon is only "Atraso" after 18:00', async () => {
    const day: [string, string][] = [['08:00', '12:00'], ['13:36', '15:00']];
    expect((await run(DATE, '15:05', ...day))[6]).toBeNull();
    q.upsertDailyRecord.mockClear();
    expect((await run(DATE, '18:05', ...day))[6]).toBe('late');
  });

  it('Saturday: out for the break at 12:00 waits until 15:00', async () => {
    expect((await run(SATURDAY, '12:05', ['08:00', '12:00']))[6]).toBeNull();
    q.upsertDailyRecord.mockClear();
    expect((await run(SATURDAY, '15:05', ['08:00', '12:00']))[6]).toBe('late');
  });

  it('Saturday with the break: 08:00-12:00 and 12:15-14:15 is a normal 6h day', async () => {
    expect(await run(SATURDAY, '14:20', ['08:00', '12:00'], ['12:15', '14:15']))
      .toEqual(['08:00', '12:00', '12:15', '14:15', 360, 0, 'normal']);
  });

  it('Saturday: back from the break without the exit is not calculated', async () => {
    expect((await run(SATURDAY, '20:00', ['08:00', '12:00'], ['12:15', null])).slice(4)).toEqual([null, null, null]);
  });
});

it('days before ALERTS_FROM never alert, even with notifications on', async () => {
  const { sendEmployeeAlert } = jest.requireMock('../../slack/bot');
  fetchMock.mockResolvedValue(fullDay('s1')); // October, late
  q.getDailyRecordsByDate.mockResolvedValue([]);
  await syncPunches(DATE);
  expect(q.getDailyRecord).not.toHaveBeenCalled();
  expect(sendEmployeeAlert).not.toHaveBeenCalled();
});

it('a late day from ALERTS_FROM on alerts once', async () => {
  const { sendEmployeeAlert } = jest.requireMock('../../slack/bot');
  const { env } = jest.requireActual('../../config/env');
  const token = env.SLACK_BOT_TOKEN;
  env.SLACK_BOT_TOKEN = 'xoxb-teste'; // the sender is mocked: nothing leaves
  try {
    q.getAllEmployees.mockResolvedValue([{ id: 1, name: 'Ana', solides_employee_id: 's1', slack_id: 'U1' }] as any);
    fetchMock.mockResolvedValue(fullDay('s1').map(p => ({ ...p, date: '2026-12-28' })));
    q.getDailyRecordsByDate.mockResolvedValue([]);
    q.getDailyRecord.mockResolvedValue({ id: 9, alert_sent: 0 } as any);
    await syncPunches('2026-12-28');
    expect(sendEmployeeAlert).toHaveBeenCalledTimes(1);
  } finally {
    env.SLACK_BOT_TOKEN = token;
  }
});
