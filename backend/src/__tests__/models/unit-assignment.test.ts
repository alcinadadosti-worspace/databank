// Pure helpers only — nothing here touches Firestore
import {
  legacyUnitNameFor, resolveUnitName, unitChoicesForLeader, UNIT_CARD_LEADER, computeMissingPunchesForRecord,
  explicitUnitNameFor,
} from '../../models/queries';

describe('legacy card routing (mirrors getUnitRecords)', () => {
  it('stores of gestores with several cards come from the name lists', () => {
    expect(legacyUnitNameFor({ name: 'Rayanne Maria dos Santos Moca', leader_id: 11 })).toBe('Loja Coruripe');
    expect(legacyUnitNameFor({ name: 'Jayane da Silva Dias', leader_id: 10 })).toBe('Loja Teotonio Vilela');
    expect(legacyUnitNameFor({ name: 'Bruna Soares Siqueira', leader_id: 18 })).toBe('Loja Palmeira dos Indios');
    expect(legacyUnitNameFor({ name: 'Eduarda Pereira Costa Silva', leader_id: 18 })).toBe('Loja Sustentável Palmeira');
    expect(legacyUnitNameFor({ name: 'Nayara Soares Kimura', leader_id: 10 })).toBe('Loja Sao Sebastiao');
  });

  it('someone of those gestores missing from the lists has no card', () => {
    expect(legacyUnitNameFor({ name: 'Nova Pessoa', leader_id: 11 })).toBeNull();
    expect(legacyUnitNameFor({ name: 'Nova Pessoa', leader_id: 10 })).toBeNull();
    expect(legacyUnitNameFor({ name: 'Nova Pessoa', leader_id: 18 })).toBeNull();
  });

  it('Logística splits by list; the default is Penedo', () => {
    expect(legacyUnitNameFor({ name: 'Hugo Castro Lopes', leader_id: 2 })).toBe('Logistica Palmeira dos Indios');
    expect(legacyUnitNameFor({ name: 'Nova Pessoa', leader_id: 2 })).toBe('Logistica Penedo');
  });

  it('store and VD gestores registered under the channels go to their own card', () => {
    expect(legacyUnitNameFor({ name: 'Mariane Santos Sousa', leader_id: 6 })).toBe('Loja Penedo');
    expect(legacyUnitNameFor({ name: 'Erick Café Santos Júnior', leader_id: 1 })).toBe('Supervisoras VD Palmeira');
    expect(legacyUnitNameFor({ name: 'Leidiane Souza', leader_id: 6 })).toBeNull();
  });

  it('Nov/2026 VD swap: each leader keeps the id and takes over the next team', () => {
    expect(legacyUnitNameFor({ name: 'Qualquer', leader_id: 7 })).toBe('Supervisoras VD Palmeira');            // Erick
    expect(legacyUnitNameFor({ name: 'Qualquer', leader_id: 9 })).toBe('Supervisoras VD Penedo');              // Ana Clara
    expect(legacyUnitNameFor({ name: 'Qualquer', leader_id: 19 })).toBe('Salão de vendas Penedo');             // Gessica
    expect(legacyUnitNameFor({ name: 'Qualquer', leader_id: 20 })).toBe('Salão de vendas Palmeira dos Indios'); // Jordelle
    expect(legacyUnitNameFor({ name: 'Qualquer', leader_id: 4 })).toBeNull();                                  // Jonathan left
    // The new leaders are also Romulo's (1) employees and sit in their own card
    expect(legacyUnitNameFor({ name: 'Gessica Aparecida Dos Santos', leader_id: 1 })).toBe('Salão de vendas Penedo');
    expect(resolveUnitName({ name: 'Jordelle Meygre Costa De Oliveira', leader_id: 1, unit_name: 'Salão de vendas Palmeira dos Indios' }))
      .toBe('Salão de vendas Palmeira dos Indios');
    expect(UNIT_CARD_LEADER.get('Salão de vendas Penedo')).toBe(19);
    expect(UNIT_CARD_LEADER.get('Salão de vendas Palmeira dos Indios')).toBe(20);
    expect(UNIT_CARD_LEADER.has('VD Palmeira dos Indios')).toBe(false);
  });

  it('everyone else follows the gestor', () => {
    expect(legacyUnitNameFor({ name: 'Vitoria Regina Lúcio da Silva', leader_id: 12 })).toBe('Loja Penedo');
    expect(legacyUnitNameFor({ name: 'Qualquer', leader_id: null })).toBeNull();
  });

  it('a valid unit_name wins; an unknown one is ignored', () => {
    expect(resolveUnitName({ name: 'Nova Pessoa', leader_id: 10, unit_name: 'Loja Teotonio Vilela' })).toBe('Loja Teotonio Vilela');
    expect(resolveUnitName({ name: 'Rayanne Maria dos Santos Moca', leader_id: 11, unit_name: 'Loja Inexistente' })).toBe('Loja Coruripe');
  });
});

describe('unit_name only counts while it belongs to the current gestor', () => {
  it('a transfer by leader_id alone makes the old store stop counting', () => {
    // Moved from Taciane (11) to Mariane (12) without touching unit_name
    expect(explicitUnitNameFor({ leader_id: 12, unit_name: 'Loja Coruripe' })).toBeNull();
    expect(resolveUnitName({ name: 'Nova Pessoa', leader_id: 12, unit_name: 'Loja Coruripe' })).toBe('Loja Penedo');
    // Moved to Keliany (18): needs her store chosen; until then no card (pendências shows it)
    expect(resolveUnitName({ name: 'Nova Pessoa', leader_id: 18, unit_name: 'Loja Coruripe' })).toBeNull();
  });

  it('own cards and the channel heads keep their unit_name', () => {
    expect(explicitUnitNameFor({ leader_id: 11, unit_name: 'Loja Coruripe' })).toBe('Loja Coruripe');
    expect(explicitUnitNameFor({ leader_id: 12, unit_name: 'Loja Penedo' })).toBe('Loja Penedo');
    expect(explicitUnitNameFor({ leader_id: 6, unit_name: 'Loja Penedo' })).toBe('Loja Penedo');   // Mariane
    expect(explicitUnitNameFor({ leader_id: 1, unit_name: 'Supervisoras VD Palmeira' })).toBe('Supervisoras VD Palmeira'); // Erick
    expect(explicitUnitNameFor({ leader_id: 11, unit_name: null })).toBeNull();
  });
});

describe('cards the RH can choose', () => {
  it('gestores with several cards require the choice', () => {
    expect(unitChoicesForLeader(10)).toEqual({ required: true, options: ['Loja Sao Sebastiao', 'Loja Teotonio Vilela'] });
    expect(unitChoicesForLeader(18).options).toEqual(['Loja Palmeira dos Indios', 'Loja Sustentável Palmeira']);
    expect(unitChoicesForLeader(11)).toEqual({ required: true, options: ['Loja Coruripe'] });
  });

  it('gestores with their own card need no choice', () => {
    expect(unitChoicesForLeader(12)).toEqual({ required: false, options: [] });
    expect(unitChoicesForLeader(17)).toEqual({ required: false, options: [] });
  });

  it('channel heads (no card of their own) choose any card', () => {
    const choice = unitChoicesForLeader(6);
    expect(choice.required).toBe(true);
    expect(choice.options).toContain('Loja Penedo');
  });

  it('Inteligência Comercial (old Marketing) belongs to Leidiane (6), also for the old stored name', () => {
    expect(UNIT_CARD_LEADER.get('Inteligência Comercial')).toBe(6);
    expect(UNIT_CARD_LEADER.has('Marketing')).toBe(false);
    for (const unit_name of ['Marketing', 'Inteligência Comercial']) {
      expect(resolveUnitName({ name: 'Rosilene', leader_id: 6, unit_name })).toBe('Inteligência Comercial');
      expect(resolveUnitName({ name: 'Rosilene', leader_id: 2, unit_name })).toBe('Logistica Penedo');
    }
    expect(unitChoicesForLeader(6).options).toContain('Inteligência Comercial');
    // The store leaders she leads stay in their own stores
    expect(resolveUnitName({ name: 'Maria Taciane Pereira Barbosa', leader_id: 6, unit_name: 'Loja Coruripe' })).toBe('Loja Coruripe');
  });

  it('ambiguous card names (two leaders) are not choosable', () => {
    expect(UNIT_CARD_LEADER.has('Financeiro/Administrativo')).toBe(false);
    expect(UNIT_CARD_LEADER.get('Loja Teotonio Vilela')).toBe(10);
  });
});

describe('Dec/2026: Loja Teotonio Vilela went from Maria Taciane (11) to Kemilly (10)', () => {
  it('Teotônio people with leader 10 keep their unit_name; Taciane only has Coruripe', () => {
    expect(explicitUnitNameFor({ leader_id: 10, unit_name: 'Loja Teotonio Vilela' })).toBe('Loja Teotonio Vilela');
    expect(explicitUnitNameFor({ leader_id: 10, unit_name: 'Loja Sao Sebastiao' })).toBe('Loja Sao Sebastiao');
    expect(explicitUnitNameFor({ leader_id: 11, unit_name: 'Loja Teotonio Vilela' })).toBeNull();
    expect(explicitUnitNameFor({ leader_id: 11, unit_name: 'Loja Coruripe' })).toBe('Loja Coruripe');
    expect(legacyUnitNameFor({ name: 'Jayane da Silva Dias', leader_id: 11 })).toBeNull();
  });
});

describe('Michaell (13) took over the RH team in Nov/2026', () => {
  it('has two cards: Financeiro/Administrativo (Tomás) and Gente e Cultura (RH)', () => {
    expect(unitChoicesForLeader(13)).toEqual({ required: true, options: ['Financeiro/Administrativo', 'Gente e Cultura'] });
    expect(UNIT_CARD_LEADER.get('Gente e Cultura')).toBe(13);
  });

  it('RH people go to Gente e Cultura; Tomás (no unit_name) stays in Financeiro/Administrativo', () => {
    expect(resolveUnitName({ name: 'Letícia Soares Belo', leader_id: 13, unit_name: 'Gente e Cultura' })).toBe('Gente e Cultura');
    expect(resolveUnitName({ name: 'Tomás Azevedo Santos', leader_id: 13 })).toBe('Financeiro/Administrativo');
    expect(resolveUnitName({ name: 'Nova Pessoa', leader_id: 13, unit_name: 'Financeiro/Administrativo' })).toBe('Financeiro/Administrativo');
  });

  it('Tomás (17) cannot use the Gente e Cultura card', () => {
    expect(explicitUnitNameFor({ leader_id: 17, unit_name: 'Gente e Cultura' })).toBeNull();
    expect(resolveUnitName({ name: 'Nova Pessoa', leader_id: 17, unit_name: 'Gente e Cultura' })).toBe('Financeiro/Administrativo');
  });
});

describe('missing punches use the registration fields', () => {
  it('a no-lunch employee from schedule_type needs only entry and exit', () => {
    const record = { date: '2026-11-04', punch_1: '08:00', punch_2: null };
    expect(computeMissingPunchesForRecord(record, { name: 'Nova Pessoa', schedule_type: 'sem_almoco' })).toEqual(['Saída']);
    expect(computeMissingPunchesForRecord(record, { name: 'Nova Pessoa', schedule_type: 'padrao' })).toEqual(['Intervalo', 'Retorno', 'Saída']);
  });
});
