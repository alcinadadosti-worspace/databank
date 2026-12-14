'use client';

// Escala da semana: pessoas nas linhas, dias nas colunas; o clique no dia marca a folga
import { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import {
  FIRST_MONDAY, LAST_MONDAY, HOLIDAY_TYPE_LABEL, WEEKDAY_SHORT, ESCALA_START, SUNDAY_MANDATORY_UNTIL, CALENDARIO_EM_SIMULACAO,
  addDays, clampMonday, dayLabel, firstName, isCompensationFolga, longDate, mondayOf, shortDate,
  weekDates, weekLabel, weekdayOf,
  type CalendarModel, type ClickMode, type TeamMember,
} from './calendar-model';
import {
  BLOCKED_STYLE, HOLIDAY_RING, PLANNED_COMP_OUTLINE, PLANNED_OUTLINE, TONE_CLASS, WeekStatusPill,
  dayTone, folgaOnHoliday,
} from './calendar-ui';

interface Props {
  model: CalendarModel;
  monday: string;
  onMondayChange: (monday: string) => void;
  today: string;
  /** Dia aberto pelo mês/ano: coluna destacada */
  focusDate: string | null;
  mode: ClickMode;
  onModeChange: (mode: ClickMode) => void;
  onTogglePlan: (employeeId: number, date: string, compensation: boolean) => void;
  onBulkPlan: (date: string, employeeIds: number[]) => void;
}

/** Avisos iguais em dias seguidos viram um só ("28 a 31/12: Todos trabalham") */
function groupNotes(dates: string[], noteOf: (d: string) => string | undefined) {
  const groups: { from: string; to: string; note: string }[] = [];
  for (const d of dates) {
    const note = noteOf(d);
    if (!note) continue;
    const last = groups[groups.length - 1];
    if (last && last.note === note && addDays(last.to, 1) === d) last.to = d;
    else groups.push({ from: d, to: d, note });
  }
  return groups;
}

export default function WeekBoard({
  model, monday, onMondayChange, today, focusDate, mode, onModeChange, onTogglePlan, onBulkPlan,
}: Props) {
  const [info, setInfo] = useState<{ employeeId: number; date: string } | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  useEffect(() => { setInfo(null); setFlash(null); }, [monday]);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 6000);
    return () => clearTimeout(t);
  }, [flash]);

  const dates = weekDates(monday);
  const week = model.teamWeek(monday);
  const currentMonday = clampMonday(mondayOf(today));
  const showCity = new Set(model.team.map(m => m.city ?? '')).size > 1;
  const holidayDates = dates.filter(d => model.holidaysOn(d).length > 0);
  const notes = groupNotes(dates, d => model.note(d));

  function handleCell(m: TeamMember, date: string) {
    const action = model.cellAction(m, date, mode);
    if (action.kind === 'none') {
      setInfo(null);
      setFlash(`${firstName(m.name)}, ${dayLabel(date)}: ${action.reason}.`);
      return;
    }
    setFlash(null);
    if (action.kind === 'info') {
      setInfo(info?.employeeId === m.id && info.date === date ? null : { employeeId: m.id, date });
      return;
    }
    setInfo(null);
    onTogglePlan(m.id, date, action.kind === 'plan' ? action.compensation : false);
  }

  return (
    <div className="card p-3 sm:p-4 space-y-3">
      {/* Navegação + resumo */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => onMondayChange(addDays(monday, -7))}
          disabled={monday <= FIRST_MONDAY}
          className="btn-secondary text-sm px-3 disabled:opacity-40"
          aria-label="Semana anterior"
        >
          ‹
        </button>
        <div className="text-center min-w-[190px]">
          <p className="text-sm font-semibold text-text-primary">Semana de {weekLabel(monday)}</p>
          <p className="text-2xs text-text-muted">{week.is5x2 ? 'Escala 5x2: 2 folgas por pessoa' : 'Antes da escala 5x2'}</p>
        </div>
        <button
          type="button"
          onClick={() => onMondayChange(addDays(monday, 7))}
          disabled={monday >= LAST_MONDAY}
          className="btn-secondary text-sm px-3 disabled:opacity-40"
          aria-label="Próxima semana"
        >
          ›
        </button>
        {monday !== currentMonday && (
          <button type="button" onClick={() => onMondayChange(currentMonday)} className="text-xs text-accent hover:underline px-1">
            Semana atual
          </button>
        )}
        {today < ESCALA_START && monday !== mondayOf(ESCALA_START) && (
          <button type="button" onClick={() => onMondayChange(mondayOf(ESCALA_START))} className="text-xs text-accent hover:underline px-1">
            Início da escala (14/12)
          </button>
        )}
        {week.is5x2 && model.team.length > 0 && (
          <div className="flex flex-wrap gap-1.5 sm:ml-auto">
            <span className="text-2xs px-2 py-1 rounded-full bg-green-500/15 text-green-400">{week.ok} completa{week.ok === 1 ? '' : 's'}</span>
            {week.missing > 0 && (
              <span className="text-2xs px-2 py-1 rounded-full bg-red-500/15 text-red-400">
                {week.missing} {week.missing === 1 ? 'pessoa' : 'pessoas'} sem as 2 folgas
              </span>
            )}
            {week.over > 0 && (
              <span className="text-2xs px-2 py-1 rounded-full bg-orange-500/15 text-orange-400">{week.over} com folga a mais</span>
            )}
            {week.vacation > 0 && (
              <span className="text-2xs px-2 py-1 rounded-full bg-teal-500/15 text-teal-400">{week.vacation} de férias</span>
            )}
          </div>
        )}
      </div>

      {/* Avisos da semana */}
      {!week.is5x2 && (
        <p className="rounded border border-border bg-bg-tertiary px-3 py-2 text-xs text-text-secondary">
          A escala 5x2 começa em 14/12/2026. Nesta semana ainda não há contagem de folgas: aqui aparecem só feriados, folgas e férias.
        </p>
      )}
      {holidayDates.length > 0 && (
        <div className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 space-y-1">
          <p className="text-xs font-semibold text-amber-400">
            Feriado nesta semana:{' '}
            {holidayDates.map(d => model.holidaysOn(d).map(h =>
              `${h.name} (${dayLabel(d)}${h.cities?.length ? `, só ${h.cities.join(' e ')}` : ''})`).join(', ')).join(' · ')}
          </p>
          <p className="text-xs text-text-secondary">
            Feriado não gasta folga: quem trabalharia nesse dia descansa a mais. Mas, se a folga recorrente do dia da pessoa cair no feriado,
            a folga é gasta: conta como 1 das 2 da semana e não volta em outro dia.
          </p>
          {holidayDates.some(d => model.rule(d) === 'collective') && (
            <p className="text-xs text-text-secondary">
              Em {holidayDates.filter(d => model.rule(d) === 'collective').map(shortDate).join(', ')} a folga coletiva de todos cai no feriado:
              por isso esse dia já conta como 1 das 2 folgas.
            </p>
          )}
        </div>
      )}
      {notes.length > 0 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1">
          {notes.map(n => (
            <li key={n.from} className="text-xs text-text-secondary">
              <span className="font-semibold text-indigo-400">{n.from === n.to ? dayLabel(n.from) : `${shortDate(n.from)} a ${shortDate(n.to)}`}</span>
              {': '}{n.note}
            </li>
          ))}
        </ul>
      )}

      {/* O que o clique marca */}
      {week.is5x2 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="text-xs text-text-muted">Clique num dia para marcar:</span>
          <div className="inline-flex rounded border border-border bg-bg-elevated p-0.5" role="radiogroup" aria-label="Tipo de folga do clique">
            <button
              type="button"
              role="radio"
              aria-checked={mode === 'folga'}
              onClick={() => onModeChange('folga')}
              className={cn('text-xs px-3 py-1 rounded transition-colors', mode === 'folga' ? 'bg-indigo-500/25 text-indigo-400 font-medium' : 'text-text-secondary hover:text-text-primary')}
            >
              Folga
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={mode === 'compensation'}
              onClick={() => onModeChange('compensation')}
              className={cn('text-xs px-3 py-1 rounded transition-colors', mode === 'compensation' ? 'bg-yellow-500/20 text-yellow-500 font-medium' : 'text-text-secondary hover:text-text-primary')}
            >
              Compensação de horas
            </button>
          </div>
          <span className="text-2xs text-text-muted">
            {mode === 'folga' ? 'Conta como 1 das 2 folgas.' : 'Banco de horas: é a mais, não conta nas 2.'}
            {' '}Clique de novo para desfazer.{' '}
            {CALENDARIO_EM_SIMULACAO
              ? 'É uma simulação: nada é salvo daqui. Folga de verdade: aba Folgas.'
              : 'Nada é salvo até você clicar em Salvar. Folga de algumas horas: use a aba Folgas.'}
          </span>
          {addDays(monday, 6) > SUNDAY_MANDATORY_UNTIL && (
            <p className="w-full text-2xs text-indigo-400">
              Domingo é a folga preferencial, não obrigatória: quem tiver as 2 folgas em outros dias trabalha no domingo.
            </p>
          )}
        </div>
      )}

      {flash && (
        <p className="rounded border border-border bg-bg-elevated px-3 py-2 text-xs text-text-secondary animate-fade-in" role="status">
          {flash}
        </p>
      )}

      {/* Grade */}
      {model.team.length === 0 ? (
        <p className="text-sm text-text-muted py-6 text-center">Sua equipe não tem colaboradores ativos.</p>
      ) : (
        <div className="overflow-x-auto rounded border border-border">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="bg-bg-elevated">
                <th className="sticky left-0 z-10 bg-bg-elevated text-left px-3 py-2 font-medium text-text-muted min-w-[130px]">
                  Colaborador
                </th>
                {dates.map(date => {
                  const wd = weekdayOf(date);
                  const rule = model.rule(date);
                  const bulk = mode === 'folga' && week.is5x2 ? model.missingFreeOn(date) : [];
                  return (
                    <th key={date} className={cn('px-0.5 py-1.5 align-top font-normal', date === focusDate && 'bg-indigo-500/10')}>
                      <div className="flex flex-col items-center gap-0.5 min-w-[70px]">
                        <span className={cn('text-2xs uppercase tracking-wide', wd === 0 ? 'text-indigo-400' : 'text-text-muted')}>
                          {WEEKDAY_SHORT[wd]}
                        </span>
                        <span className={cn('text-sm font-semibold leading-5', date === today ? 'bg-accent text-white rounded-full px-2' : 'text-text-primary')}>
                          {shortDate(date)}
                        </span>
                        {wd === 0 && week.is5x2 && (
                          <span className="text-[10px] leading-tight text-indigo-400">
                            {date <= SUNDAY_MANDATORY_UNTIL ? 'folga obrigatória' : 'folga preferencial'}
                          </span>
                        )}
                        {model.holidaysOn(date).map(h => (
                          <span
                            key={h.name}
                            title={`${h.name} · ${HOLIDAY_TYPE_LABEL[h.type]}${h.cities?.length ? ` (${h.cities.join(', ')})` : ''}`}
                            className={cn(
                              'text-[10px] leading-tight px-1 rounded max-w-[84px] truncate',
                              h.type === 'municipal' ? 'bg-orange-500/15 text-orange-400' : 'bg-red-500/15 text-red-400',
                            )}
                          >
                            {h.name}
                          </span>
                        ))}
                        {rule === 'collective' && <span className="text-[10px] leading-tight px-1 rounded bg-indigo-500/20 text-indigo-400">folga coletiva</span>}
                        {rule === 'compensation_only' && <span className="text-[10px] leading-tight px-1 rounded bg-yellow-500/15 text-yellow-500">só compensação</span>}
                        {rule === 'blocked' && <span className="text-[10px] leading-tight px-1 rounded bg-bg-tertiary text-text-muted">todos trabalham</span>}
                        {bulk.length > 0 && (
                          <button
                            type="button"
                            onClick={() => { setFlash(null); onBulkPlan(date, bulk); }}
                            title={`Marcar folga em ${dayLabel(date)} para quem ainda não tem as 2 folgas da semana: ${bulk.map(id => firstName(model.memberName(id))).join(', ')}`}
                            className="text-[10px] leading-tight text-indigo-400 hover:underline"
                          >
                            + quem falta ({bulk.length})
                          </button>
                        )}
                      </div>
                    </th>
                  );
                })}
                <th className="px-2 py-2 font-medium text-text-muted text-left min-w-[118px]">Folgas na semana</th>
              </tr>
            </thead>
            <tbody>
              {week.rows.map(({ member, week: w }) => {
                const extra = model.explainExtra(w);
                return (
                  <tr key={member.id} className="border-t border-border-subtle">
                    <td className="sticky left-0 z-10 bg-bg-secondary px-3 py-1">
                      <p className="text-text-primary truncate max-w-[180px]" title={member.name}>{member.name}</p>
                      {showCity && (
                        <p className={cn('text-[10px]', member.city ? 'text-text-muted' : 'text-yellow-500')}>
                          {member.city ?? 'cidade não definida'}
                          {!member.municipal_holidays && ' · abre no feriado municipal'}
                        </p>
                      )}
                    </td>
                    {w.days.map(day => {
                      const tone = dayTone(day);
                      const action = model.cellAction(member, day.date, mode);
                      const selected = info?.employeeId === member.id && info.date === day.date;
                      return (
                        <td key={day.date} className={cn('p-0.5', day.date === focusDate && 'bg-indigo-500/10')}>
                          <button
                            type="button"
                            onClick={() => handleCell(member, day.date)}
                            title={day.detail}
                            aria-label={`${member.name}, ${longDate(day.date)}: ${day.detail}`}
                            style={tone === 'blocked' ? BLOCKED_STYLE : undefined}
                            className={cn(
                              'group w-full h-11 rounded border flex flex-col items-center justify-center leading-tight transition-all text-[11px] font-medium select-none',
                              TONE_CLASS[tone],
                              folgaOnHoliday(day) && HOLIDAY_RING,
                              day.planned && (day.compensation ? PLANNED_COMP_OUTLINE : PLANNED_OUTLINE),
                              action.kind === 'plan' && 'cursor-pointer hover:border-indigo-400 hover:bg-indigo-500/10',
                              (action.kind === 'info' || action.kind === 'unplan') && 'cursor-pointer hover:brightness-125',
                              action.kind === 'none' && 'cursor-default',
                              selected && 'ring-2 ring-accent',
                              day.date < today && 'opacity-60',
                            )}
                          >
                            {day.label ? (
                              <span>{day.label}</span>
                            ) : action.kind === 'plan' ? (
                              <span
                                className={cn(
                                  'text-base leading-none opacity-25 group-hover:opacity-100 transition-opacity',
                                  action.compensation ? 'text-yellow-500' : 'text-indigo-400',
                                )}
                                aria-hidden
                              >
                                +
                              </span>
                            ) : null}
                            {day.sub && <span className="text-[10px] font-normal opacity-80">{day.sub}</span>}
                          </button>
                        </td>
                      );
                    })}
                    <td className="px-2 py-1">
                      <WeekStatusPill
                        week={w}
                        title={`Contam nas 2: ${model.explainOff(w)}${extra ? `\nA mais (não contam): ${extra}` : ''}`}
                      />
                      {w.credit && (
                        <p className="mt-0.5 text-[10px] leading-tight text-indigo-400" title="Todo mundo folgou em 08/12: essa folga conta como 1 das 2 desta semana">
                          inclui {w.credit.label.toLowerCase()}
                        </p>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="border-t border-border bg-bg-elevated">
                <td className="sticky left-0 z-10 bg-bg-elevated px-3 py-1.5 text-2xs text-text-muted">Trabalhando</td>
                {dates.map(date => {
                  const s = model.dayStats(date);
                  const restDay = weekdayOf(date) === 0 || ['holiday', 'collective'].includes(model.teamDayKind(date) ?? '');
                  const none = !restDay && s.employed > 0 && s.working === 0;
                  const low = !restDay && s.employed > 1 && s.working * 2 < s.employed;
                  return (
                    <td
                      key={date}
                      title={`${s.working} trabalham · ${s.resting} de folga, feriado ou férias`}
                      className={cn('text-center text-2xs py-1.5', none ? 'text-red-400 font-semibold' : low ? 'text-amber-400' : 'text-text-muted')}
                    >
                      {none ? 'ninguém' : `${s.working} de ${s.employed}`}
                    </td>
                  );
                })}
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {/* Detalhes de uma folga já salva */}
      {info && (() => {
        const member = model.team.find(m => m.id === info.employeeId);
        const day = member ? model.personDay(member, info.date) : null;
        const f = day?.folga;
        if (!member || !day || !f) return null;
        return (
          <div className="rounded border border-border bg-bg-elevated p-3 text-xs space-y-1 animate-fade-in">
            <div className="flex items-start justify-between gap-2">
              <p className="font-semibold text-text-primary">{member.name} · {longDate(info.date)}</p>
              <button type="button" onClick={() => setInfo(null)} className="text-text-muted hover:text-text-primary" aria-label="Fechar">✕</button>
            </div>
            <p className="text-text-secondary">
              {f.type === 'integral' ? 'Folga do dia todo' : `Folga parcial de ${f.hours_off}h`}
              {isCompensationFolga(f) ? ' · compensação de horas' : ''}
              {f.created_by ? ` · marcada por ${f.created_by}` : ''}
            </p>
            <p className="text-text-secondary">{day.detail}.</p>
            <p className="text-text-muted">Para editar ou excluir esta folga, use a aba Folgas.</p>
          </div>
        );
      })()}
    </div>
  );
}
