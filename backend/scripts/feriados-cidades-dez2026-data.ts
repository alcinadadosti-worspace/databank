// Dados da troca "feriado municipal por lista de nomes" → "por cidade" (dez/2026).
// Usados por apply-feriados-cidades-dez2026.ts (grava) e pela prévia local (só simula, na memória).

// Cidade de quem está em equipe com duas cidades ou sem unidade: pelas listas de 2026 e por
// quem trabalhou em cada feriado de 2026 (check-trabalho-feriados-municipais-2026.ts)
export const PEOPLE_CITY: Record<number, string> = {
  92: 'Penedo',                // Ane Caroline — Supervisoras de base
  83: 'Penedo',                // Carlos Eduardo — Dados TI (nas duas listas; folgou nos feriados de Penedo)
  119: 'Penedo',               // Crislaine — Supervisoras de base
  24: 'Penedo',                // Emanoelle — Supervisoras de base
  95: 'Penedo',                // Fabia — Supervisoras de base
  17: 'Penedo',                // Gessyca — Supervisoras de base
  13: 'Palmeira dos Índios',   // Hugo — Dados TI
  93: 'Palmeira dos Índios',   // Jaine Mariana — Supervisoras de base
  1: 'Penedo',                 // João Antonio — Supervisoras de base
  40: 'Palmeira dos Índios',   // João Ricardo — Marketing
  126: 'Penedo',               // Kledja — Supervisoras de base (VD Penedo; admitida em out/2026, sem lista)
  75: 'Penedo',                // Lianda — Marketing
  73: 'Penedo',                // Ravy — Marketing
  122: 'Penedo',               // Sabrina — Marketing
  32: 'Penedo',                // Sandra — Supervisoras de base
  74: 'Penedo',                // Thayane — Marketing
  84: 'Penedo',                // Romulo — sem unidade, sem ponto (estava nas listas de Penedo)
  86: 'Penedo',                // Leidiane — sem unidade, sem ponto (idem)
  88: 'Penedo',                // José Fernando — sem unidade, sem ponto (idem)
  90: 'Penedo',                // Alberto — sem unidade, sem ponto (idem)
};

// Cidades de cada feriado municipal já cadastrado (as listas de nomes saem)
export const HOLIDAY_CITIES: Record<number, string[]> = {
  9: ['Coruripe'],                                                  // 16/05 Emancipação de Coruripe
  8: ['São Sebastião'],                                             // 31/05 Emancipação de São Sebastião
  11: ['Palmeira dos Índios'],                                      // 24/06 Dia do Comerciário - Palmeira
  12: ['Penedo', 'Coruripe', 'São Sebastião', 'Teotônio Vilela'],   // 29/06 Dia do Comerciário - Penedo (em 2026 as 3 lojas também folgaram)
  13: ['Palmeira dos Índios'],                                      // 20/08 Emancipação de Palmeira dos Índios
  16: ['São Sebastião'],                                            // 08/09 N. Sra. da Penha
  15: ['Penedo'],                                                   // 07/10 Padroeira de Penedo
};

export const NEW_HOLIDAYS = [
  { date: '2027-01-02', name: 'Folga coletiva (escala 5x2)', type: 'company', recurring: false },
];
