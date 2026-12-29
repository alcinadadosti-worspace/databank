'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import LoadError from '@/components/LoadError';
import { getUnitRecords, resyncPunches, type UnitData } from '@/lib/api';
import { todayISO, classificationBadge, classificationLabel } from '@/lib/utils';

export default function FuncionamentoUnidade() {
  const [units, setUnits] = useState<UnitData[]>([]);
  const [isHoliday, setIsHoliday] = useState(false);
  const [date, setDate] = useState(todayISO());
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  const requestSeq = useRef(0);
  const [loadError, setLoadError] = useState('');

  const loadData = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setLoadError('');
    try {
      const data = await getUnitRecords(date);
      if (seq !== requestSeq.current) return;
      setUnits(data.units);
      setIsHoliday(data.is_holiday ?? false);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      console.error('Failed to load unit records:', err);
      setUnits([]);
      setIsHoliday(false);
      setLoadError((err as Error).message || 'erro de comunicação');
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [date]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleResync() {
    setSyncing(true);
    try {
      await resyncPunches(date);
      await loadData();
    } catch (error) {
      console.error('Failed to resync:', error);
      alert('Nao foi possivel atualizar os pontos agora (falha na comunicacao com a Solides). Tente novamente em alguns minutos.');
    } finally {
      setSyncing(false);
    }
  }

  const totalPresent = units.reduce((sum, u) => sum + u.present_count, 0);
  const totalEmployees = units.reduce((sum, u) => sum + u.total_count, 0);

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-text-primary">Funcionamento de Unidade</h2>
          <p className="text-sm text-text-tertiary mt-1">
            {totalPresent} de {totalEmployees} colaboradores presentes
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={handleResync}
            disabled={syncing}
            className="btn-secondary text-sm px-3 py-1.5 flex items-center gap-1.5"
          >
            <svg
              width="14" height="14" viewBox="0 0 24 24" fill="none"
              stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
              className={syncing ? 'animate-spin' : ''}
            >
              <polyline points="23 4 23 10 17 10" />
              <polyline points="1 20 1 14 7 14" />
              <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10" />
              <path d="M20.49 15a9 9 0 0 1-14.85 3.36L1 14" />
            </svg>
            {syncing ? 'Atualizando...' : 'Atualizar Pontos'}
          </button>
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="input max-w-[180px]"
          />
        </div>
      </div>

      {!loading && isHoliday && (
        <div className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-500 text-sm font-medium">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="8" x2="12" y2="12" />
            <line x1="12" y1="16" x2="12.01" y2="16" />
          </svg>
          Feriado — colaboradores não precisam bater ponto neste dia
        </div>
      )}

      {loading ? (
        <p className="text-sm text-text-tertiary">Carregando...</p>
      ) : loadError ? (
        <LoadError message={loadError} onRetry={loadData} />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-5">
          {units.map((unit) => (
            <div key={unit.leader_id + '_' + unit.unit_name} className="card p-0 overflow-hidden">
              {/* Unit header */}
              <div className="px-4 py-3 border-b border-border flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-text-primary">{unit.unit_name}</h3>
                  <p className="text-xs text-text-tertiary">{unit.leader_name}</p>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className={`text-sm font-semibold ${unit.present_count === unit.total_count ? 'text-status-success' : 'text-status-warning'}`}>
                    {unit.present_count}/{unit.total_count}
                  </span>
                </div>
              </div>

              {/* Employee list */}
              <div className="divide-y divide-border-subtle">
                {unit.employees.length === 0 ? (
                  <p className="px-4 py-3 text-xs text-text-tertiary">Nenhum colaborador</p>
                ) : (
                  unit.employees.map((emp) => (
                    <div key={emp.id} className="px-4 py-2.5 flex items-center gap-3 hover:bg-bg-hover transition-colors">
                      {/* Status indicator */}
                      <span
                        className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${
                          emp.present ? 'bg-status-success' : 'bg-status-danger'
                        }`}
                        title={emp.present ? 'Presente' : 'Ausente'}
                      />

                      {/* Name */}
                      <span className={`text-sm flex-1 min-w-0 truncate ${
                        emp.present ? 'text-text-primary' : 'text-text-muted'
                      }`}>
                        {emp.name}
                      </span>

                      {/* Punches */}
                      <div className="flex items-center gap-2 text-xs font-mono text-text-muted flex-shrink-0">
                        {emp.no_punch_required && !(emp.is_on_folga && emp.folga_type === 'integral') ? (
                          <span className="text-2xs font-sans font-medium text-text-tertiary bg-bg-tertiary px-1.5 py-0.5 rounded" title="Colaborador nao bate ponto">Sem ponto</span>
                        ) : emp.is_on_vacation ? (
                          <span className="text-2xs font-sans font-medium text-green-500 bg-green-500/10 px-1.5 py-0.5 rounded">Férias</span>
                        ) : emp.is_on_atestado ? (
                          <span className="text-2xs font-sans font-medium text-teal-600 bg-teal-600/10 px-1.5 py-0.5 rounded" title="Atestado lançado no painel">Atestado</span>
                        ) : emp.is_on_folga && emp.folga_type === 'integral' ? (
                          <span className="text-2xs font-sans font-medium text-blue-400 bg-blue-400/10 px-1.5 py-0.5 rounded">Folga</span>
                        ) : emp.is_exempt_today ? (
                          <span className="text-2xs font-sans font-medium text-text-tertiary bg-bg-tertiary px-1.5 py-0.5 rounded">Isento</span>
                        ) : emp.is_apprentice || emp.is_intern ? (
                          <>
                            <span className="text-2xs font-sans font-medium text-accent-primary bg-accent-primary/10 px-1.5 py-0.5 rounded" title={emp.is_intern ? 'Estagiário' : 'Jovem Aprendiz - 4h/dia'}>{emp.is_intern ? 'EST' : 'JA'}</span>
                            {emp.punch_1 && <span title="Entrada">{emp.punch_1}</span>}
                            {emp.punch_2 && <span title="Saida">{emp.punch_2}</span>}
                            {!emp.punch_1 && (isHoliday || emp.is_on_holiday
                              ? <span className="text-2xs font-sans font-medium text-amber-500 bg-amber-500/10 px-1.5 py-0.5 rounded">Feriado</span>
                              : emp.absence_decision
                                ? <span className={classificationBadge(emp.absence_decision)} title="Decisão registrada pelo gestor no Slack">{classificationLabel(emp.absence_decision)}</span>
                                : <span className="text-status-danger">Sem registro</span>
                            )}
                          </>
                        ) : (
                          <>
                            {emp.punch_1 && <span title="Entrada">{emp.punch_1}</span>}
                            {emp.punch_2 && <span title="Saida almoco">{emp.punch_2}</span>}
                            {emp.punch_3 && <span title="Retorno almoco">{emp.punch_3}</span>}
                            {emp.punch_4 && <span title="Saida">{emp.punch_4}</span>}
                            {!emp.punch_1 && (isHoliday || emp.is_on_holiday
                              ? <span className="text-2xs font-sans font-medium text-amber-500 bg-amber-500/10 px-1.5 py-0.5 rounded">Feriado</span>
                              : emp.absence_decision
                                ? <span className={classificationBadge(emp.absence_decision)} title="Decisão registrada pelo gestor no Slack">{classificationLabel(emp.absence_decision)}</span>
                                : <span className="text-status-danger">Sem registro</span>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
