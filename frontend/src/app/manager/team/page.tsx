'use client';

import { useEffect, useRef, useState } from 'react';
import DateRangePicker from '@/components/DateRangePicker';
import LoadError from '@/components/LoadError';
import RecordsTable from '@/components/RecordsTable';
import { getLeaderRecords, type DailyRecord } from '@/lib/api';
import { daysAgo, todayISO } from '@/lib/utils';
import { useManagerAuth } from '../ManagerAuthContext';

export default function ManagerTeam() {
  const { manager } = useManagerAuth();
  const [records, setRecords] = useState<DailyRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const requestSeq = useRef(0);
  const lastRequest = useRef<{ start: string; end: string } | null>(null);
  const [loadError, setLoadError] = useState('');

  async function loadRecords(start: string, end: string) {
    if (!manager) return;
    const seq = ++requestSeq.current;
    lastRequest.current = { start, end };
    setLoading(true);
    setLoadError('');
    try {
      const data = await getLeaderRecords(manager.id, start, end);
      if (seq !== requestSeq.current) return; // a newer period was asked meanwhile
      setRecords(data.records);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      console.error('Failed to load records:', err);
      // The previous period's records must not stay under the new dates
      setRecords([]);
      setLoadError((err as Error).message || 'erro de comunicação');
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }

  // Initial load with the DateRangePicker's default range (last 30 days)
  useEffect(() => {
    if (manager) loadRecords(daysAgo(30), todayISO());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manager?.id]);

  if (!manager) {
    return null;
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <div>
        <h2 className="text-lg font-semibold text-text-primary">Equipe</h2>
        <p className="text-sm text-text-tertiary mt-1">Registros dos colaboradores do seu setor</p>
      </div>

      <DateRangePicker onRangeChange={loadRecords} />

      {loading ? (
        <p className="text-sm text-text-tertiary">Carregando...</p>
      ) : loadError ? (
        <LoadError message={loadError} onRetry={() => lastRequest.current && loadRecords(lastRequest.current.start, lastRequest.current.end)} />
      ) : (
        <RecordsTable records={records} showEmployee certificateAuth="manager" />
      )}
    </div>
  );
}
