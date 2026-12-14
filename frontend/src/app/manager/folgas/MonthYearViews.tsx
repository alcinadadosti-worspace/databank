'use client';

// Visões de mês e de ano: o clique num dia abre a escala daquela semana
import { cn } from '@/lib/utils';
import {
  HOLIDAY_TYPE_LABEL, MONDAY_FIRST, MONTHS, MONTH_NAMES, WEEKDAY_SHORT,
  addDays, dayLabel, firstName, isCompensationFolga, isoDate, monthDates, monthMondays, weekDates, weekdayOf,
  type CalendarModel, type TeamDayKind,
} from './calendar-model';
import { BLOCKED_STYLE } from './calendar-ui';

const DAY_BG: Record<Exclude<TeamDayKind, null>, string> = {
  holiday: 'bg-red-500/10 border-red-500/25',
  municipal: 'bg-orange-500/10 border-orange-500/25',
  collective: 'bg-indigo-500/15 border-indigo-400/40',
  compensation_only: 'bg-yellow-500/10 border-yellow-500/25',
  blocked: 'border-border-subtle',
};
const DAY_NUMBER: Record<Exclude<TeamDayKind, null>, string> = {
  holiday: 'text-red-400',
  municipal: 'text-orange-400',
  collective: 'text-indigo-400',
  compensation_only: 'text-yellow-500',
  blocked: 'text-text-muted',
};

/** O que a data especial significa para as folgas */
function specialMeaning(model: CalendarModel, date: string): string[] {
  const out: string[] = [];
  const rule = model.rule(date);
  for (const h of model.holidaysOn(date)) {
    const where = h.type === 'municipal' ? (h.cities?.length ? `só ${h.cities.join(' e ')}` : 'lista do RH') : 'todos';
    const effect = rule === 'collective' ? 'a folga coletiva cai nele: conta como folga' : 'não gasta folga (descanso a mais)';
    out.push(`${h.name} · ${HOLIDAY_TYPE_LABEL[h.type]} (${where}) · ${effect}`);
  }
  const note = model.note(date);
  if (note && !(rule === 'collective' && model.holidaysOn(date).length > 0)) out.push(note);
  return out;
}

interface MonthProps {
  model: CalendarModel;
  monthIndex: number;
  onMonthChange: (index: number) => void;
  today: string;
  onOpenWeek: (date: string) => void;
}

export function MonthView({ model, monthIndex, onMonthChange, today, onOpenWeek }: MonthProps) {
  const { year, month } = MONTHS[monthIndex];
  const prefix = isoDate(year, month, 1).slice(0, 7);
  const mondays = monthMondays(year, month);
  const special = monthDates(year, month).filter(d => model.holidaysOn(d).length > 0 || model.note(d));

  return (
    <div className="card p-3 sm:p-4 space-y-4">
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={() => onMonthChange(Math.max(0, monthIndex - 1))}
          disabled={monthIndex === 0}
          className="btn-secondary text-sm px-3 disabled:opacity-40"
          aria-label="Mês anterior"
        >
          ‹
        </button>
        <p className="text-sm font-semibold text-text-primary">{MONTH_NAMES[month]} de {year}</p>
        <button
          type="button"
          onClick={() => onMonthChange(Math.min(MONTHS.length - 1, monthIndex + 1))}
          disabled={monthIndex === MONTHS.length - 1}
          className="btn-secondary text-sm px-3 disabled:opacity-40"
          aria-label="Próximo mês"
        >
          ›
        </button>
      </div>

      <div className="grid grid-cols-[repeat(7,minmax(0,1fr))_auto] gap-1">
        {MONDAY_FIRST.map(wd => (
          <span key={wd} className={cn('text-2xs sm:text-xs text-center pb-1', wd === 0 ? 'text-indigo-400' : 'text-text-muted')}>
            {WEEKDAY_SHORT[wd]}
          </span>
        ))}
        <span className="text-2xs sm:text-xs text-text-muted text-center pb-1 px-1">Semana</span>
        {mondays.map(monday => (
          <MonthWeekRow key={monday} model={model} monday={monday} prefix={prefix} today={today} onOpenWeek={onOpenWeek} />
        ))}
      </div>

      <div className="border-t border-border-subtle pt-3 space-y-2">
        <p className="text-xs font-medium text-text-muted">Feriados e datas especiais de {MONTH_NAMES[month].toLowerCase()}</p>
        {special.length === 0 ? (
          <p className="text-xs text-text-muted">Nenhum feriado neste mês.</p>
        ) : (
          <ul className="space-y-1.5">
            {special.map(d => {
              const kind = model.teamDayKind(d);
              return (
                <li key={d} className="flex gap-3 text-xs">
                  <button
                    type="button"
                    onClick={() => onOpenWeek(d)}
                    className={cn('font-semibold w-20 shrink-0 text-left hover:underline', kind ? DAY_NUMBER[kind] : 'text-indigo-400')}
                  >
                    {dayLabel(d)}
                  </button>
                  <span className="space-y-0.5 text-text-secondary">
                    {specialMeaning(model, d).map(line => <span key={line} className="block">{line}</span>)}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

function MonthWeekRow({ model, monday, prefix, today, onOpenWeek }: {
  model: CalendarModel; monday: string; prefix: string; today: string; onOpenWeek: (date: string) => void;
}) {
  const summary = model.teamWeek(monday);
  return (
    <>
      {weekDates(monday).map(date => {
        const kind = model.teamDayKind(date);
        const holidays = model.holidaysOn(date);
        const folgas = model.folgasOn(date);
        const planned = model.plannedOn(date);
        const vacations = model.vacationsOn(date).length;
        const note = model.note(date);
        const inMonth = date.startsWith(prefix);
        return (
          <button
            key={date}
            type="button"
            onClick={() => onOpenWeek(date)}
            aria-label={`${dayLabel(date)}: abrir a escala da semana`}
            style={kind === 'blocked' ? BLOCKED_STYLE : undefined}
            className={cn(
              'min-h-[56px] sm:min-h-[92px] rounded border p-1 sm:p-1.5 text-left flex flex-col transition-colors hover:border-border-focus',
              kind ? DAY_BG[kind] : 'bg-bg-tertiary border-border-subtle',
              !inMonth && 'opacity-35',
              date === today && 'ring-1 ring-accent',
            )}
          >
            <span className="flex items-center justify-between gap-1 w-full">
              <span className={cn('text-xs font-semibold', kind ? DAY_NUMBER[kind] : weekdayOf(date) === 0 ? 'text-indigo-400' : 'text-text-primary')}>
                {Number(date.slice(8))}
              </span>
              {folgas.length + planned.length > 0 && (
                <span className="text-[10px] px-1 rounded bg-indigo-500/20 text-indigo-400" title={`${folgas.length + planned.length} folga(s)`}>
                  {folgas.length + planned.length}
                </span>
              )}
            </span>
            {/* Celular: só marcadores */}
            <span className="sm:hidden flex gap-0.5 mt-auto">
              {holidays.length > 0 && <span className="w-1.5 h-1.5 rounded-full bg-red-400" />}
              {vacations > 0 && <span className="w-1.5 h-1.5 rounded-full bg-teal-400" />}
            </span>
            {/* Telas maiores: nomes */}
            <span className="hidden sm:block mt-1 space-y-0.5 w-full overflow-hidden">
              {holidays.map(h => (
                <span key={h.name} className={cn('block text-[10px] leading-tight truncate', h.type === 'municipal' ? 'text-orange-400' : 'text-red-400')}>
                  {h.name}
                </span>
              ))}
              {kind === 'collective' && <span className="block text-[10px] leading-tight truncate text-indigo-400">Folga coletiva</span>}
              {note && holidays.length === 0 && kind !== 'collective' && (
                <span className="block text-[10px] leading-tight truncate text-text-tertiary">{note}</span>
              )}
              {folgas.slice(0, 2).map(f => (
                <span
                  key={f.id}
                  className={cn('block text-[10px] leading-tight truncate', isCompensationFolga(f) ? 'text-yellow-500' : 'text-indigo-400')}
                >
                  {firstName(f.employee_name ?? model.memberName(f.employee_id))}{f.type === 'partial' ? ` (${f.hours_off}h)` : ''}
                </span>
              ))}
              {planned.slice(0, Math.max(0, 2 - folgas.length)).map(p => (
                <span key={`p${p.employee_id}`} className="block text-[10px] leading-tight truncate text-indigo-400 underline decoration-dashed">
                  {firstName(model.memberName(p.employee_id))} (nova)
                </span>
              ))}
              {folgas.length + planned.length > 2 && (
                <span className="block text-[10px] leading-tight text-indigo-400">+{folgas.length + planned.length - 2}</span>
              )}
              {vacations > 0 && <span className="block text-[10px] leading-tight truncate text-teal-400">{vacations} de férias</span>}
            </span>
          </button>
        );
      })}
      <button
        type="button"
        onClick={() => onOpenWeek(monday)}
        title={summary.is5x2
          ? `Semana de ${dayLabel(monday)} a ${dayLabel(addDays(monday, 6))}: ${summary.ok} completas, ${summary.missing} sem as 2 folgas${summary.over ? `, ${summary.over} com folga a mais` : ''}`
          : 'Antes da escala 5x2'}
        className={cn(
          'rounded border px-1.5 min-w-[52px] text-[10px] font-medium flex flex-col items-center justify-center gap-0.5 transition-colors',
          !summary.is5x2 || model.team.length === 0 ? 'border-border-subtle text-text-muted'
            : summary.missing > 0 ? 'border-red-500/30 bg-red-500/10 text-red-400 hover:bg-red-500/20'
            : summary.over > 0 ? 'border-orange-500/30 bg-orange-500/10 text-orange-400 hover:bg-orange-500/20'
            : 'border-green-500/30 bg-green-500/10 text-green-400 hover:bg-green-500/20',
        )}
      >
        {!summary.is5x2 || model.team.length === 0 ? '—'
          : summary.missing > 0 ? <><span className="text-sm leading-none">{summary.missing}</span><span>{summary.missing === 1 ? 'falta' : 'faltam'}</span></>
          : summary.over > 0 ? <><span className="text-sm leading-none">{summary.over}</span><span>a mais</span></>
          : <><span className="text-sm leading-none">✓</span><span>ok</span></>}
      </button>
    </>
  );
}

interface YearProps {
  model: CalendarModel;
  today: string;
  onOpenWeek: (date: string) => void;
  onOpenMonth: (index: number) => void;
}

export function YearView({ model, today, onOpenWeek, onOpenMonth }: YearProps) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
      {MONTHS.map(({ year, month }, index) => {
        const dates = monthDates(year, month);
        const holidays = dates.flatMap(d => model.holidaysOn(d).map(h => ({ date: d, h })));
        const collective = dates.filter(d => model.rule(d) === 'collective' && model.holidaysOn(d).length === 0);
        const folgaCount = dates.reduce((n, d) => n + model.folgasOn(d).length, 0);
        return (
          <div key={`${year}-${month}`} className="card p-3">
            <button
              type="button"
              onClick={() => onOpenMonth(index)}
              className="text-sm font-semibold text-text-primary hover:text-accent mb-2"
            >
              {MONTH_NAMES[month]} {year}
            </button>
            <div className="grid grid-cols-7 gap-0.5 text-center">
              {MONDAY_FIRST.map(wd => (
                <span key={wd} className={cn('text-[10px]', wd === 0 ? 'text-indigo-400' : 'text-text-muted')}>{WEEKDAY_SHORT[wd][0]}</span>
              ))}
              {Array.from({ length: (weekdayOf(dates[0]) + 6) % 7 }, (_, i) => <span key={`b${i}`} />)}
              {dates.map(date => {
                const kind = model.teamDayKind(date);
                const hasFolga = model.folgasOn(date).length + model.plannedOn(date).length > 0;
                const title = [...model.holidaysOn(date).map(h => h.name), model.note(date)].filter(Boolean).join(' · ');
                return (
                  <button
                    key={date}
                    type="button"
                    onClick={() => onOpenWeek(date)}
                    title={title || undefined}
                    style={kind === 'blocked' ? BLOCKED_STYLE : undefined}
                    className={cn(
                      'relative h-7 rounded text-[11px] transition-colors hover:ring-1 hover:ring-border-focus',
                      kind === 'holiday' ? 'bg-red-500/20 text-red-400 font-semibold'
                        : kind === 'municipal' ? 'bg-orange-500/20 text-orange-400 font-semibold'
                        : kind === 'collective' ? 'bg-indigo-500/25 text-indigo-400 font-semibold'
                        : kind === 'compensation_only' ? 'bg-yellow-500/20 text-yellow-500'
                        : weekdayOf(date) === 0 ? 'text-indigo-400' : 'text-text-secondary',
                      date === today && 'ring-1 ring-accent',
                    )}
                  >
                    {Number(date.slice(8))}
                    {hasFolga && <span className="absolute bottom-0.5 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-indigo-400" />}
                  </button>
                );
              })}
            </div>
            <ul className="mt-2 space-y-0.5 min-h-[1rem]">
              {holidays.map(({ date, h }) => (
                <li key={`${date}-${h.name}`} className="text-2xs text-text-tertiary flex gap-1.5">
                  <span className={cn('font-semibold', h.type === 'municipal' ? 'text-orange-400' : 'text-red-400')}>{date.slice(8)}</span>
                  <span className="truncate" title={h.name}>{h.name}{h.cities?.length ? ` (${h.cities.join(', ')})` : ''}</span>
                </li>
              ))}
              {collective.map(date => (
                <li key={`c${date}`} className="text-2xs text-text-tertiary flex gap-1.5">
                  <span className="font-semibold text-indigo-400">{date.slice(8)}</span>
                  <span className="truncate">Folga coletiva</span>
                </li>
              ))}
              {holidays.length === 0 && collective.length === 0 && <li className="text-2xs text-text-muted">Sem feriados</li>}
            </ul>
            {folgaCount > 0 && <p className="text-2xs text-indigo-400 mt-1">{folgaCount} folga(s) marcada(s)</p>}
          </div>
        );
      })}
    </div>
  );
}
