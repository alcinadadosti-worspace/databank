'use client';

import { useEffect, useMemo, useState } from 'react';
import { createFolga, getFolgaCalendar, type Folga, type FolgaCalendar as CalendarData } from '@/lib/api';
import { cn, todayInSaoPaulo } from '@/lib/utils';
import {
  CALENDARIO_EM_SIMULACAO, CalendarModel, DATA_FROM, DATA_TO, ESCALA_START,
  clampMonday, dayLabel, firstName, mondayOf, monthIndexOf, shortName,
  type ClickMode, type PlannedFolga,
} from './calendar-model';
import { HowItWorks } from './CalendarHelp';
import { Legend } from './calendar-ui';
import { MonthView, YearView } from './MonthYearViews';
import WeekBoard from './WeekBoard';

const HELP_KEY = 'folgas-calendario-ajuda';

// Respostas do servidor em inglês → texto para o gestor
const SERVER_ERRORS: Record<string, string> = {
  'Employee already has a folga scheduled for this date': 'já tem folga nesse dia',
  'Employee is on vacation on this date': 'está de férias nesse dia',
  'Employee not found': 'colaborador não encontrado',
};

type View = 'semana' | 'mes' | 'ano';

interface SaveResult {
  ok: { name: string; date: string }[];
  failed: { name: string; date: string; error: string }[];
}

interface Props {
  managerId: number;
  /** Folgas da equipe (as mesmas da aba Folgas) */
  folgas: Folga[];
  /** Recarrega as folgas depois de salvar */
  onFolgasChanged: () => Promise<void>;
}

export default function FolgaCalendar({ managerId, folgas, onFolgasChanged }: Props) {
  const today = todayInSaoPaulo();
  const startDate = today < ESCALA_START ? ESCALA_START : today;

  const [data, setData] = useState<CalendarData | null>(null);
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [view, setView] = useState<View>('semana');
  const [monday, setMonday] = useState(() => clampMonday(mondayOf(startDate)));
  const [monthIndex, setMonthIndex] = useState(() => monthIndexOf(startDate));
  const [focusDate, setFocusDate] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(true);

  // Folgas escolhidas na tela, ainda não salvas
  const [mode, setMode] = useState<ClickMode>('folga');
  const [planned, setPlanned] = useState<PlannedFolga[]>([]);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<SaveResult | null>(null);

  useEffect(() => {
    try {
      if (localStorage.getItem(HELP_KEY) === 'fechada') setHelpOpen(false);
    } catch { /* navegador sem localStorage */ }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoadError('');
    getFolgaCalendar(managerId, DATA_FROM, DATA_TO)
      .then(d => { if (!cancelled) setData(d); })
      .catch(err => { if (!cancelled) setLoadError(err instanceof Error ? err.message : 'Erro ao carregar o calendário'); });
    return () => { cancelled = true; };
  }, [managerId, reloadKey]);

  // Sair da página com folgas não salvas: o navegador pergunta antes (na simulação não há o que salvar)
  useEffect(() => {
    if (planned.length === 0 || CALENDARIO_EM_SIMULACAO) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [planned.length]);

  const model = useMemo(() => (data ? new CalendarModel(data, folgas, planned) : null), [data, folgas, planned]);

  function toggleHelp() {
    setHelpOpen(open => {
      try { localStorage.setItem(HELP_KEY, open ? 'fechada' : 'aberta'); } catch { /* ignora */ }
      return !open;
    });
  }

  function openWeek(date: string) {
    setMonday(clampMonday(mondayOf(date)));
    setFocusDate(date);
    setView('semana');
  }

  function changeMonday(next: string) {
    setMonday(clampMonday(next));
    setFocusDate(null);
  }

  function togglePlan(employeeId: number, date: string, compensation: boolean) {
    setResult(null);
    setPlanned(prev => (prev.some(p => p.employee_id === employeeId && p.date === date)
      ? prev.filter(p => !(p.employee_id === employeeId && p.date === date))
      : [...prev, { employee_id: employeeId, date, compensation }]));
  }

  function bulkPlan(date: string, ids: number[]) {
    setResult(null);
    setPlanned(prev => [
      ...prev,
      ...ids.filter(id => !prev.some(p => p.employee_id === id && p.date === date))
        .map(id => ({ employee_id: id, date, compensation: false })),
    ]);
  }

  async function save() {
    if (CALENDARIO_EM_SIMULACAO || !model || planned.length === 0 || saving) return;
    const items = [...planned].sort((a, b) =>
      a.date.localeCompare(b.date) || model.memberName(a.employee_id).localeCompare(model.memberName(b.employee_id)));
    const ok: SaveResult['ok'] = [];
    const failed: SaveResult['failed'] = [];
    const note = notes.trim();
    setResult(null);
    setSaving({ done: 0, total: items.length });
    for (let i = 0; i < items.length; i++) {
      const p = items[i];
      const name = model.memberName(p.employee_id);
      try {
        await createFolga({
          employee_id: p.employee_id,
          leader_id: managerId,
          date: p.date,
          type: 'integral',
          notes: note || undefined,
          is_compensation: p.compensation,
        });
        ok.push({ name, date: p.date });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'erro ao salvar';
        failed.push({ name, date: p.date, error: SERVER_ERRORS[message] ?? message });
      }
      setSaving({ done: i + 1, total: items.length });
    }
    setPlanned([]);
    setNotes('');
    try {
      await onFolgasChanged();
    } finally {
      setResult({ ok, failed });
      setSaving(null);
    }
  }

  if (loadError) {
    return (
      <div className="card text-center py-8 space-y-3">
        <p className="text-sm text-red-400">Não consegui carregar o calendário: {loadError}</p>
        <button type="button" onClick={() => setReloadKey(k => k + 1)} className="btn-secondary text-sm">Tentar de novo</button>
      </div>
    );
  }
  if (!data || !model) return <p className="text-sm text-text-muted">Carregando calendário...</p>;

  const withoutCity = data.team.filter(m => !m.city);

  return (
    <div className="space-y-4">
      {/* Cabeçalho */}
      <div className="space-y-1">
        <h3 className="text-sm font-semibold text-text-primary">
          Escala de folgas · dez/2026 a dez/2027
          {CALENDARIO_EM_SIMULACAO && (
            <span className="ml-2 align-middle text-2xs font-medium px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-400">Simulação</span>
          )}
        </h3>
        <p className="text-xs text-text-tertiary">
          {data.cities.length > 0
            ? <>Feriados municipais de: <span className="text-text-secondary">{data.cities.join(', ')}</span></>
            : 'Sua equipe não tem cidade cadastrada: só aparecem os feriados de todos'}
        </p>
        {withoutCity.length > 0 && data.cities.length > 0 && (
          <p className="text-2xs text-yellow-500">
            Sem cidade definida (o RH define): {withoutCity.map(m => firstName(m.name)).join(', ')}. Até lá, os feriados municipais não valem para essas pessoas.
          </p>
        )}
      </div>

      {CALENDARIO_EM_SIMULACAO && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 space-y-1" role="note">
          <p className="text-sm font-semibold text-amber-400">Simulação: a escala 5x2 ainda está em aprovação</p>
          <p className="text-xs text-text-secondary">
            Use este calendário para ver como fica a escala da sua equipe e testar as folgas: clique nos dias à vontade.
            Nada do que você marcar aqui é salvo. Para lançar uma folga de verdade, use a aba <strong className="text-text-primary">Folgas</strong>.
          </p>
        </div>
      )}

      <HowItWorks open={helpOpen} onToggle={toggleHelp} showDecember={today <= '2027-01-03'} />

      {/* Visões */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
        <div className="flex items-center gap-1 bg-bg-elevated border border-border rounded p-1 self-start" role="tablist">
          {([
            ['semana', 'Escala da semana'],
            ['mes', 'Mês'],
            ['ano', 'Ano inteiro'],
          ] as const).map(([v, label]) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              onClick={() => setView(v)}
              className={cn('text-xs px-3 py-1.5 rounded transition-colors', view === v ? 'bg-accent text-white' : 'text-text-secondary hover:text-text-primary')}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="text-2xs text-text-muted">
          {view === 'semana' ? 'Marque as folgas clicando no dia de cada pessoa.' : 'Clique num dia para abrir a escala daquela semana.'}
        </p>
      </div>

      <Legend />

      {result && (
        <div className="card p-3 space-y-1 animate-fade-in" role="status">
          <div className="flex items-start justify-between gap-2">
            <p className="text-sm font-semibold text-text-primary">
              {result.failed.length === 0 ? 'Folgas salvas' : result.ok.length === 0 ? 'Nenhuma folga foi salva' : 'Algumas folgas não foram salvas'}
            </p>
            <button type="button" onClick={() => setResult(null)} className="text-text-muted hover:text-text-primary text-xs" aria-label="Fechar">✕</button>
          </div>
          {result.ok.length > 0 && (
            <p className="text-xs text-green-400">
              ✓ {result.ok.length} salva{result.ok.length > 1 ? 's' : ''}: {result.ok.map(o => `${firstName(o.name)} (${dayLabel(o.date)})`).join(', ')}
            </p>
          )}
          {result.failed.map(f => (
            <p key={`${f.name}-${f.date}`} className="text-xs text-red-400">✕ {f.name}, {dayLabel(f.date)}: {f.error}</p>
          ))}
        </div>
      )}

      {view === 'semana' && (
        <WeekBoard
          model={model}
          monday={monday}
          onMondayChange={changeMonday}
          today={today}
          focusDate={focusDate}
          mode={mode}
          onModeChange={setMode}
          onTogglePlan={togglePlan}
          onBulkPlan={bulkPlan}
        />
      )}
      {view === 'mes' && (
        <MonthView model={model} monthIndex={monthIndex} onMonthChange={setMonthIndex} today={today} onOpenWeek={openWeek} />
      )}
      {view === 'ano' && (
        <YearView
          model={model}
          today={today}
          onOpenWeek={openWeek}
          onOpenMonth={index => { setMonthIndex(index); setView('mes'); }}
        />
      )}

      {planned.length > 0 && (
        <SaveBar
          model={model}
          planned={planned}
          notes={notes}
          onNotesChange={setNotes}
          saving={saving}
          onSave={save}
          onDiscard={() => setPlanned([])}
          onRemove={p => togglePlan(p.employee_id, p.date, p.compensation)}
          simulation={CALENDARIO_EM_SIMULACAO}
        />
      )}
    </div>
  );
}

export function SaveBar({ model, planned, notes, onNotesChange, saving, onSave, onDiscard, onRemove, simulation = false }: {
  model: CalendarModel;
  planned: PlannedFolga[];
  notes: string;
  onNotesChange: (notes: string) => void;
  saving: { done: number; total: number } | null;
  onSave: () => void;
  onDiscard: () => void;
  onRemove: (p: PlannedFolga) => void;
  /** Escala em aprovação: mostra o que foi marcado, mas não salva */
  simulation?: boolean;
}) {
  const sorted = [...planned].sort((a, b) =>
    a.date.localeCompare(b.date) || model.memberName(a.employee_id).localeCompare(model.memberName(b.employee_id)));
  const memberOf = (id: number) => model.team.find(m => m.id === id);
  const onHoliday = sorted.filter(p => {
    const m = memberOf(p.employee_id);
    return !p.compensation && !!m && !!model.holidayFor(m, p.date);
  });
  // Quem fica com mais de 2 folgas na semana por causa de uma folga nova
  const over = new Map<string, string>();
  for (const p of sorted) {
    const m = memberOf(p.employee_id);
    if (!m || p.compensation) continue;
    const week = model.weekCount(m, mondayOf(p.date));
    if (week.status === 'over') over.set(`${m.id}|${week.monday}`, `${firstName(m.name)} (semana de ${dayLabel(week.monday)})`);
  }
  // Quem passa a trabalhar no domingo por ficar com 2 folgas em outros dias (domingo preferencial)
  const sundayWork = new Map<string, string>();
  for (const p of sorted) {
    const m = memberOf(p.employee_id);
    if (!m || p.compensation) continue;
    const sunday = model.sundayWorkIn(m, mondayOf(p.date));
    if (sunday) sundayWork.set(`${m.id}|${sunday.date}`, `${firstName(m.name)} (${dayLabel(sunday.date)})`);
  }
  const n = planned.length;

  return (
    <div className="sticky bottom-3 z-20 rounded-lg border-2 border-indigo-400/50 bg-bg-elevated shadow-2xl p-3 sm:p-4 space-y-3 animate-slide-up">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-text-primary">
          {simulation
            ? `${n} folga${n > 1 ? 's' : ''} na simulação`
            : `${n} folga${n > 1 ? 's' : ''} nova${n > 1 ? 's' : ''}, ainda não salva${n > 1 ? 's' : ''}`}
        </p>
        <button type="button" onClick={onDiscard} disabled={!!saving} className="text-xs text-text-muted hover:text-red-400 disabled:opacity-40">
          {simulation ? 'Limpar simulação' : 'Descartar todas'}
        </button>
      </div>
      <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
        {sorted.map(p => {
          const holiday = onHoliday.includes(p);
          return (
            <span
              key={`${p.employee_id}|${p.date}`}
              className={cn(
                'inline-flex items-center gap-1.5 text-2xs px-2 py-1 rounded-full border border-dashed',
                p.compensation ? 'border-yellow-500/60 text-yellow-500' : 'border-indigo-400/60 text-indigo-400',
              )}
            >
              {shortName(model.memberName(p.employee_id))} · {dayLabel(p.date)}
              {p.compensation && ' · compensação'}
              {holiday && <span className="text-red-400">· no feriado</span>}
              <button
                type="button"
                onClick={() => onRemove(p)}
                disabled={!!saving}
                className="hover:text-red-400 disabled:opacity-40"
                aria-label={`Tirar a folga de ${model.memberName(p.employee_id)} em ${dayLabel(p.date)}`}
              >
                ✕
              </button>
            </span>
          );
        })}
      </div>
      {onHoliday.length > 0 && (
        <p className="text-xs text-amber-400">
          Atenção: {onHoliday.length === 1 ? 'a folga de ' : 'as folgas de '}
          {onHoliday.map(p => `${firstName(model.memberName(p.employee_id))} (${dayLabel(p.date)})`).join(', ')}
          {onHoliday.length === 1 ? ' cai no feriado' : ' caem em feriado'}. Folga que cai no feriado é gasta: conta como
          1 das 2 da semana e não volta em outro dia.
        </p>
      )}
      {sundayWork.size > 0 && (
        <p className="text-xs text-indigo-400">
          Vão trabalhar no domingo, porque ficam com as 2 folgas em outros dias: {[...sundayWork.values()].join(', ')}.
          Se a pessoa também folgar no domingo, marque a folga do domingo.
        </p>
      )}
      {over.size > 0 && (
        <p className="text-xs text-orange-400">
          Ficam com mais de 2 folgas na semana: {[...over.values()].join(', ')}. Se for banco de horas, tire a folga e marque de novo como Compensação de horas.
        </p>
      )}
      {simulation ? (
        <p className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-400">
          Simulação: a escala 5x2 ainda está em aprovação e nada é salvo daqui. Para lançar uma folga de verdade, use a aba Folgas.
        </p>
      ) : (
      <div className="flex flex-col sm:flex-row gap-2">
        <input
          type="text"
          value={notes}
          onChange={e => onNotesChange(e.target.value)}
          placeholder="Observação para essas folgas (opcional)"
          maxLength={200}
          disabled={!!saving}
          className="input flex-1 text-xs"
        />
        <button
          type="button"
          onClick={onSave}
          disabled={!!saving}
          className="btn-primary text-sm whitespace-nowrap disabled:opacity-50"
        >
          {saving ? `Salvando ${saving.done} de ${saving.total}...` : `Salvar ${n} folga${n > 1 ? 's' : ''}`}
        </button>
      </div>
      )}
    </div>
  );
}
