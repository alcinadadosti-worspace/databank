'use client';

// Peças visuais do calendário: as mesmas cores na escala da semana, no mês, no ano e nos exemplos
import type { CSSProperties } from 'react';
import { cn } from '@/lib/utils';
import { CALENDARIO_EM_SIMULACAO, FOLGAS_POR_SEMANA, type PersonDay, type WeekCount } from './calendar-model';

export const BLOCKED_STYLE: CSSProperties = {
  backgroundImage: 'repeating-linear-gradient(135deg, rgba(113,113,122,0.22) 0 5px, transparent 5px 10px)',
};

export type Tone =
  | 'work' | 'folga' | 'weekly' | 'collective' | 'compensation' | 'holiday' | 'municipal'
  | 'vacation' | 'partial' | 'blocked' | 'comp_only' | 'not_admitted' | 'choice';

export const TONE_CLASS: Record<Tone, string> = {
  work: 'bg-bg-tertiary text-text-muted border-border-subtle',
  folga: 'bg-indigo-500/25 text-indigo-400 border-indigo-400/50',
  weekly: 'bg-indigo-500/10 text-indigo-400 border-indigo-400/25',
  collective: 'bg-indigo-500/25 text-indigo-400 border-indigo-400/50',
  compensation: 'bg-yellow-500/20 text-yellow-500 border-yellow-500/40',
  holiday: 'bg-red-500/15 text-red-400 border-red-500/30',
  municipal: 'bg-orange-500/15 text-orange-400 border-orange-500/30',
  vacation: 'bg-teal-500/15 text-teal-400 border-teal-500/30',
  partial: 'bg-orange-500/10 text-orange-400 border-orange-500/30',
  blocked: 'text-text-muted border-border-subtle',
  comp_only: 'bg-yellow-500/5 text-yellow-500 border-yellow-500/30 border-dashed',
  not_admitted: 'text-text-muted border-transparent opacity-40',
  choice: 'bg-transparent text-indigo-400 border-indigo-400/60 border-dashed',
};

/** Anel vermelho: a folga caiu no feriado (é gasta) */
export const HOLIDAY_RING = 'ring-2 ring-inset ring-red-400/70';
/** Contorno tracejado: folga nova, ainda não salva */
export const PLANNED_OUTLINE = 'outline-dashed outline-2 outline-indigo-400';
export const PLANNED_COMP_OUTLINE = 'outline-dashed outline-2 outline-yellow-500';

export function dayTone(day: PersonDay): Tone {
  switch (day.kind) {
    case 'folga': return day.compensation ? 'compensation' : 'folga';
    case 'weekly_off': return 'weekly';
    case 'sunday_pref': return 'weekly';
    case 'sunday_work': return 'work';
    // Folga coletiva de quem já tinha as 2 fixas: para essa pessoa é descanso a mais
    case 'collective': return day.countsAsOff ? 'collective' : 'holiday';
    case 'holiday': return day.holiday?.type === 'municipal' ? 'municipal' : 'holiday';
    case 'vacation': return 'vacation';
    case 'partial': return 'partial';
    case 'blocked': return 'blocked';
    case 'compensation_only': return 'comp_only';
    case 'not_admitted': return 'not_admitted';
    default: return 'work';
  }
}

/** Folga (domingo, marcada ou coletiva) que caiu num feriado: foi gasta nele */
export function folgaOnHoliday(day: PersonDay): boolean {
  return !!day.holiday && day.countsAsOff;
}

/** Bolinhas: uma por folga que conta (laranja quando passa de 2) */
export function FolgaDots({ count }: { count: number }) {
  const total = Math.max(FOLGAS_POR_SEMANA, count);
  return (
    <span className="flex gap-0.5" aria-hidden>
      {Array.from({ length: total }, (_, i) => (
        <span
          key={i}
          className={cn(
            'w-1.5 h-1.5 rounded-full',
            i >= count ? 'border border-current opacity-50' : i >= FOLGAS_POR_SEMANA ? 'bg-orange-400' : 'bg-current',
          )}
        />
      ))}
    </span>
  );
}

/** Contador da semana de uma pessoa: "2/2 · completa", "1/2 · falta 1"... */
export function WeekStatusPill({ week, title }: { week: WeekCount; title?: string }) {
  const base = 'inline-flex items-center gap-1.5 text-2xs font-medium px-2 py-0.5 rounded-full whitespace-nowrap';
  switch (week.status) {
    case 'pre': return <span className="text-2xs text-text-muted" title="Antes da escala 5x2">—</span>;
    case 'not_employed': return <span className="text-2xs text-text-muted">ainda não entrou</span>;
    case 'partial_week': return <span className="text-2xs text-text-muted" title={title}>entrou na semana</span>;
    case 'vacation': return <span className={cn(base, 'bg-teal-500/15 text-teal-400')} title={title}>férias</span>;
    default: break;
  }
  const n = week.offCount;
  const tone = week.status === 'ok' ? 'bg-green-500/15 text-green-400'
    : week.status === 'over' ? 'bg-orange-500/15 text-orange-400'
    : week.missing === 1 ? 'bg-yellow-500/15 text-yellow-500'
    : 'bg-red-500/15 text-red-400';
  const text = week.status === 'ok' ? 'completa'
    : week.status === 'over' ? `${week.over} a mais`
    : week.missing === 1 ? 'falta 1' : `faltam ${week.missing}`;
  return (
    <span className={cn(base, tone)} title={title}>
      <FolgaDots count={n} />
      {n}/{FOLGAS_POR_SEMANA} · {text}
    </span>
  );
}

export function Swatch({ tone, ring, planned, className }: { tone: Tone; ring?: boolean; planned?: boolean; className?: string }) {
  return (
    <span
      className={cn('inline-block w-4 h-3 rounded-sm border shrink-0', TONE_CLASS[tone], ring && HOLIDAY_RING, planned && PLANNED_OUTLINE, className)}
      style={tone === 'blocked' ? BLOCKED_STYLE : undefined}
    />
  );
}

export function Legend() {
  const items: { tone: Tone; label: string; ring?: boolean; planned?: boolean }[] = [
    { tone: 'folga', label: 'Folga (conta nas 2)' },
    { tone: 'weekly', label: 'Domingo (obrigatório até 03/01, depois preferencial) ou folga fixa (conta)' },
    { tone: 'folga', ring: true, label: 'Folga que caiu no feriado (gasta)' },
    { tone: 'holiday', label: 'Feriado (descanso a mais)' },
    { tone: 'municipal', label: 'Feriado da cidade' },
    { tone: 'compensation', label: 'Compensação de horas (a mais)' },
    { tone: 'vacation', label: 'Férias' },
    { tone: 'blocked', label: 'Todos trabalham' },
    { tone: 'folga', planned: true, label: CALENDARIO_EM_SIMULACAO ? 'Folga marcada na simulação' : 'Folga nova (ainda não salva)' },
  ];
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1.5">
      {items.map(i => (
        <span key={i.label} className="flex items-center gap-1.5 text-2xs text-text-muted">
          <Swatch tone={i.tone} ring={i.ring} planned={i.planned} />
          {i.label}
        </span>
      ))}
    </div>
  );
}
