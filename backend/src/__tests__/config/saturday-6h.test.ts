import {
  getExpectedMinutes, getFolgaDayHours, getSaturdayMinutes, hasExtendedSaturday,
} from '../../config/constants';
import { calculateDailyHoursForEmployee } from '../../services/hours-calculator';

// Desde 28/12/2026 o sábado é das 08:00 às 14:00 (6h) para todos, menos aprendiz e Loja Sustentável
describe('sábado de 6h', () => {
  const OLD = '2026-12-26', NEW = '2027-01-09';
  const plain = { id: 200, leader_id: 2, name: 'Pessoa' };
  const field240 = { ...plain, saturday_minutes: 240 };
  const sat = (exit: string, date: string, emp: object) =>
    calculateDailyHoursForEmployee({ punch1: '08:00', punch2: exit, punch3: null, punch4: null }, date, emp);

  it('sábado novo: 360, mesmo com 240 no cadastro ou folga no sábado naquela semana', () => {
    for (const emp of [plain, field240, { ...plain, escala_5x2: { '2027-01-04': 'sabado' } }]) {
      expect(getSaturdayMinutes(emp, NEW)).toBe(360);
      expect(getExpectedMinutes(NEW, false, 240, emp)).toBe(360);
      expect(hasExtendedSaturday(emp, NEW)).toBe(true); // lembrete das 13:50, não o das 11:50
    }
    expect(sat('14:00', NEW, field240)).toMatchObject({ differenceMinutes: 0, classification: 'normal' });
    expect(sat('12:00', NEW, field240)).toMatchObject({ differenceMinutes: -120, classification: 'late' });
  });

  it('sábado antigo recalculado não vira atraso', () => {
    expect(getSaturdayMinutes(plain, OLD)).toBe(240);
    expect(sat('12:00', OLD, plain)).toMatchObject({ differenceMinutes: 0, classification: 'normal' });
    expect(getSaturdayMinutes({ ...plain, saturday_minutes: 360 }, OLD)).toBe(360);
  });

  it('aprendiz segue em 4h; dia de semana e feriado não mudam', () => {
    const apprentice = { ...plain, is_apprentice: true };
    expect(getSaturdayMinutes(apprentice, NEW)).toBe(240);
    expect(getExpectedMinutes(NEW, true, 240, apprentice)).toBe(240);
    expect(sat('12:00', NEW, apprentice)).toMatchObject({ differenceMinutes: 0 });
    expect(getExpectedMinutes('2027-01-08', false, 240, plain)).toBe(504);
    expect(getExpectedMinutes('2027-01-01', false, 240, plain)).toBe(0);
  });

  it('quem não trabalha sábado segue a regra antiga se bater ponto nesse dia', () => {
    const off = { ...plain, works_saturday: false };
    expect(getSaturdayMinutes(off, NEW)).toBe(240);
    expect(sat('12:00', NEW, off)).toMatchObject({ differenceMinutes: 0, classification: 'normal' });
  });

  it('Loja Sustentável fica de fora: segue no rodízio de 12h, com ou sem a pausa batida', () => {
    const store = { ...plain, schedule_type: 'loja_sustentavel' as const };
    expect(getSaturdayMinutes(store, NEW)).toBe(240); // não usa a regra nova
    const day = (p2: string, p3: string | null, p4: string | null) =>
      calculateDailyHoursForEmployee({ punch1: '09:00', punch2: p2, punch3: p3, punch4: p4 }, NEW, store);
    expect(day('21:00', null, null)).toMatchObject({ differenceMinutes: 0, classification: 'normal' });
    expect(day('13:00', '13:00', '21:00')).toMatchObject({ differenceMinutes: 0, classification: 'normal' });
  });

  it('horas da folga: 8 na semana; sábado 4 antes e 6 agora', () => {
    expect([getFolgaDayHours('2027-01-08'), getFolgaDayHours(OLD), getFolgaDayHours(NEW)]).toEqual([8, 4, 6]);
  });
});
