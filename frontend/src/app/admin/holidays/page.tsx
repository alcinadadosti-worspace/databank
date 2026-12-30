'use client';

import { useState, useEffect } from 'react';
import {
  getHolidays, createHoliday, updateHoliday, deleteHoliday, getEmployees, getEmployeeCities, setEmployeeCity,
  CITIES, type Holiday, type Employee, type EmployeeCityRow,
} from '@/lib/api';
import { formatDate } from '@/lib/utils';

const HOLIDAY_TYPES = [
  { value: 'national', label: 'Nacional' },
  { value: 'state', label: 'Estadual' },
  { value: 'municipal', label: 'Municipal' },
  { value: 'company', label: 'Empresa' },
] as const;

function getTypeLabel(type: Holiday['type']): string {
  return HOLIDAY_TYPES.find(t => t.value === type)?.label || type;
}

/** Para quem vale o feriado municipal: cidades, ou a lista antiga de nomes */
function municipalScope(holiday: Holiday): string {
  if (holiday.cities?.length) return holiday.cities.join(', ');
  const n = holiday.employee_ids?.length ?? 0;
  return n > 0 ? `${n} colaborador${n !== 1 ? 'es' : ''} · lista antiga` : 'todos';
}

function getTypeColor(type: Holiday['type']): string {
  switch (type) {
    case 'national': return 'bg-red-500/20 text-red-400';
    case 'state': return 'bg-blue-500/20 text-blue-400';
    case 'municipal': return 'bg-green-500/20 text-green-400';
    case 'company': return 'bg-purple-500/20 text-purple-400';
    default: return 'bg-gray-500/20 text-gray-400';
  }
}

export default function AdminHolidays() {
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Form state
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [formData, setFormData] = useState({
    date: '',
    name: '',
    type: 'company' as Holiday['type'],
    recurring: false,
    employee_ids: [] as number[],
    cities: [] as string[],
  });

  // Filter state
  const [filterYear, setFilterYear] = useState(new Date().getFullYear());

  async function loadHolidays() {
    setLoading(true);
    try {
      const [holidaysData, employeesData] = await Promise.all([
        getHolidays(),
        getEmployees(),
      ]);
      setHolidays(holidaysData.holidays);
      setEmployees(employeesData.employees.sort((a, b) => a.name.localeCompare(b.name)));
    } catch (err) {
      console.error('Failed to load holidays:', err);
      setError('Erro ao carregar feriados');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadHolidays();
  }, []);

  function resetForm() {
    setFormData({
      date: '',
      name: '',
      type: 'company',
      recurring: false,
      employee_ids: [],
      cities: [],
    });
    setEditingId(null);
    setShowForm(false);
    setError('');
  }

  function handleEdit(holiday: Holiday) {
    setFormData({
      date: holiday.date,
      name: holiday.name,
      type: holiday.type,
      recurring: holiday.recurring,
      // Com cidades, a lista antiga não vale mais
      employee_ids: holiday.cities?.length ? [] : holiday.employee_ids ?? [],
      cities: holiday.cities ?? [],
    });
    setEditingId(holiday.id);
    setShowForm(true);
    setError('');
  }

  function toggleCity(city: string) {
    setFormData(prev => ({
      ...prev,
      cities: prev.cities.includes(city) ? prev.cities.filter(c => c !== city) : [...prev.cities, city],
    }));
  }

  function toggleEmployeeId(id: number) {
    setFormData(prev => ({
      ...prev,
      employee_ids: prev.employee_ids.includes(id)
        ? prev.employee_ids.filter(eid => eid !== id)
        : [...prev.employee_ids, id],
    }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    const municipal = formData.type === 'municipal';
    if (municipal && formData.cities.length === 0 && formData.employee_ids.length === 0) {
      setError('Feriado municipal: escolha ao menos uma cidade');
      return;
    }
    // Cidades no lugar da lista de nomes; a lista antiga só segue se nenhuma cidade for marcada
    const payload = {
      date: formData.date,
      name: formData.name,
      type: formData.type,
      recurring: formData.recurring,
      cities: municipal && formData.cities.length > 0 ? formData.cities : undefined,
      employee_ids: municipal && formData.cities.length === 0 ? formData.employee_ids : undefined,
    };
    setSaving(true);

    try {
      if (editingId) {
        await updateHoliday(editingId, payload);
      } else {
        await createHoliday(payload);
      }
      await loadHolidays();
      resetForm();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar feriado');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: number) {
    if (!confirm('Tem certeza que deseja excluir este feriado?')) return;

    try {
      await deleteHoliday(id);
      setHolidays(prev => prev.filter(h => h.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir feriado');
    }
  }

  // Filter holidays by year (considering recurring)
  const filteredHolidays = holidays.filter(h => {
    if (h.recurring) return true;
    return h.date.startsWith(String(filterYear));
  }).map(h => {
    if (h.recurring) {
      const [, month, day] = h.date.split('-');
      return { ...h, displayDate: `${filterYear}-${month}-${day}` };
    }
    return { ...h, displayDate: h.date };
  }).sort((a, b) => a.displayDate.localeCompare(b.displayDate));

  // Generate year options
  const currentYear = new Date().getFullYear();
  const yearOptions = Array.from({ length: 5 }, (_, i) => currentYear - 1 + i);

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-text-primary">Feriados</h2>
          <p className="text-sm text-text-tertiary mt-1">
            Cadastre feriados e folgas da empresa
          </p>
        </div>
        <div className="flex items-center gap-3">
          <select
            value={filterYear}
            onChange={(e) => setFilterYear(Number(e.target.value))}
            className="input text-sm"
          >
            {yearOptions.map(year => (
              <option key={year} value={year}>{year}</option>
            ))}
          </select>
          <button
            onClick={() => setShowForm(true)}
            className="btn-primary px-4 py-2 text-sm"
          >
            + Novo Feriado
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-red-500/10 border border-red-500/30 text-red-400 px-4 py-2 rounded text-sm">
          {error}
        </div>
      )}

      {/* Form Modal */}
      {showForm && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-bg-secondary border border-border rounded-lg shadow-xl max-w-lg w-full mx-4 p-6 max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-semibold text-text-primary mb-4">
              {editingId ? 'Editar Feriado' : 'Novo Feriado'}
            </h3>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-text-secondary mb-1">
                  Data
                </label>
                <input
                  type="date"
                  value={formData.date}
                  onChange={(e) => setFormData(prev => ({ ...prev, date: e.target.value }))}
                  required
                  className="input w-full"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-text-secondary mb-1">
                  Nome
                </label>
                <input
                  type="text"
                  value={formData.name}
                  onChange={(e) => setFormData(prev => ({ ...prev, name: e.target.value }))}
                  placeholder="Ex: Natal, Aniversario da Empresa..."
                  required
                  className="input w-full"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-text-secondary mb-1">
                  Tipo
                </label>
                <select
                  value={formData.type}
                  onChange={(e) => setFormData(prev => ({ ...prev, type: e.target.value as Holiday['type'], employee_ids: [], cities: [] }))}
                  className="input w-full"
                >
                  {HOLIDAY_TYPES.map(type => (
                    <option key={type.value} value={type.value}>{type.label}</option>
                  ))}
                </select>
              </div>

              {formData.type === 'municipal' && (
                <div className="space-y-3">
                  <div>
                    <label className="block text-sm font-medium text-text-secondary mb-1">
                      Cidades
                    </label>
                    <p className="text-xs text-text-muted mb-2">
                      Vale para todos que trabalham nessas cidades, inclusive quem for admitido depois. Quem trabalha em outra cidade trabalha normalmente.
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
                      {CITIES.map(city => (
                        <label key={city} className="flex items-center gap-2 px-3 py-2 rounded border border-border hover:bg-bg-hover cursor-pointer">
                          <input
                            type="checkbox"
                            checked={formData.cities.includes(city)}
                            onChange={() => toggleCity(city)}
                            className="w-4 h-4 rounded border-border accent-[var(--accent)]"
                          />
                          <span className="text-sm text-text-primary">{city}</span>
                        </label>
                      ))}
                    </div>
                  </div>

                  {/* Feriado antigo, ainda com lista de nomes */}
                  {formData.employee_ids.length > 0 && formData.cities.length === 0 && (
                    <details className="rounded border border-yellow-500/30 bg-yellow-500/5 px-3 py-2">
                      <summary className="text-xs text-yellow-400 cursor-pointer">
                        Ainda usa a lista antiga de {formData.employee_ids.length} colaborador{formData.employee_ids.length !== 1 ? 'es' : ''}. Marque as cidades acima para trocar pela regra da cidade.
                      </summary>
                      <div className="border border-border rounded-md max-h-48 overflow-y-auto divide-y divide-border-subtle mt-2">
                        {employees.map(emp => (
                          <label
                            key={emp.id}
                            className="flex items-center gap-3 px-3 py-2 hover:bg-bg-hover cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={formData.employee_ids.includes(emp.id)}
                              onChange={() => toggleEmployeeId(emp.id)}
                              className="w-4 h-4 rounded border-border text-accent-primary focus:ring-accent-primary"
                            />
                            <span className="text-sm text-text-primary">{emp.name}</span>
                          </label>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              )}

              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="recurring"
                  checked={formData.recurring}
                  onChange={(e) => setFormData(prev => ({ ...prev, recurring: e.target.checked }))}
                  className="w-4 h-4 rounded border-border text-accent-primary focus:ring-accent-primary"
                />
                <label htmlFor="recurring" className="text-sm text-text-secondary">
                  Repetir todo ano (feriado fixo)
                </label>
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={resetForm}
                  disabled={saving}
                  className="btn-secondary px-4 py-2 text-sm"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="btn-primary px-4 py-2 text-sm"
                >
                  {saving ? 'Salvando...' : (editingId ? 'Atualizar' : 'Criar')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Holidays List */}
      {loading ? (
        <p className="text-sm text-text-tertiary">Carregando...</p>
      ) : filteredHolidays.length === 0 ? (
        <div className="card text-center py-12">
          <p className="text-text-tertiary">Nenhum feriado cadastrado para {filterYear}</p>
          <button
            onClick={() => setShowForm(true)}
            className="mt-4 text-accent-primary hover:underline text-sm"
          >
            Cadastrar primeiro feriado
          </button>
        </div>
      ) : (
        <>
          {/* Mobile Cards View */}
          <div className="lg:hidden space-y-3">
            {filteredHolidays.map((holiday) => (
              <div key={holiday.id} className="card p-3 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium text-text-primary">{holiday.name}</p>
                  <span className={`text-xs px-2 py-1 rounded ${getTypeColor(holiday.type)}`}>
                    {getTypeLabel(holiday.type)}
                  </span>
                </div>
                <p className="text-xs font-mono text-text-secondary">{formatDate(holiday.displayDate)}</p>
                <div className="flex items-center gap-3 text-xs text-text-muted">
                  {holiday.recurring && <span className="text-green-400">Recorrente</span>}
                  {holiday.type === 'municipal' && <span>{municipalScope(holiday)}</span>}
                </div>
                <div className="flex items-center gap-3 pt-1">
                  <button onClick={() => handleEdit(holiday)} className="text-text-muted hover:text-accent-primary transition-colors p-1" title="Editar">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                      <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                    </svg>
                  </button>
                  <button onClick={() => handleDelete(holiday.id)} className="text-text-muted hover:text-red-400 transition-colors p-1" title="Excluir">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <polyline points="3 6 5 6 21 6" />
                      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                    </svg>
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Desktop Table View */}
          <div className="hidden lg:block card p-0 overflow-hidden">
            <table className="w-full">
              <thead>
                <tr className="bg-bg-tertiary text-left text-xs text-text-muted">
                  <th className="px-4 py-3 font-medium">Data</th>
                  <th className="px-4 py-3 font-medium">Nome</th>
                  <th className="px-4 py-3 font-medium">Tipo</th>
                  <th className="px-4 py-3 font-medium">Recorrente</th>
                  <th className="px-4 py-3 font-medium w-24">Acoes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {filteredHolidays.map((holiday) => (
                  <tr key={holiday.id} className="hover:bg-bg-hover transition-colors">
                    <td className="px-4 py-3 text-sm font-mono text-text-secondary">
                      {formatDate(holiday.displayDate)}
                    </td>
                    <td className="px-4 py-3 text-sm text-text-primary font-medium">
                      {holiday.name}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`text-xs px-2 py-1 rounded ${getTypeColor(holiday.type)}`}>
                        {getTypeLabel(holiday.type)}
                      </span>
                      {holiday.type === 'municipal' && (
                        <span className="ml-2 text-xs text-text-muted">({municipalScope(holiday)})</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-sm text-text-secondary">
                      {holiday.recurring ? (
                        <span className="text-green-400">Sim</span>
                      ) : (
                        <span className="text-text-muted">Nao</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => handleEdit(holiday)}
                          className="text-text-muted hover:text-accent-primary transition-colors"
                          title="Editar"
                        >
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                          </svg>
                        </button>
                        <button
                          onClick={() => handleDelete(holiday.id)}
                          className="text-text-muted hover:text-red-400 transition-colors"
                          title="Excluir"
                        >
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <polyline points="3 6 5 6 21 6" />
                            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                          </svg>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* Summary */}
      {!loading && filteredHolidays.length > 0 && (
        <div className="card bg-bg-secondary">
          <div className="flex items-center justify-between text-sm">
            <span className="text-text-muted">Total em {filterYear}:</span>
            <div className="flex items-center gap-4">
              <span className="text-text-primary font-medium">
                {filteredHolidays.length} feriado{filteredHolidays.length !== 1 ? 's' : ''}
              </span>
              <span className="text-text-muted">
                ({filteredHolidays.filter(h => h.recurring).length} recorrentes)
              </span>
            </div>
          </div>
        </div>
      )}

      <EmployeeCitiesSection />
    </div>
  );
}

/**
 * Cidade de quem está em equipe com duas cidades (Supervisoras de base, Dados TI, Inteligência Comercial)
 * ou sem unidade. Os demais herdam a cidade da unidade sozinhos.
 */
function EmployeeCitiesSection() {
  const [people, setPeople] = useState<EmployeeCityRow[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [savingId, setSavingId] = useState<number | null>(null);
  const [rowError, setRowError] = useState<{ id: number; message: string } | null>(null);

  useEffect(() => {
    getEmployeeCities()
      .then(data => setPeople(data.people))
      .catch(err => setLoadError(err instanceof Error ? err.message : 'Erro ao carregar'));
  }, []);

  async function handleChange(row: EmployeeCityRow, value: string) {
    const city = value || null;
    setSavingId(row.id);
    setRowError(null);
    try {
      await setEmployeeCity(row.id, city);
      setPeople(prev => prev?.map(p => (p.id === row.id ? { ...p, city } : p)) ?? prev);
    } catch (err) {
      setRowError({ id: row.id, message: err instanceof Error ? err.message : 'Erro ao salvar' });
    } finally {
      setSavingId(null);
    }
  }

  const missing = people?.filter(p => !p.city).length ?? 0;

  return (
    <div className="card space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-text-primary">Cidade para os feriados municipais</h3>
        <p className="text-xs text-text-tertiary mt-1">
          Supervisoras de base, Dados TI e Inteligência Comercial atendem Penedo e Palmeira dos Índios, e algumas pessoas estão sem unidade. Escolha a cidade de cada uma para os feriados municipais. Os demais colaboradores seguem a cidade da unidade, sem precisar de nada (a Loja Sustentável abre nos feriados municipais).
        </p>
        {missing > 0 && (
          <p className="text-xs text-yellow-400 mt-1">
            {missing} pessoa{missing !== 1 ? 's' : ''} sem cidade: não recebe{missing !== 1 ? 'm' : ''} feriado municipal por cidade até a escolha.
          </p>
        )}
      </div>
      {loadError ? (
        <p className="text-sm text-red-400">{loadError}</p>
      ) : !people ? (
        <p className="text-sm text-text-tertiary">Carregando...</p>
      ) : people.length === 0 ? (
        <p className="text-sm text-text-tertiary">Ninguém precisa de cidade definida.</p>
      ) : (
        <div className="divide-y divide-border-subtle border border-border rounded">
          {people.map(row => (
            <div key={row.id} className="flex flex-col sm:flex-row sm:items-center gap-2 px-3 py-2">
              <div className="flex-1 min-w-0">
                <p className="text-sm text-text-primary truncate">{row.name}</p>
                <p className="text-2xs text-text-muted">{row.unit_name}{row.leader_name ? ` · ${row.leader_name}` : ''}</p>
                {rowError?.id === row.id && <p className="text-2xs text-red-400">{rowError.message}</p>}
              </div>
              <select
                value={row.city ?? ''}
                onChange={e => handleChange(row, e.target.value)}
                disabled={savingId === row.id}
                className={`input text-sm sm:w-56 ${row.city ? '' : 'border-yellow-500/50'}`}
                aria-label={`Cidade de ${row.name}`}
              >
                <option value="">Sem cidade</option>
                {row.options.map(city => <option key={city} value={city}>{city}</option>)}
              </select>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
