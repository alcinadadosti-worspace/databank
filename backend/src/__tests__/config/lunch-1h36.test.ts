import {
  WORK_SCHEDULE,
  LUNCH_1H36_START,
  getExpectedMinutes,
  getStandardWeekdayMinutes,
  getLojaSustentavelExpectedMinutes,
} from '../../config/constants';
import { calculateDailyHours, calculateDailyHoursForEmployee } from '../../services/hours-calculator';

// Almoço de 1h36 desde 14/12/2026: a saída segue às 18:00, então o dia de semana padrão
// passa de 8h (480) para 8h24 (504). Os dias anteriores não mudam.
describe('almoço de 1h36 a partir de 14/12/2026', () => {
  const FRI_BEFORE = '2026-12-11';
  const MON = '2026-12-14';
  const FRI = '2026-12-18';
  const SAT = '2026-12-19';

  it('lembrete e jornada: 1h36 de almoço, de 12:00 a 13:36', () => {
    expect(WORK_SCHEDULE.LUNCH_DURATION_MINUTES).toBe(96);
    expect(WORK_SCHEDULE.LUNCH_END).toBe('13:36');
    expect(LUNCH_1H36_START).toBe('2026-12-14');
  });

  it('dia de semana padrão: 480 até 11/12, 504 a partir de 14/12', () => {
    expect(getStandardWeekdayMinutes(FRI_BEFORE)).toBe(480);
    expect(getStandardWeekdayMinutes(MON)).toBe(504);
    expect(getExpectedMinutes(FRI_BEFORE)).toBe(480);
    expect(getExpectedMinutes(MON)).toBe(504);
    expect(getExpectedMinutes('2027-03-10')).toBe(504);
  });

  it('sábado não muda (sem almoço)', () => {
    expect(getExpectedMinutes(SAT)).toBe(240);
    expect(getExpectedMinutes(SAT, false, 240, { name: 'x', saturday_minutes: 360 })).toBe(360);
  });

  it('aprendiz, sem almoço e Loja Sustentável não mudam', () => {
    expect(getExpectedMinutes(MON, true, 240)).toBe(240);
    expect(getExpectedMinutes(MON, false, 240, { name: 'x', schedule_type: 'sem_almoco' })).toBe(480);
    expect(getLojaSustentavelExpectedMinutes(MON)).toBe(720);
  });

  it('horário próprio por dia (schedule_overrides) mantém a jornada do cadastro', () => {
    const overrides = { '1': 540, '2': 540, '3': 540, '4': 540 };
    expect(getExpectedMinutes(MON, false, 240, { name: 'x' }, overrides)).toBe(540);
    expect(getExpectedMinutes(FRI, false, 240, { name: 'x' }, overrides)).toBe(480);
  });

  it('08:00–12:00 e 13:36–18:00 em 14/12 é o dia normal', () => {
    const r = calculateDailyHours({ punch1: '08:00', punch2: '12:00', punch3: '13:36', punch4: '18:00' }, { date: MON });
    expect(r).toMatchObject({ totalWorkedMinutes: 504, differenceMinutes: 0, classification: 'normal' });
  });

  it('2h de almoço em 14/12 fica 24 min abaixo (atraso)', () => {
    const r = calculateDailyHours({ punch1: '08:00', punch2: '12:00', punch3: '14:00', punch4: '18:00' }, { date: MON });
    expect(r).toMatchObject({ totalWorkedMinutes: 480, differenceMinutes: -24, classification: 'late' });
  });

  it('dias antigos seguem com 8h: 2h de almoço em 11/12 é normal', () => {
    const r = calculateDailyHours({ punch1: '08:00', punch2: '12:00', punch3: '14:00', punch4: '18:00' }, { date: FRI_BEFORE });
    expect(r).toMatchObject({ totalWorkedMinutes: 480, differenceMinutes: 0, classification: 'normal' });
  });

  it('recálculo manual usa a mesma regra; folga parcial desconta das 8h24', () => {
    const emp = { name: 'Fulana', is_apprentice: false };
    const full = calculateDailyHoursForEmployee({ punch1: '08:00', punch2: '12:00', punch3: '13:36', punch4: '18:00' }, MON, emp);
    expect(full).toMatchObject({ differenceMinutes: 0, classification: 'normal' });
    // Folga parcial de 4h: espera 504 - 240 = 264 (08:00–12:24)
    const partial = calculateDailyHoursForEmployee({ punch1: '08:00', punch2: '12:24', punch3: null, punch4: null }, MON, emp, { minutesOff: 240 });
    expect(partial).toMatchObject({ totalWorkedMinutes: 264, differenceMinutes: 0, classification: 'normal' });
  });
});
