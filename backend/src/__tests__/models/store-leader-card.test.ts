import { explicitUnitNameFor, resolveUnitName, cityOptionsFor } from '../../models/queries';

// Mariane lidera a Loja Penedo (12) e responde à Taciane (11) desde dez/2026
describe('líder de loja fica no cartão da própria loja', () => {
  const mariane = { name: 'Mariane Santos Sousa', leader_id: 11, unit_name: 'Loja Penedo' };

  it('Mariane aparece na Loja Penedo, com os feriados de Penedo', () => {
    expect(explicitUnitNameFor(mariane)).toBe('Loja Penedo');
    expect(resolveUnitName(mariane)).toBe('Loja Penedo');
    expect(cityOptionsFor(mariane)).toEqual(['Penedo']);
  });

  it('não vale para outra pessoa nem para loja que não é a dela', () => {
    expect(explicitUnitNameFor({ ...mariane, name: 'Outra Pessoa' })).toBeNull();
    expect(explicitUnitNameFor({ ...mariane, unit_name: 'Loja Sao Sebastiao' })).toBeNull();
  });
});
