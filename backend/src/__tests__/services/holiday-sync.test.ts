import { syncSkipReason, type NagerHoliday } from '../../services/holiday-sync';
import type { Holiday } from '../../models/queries';

jest.mock('../../models/database', () => ({
  COLLECTIONS: {},
  getNextId: jest.fn(),
  getDb: jest.fn(),
}));

const nager = (date: string, localName: string, extra: Partial<NagerHoliday> = {}): NagerHoliday => ({
  date, localName, name: localName, countryCode: 'BR', fixed: true, global: true, counties: null,
  launchYear: null, types: ['Public'], ...extra,
});

const holiday = (date: string, name: string, extra: Partial<Holiday> = {}): Holiday => ({
  id: 1, date, name, type: 'national', recurring: true, created_at: '2026-01-01T00:00:00Z', ...extra,
});

describe('syncSkipReason (sincronização de 01/01)', () => {
  it("another state's holiday would be a day off for everyone: skipped", () => {
    const sp = nager('2027-07-09', 'Revolução Constitucionalista de 1932', { global: false, counties: ['BR-SP'] });
    expect(syncSkipReason(sp, [])).toBe('other_state');
  });

  it("Alagoas' holiday comes in, unless the panel already has it", () => {
    const al = nager('2027-09-16', 'Emancipação Política de Alagoas', { global: false, counties: ['BR-AL'] });
    expect(syncSkipReason(al, [])).toBeNull();
    expect(syncSkipReason(al, [holiday('2026-09-16', 'Emancipação Política de Alagoas', { type: 'state' })]))
      .toBe('already_registered');
  });

  it('optional days and Sundays are skipped', () => {
    expect(syncSkipReason(nager('2027-02-08', 'Carnaval', { types: ['Optional'] }), [])).toBe('not_public');
    expect(syncSkipReason(nager('2027-03-28', 'Páscoa', { fixed: false }), [])).toBe('sunday');
  });

  it('holidays already in the static list are skipped, whatever their name', () => {
    expect(syncSkipReason(nager('2027-04-21', 'Dia de Tiradentes'), [])).toBe('static_list');
    expect(syncSkipReason(nager('2027-03-26', 'Sexta-feira Santa', { fixed: false }), [])).toBe('static_list');
  });

  it("a recurring holiday of the panel under another name isn't duplicated", () => {
    const existing = [holiday('2026-11-20', 'Conciência Negra')];
    expect(syncSkipReason(nager('2027-11-20', 'Dia da Consciência Negra'), existing)).toBe('already_registered');
  });

  it("a city's municipal holiday on the same day doesn't stop a national one", () => {
    const existing = [holiday('2026-11-20', 'Feriado da cidade', { type: 'municipal', cities: ['Penedo'] })];
    expect(syncSkipReason(nager('2027-11-20', 'Dia da Consciência Negra'), existing)).toBeNull();
  });

  it('a year missing from the static list still gets its mobile holidays', () => {
    expect(syncSkipReason(nager('2028-04-14', 'Sexta-feira Santa', { fixed: false }), [])).toBeNull();
  });
});
