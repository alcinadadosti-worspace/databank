import {
  LUNCH_1H_START,
  LUNCH_1H_LEADER_IDS,
  getExpectedMinutes,
  getLunchMinutes,
  hasOneHourLunch,
} from '../../config/constants';
import { calculateDailyHoursForEmployee } from '../../services/hours-calculator';

// Almoço de 1h desde 14/12/2026 nos times do João Antonio (3), do Erick Café (7), da Ana Clara (9)
// e da Keliany (18), e para os líderes (cadastros 1, 45, 46 e 129): a saída segue às 18:00, então o
// dia de semana é de 9h (540).
describe('almoço de 1h nos times do João Antonio, Erick Café, Ana Clara e Keliany', () => {
  const FRI_BEFORE = '2026-12-11';
  const MON = '2026-12-14';
  const TUE = '2026-12-15';
  const SAT = '2026-12-19';
  const erickTeam = { id: 78, leader_id: 7, name: 'Bruna' };
  const anaClaraTeam = { id: 25, leader_id: 9, name: 'Giselle' };
  const joaoTeam = { id: 92, leader_id: 3, name: 'Ane' };
  const kelianyStore = { id: 114, leader_id: 18, name: 'Bruna Soares', saturday_minutes: 360 }; // Loja Palmeira dos Índios
  const kelianySustentavel = { id: 97, leader_id: 18, name: 'Eduarda', schedule_type: 'loja_sustentavel' };
  const otherTeam = { id: 200, leader_id: 19, name: 'Outra' }; // Salão Penedo segue com 1h36

  it('vale desde 14/12/2026 para os líderes 3, 7, 9 e 18', () => {
    expect(LUNCH_1H_START).toBe('2026-12-14');
    expect([...LUNCH_1H_LEADER_IDS].sort((a, b) => a - b)).toEqual([3, 7, 9, 18]);
  });

  it('dia de semana de 9h (540) nos quatro times a partir de 14/12', () => {
    for (const emp of [erickTeam, anaClaraTeam, joaoTeam, kelianyStore]) {
      expect(getExpectedMinutes(MON, false, 240, emp)).toBe(540);
      expect(getExpectedMinutes(TUE, false, 240, emp)).toBe(540);
    }
  });

  it('Loja Palmeira dos Índios: sábado continua até 14h (360)', () => {
    expect(getExpectedMinutes(SAT, false, 240, kelianyStore)).toBe(360);
  });

  it('Loja Sustentável segue no rodízio de 12h com 2 batidas (sem almoço)', () => {
    const r = calculateDailyHoursForEmployee({ punch1: '09:00', punch2: '21:00', punch3: null, punch4: null }, TUE, kelianySustentavel);
    expect(r).toMatchObject({ totalWorkedMinutes: 720, differenceMinutes: 0, classification: 'normal' });
  });

  it('antes de 14/12 seguem com 8h', () => {
    expect(hasOneHourLunch(erickTeam, FRI_BEFORE)).toBe(false);
    expect(getExpectedMinutes(FRI_BEFORE, false, 240, erickTeam)).toBe(480);
  });

  it('os próprios líderes (Ana Clara 45 e Erick Café 46, no time do Romulo) também têm 1h', () => {
    expect(getExpectedMinutes(MON, false, 240, { id: 45, leader_id: 1, name: 'Ana Clara' })).toBe(540);
    expect(getExpectedMinutes(MON, false, 240, { id: 46, leader_id: 1, name: 'Erick' })).toBe(540);
    // João Antonio (1) e Keliany (129) não batem ponto, mas seguem a mesma regra
    expect(hasOneHourLunch({ id: 1, leader_id: 1 }, MON)).toBe(true);
    expect(hasOneHourLunch({ id: 129, leader_id: 6 }, MON)).toBe(true);
    // O resto da Alta Liderança segue com 1h36
    expect(getExpectedMinutes(MON, false, 240, { id: 47, leader_id: 1, name: 'Outra pessoa' })).toBe(504);
  });

  it('lista de times de 29/12/2026: vale da semana de 28/12 em diante, sem mexer nos dias anteriores', () => {
    const NEXT = '2027-02-02'; // semana sem escala lançada
    for (const leader_id of [3, 7, 9, 10, 11, 12, 17, 18, 19, 20]) {
      expect(getLunchMinutes({ id: 900, leader_id }, NEXT)).toBe(60);
      expect(getExpectedMinutes('2026-12-28', false, 240, { id: 900, leader_id })).toBe(540);
    }
    for (const id of [16, 34, 45, 46]) expect(getLunchMinutes({ id, leader_id: 1 }, NEXT)).toBe(60);
    expect(getLunchMinutes({ id: 65, leader_id: 13 }, NEXT)).toBe(60); // Tomás
    expect(getLunchMinutes({ id: 71, leader_id: 13 }, NEXT)).toBe(96); // Letícia Belo
    for (const leader_id of [2, 5, 6]) expect(getExpectedMinutes(NEXT, false, 240, { id: 900, leader_id })).toBe(504);
    for (const leader_id of [10, 11, 12, 17, 19, 20]) expect(getLunchMinutes({ id: 900, leader_id }, '2026-12-22')).toBe(96);
  });

  it('outros times e chamadas só com o nome seguem com 1h36 (504)', () => {
    expect(getExpectedMinutes(MON, false, 240, otherTeam)).toBe(504);
    expect(getExpectedMinutes(MON, false, 240, 'Bruna Candido de Lima')).toBe(504);
    expect(getExpectedMinutes(MON)).toBe(504);
  });

  it('sábado, aprendiz, sem almoço e horário próprio não mudam', () => {
    expect(getExpectedMinutes(SAT, false, 240, erickTeam)).toBe(240);
    expect(getExpectedMinutes(SAT, false, 240, { ...erickTeam, saturday_minutes: 360 })).toBe(360);
    expect(getExpectedMinutes(MON, true, 240, erickTeam)).toBe(240);
    expect(getExpectedMinutes(MON, false, 240, { ...erickTeam, schedule_type: 'sem_almoco' })).toBe(480);
    expect(getExpectedMinutes(MON, false, 240, erickTeam, { '1': 600 })).toBe(600);
  });

  it('lembrete de volta do almoço: 60 min nos quatro times e para os líderes, 96 para os demais', () => {
    expect(getLunchMinutes(erickTeam, TUE)).toBe(60);
    expect(getLunchMinutes(kelianyStore, TUE)).toBe(60);
    expect(getLunchMinutes({ id: 46, leader_id: 1 }, TUE)).toBe(60);
    expect(getLunchMinutes(otherTeam, TUE)).toBe(96);
    expect(getLunchMinutes('Bruna Candido de Lima', TUE)).toBe(96);
  });

  it('08:00–12:00 e 13:00–18:00 é o dia normal para eles e 36 min de hora extra para os demais', () => {
    const punches = { punch1: '08:00', punch2: '12:00', punch3: '13:00', punch4: '18:00' };
    expect(calculateDailyHoursForEmployee(punches, TUE, erickTeam))
      .toMatchObject({ totalWorkedMinutes: 540, differenceMinutes: 0, classification: 'normal' });
    expect(calculateDailyHoursForEmployee(punches, TUE, otherTeam))
      .toMatchObject({ totalWorkedMinutes: 540, differenceMinutes: 36, classification: 'overtime' });
  });

  it('1h36 de almoço num desses times fica 36 min abaixo (atraso)', () => {
    const r = calculateDailyHoursForEmployee({ punch1: '08:00', punch2: '12:00', punch3: '13:36', punch4: '18:00' }, TUE, anaClaraTeam);
    expect(r).toMatchObject({ totalWorkedMinutes: 504, differenceMinutes: -36, classification: 'late' });
  });

  it('folga parcial de 4h desconta das 9h', () => {
    const r = calculateDailyHoursForEmployee({ punch1: '08:00', punch2: '13:00', punch3: null, punch4: null }, TUE, joaoTeam, { minutesOff: 240 });
    expect(r).toMatchObject({ totalWorkedMinutes: 300, differenceMinutes: 0, classification: 'normal' });
  });
});
