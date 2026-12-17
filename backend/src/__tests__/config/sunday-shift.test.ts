import { getExpectedMinutes, getSundayShiftMinutes } from '../../config/constants';
import { calculateDailyHoursForEmployee } from '../../services/hours-calculator';

// Loja Penedo, domingo 20/12/2026: 08:00–14:00 só para quem tem a data no cadastro
describe('domingo trabalhado (sunday_shifts)', () => {
  const SUN = '2026-12-20';
  const vitoria = { id: 130, leader_id: 12, name: 'Vitoria', sunday_shifts: { [SUN]: 360 } };
  const anny = { id: 64, leader_id: 12, name: 'Anny' };
  const calc = (p1: string, p2: string | null, date: string, e: object) =>
    calculateDailyHoursForEmployee({ punch1: p1, punch2: p2, punch3: null, punch4: null }, date, e);

  it('só vale na data lançada, em domingo e fora da Loja Sustentável', () => {
    expect(getSundayShiftMinutes(vitoria, SUN)).toBe(360);
    expect(getSundayShiftMinutes(vitoria, '2026-12-27')).toBeNull();
    expect(getSundayShiftMinutes(anny, SUN)).toBeNull();
    expect(getSundayShiftMinutes({ ...vitoria, sunday_shifts: { '2026-12-21': 360 } }, '2026-12-21')).toBeNull();
    expect(getSundayShiftMinutes({ ...vitoria, schedule_type: 'loja_sustentavel' }, SUN)).toBeNull();
  });

  it('jornada de 6h no domingo lançado; nos outros continua sem trabalho', () => {
    expect(getExpectedMinutes(SUN, false, 240, vitoria)).toBe(360);
    expect(getExpectedMinutes(SUN, false, 240, anny)).toBe(0);
    expect(getExpectedMinutes('2026-12-27', false, 240, vitoria)).toBe(0);
  });

  it('calcula com 2 batidas', () => {
    expect(calc('08:00', '14:00', SUN, vitoria)).toMatchObject({ totalWorkedMinutes: 360, differenceMinutes: 0, classification: 'normal' });
    expect(calc('08:00', '14:40', SUN, vitoria)).toMatchObject({ differenceMinutes: 40, classification: 'overtime' });
    expect(calc('08:00', null, SUN, vitoria)).toBeNull();
    expect(calc('08:00', '14:00', SUN, anny)).toBeNull();
  });
});
