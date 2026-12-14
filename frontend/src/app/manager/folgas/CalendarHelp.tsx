'use client';

// "Como funciona": regras da escala 5x2 explicadas com exemplos desenhados
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { BLOCKED_STYLE, HOLIDAY_RING, TONE_CLASS, type Tone } from './calendar-ui';

interface ChipSpec {
  day: string;
  tone: Tone;
  label?: string;
  sub?: string;
  /** A folga caiu no feriado */
  ring?: boolean;
}

/** Uma semana desenhada (7 quadradinhos) */
export function MiniWeek({ days }: { days: ChipSpec[] }) {
  return (
    <div className="grid grid-cols-7 gap-1">
      {days.map(d => (
        <div
          key={d.day}
          className={cn(
            'rounded border h-12 px-0.5 flex flex-col items-center justify-center text-center text-[10px] leading-tight',
            TONE_CLASS[d.tone],
            d.ring && HOLIDAY_RING,
          )}
          style={d.tone === 'blocked' ? BLOCKED_STYLE : undefined}
        >
          <span className="opacity-70">{d.day}</span>
          {d.label && <span className="font-semibold">{d.label}</span>}
          {d.sub && <span className="opacity-80">{d.sub}</span>}
        </div>
      ))}
    </div>
  );
}

const work = (day: string): ChipSpec => ({ day, tone: 'work' });

/** O aviso: feriado não gasta folga, mas a folga que cai no feriado é gasta */
export function HolidayRuleBox() {
  return (
    <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 sm:p-4 space-y-3">
      <div className="flex gap-3">
        <span className="w-7 h-7 shrink-0 rounded-full bg-amber-500/20 text-amber-400 flex items-center justify-center text-sm font-bold" aria-hidden>!</span>
        <div className="space-y-1">
          <p className="text-sm font-semibold text-amber-400">Atenção: folga que cai no feriado é gasta</p>
          <p className="text-xs text-text-secondary">
            O feriado <strong className="text-text-primary">não desconta</strong> folga de ninguém: é descanso a mais.
            Mas, se a folga recorrente do dia da pessoa cair justamente no feriado, ela <strong className="text-text-primary">gastou essa folga</strong>.
            Não dá para folgar no feriado e depois tirar as 2 folgas da semana.
          </p>
        </div>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <Example
          title="Feriado num dia de trabalho"
          result={<>Quem folga às terças e pega um feriado na quinta descansa <strong>3 dias</strong>: terça, domingo e o feriado. O feriado não gastou folga.</>}
          ok
        >
          <MiniWeek
            days={[
              work('seg'),
              { day: 'ter', tone: 'folga', label: 'Folga' },
              work('qua'),
              { day: 'qui', tone: 'holiday', label: 'Feriado', sub: 'extra' },
              work('sex'), work('sáb'),
              { day: 'dom', tone: 'weekly', label: 'Folga' },
            ]}
          />
        </Example>
        <Example
          title="Folga que cai no feriado"
          result={<>Quem folga às terças e pega um feriado <strong>na terça</strong> descansa <strong>2 dias</strong>: a folga caiu no feriado e foi gasta, sobra só o domingo. Ela não volta em outro dia.</>}
        >
          <MiniWeek
            days={[
              work('seg'),
              { day: 'ter', tone: 'folga', label: 'Folga', sub: 'feriado', ring: true },
              work('qua'), work('qui'), work('sex'), work('sáb'),
              { day: 'dom', tone: 'weekly', label: 'Folga' },
            ]}
          />
        </Example>
      </div>
    </div>
  );
}

function Example({ title, result, ok, info, children }: {
  title: string; result: ReactNode; ok?: boolean; info?: boolean; children: ReactNode;
}) {
  return (
    <div className="rounded border border-border bg-bg-secondary p-3 space-y-2">
      <p className="text-xs font-semibold text-text-primary">{title}</p>
      {children}
      <p className={cn('text-xs', info ? 'text-indigo-400' : ok ? 'text-green-400' : 'text-amber-400')}>{result}</p>
    </div>
  );
}

/** A partir de janeiro o domingo é preferencial: quem tem 2 folgas em outros dias trabalha no domingo */
export function SundayRuleBox() {
  return (
    <div className="rounded-lg border border-indigo-500/30 bg-indigo-500/5 p-3 sm:p-4 space-y-3">
      <div className="space-y-1">
        <p className="text-sm font-semibold text-indigo-400">A partir de janeiro: domingo é preferencial, não obrigatório</p>
        <p className="text-xs text-text-secondary">
          Até 03/01 o domingo é uma das 2 folgas de todos. A partir de 04/01/2027, o domingo continua sendo a folga preferida,
          mas a pessoa pode trabalhar no domingo: é só marcar as 2 folgas dela em outros dias da semana.
        </p>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <Example
          title="Folga no domingo (o preferido)"
          result={<>Marque <strong>1 folga</strong> na semana: o domingo já é a outra.</>}
          info
        >
          <MiniWeek
            days={[
              work('seg'), work('ter'),
              { day: 'qua', tone: 'folga', label: 'Folga' },
              work('qui'), work('sex'), work('sáb'),
              { day: 'dom', tone: 'weekly', label: 'Domingo', sub: 'preferencial' },
            ]}
          />
        </Example>
        <Example
          title="Trabalha no domingo"
          result={<>Marque <strong>2 folgas</strong> em outros dias: o domingo vira dia de trabalho.</>}
          info
        >
          <MiniWeek
            days={[
              work('seg'),
              { day: 'ter', tone: 'folga', label: 'Folga' },
              work('qua'),
              { day: 'qui', tone: 'folga', label: 'Folga' },
              work('sex'), work('sáb'),
              { day: 'dom', tone: 'work', label: 'Trabalha' },
            ]}
          />
        </Example>
      </div>
      <p className="text-2xs text-text-muted">
        Quem não trabalha aos sábados (cadastro) continua com sábado e domingo como as 2 folgas.
      </p>
    </div>
  );
}

/** As 3 semanas do fim de dezembro, desenhadas */
export function DecemberPlan() {
  const weeks: { title: string; text: ReactNode; days: ChipSpec[] }[] = [
    {
      title: '14 a 20/12',
      text: <>Domingo 20 + <strong>1 dia que você escolhe</strong> (de segunda a sábado) para cada pessoa.</>,
      days: [
        { day: '14', tone: 'choice', label: '?' }, { day: '15', tone: 'choice', label: '?' },
        { day: '16', tone: 'choice', label: '?' }, { day: '17', tone: 'choice', label: '?' },
        { day: '18', tone: 'choice', label: '?' }, { day: '19', tone: 'choice', label: '?' },
        { day: '20', tone: 'weekly', label: 'Folga' },
      ],
    },
    {
      title: '21 a 27/12',
      text: <>O <strong>Natal (25)</strong> é feriado: descanso a mais, não é folga. A <strong>folga de 08/12</strong>, que todos já tiraram, conta como 1 das 2; a outra é o domingo 27. No sábado 26, <strong>todos trabalham</strong>.</>,
      days: [
        work('21'), work('22'), work('23'), work('24'),
        { day: '25', tone: 'holiday', label: 'Natal', sub: 'feriado' },
        { day: '26', tone: 'blocked', label: 'Trab.' },
        { day: '27', tone: 'weekly', label: 'Folga' },
      ],
    },
    {
      title: '28/12 a 03/01',
      text: <>28 a 31/12: <strong>todos trabalham</strong>. 01/01 é feriado (descanso a mais); <strong>02 e 03/01</strong> são as 2 folgas da semana.</>,
      days: [
        { day: '28', tone: 'blocked', label: 'Trab.' }, { day: '29', tone: 'blocked', label: 'Trab.' },
        { day: '30', tone: 'blocked', label: 'Trab.' }, { day: '31', tone: 'blocked', label: 'Trab.' },
        { day: '01', tone: 'holiday', label: 'Feriado', sub: 'extra' },
        { day: '02', tone: 'collective', label: 'Folga', sub: 'coletiva' },
        { day: '03', tone: 'weekly', label: 'Folga' },
      ],
    },
  ];
  return (
    <div className="rounded-lg border border-indigo-500/30 bg-indigo-500/5 p-3 sm:p-4 space-y-3">
      <p className="text-sm font-semibold text-text-primary">Fim de dezembro: como fica cada semana</p>
      <div className="grid grid-cols-7 gap-1 md:ml-[118px] md:max-w-[420px] text-center text-[10px] text-text-muted">
        {['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'].map(d => <span key={d}>{d}</span>)}
      </div>
      {weeks.map(w => (
        <div key={w.title} className="grid gap-2 md:grid-cols-[110px_420px_1fr] md:items-center">
          <p className="text-xs font-semibold text-indigo-400">{w.title}</p>
          <MiniWeek days={w.days} />
          <p className="text-xs text-text-secondary">{w.text}</p>
        </div>
      ))}
      <p className="text-2xs text-text-muted">
        Quem não trabalha aos sábados continua com sábado e domingo como as 2 folgas; para essas pessoas a folga de 08/12 não entra na conta.
      </p>
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 rounded border border-border bg-bg-tertiary p-3">
      <span className="w-6 h-6 shrink-0 rounded-full bg-indigo-500/20 text-indigo-400 flex items-center justify-center text-xs font-bold">{n}</span>
      <div className="space-y-0.5">
        <p className="text-xs font-semibold text-text-primary">{title}</p>
        <p className="text-xs text-text-secondary">{children}</p>
      </div>
    </div>
  );
}

export function HowItWorks({ open, onToggle, showDecember }: { open: boolean; onToggle: () => void; showDecember: boolean }) {
  return (
    <div className="card p-0 overflow-hidden">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-bg-hover transition-colors"
      >
        <span className="flex items-center gap-2">
          <span className="w-6 h-6 rounded-full bg-indigo-500/20 text-indigo-400 flex items-center justify-center text-xs font-bold" aria-hidden>?</span>
          <span className="text-sm font-semibold text-text-primary">Como funciona a escala 5x2</span>
        </span>
        <span className="text-xs text-text-muted">{open ? 'Esconder' : 'Mostrar'}</span>
      </button>
      {open && (
        <div className="px-4 pb-4 space-y-4 animate-fade-in">
          <div className="grid gap-3 md:grid-cols-3">
            <Step n={1} title="2 folgas por semana">
              A semana vai de segunda a domingo e cada pessoa tem 2 folgas. Até 03/01 o domingo é uma delas, obrigatória;
              a partir de janeiro, o domingo é preferencial e a pessoa pode trabalhar nele.
            </Step>
            <Step n={2} title="Marque clicando">
              Na Escala da semana, clique no dia da pessoa. A folga fica tracejada até você clicar em Salvar. Clique de novo para desfazer.
            </Step>
            <Step n={3} title="Confira o contador">
              Cada pessoa mostra quantas folgas já tem: verde = 2 de 2, amarelo ou vermelho = falta folga, laranja = folga a mais.
            </Step>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <div className="rounded border border-green-500/30 bg-green-500/5 p-3 space-y-1.5">
              <p className="text-xs font-semibold text-green-400">Conta nas 2 folgas</p>
              <ul className="text-xs text-text-secondary space-y-1">
                <li>• Domingo: obrigatório até 03/01; depois, preferencial</li>
                <li>• Sábado de quem não trabalha aos sábados (cadastro)</li>
                <li>• Folga marcada do dia todo</li>
                <li>• Folga coletiva (02/01)</li>
                <li>• Folga de 08/12: conta na semana do Natal</li>
                <li>• Folga que cai num feriado: é gasta</li>
              </ul>
            </div>
            <div className="rounded border border-border p-3 space-y-1.5">
              <p className="text-xs font-semibold text-text-tertiary">Não conta (é a mais)</p>
              <ul className="text-xs text-text-secondary space-y-1">
                <li>• Feriado num dia de trabalho: descanso a mais</li>
                <li>• Folga de compensação de horas (banco de horas)</li>
                <li>• Folga parcial (algumas horas)</li>
                <li>• Semana com férias: não precisa marcar folga</li>
              </ul>
            </div>
          </div>

          <HolidayRuleBox />

          <SundayRuleBox />

          {showDecember && <DecemberPlan />}
        </div>
      )}
    </div>
  );
}
