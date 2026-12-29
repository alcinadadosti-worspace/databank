/**
 * Dias de turno direto (sábado, domingo lançado no cadastro, aprendiz, "sem almoço" e o rodízio da
 * Loja Sustentável): bastam entrada e saída, mas quase todo mundo bate também a pausa (08:00–12:00,
 * 12:15–14:15). As batidas valem na ordem: cada par é um período trabalhado e uma batida sem par é
 * uma saída que faltou.
 */
type Time = string | null | undefined;

const toMinutes = (time: string): number => {
  const [h, m] = time.split(':');
  return parseInt(h, 10) * 60 + parseInt(m, 10);
};

/** Minutos trabalhados somando os períodos; null se faltar a entrada ou alguma batida */
export function shortDayWorkedMinutes(punch1: Time, punch2: Time, punch3: Time, punch4: Time): number | null {
  const times = [punch1, punch2, punch3, punch4].filter((t): t is string => !!t).map(toMinutes);
  if (!punch1 || times.length === 0 || times.length % 2 !== 0) return null;
  let total = 0;
  for (let i = 0; i < times.length; i += 2) total += times[i + 1] - times[i];
  return total;
}

/** O que falta bater num dia de turno direto: a entrada e/ou a saída (inclusive a volta da pausa sem saída) */
export function missingShortDayPunches(punch1: Time, punch2: Time, punch3: Time, punch4: Time): string[] {
  const missing: string[] = [];
  if (!punch1) missing.push('Entrada');
  if ([punch2, punch3, punch4].filter(Boolean).length % 2 === 0) missing.push('Saída');
  return missing;
}

/**
 * Dia já encerrado com folga parcial/atestado de 4h ou mais: um único período é o dia inteiro, mesmo mais curto
 * que o esperado (08–12 com 4h de folga). Com menos horas abonadas, o mais provável é batida esquecida.
 */
export function singlePeriodEndsDay(date: string | undefined, minutesOff: number, today: string): boolean {
  return minutesOff >= 240 && !!date && date < today;
}

/**
 * Antes desta hora (São Paulo), um único período curto pode ser só a primeira parte do dia: a pessoa
 * saiu para a pausa. O sync espera em vez de marcar (e avisar) "Atraso" no meio do turno.
 */
export function shortDayOpenUntil(isLojaSustentavel: boolean, isSaturday: boolean): string {
  if (isLojaSustentavel) return '21:00';
  return isSaturday ? '15:00' : '18:00';
}
