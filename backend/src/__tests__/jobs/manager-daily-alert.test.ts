import * as queries from '../../models/queries';
import * as bot from '../../slack/bot';
import { syncPunches } from '../../jobs/sync-punches';
import { labelIncompletePunches, runDailyChecks, sendWeeklyManagerAlerts } from '../../jobs/manager-daily-alert';

jest.mock('../../jobs/sync-punches', () => ({ syncPunches: jest.fn() }));
jest.mock('../../slack/bot', () => ({
  sendManagerWeeklySummary: jest.fn(),
  sendManagerDailySummary: jest.fn(),
  sendNoRecordNotification: jest.fn(),
  sendMissingPunchNotification: jest.fn(),
  sendLateStartNotification: jest.fn(),
  sendLatePunchNotification: jest.fn(),
}));
jest.mock('../../models/queries', () => ({
  isWorkingDayAsync: jest.fn(),
  getAllEmployees: jest.fn(),
  getDailyRecordsByDate: jest.fn(),
  getEmployeesOnVacation: jest.fn(),
  getEmployeesOnFolga: jest.fn(),
  getMedicalLeaveCoverage: jest.fn(),
  isWorkingDayForEmployee: jest.fn(),
  updateRecordClassification: jest.fn(),
  attachJustifications: jest.fn(),
  logAudit: jest.fn(),
  getDailyRecord: jest.fn(),
  computeMissingPunchesForRecord: jest.fn(),
}));

const q = queries as jest.Mocked<typeof queries>;
const b = bot as jest.Mocked<typeof bot>;
const syncMock = syncPunches as jest.MockedFunction<typeof syncPunches>;

beforeEach(() => {
  jest.resetAllMocks();
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] }); // after ALERTS_FROM
  jest.setSystemTime(new Date('2027-01-14T15:00:00Z'));
  q.isWorkingDayAsync.mockResolvedValue(true);
  q.getAllEmployees.mockResolvedValue([]);
  q.getDailyRecordsByDate.mockResolvedValue([]);
  q.getEmployeesOnVacation.mockResolvedValue(new Set());
  q.getEmployeesOnFolga.mockResolvedValue(new Map());
  q.getMedicalLeaveCoverage.mockResolvedValue(new Map());
  q.isWorkingDayForEmployee.mockResolvedValue(true);
  q.computeMissingPunchesForRecord.mockImplementation(jest.requireActual('../../models/queries').computeMissingPunchesForRecord);
  q.attachJustifications.mockImplementation(async (records: any) => records);
});

afterEach(() => jest.useRealTimers());

function expectSkipped() {
  expect(q.getAllEmployees).not.toHaveBeenCalled();
  expect(q.getDailyRecordsByDate).not.toHaveBeenCalled();
  expect(q.logAudit).toHaveBeenCalledWith('CHECK_SKIPPED_STALE_DATA', 'system', undefined, expect.any(String));
}

it('the daily check sends nothing when the Sólides sync fails', async () => {
  syncMock.mockRejectedValue(new Error('Sólides API error 500 on /'));

  await runDailyChecks();

  expectSkipped();
  expect(b.sendMissingPunchNotification).not.toHaveBeenCalled();
  expect(b.sendNoRecordNotification).not.toHaveBeenCalled();
  expect(b.sendManagerDailySummary).not.toHaveBeenCalled();
});

it('the daily check sends nothing when Sólides returns no punches for a working day', async () => {
  syncMock.mockResolvedValue(0);

  await runDailyChecks();

  expectSkipped();
});

it('the daily check runs on fresh data, re-synced silently first', async () => {
  syncMock.mockResolvedValue(120);

  await runDailyChecks();

  expect(syncMock).toHaveBeenCalledWith(expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), { skipNotifications: true });
  expect(q.getAllEmployees).toHaveBeenCalled();
  expect(q.logAudit).not.toHaveBeenCalledWith('CHECK_SKIPPED_STALE_DATA', expect.anything(), expect.anything(), expect.anything());
});

it('the weekly summary is skipped when any day of the week fails to sync', async () => {
  syncMock.mockResolvedValueOnce(120).mockRejectedValueOnce(new Error('Sólides API error 500 on /'));

  await sendWeeklyManagerAlerts();

  expectSkipped();
  expect(b.sendManagerWeeklySummary).not.toHaveBeenCalled();
});

it('a day with no punches (e.g. unregistered holiday) does not cancel the weekly summary', async () => {
  syncMock.mockResolvedValueOnce(0).mockResolvedValue(120);
  q.getDailyRecordsByDate.mockResolvedValue([
    { id: 1, employee_id: 1, date: '2026-10-20', classification: 'late', difference_minutes: -30, leader_id: 5, leader_slack_id: 'U1', leader_name: 'Gestor' },
  ] as any);

  await sendWeeklyManagerAlerts();

  expect(q.logAudit).not.toHaveBeenCalledWith('CHECK_SKIPPED_STALE_DATA', expect.anything(), expect.anything(), expect.anything());
  expect(b.sendManagerWeeklySummary).toHaveBeenCalled();
});

describe('08:00 check with RH atestados', () => {
  // Thursday 01/14 morning: the check looks at Wednesday 01/13 (a weekday, 4 punches expected)
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    jest.setSystemTime(new Date('2027-01-14T15:00:00Z'));
    syncMock.mockResolvedValue(120);
    q.getAllEmployees.mockResolvedValue([{ id: 1, name: 'Ana', slack_id: 'U1', leader_id: 5 }] as any);
  });
  afterEach(() => jest.useRealTimers());

  const morningOnly = (classification: string | null) => [
    { id: 5, employee_id: 1, date: '2027-01-13', punch_1: '08:00', punch_2: '12:00', punch_3: null, punch_4: null, classification },
  ] as any;

  it('without an atestado, a morning-only day still asks the employee for the missing punches', async () => {
    q.getDailyRecordsByDate.mockResolvedValue(morningOnly(null));
    await runDailyChecks();
    expect(b.sendMissingPunchNotification).toHaveBeenCalled();
  });

  it('a 4h atestado day already computed by the sync gets no "ajuste" DM', async () => {
    q.getDailyRecordsByDate.mockResolvedValue(morningOnly('normal'));
    q.getMedicalLeaveCoverage.mockResolvedValue(new Map([[1, { fullDay: false, hoursOff: 4 }]]));
    await runDailyChecks();
    expect(b.sendMissingPunchNotification).not.toHaveBeenCalled();
    expect(b.sendLateStartNotification).not.toHaveBeenCalled();
    expect(q.updateRecordClassification).not.toHaveBeenCalled();
  });

  it('a whole-day atestado without punches does not ask the gestor about the absence', async () => {
    q.getDailyRecordsByDate.mockResolvedValue([]);
    q.getMedicalLeaveCoverage.mockResolvedValue(new Map([[1, { fullDay: true, hoursOff: 0 }]]));
    await runDailyChecks();
    expect(b.sendNoRecordNotification).not.toHaveBeenCalled();
  });
});

it('the weekly summary of 01/01/2027 starts on 28/12: nothing from while alerts were off', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  jest.setSystemTime(new Date('2027-01-01T11:00:00Z'));
  try {
    syncMock.mockResolvedValue(120);
    await sendWeeklyManagerAlerts();
    expect(syncMock.mock.calls.map(c => c[0])).toEqual(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31']);
  } finally {
    jest.useRealTimers();
  }
});

it('Saturday without the exit is labelled "ajuste" silently; decided, complete and no-punch ones are left alone', async () => {
  const SAT = '2027-01-09';
  q.getAllEmployees.mockResolvedValue([1, 2, 3, 4].map(id => ({ id, name: `P${id}`, leader_id: 5, slack_id: 'U', no_punch_required: id === 4 })) as any);
  const r = (id: number, punch_4: string | null, classification: string | null) =>
    ({ id: id * 10, employee_id: id, date: SAT, punch_1: '08:00', punch_2: '12:00', punch_3: '12:15', punch_4, classification });
  q.getDailyRecordsByDate.mockResolvedValue([r(1, null, null), r(2, null, 'folga'), r(3, '14:15', null), r(4, null, null)] as any);

  expect(await labelIncompletePunches(SAT)).toBe(1);

  expect(q.updateRecordClassification.mock.calls).toEqual([[10, 'ajuste']]);
  for (const send of Object.values(b).filter(jest.isMockFunction)) expect(send).not.toHaveBeenCalled();
});

describe('Loja Sustentável rotation (one works per day)', () => {
  // Wednesday 01/13 is checked on Thursday
  const TEAM = [
    { id: 1, name: 'A', slack_id: 'U1', leader_id: 18, schedule_type: 'loja_sustentavel' },
    { id: 2, name: 'B', slack_id: 'U2', leader_id: 18, schedule_type: 'loja_sustentavel' },
  ] as any;
  const worked = { id: 5, employee_id: 1, date: '2027-01-13', punch_1: '09:00', punch_2: '21:00', punch_3: null, punch_4: null, classification: 'normal' };
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    jest.setSystemTime(new Date('2027-01-14T15:00:00Z'));
    syncMock.mockResolvedValue(120);
    q.getAllEmployees.mockResolvedValue(TEAM);
  });
  afterEach(() => jest.useRealTimers());

  it('after a closed day, whoever did not punch is resting: no "Sem registro"', async () => {
    q.getDailyRecordsByDate.mockResolvedValue([worked] as any);
    q.getDailyRecord.mockResolvedValue(undefined);
    await runDailyChecks();
    expect(b.sendNoRecordNotification).not.toHaveBeenCalled();
  });

  it('when a colleague worked the day before, an absence is still reported', async () => {
    q.getDailyRecordsByDate.mockResolvedValue([{ ...worked }] as any);
    q.getDailyRecord.mockImplementation(async (id: number) => (id === 1 ? { punch_1: '09:00' } as any : undefined));
    await runDailyChecks();
    expect(b.sendNoRecordNotification).toHaveBeenCalledTimes(1);
  });

  it('nobody punched: the absence is reported', async () => {
    q.getDailyRecordsByDate.mockResolvedValue([]);
    await runDailyChecks();
    expect(b.sendNoRecordNotification).toHaveBeenCalledTimes(2);
  });
});
