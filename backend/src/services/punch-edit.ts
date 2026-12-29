/**
 * Edição manual das batidas (RH, gestor e aprovação de ajuste). A tela manda os 4 horários e também os
 * que ela tinha carregado (original_punches): só o campo que a pessoa mudou é gravado. Sem isso, salvar
 * com a tela aberta há algum tempo apagava a batida que o sync trouxe nesse meio-tempo.
 */
export const PUNCH_FIELDS = ['punch_1', 'punch_2', 'punch_3', 'punch_4'] as const;
export type PunchField = typeof PUNCH_FIELDS[number];
export type DayPunches = Record<PunchField, string | null>;
type LoosePunches = Partial<Record<PunchField, string | null>> | null | undefined;

const toMinutes = (time: string): number => {
  const [h, m] = time.split(':');
  return parseInt(h, 10) * 60 + parseInt(m, 10);
};

/** `original` ausente (página aberta antes desta versão) = vale tudo o que veio na tela */
export function mergeEditedPunches(current: LoosePunches, sent: LoosePunches, original: unknown): DayPunches {
  const loaded = original && typeof original === 'object' ? original as Record<string, unknown> : null;
  const merged = {} as DayPunches;
  for (const field of PUNCH_FIELDS) {
    const value = sent?.[field] || null;
    const untouched = loaded !== null && value === (loaded[field] || null);
    merged[field] = untouched ? current?.[field] || null : value;
  }
  return merged;
}

/** Mensagem de erro se os horários não estiverem em ordem crescente; null se estiver tudo certo ou nada mudou */
export function punchOrderError(merged: DayPunches, current: LoosePunches): string | null {
  if (PUNCH_FIELDS.every(f => merged[f] === (current?.[f] || null))) return null; // só o motivo mudou
  const times = PUNCH_FIELDS.map(f => merged[f]).filter((t): t is string => !!t);
  for (let i = 1; i < times.length; i++) {
    if (toMinutes(times[i]) <= toMinutes(times[i - 1])) {
      return `Os horários precisam estar em ordem: ${times[i]} vem depois de ${times[i - 1]}. Confira entrada, intervalo, retorno e saída.`;
    }
  }
  return null;
}
