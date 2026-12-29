import {
  getExpectedMinutes, getLunchMinutes, getSaturdayMinutes, getWeekScale, hasExtendedSaturday, hasOneHourLunch, weekMonday,
} from '../../config/constants';
import { calculateDailyHoursForEmployee } from '../../services/hours-calculator';

// Folga sáb+dom: 1h36 de almoço (504). Folga dom + dia de semana: 1h (540) e sábado até 14h (360).
describe('escala 5x2 por pessoa e semana', () => {
  const W1 = '2026-12-14', W2 = '2026-12-21';
  // Taciane/Sabrina: o tipo muda de uma semana para a outra
  const emp = { id: 122, leader_id: 15, name: 'Sabrina', escala_5x2: { [W1]: 'semana', [W2]: 'sabado' } };

  it('semana vai de segunda a domingo', () => {
    expect(weekMonday('2026-12-14')).toBe(W1);
    expect(weekMonday('2026-12-20')).toBe(W1);
    expect(weekMonday('2026-12-21')).toBe(W2);
    expect(weekMonday('2027-01-02')).toBe('2026-12-28');
  });

  it('folga em dia de semana: 540 e almoço de 1h; sábado até 14h', () => {
    expect(getExpectedMinutes('2026-12-17', false, 240, emp)).toBe(540);
    expect(getLunchMinutes(emp, '2026-12-17')).toBe(60);
    expect(getExpectedMinutes('2026-12-19', false, 240, emp)).toBe(360);
    expect(hasExtendedSaturday(emp, '2026-12-19')).toBe(true);
  });

  it('folga no sábado: 504 e almoço de 1h36, mesmo em time de 1h', () => {
    const kelianyTeam = { ...emp, leader_id: 18 };
    expect(hasOneHourLunch(kelianyTeam, '2026-12-22')).toBe(false);
    expect(getExpectedMinutes('2026-12-22', false, 240, kelianyTeam)).toBe(504);
    expect(getLunchMinutes(kelianyTeam, '2026-12-22')).toBe(96);
  });

  it('dias antes de 17/12 seguem a regra do time', () => {
    expect(getWeekScale(emp, '2026-12-16')).toBeNull();
    expect(getExpectedMinutes('2026-12-16', false, 240, emp)).toBe(504);
  });

  it('semana sem escala lançada segue o time; o sábado é de 6h desde 28/12/2026', () => {
    expect(getWeekScale(emp, '2026-12-29')).toBeNull();
    expect(getExpectedMinutes('2026-12-29', false, 240, emp)).toBe(504);
    expect(getExpectedMinutes('2026-12-29', false, 240, { ...emp, leader_id: 9 })).toBe(540);
    expect(getSaturdayMinutes(emp, '2027-01-09')).toBe(360);
    expect(getSaturdayMinutes(emp)).toBe(240);
  });

  it('cálculo do dia: 08–18 com o almoço certo é Normal, e sábado 08–14 também', () => {
    const day = (p2: string, p3: string, date: string) =>
      calculateDailyHoursForEmployee({ punch1: '08:00', punch2: p2, punch3: p3, punch4: '18:00' }, date, emp);
    expect(day('12:00', '13:00', '2026-12-17')).toMatchObject({ differenceMinutes: 0, classification: 'normal' });
    expect(day('12:00', '13:36', '2026-12-22')).toMatchObject({ differenceMinutes: 0, classification: 'normal' });
    expect(calculateDailyHoursForEmployee({ punch1: '08:00', punch2: '14:00', punch3: null, punch4: null }, '2026-12-19', emp))
      .toMatchObject({ differenceMinutes: 0, classification: 'normal' });
  });
});
