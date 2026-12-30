import { Router, Request, Response } from 'express';
import * as queries from '../models/queries';
import { syncPunches } from '../jobs/sync-punches';
import { sendEmployeeAlert, sendManagerDailySummary, getSlackApp } from '../slack/bot';
import { recalculateDay, recalculateEditedDay } from '../services/day-recalc';
import { mergeEditedPunches, punchOrderError } from '../services/punch-edit';
import {
  getSolidesRoster, listSlackUsers, suggestSlackAccounts, buildRosterView, defaultSecondaryApprover,
  buildPanelEmployee, computePendencias, computeCardDefaults,
  buildEmployeeTransfer, currentJourney, currentSaturday,
} from '../services/employee-admin';
import { CITIES, isCity } from '../config/constants';

const router = Router();

/** GET /api/admin/audit-logs?limit=100&offset=0 */
router.get('/audit-logs', async (req: Request, res: Response) => {
  try {
    const limit = parseInt(req.query.limit as string, 10) || 100;
    const offset = parseInt(req.query.offset as string, 10) || 0;
    const logs = await queries.getAuditLogs(limit, offset);
    res.json({ logs });
  } catch (error) {
    console.error('[admin] Error fetching audit logs:', error);
    res.status(500).json({ error: 'Failed to fetch audit logs' });
  }
});

/** GET /api/admin/export?start=YYYY-MM-DD&end=YYYY-MM-DD - Export records as CSV */
router.get('/export', async (req: Request, res: Response) => {
  try {
    const { start, end } = req.query;
    if (!start || !end || typeof start !== 'string' || typeof end !== 'string') {
      res.status(400).json({ error: 'start and end parameters required' });
      return;
    }

    const result = await queries.getAllRecordsRange(start, end);
    // Without pagination options, getAllRecordsRange returns an array
    const records = Array.isArray(result) ? result : result.data;

    const csvHeader = 'Data,Colaborador,Líder,Entrada,Saída Almoço,Retorno Almoço,Saída,Total(min),Diferença(min),Classificação,Justificativa,Ajuste manual\n';
    // Free text (justifications, edit notes) may contain quotes/commas/newlines
    const csvText = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const csvRows = records.map((r: any) => {
      const manualEdit = !r.edited_by
        ? ''
        : r.edit_note
          ? `${r.edit_note} (por ${r.edit_note_by || r.edited_by})`
          : `Sem motivo informado (por ${r.edited_by})`;
      return [
        r.date,
        csvText(r.employee_name),
        csvText(r.leader_name),
        r.punch_1 || '',
        r.punch_2 || '',
        r.punch_3 || '',
        r.punch_4 || '',
        r.total_worked_minutes ?? '',
        r.difference_minutes ?? '',
        r.classification || '',
        csvText(r.justification_reason),
        csvText(manualEdit),
      ].join(',');
    }).join('\n');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename=banco-horas-${start}-${end}.csv`);
    res.send('\uFEFF' + csvHeader + csvRows);
  } catch (error) {
    console.error('[admin] Error exporting:', error);
    res.status(500).json({ error: 'Failed to export' });
  }
});

/** GET /api/admin/dashboard - Overview stats */
router.get('/dashboard', async (_req: Request, res: Response) => {
  try {
    const stats = await queries.getDashboardStats();
    res.json(stats);
  } catch (error) {
    console.error('[admin] Error fetching dashboard:', error);
    res.status(500).json({ error: 'Failed to fetch dashboard' });
  }
});

/** POST /api/admin/leader-slack - Set a leader's Slack ID */
router.post('/leader-slack', async (req: Request, res: Response) => {
  try {
    const { leaderId, slackId } = req.body;
    if (!leaderId || !slackId) {
      res.status(400).json({ error: 'leaderId and slackId required' });
      return;
    }
    await queries.updateLeaderSlackId(Number(leaderId), slackId);
    res.json({ success: true, message: `Leader ${leaderId} slack_id set to ${slackId}` });
  } catch (error) {
    console.error('[admin] Error updating leader:', error);
    res.status(500).json({ error: 'Failed to update leader' });
  }
});

/** POST /api/admin/resync?date=YYYY-MM-DD - Re-sync punches for a specific date */
router.post('/resync', async (req: Request, res: Response) => {
  try {
    const date = (req.query.date as string) || (req.body && req.body.date);
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      res.status(400).json({ error: 'date parameter required (YYYY-MM-DD)' });
      return;
    }
    console.log(`[admin] Manual resync requested for ${date}`);
    await syncPunches(date, { skipNotifications: true });
    res.json({ success: true, message: `Resync completed for ${date}` });
  } catch (error) {
    console.error('[admin] Error resyncing:', error);
    res.status(500).json({ error: 'Failed to resync' });
  }
});

// In-memory sync status tracking
interface SyncStatus {
  id: string;
  status: 'running' | 'completed' | 'error';
  startDate: string;
  endDate: string;
  totalDays: number;
  synced: number;
  errors: number;
  currentDate?: string;
  startedAt: string;
  completedAt?: string;
  errorMessage?: string;
}

const syncJobs = new Map<string, SyncStatus>();

/** POST /api/admin/sync-range - Start sync punches for a date range (runs in background) */
router.post('/sync-range', async (req: Request, res: Response) => {
  try {
    const { startDate, endDate, skipNotifications } = req.body;

    if (!startDate || !endDate) {
      res.status(400).json({ error: 'startDate and endDate are required' });
      return;
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      res.status(400).json({ error: 'Dates must be in YYYY-MM-DD format' });
      return;
    }

    const start = new Date(startDate);
    const end = new Date(endDate);

    if (start > end) {
      res.status(400).json({ error: 'startDate must be before or equal to endDate' });
      return;
    }

    const diffTime = end.getTime() - start.getTime();
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;

    if (diffDays > 90) {
      res.status(400).json({ error: 'Maximum range is 90 days' });
      return;
    }

    // Generate unique job ID
    const jobId = `sync_${Date.now()}`;

    // Create initial status
    const status: SyncStatus = {
      id: jobId,
      status: 'running',
      startDate,
      endDate,
      totalDays: diffDays,
      synced: 0,
      errors: 0,
      startedAt: new Date().toISOString(),
    };
    syncJobs.set(jobId, status);

    console.log(`[admin] Sync range started: ${startDate} to ${endDate} (${diffDays} days) - Job ${jobId}`);

    // Return immediately with job ID
    res.json({
      success: true,
      message: 'Sync started in background',
      jobId,
      totalDays: diffDays,
    });

    // Run sync in background (after response is sent)
    setImmediate(async () => {
      const current = new Date(start);

      while (current <= end) {
        const dateStr = current.toISOString().split('T')[0];
        status.currentDate = dateStr;

        try {
          await syncPunches(dateStr, { skipNotifications: !!skipNotifications });
          status.synced++;
          console.log(`[admin] Synced ${dateStr} (${status.synced}/${diffDays})`);
        } catch (err) {
          status.errors++;
          console.error(`[admin] Error syncing ${dateStr}:`, err);
        }

        current.setDate(current.getDate() + 1);
      }

      // Any failed day (e.g. Sólides API down) must show as an error, not "concluída"
      status.status = status.errors > 0 ? 'error' : 'completed';
      status.completedAt = new Date().toISOString();

      await queries.logAudit('SYNC_RANGE', 'admin', undefined,
        `Synced range ${startDate} to ${endDate}: ${status.synced} days synced, ${status.errors} errors`);

      console.log(`[admin] Sync completed: ${status.synced} days synced, ${status.errors} errors`);

      // Clean up old jobs after 1 hour
      setTimeout(() => syncJobs.delete(jobId), 60 * 60 * 1000);
    });
  } catch (error) {
    console.error('[admin] Error starting sync-range:', error);
    res.status(500).json({ error: 'Failed to start sync' });
  }
});

/** GET /api/admin/sync-status/:jobId - Get status of a sync job */
router.get('/sync-status/:jobId', (req: Request, res: Response) => {
  const jobId = req.params.jobId as string;
  const status = syncJobs.get(jobId);

  if (!status) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }

  res.json(status);
});

/** POST /api/admin/employee-schedule - Configure employee work schedule */
router.post('/employee-schedule', async (req: Request, res: Response) => {
  try {
    const { employeeId, reducedSchedule, expectedMinutes } = req.body;

    if (!employeeId || typeof reducedSchedule !== 'boolean' || !expectedMinutes) {
      res.status(400).json({ error: 'employeeId, reducedSchedule (boolean), and expectedMinutes are required' });
      return;
    }

    await queries.setApprentice(Number(employeeId), reducedSchedule, Number(expectedMinutes));

    await queries.logAudit('EMPLOYEE_SCHEDULE_UPDATE', 'employee', employeeId,
      `Set reducedSchedule=${reducedSchedule}, expectedMinutes=${expectedMinutes}`);

    res.json({
      success: true,
      message: `Employee ${employeeId} schedule updated: ${expectedMinutes} min/day, reducedSchedule=${reducedSchedule}`
    });
  } catch (error) {
    console.error('[admin] Error updating employee schedule:', error);
    res.status(500).json({ error: 'Failed to update employee schedule' });
  }
});

/** POST /api/admin/employee-exemption-days - Set recurring day-of-week exemptions for an employee */
router.post('/employee-exemption-days', async (req: Request, res: Response) => {
  try {
    const { employeeId, exemptionDays, reason } = req.body;

    if (!employeeId || !Array.isArray(exemptionDays) || typeof reason !== 'string') {
      res.status(400).json({ error: 'employeeId, exemptionDays (array of 0-6), and reason (string) are required' });
      return;
    }

    const validDays = exemptionDays.every((d: unknown) => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6);
    if (!validDays) {
      res.status(400).json({ error: 'exemptionDays must be integers between 0 (Sun) and 6 (Sat)' });
      return;
    }

    await queries.setExemptionDays(Number(employeeId), exemptionDays, reason);

    await queries.logAudit('EMPLOYEE_EXEMPTION_DAYS_UPDATE', 'employee', employeeId,
      `Set exemption_days=${JSON.stringify(exemptionDays)}, reason="${reason}"`);

    res.json({
      success: true,
      message: `Employee ${employeeId} exemption days updated`,
      exemptionDays,
      reason,
    });
  } catch (error) {
    console.error('[admin] Error updating employee exemption days:', error);
    res.status(500).json({ error: 'Failed to update employee exemption days' });
  }
});

/** GET /api/admin/employees - List all employees with their settings */
router.get('/employees', async (_req: Request, res: Response) => {
  try {
    const employees = await queries.getAllEmployees();
    res.json({ employees });
  } catch (error) {
    console.error('[admin] Error fetching employees:', error);
    res.status(500).json({ error: 'Failed to fetch employees' });
  }
});

// ─── Cidade de cada pessoa (feriados municipais) ───────────────

/**
 * GET /api/admin/employee-cities - People whose card has two cities (Supervisoras de
 * base, Dados TI, Inteligência Comercial) or no card at all, with the city the RH set; everyone else
 * takes their card's city on their own. city null = no municipal holiday until set.
 */
router.get('/employee-cities', async (_req: Request, res: Response) => {
  try {
    const people = (await queries.getAllEmployees())
      .map(e => ({ e, cardCities: queries.cityOptionsFor(e) }))
      .filter(({ cardCities }) => cardCities.length !== 1)
      .map(({ e, cardCities }) => ({ e, options: cardCities.length > 1 ? cardCities : CITIES }))
      .map(({ e, options }) => ({
        id: e.id,
        name: e.name,
        unit_name: queries.resolveUnitName(e),
        leader_name: e.leader_name ?? null,
        options,
        city: queries.employeeCity(e),
      }))
      .sort((a, b) => (a.unit_name ?? '').localeCompare(b.unit_name ?? '') || a.name.localeCompare(b.name));
    res.json({ people });
  } catch (error) {
    console.error('[admin] Error listing employee cities:', error);
    res.status(500).json({ error: 'Failed to list employee cities' });
  }
});

/** PUT /api/admin/employee/:id/city { city: one of CITIES | null } */
router.put('/employee/:id/city', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id as string, 10);
    if (isNaN(id)) {
      res.status(400).json({ error: 'Invalid employee ID' });
      return;
    }
    const employee = await queries.getEmployeeById(id);
    if (!employee) {
      res.status(404).json({ error: 'Colaborador não encontrado' });
      return;
    }
    const city = req.body?.city ?? null;
    if (city !== null && !isCity(city)) {
      res.status(400).json({ error: `Cidade inválida. Use: ${CITIES.join(', ')}` });
      return;
    }
    const options = queries.cityOptionsFor(employee);
    if (city !== null && options.length > 0 && !options.includes(city)) {
      res.status(400).json({ error: `${queries.resolveUnitName(employee)} fica em ${options.join(' ou ')}` });
      return;
    }
    await queries.setEmployeeCity(id, city);
    await queries.logAudit('EMPLOYEE_CITY_UPDATED', 'employee', id,
      `${employee.name}: cidade ${employee.city ?? '(nenhuma)'} → ${city ?? '(nenhuma)'}`);
    res.json({ success: true, city });
  } catch (error) {
    console.error('[admin] Error setting employee city:', error);
    res.status(500).json({ error: 'Failed to set employee city' });
  }
});

// ─── Cadastro pelo painel do RH (Sólides and Slack are only read) ──────────

const SOLIDES_UNAVAILABLE = 'Não consegui consultar a Sólides agora. Tente de novo em alguns minutos.';

/**
 * The gestores the RH can choose (import and "Trocar gestor"), with their cards.
 * Hidden (dismissed/merged) gestores are left out, except `keepHidden` — the person's
 * current gestor/substitute in "Trocar gestor", flagged `hidden` so they're only kept.
 */
function leaderOptions(leaders: queries.Leader[], employees: queries.Employee[], keepHidden: (number | null | undefined)[] = []) {
  const byId = new Map(leaders.map(l => [l.id, l]));
  const isHidden = (id: number) => queries.HIDDEN_LEADER_IDS.includes(id);
  return leaders
    .filter(l => !isHidden(l.id) || keepHidden.includes(l.id))
    .map(l => {
      const units = queries.unitChoicesForLeader(l.id);
      const defaultSecondary = defaultSecondaryApprover(l.id, employees);
      return {
        id: l.id,
        name: l.name,
        sector: l.sector,
        units,
        // cards = several stores; own = their own card; channel = no card (Canal VD/Loja heads)
        kind: queries.UNIT_OPTIONS_BY_LEADER[l.id] ? 'cards' : units.required ? 'channel' : 'own',
        own_card: units.required ? null : queries.resolveUnitName({ name: '', leader_id: l.id }),
        // A hidden gestor can't be chosen, so it's never suggested
        default_secondary_approver_id: defaultSecondary !== null && isHidden(defaultSecondary) ? null : defaultSecondary,
        // The whole team's alerts are covered by someone else (vacation, leave)
        alert_cover_name: l.cover_leader_id ? byId.get(l.cover_leader_id)?.name ?? null : null,
        hidden: isHidden(l.id),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** GET /api/admin/solides/roster - Active Sólides people (with "already registered") + gestores for the import form */
router.get('/solides/roster', async (_req: Request, res: Response) => {
  let roster;
  try {
    roster = await getSolidesRoster(false);
  } catch (error) {
    console.error('[admin] Sólides roster failed:', error);
    res.status(502).json({ error: SOLIDES_UNAVAILABLE });
    return;
  }
  try {
    const [employees, leaders] = await Promise.all([queries.getAllEmployees(), queries.getAllLeaders()]);
    res.json({
      people: buildRosterView(roster, employees),
      leaders: leaderOptions(leaders, employees),
      card_defaults: computeCardDefaults(employees, queries.resolveUnitName),
    });
  } catch (error) {
    console.error('[admin] Error building roster:', error);
    res.status(500).json({ error: 'Falha ao carregar a lista da Sólides' });
  }
});

/** GET /api/admin/solides/:solidesId/slack-suggestions - Slack accounts that look like this person (users.list, read-only) */
router.get('/solides/:solidesId/slack-suggestions', async (req: Request, res: Response) => {
  try {
    const roster = await getSolidesRoster(false);
    const person = roster.find(p => p.id === String(req.params.solidesId));
    if (!person) {
      res.status(404).json({ error: 'Essa pessoa não está entre os ativos da Sólides' });
      return;
    }
    let users;
    try {
      users = await listSlackUsers();
    } catch (error) {
      console.error('[admin] Slack users.list failed:', error);
      res.json({ suggestions: [], warning: 'Não consegui consultar o Slack agora; informe o Slack ID manualmente.' });
      return;
    }
    const employees = await queries.getAllEmployees();
    res.json({ suggestions: suggestSlackAccounts(person, users, employees) });
  } catch (error) {
    console.error('[admin] Error suggesting Slack accounts:', error);
    res.status(502).json({ error: SOLIDES_UNAVAILABLE });
  }
});

/** POST /api/admin/employees/import - Registers someone from Sólides. No Slack message is sent. */
router.post('/employees/import', async (req: Request, res: Response) => {
  let roster;
  try {
    // Fresh read: the name, admission date and "still active" come from Sólides at this moment
    roster = await getSolidesRoster(false, true);
  } catch (error) {
    console.error('[admin] Sólides roster failed:', error);
    res.status(502).json({ error: SOLIDES_UNAVAILABLE });
    return;
  }
  try {
    const [employees, allLeaders] = await Promise.all([queries.getAllEmployees(), queries.getAllLeaders()]);
    // Same list the import screen offers: a hidden (dismissed) leader can't be chosen as gestor
    const leaders = allLeaders.filter(l => !queries.HIDDEN_LEADER_IDS.includes(l.id));
    const check = buildPanelEmployee(req.body, { roster, employees, leaders, unitChoices: queries.unitChoicesForLeader });
    if (!check.ok) {
      res.status(check.status).json({ error: check.error });
      return;
    }
    const employee = await queries.insertEmployeeFromPanel(check.input);
    const leaderName = leaders.find(l => l.id === employee.leader_id)?.name ?? `gestor ${employee.leader_id}`;
    await queries.logAudit('EMPLOYEE_IMPORTED', 'employee', employee.id,
      `Importado da Sólides pelo painel do RH: ${employee.name} (Sólides ${employee.solides_employee_id}) → ${leaderName}` +
      `${employee.unit_name ? ` / ${employee.unit_name}` : ''}${employee.no_punch_required ? ' (sem ponto)' : ''}`);
    res.status(201).json({ employee });
  } catch (error) {
    if ((error as Error)?.name === 'EmployeeConflictError') {
      res.status(409).json({ error: (error as Error).message });
      return;
    }
    console.error('[admin] Error importing employee:', error);
    res.status(500).json({ error: 'Falha ao cadastrar o colaborador' });
  }
});

/** GET /api/admin/solides/pendencias - Sólides × Databank differences for the RH to act on */
router.get('/solides/pendencias', async (_req: Request, res: Response) => {
  let active;
  let fired;
  try {
    [active, fired] = await Promise.all([getSolidesRoster(false, true), getSolidesRoster(true, true)]);
  } catch (error) {
    console.error('[admin] Sólides roster failed:', error);
    res.status(502).json({ error: SOLIDES_UNAVAILABLE });
    return;
  }
  try {
    const [employees, leaders] = await Promise.all([queries.getAllEmployees(), queries.getAllLeaders()]);
    res.json(computePendencias(active, fired, employees, leaders, queries.resolveUnitName));
  } catch (error) {
    console.error('[admin] Error computing pendências:', error);
    res.status(500).json({ error: 'Falha ao calcular as pendências' });
  }
});

/** Is this Sólides ID active or dismissed there? Never blocks a removal when Sólides is down. */
async function solidesStatusFor(solidesId: string | null): Promise<{ status: 'ativo' | 'demitido' | 'nao_encontrado' | 'sem_id' | 'indisponivel'; name: string | null }> {
  if (!solidesId) return { status: 'sem_id', name: null };
  try {
    const active = (await getSolidesRoster(false)).find(p => p.id === solidesId);
    if (active) return { status: 'ativo', name: active.name };
    const fired = (await getSolidesRoster(true)).find(p => p.id === solidesId);
    return fired ? { status: 'demitido', name: fired.name } : { status: 'nao_encontrado', name: null };
  } catch (error) {
    console.error('[admin] Sólides status failed:', error);
    return { status: 'indisponivel', name: null };
  }
}

/** GET /api/admin/employee/:id/removal-summary - What removing this employee touches (shown before confirming) */
router.get('/employee/:id/removal-summary', async (req: Request, res: Response) => {
  try {
    const employeeId = parseInt(req.params.id as string, 10);
    if (isNaN(employeeId)) {
      res.status(400).json({ error: 'Invalid employee ID' });
      return;
    }
    const employee = await queries.getEmployeeById(employeeId);
    if (!employee) {
      res.status(404).json({ error: 'Colaborador não encontrado' });
      return;
    }
    const [summary, solides] = await Promise.all([
      queries.getEmployeeRemovalSummary(employee),
      solidesStatusFor(employee.solides_employee_id ? String(employee.solides_employee_id) : null),
    ]);
    res.json({
      employee: { id: employee.id, name: employee.name, leader_id: employee.leader_id, solides_employee_id: employee.solides_employee_id },
      summary,
      solides,
    });
  } catch (error) {
    console.error('[admin] Error building removal summary:', error);
    res.status(500).json({ error: 'Falha ao carregar os dados do colaborador' });
  }
});

/** DELETE /api/admin/employee/:id - Removes a dismissed employee (registration + vacation due dates; history stays) */
router.delete('/employee/:id', async (req: Request, res: Response) => {
  try {
    const employeeId = parseInt(req.params.id as string, 10);
    if (isNaN(employeeId)) {
      res.status(400).json({ error: 'Invalid employee ID' });
      return;
    }

    const employee = await queries.getEmployeeById(employeeId);
    if (!employee) {
      res.status(404).json({ error: 'Colaborador não encontrado' });
      return;
    }

    // Still active in Sólides: only with the explicit confirmation from the panel
    const solides = await solidesStatusFor(employee.solides_employee_id ? String(employee.solides_employee_id) : null);
    if (solides.status === 'ativo' && req.query.confirmar_ativo !== '1') {
      res.status(409).json({ error: 'Na Sólides essa pessoa ainda está ativa. Confirme no painel para remover mesmo assim.' });
      return;
    }

    const { vacation_schedules_removed } = await queries.removeEmployeeKeepingHistory(employeeId);
    await queries.logAudit('EMPLOYEE_DELETED', 'employee', employeeId,
      `Removido pelo painel do RH: ${employee.name} (gestor ${employee.leader_id}, Sólides ${employee.solides_employee_id ?? '-'}); ` +
      `${vacation_schedules_removed} vencimento(s) de férias removido(s); histórico mantido` +
      `${solides.status === 'ativo' ? ' — ainda ativo na Sólides, remoção confirmada no painel' : ''}`);

    res.json({ success: true, message: `${employee.name} removido(a)`, vacation_schedules_removed });
  } catch (error) {
    console.error('[admin] Error deleting employee:', error);
    res.status(500).json({ error: 'Failed to delete employee' });
  }
});

// ─── Trocar gestor / loja pelo painel do RH (nothing is sent to anyone) ─────

const SATURDAY_TEXT: Record<string, string> = { ate_12: 'até 12h', ate_14: 'até 14h', nao_trabalha: 'não trabalha' };

/** GET /api/admin/employee/:id/transfer-options - Current gestor/store/substitute/Saturday + the gestores to choose from */
router.get('/employee/:id/transfer-options', async (req: Request, res: Response) => {
  try {
    const employeeId = parseInt(req.params.id as string, 10);
    if (isNaN(employeeId)) {
      res.status(400).json({ error: 'Invalid employee ID' });
      return;
    }
    const employee = await queries.getEmployeeFresh(employeeId);
    if (!employee) {
      res.status(404).json({ error: 'Colaborador não encontrado' });
      return;
    }
    const [employees, leaders, summary] = await Promise.all([
      queries.getAllEmployees(), queries.getAllLeaders(), queries.getEmployeeRemovalSummary(employee),
    ]);
    const leaderName = (id: number | null | undefined) => (id ? leaders.find(l => l.id === id)?.name ?? `gestor ${id}` : null);
    res.json({
      employee: {
        id: employee.id,
        name: employee.name,
        // Some old script-made registrations have no gestor
        leader_id: employee.leader_id ?? null,
        leader_name: leaderName(employee.leader_id),
        unit_name: employee.unit_name ?? null,
        card: queries.resolveUnitName(employee),
        secondary_approver_id: employee.secondary_approver_id ?? null,
        no_punch_required: employee.no_punch_required === true,
        journey: currentJourney(employee),
        saturday: currentSaturday(employee),
        alert_cover_leader_id: employee.alert_cover_leader_id ?? null,
        alert_cover_name: leaderName(employee.alert_cover_leader_id),
      },
      pending: { adjustments: summary.pending_adjustments, justifications: summary.pending_justifications },
      leaders: leaderOptions(leaders, employees, [employee.leader_id, employee.secondary_approver_id]),
      card_defaults: computeCardDefaults(employees, queries.resolveUnitName),
    });
  } catch (error) {
    console.error('[admin] Error loading transfer options:', error);
    res.status(500).json({ error: 'Falha ao carregar os dados do colaborador' });
  }
});

/** POST /api/admin/employee/:id/transfer - Moves someone to another gestor/store. No Slack message is sent. */
router.post('/employee/:id/transfer', async (req: Request, res: Response) => {
  try {
    const employeeId = parseInt(req.params.id as string, 10);
    if (isNaN(employeeId)) {
      res.status(400).json({ error: 'Invalid employee ID' });
      return;
    }
    const employee = await queries.getEmployeeFresh(employeeId);
    if (!employee) {
      res.status(404).json({ error: 'Colaborador não encontrado' });
      return;
    }
    // The form was built from `from` (what the RH saw): if the registration changed since,
    // the RH must look again — otherwise the form's Saturday would undo someone else's change
    const from = req.body?.from ?? {};
    const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);
    if (!same(from.leader_id, employee.leader_id)
      || !same(from.secondary_approver_id, employee.secondary_approver_id)
      || !same(from.unit_name, employee.unit_name)
      || !same(from.alert_cover_leader_id, employee.alert_cover_leader_id)
      || from.saturday !== currentSaturday(employee)) {
      res.status(409).json({ error: 'O cadastro dessa pessoa mudou enquanto a tela estava aberta. Feche e abra de novo.' });
      return;
    }

    const allLeaders = await queries.getAllLeaders();
    const check = buildEmployeeTransfer(req.body, {
      employee,
      leaders: allLeaders,
      hiddenLeaderIds: queries.HIDDEN_LEADER_IDS,
      unitChoices: queries.unitChoicesForLeader,
      resolveUnit: queries.resolveUnitName,
    });
    if (!check.ok) {
      res.status(check.status).json({ error: check.error });
      return;
    }

    // Same registration that was checked above: the transaction refuses if any field moved since
    await queries.transferEmployee(employeeId, employee, { ...check.update });

    const name = (id: number | null | undefined) => (id ? allLeaders.find(l => l.id === id)?.name ?? `gestor ${id}` : '-');
    const u = check.update;
    const changes: string[] = [];
    if (u.leader_id !== undefined) changes.push(`gestor ${name(employee.leader_id)} → ${name(u.leader_id)}`);
    if (check.card_before !== check.card_after) changes.push(`card ${check.card_before ?? '(nenhum)'} → ${check.card_after ?? '(nenhum)'}`);
    if (u.secondary_approver_id !== undefined) changes.push(`substituto ${name(employee.secondary_approver_id)} → ${name(u.secondary_approver_id)}`);
    if (u.works_saturday !== undefined) {
      const after = !u.works_saturday ? 'nao_trabalha' : u.saturday_minutes === 360 ? 'ate_14' : 'ate_12';
      changes.push(`sábado ${SATURDAY_TEXT[currentSaturday(employee)]} → ${SATURDAY_TEXT[after]}`);
    }
    if (u.alert_cover_leader_id === null) changes.push(`desvio de alertas para ${name(employee.alert_cover_leader_id)} removido`);
    // The change is already saved: a failed log must not tell the RH it wasn't
    try {
      await queries.logAudit('EMPLOYEE_TRANSFERRED', 'employee', employeeId,
        `Alterado pelo painel do RH: ${employee.name} — ${changes.join('; ')}`);
    } catch (error) {
      console.error('[admin] Transfer saved but the audit log failed:', error);
    }

    res.json({ success: true, message: `${employee.name}: ${changes.join('; ')}.` });
  } catch (error) {
    if ((error as Error)?.name === 'EmployeeChangedError') {
      res.status(409).json({ error: (error as Error).message });
      return;
    }
    console.error('[admin] Error transferring employee:', error);
    res.status(500).json({ error: 'Falha ao trocar o gestor' });
  }
});

/** PUT /api/admin/record/:id - Manually edit a daily record's punches */
router.put('/record/:id', async (req: Request, res: Response) => {
  try {
    const recordId = parseInt(req.params.id as string, 10);
    if (isNaN(recordId)) {
      res.status(400).json({ error: 'Invalid record ID' });
      return;
    }

    const { punch_1, punch_2, punch_3, punch_4, editedBy, reason } = req.body;

    // Validate time format (HH:MM or null)
    const timeRegex = /^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/;
    const punches = [punch_1, punch_2, punch_3, punch_4];
    for (const p of punches) {
      if (p !== null && p !== '' && !timeRegex.test(p)) {
        res.status(400).json({ error: `Invalid time format: ${p}. Use HH:MM` });
        return;
      }
    }

    // Get the existing record
    const existingRecord = await queries.getDailyRecordById(recordId);
    if (!existingRecord) {
      res.status(404).json({ error: 'Record not found' });
      return;
    }

    // Get employee info for recalculation (RH may fix records of dismissed
    // employees, who are no longer registered — recalc with the default schedule)
    const employee = (await queries.getEmployeeById(existingRecord.employee_id)) ?? { id: existingRecord.employee_id };

    // Recalculate hours with new punches
    // Only what the person changed on screen (punch-edit.ts)
    const merged = mergeEditedPunches(existingRecord, { punch_1, punch_2, punch_3, punch_4 }, req.body.original_punches);
    const orderError = punchOrderError(merged, existingRecord);
    if (orderError) {
      res.status(400).json({ error: orderError });
      return;
    }
    const punchSet = { punch1: merged.punch_1, punch2: merged.punch_2, punch3: merged.punch_3, punch4: merged.punch_4 };

    const calcResult = await recalculateEditedDay(punchSet, existingRecord.date, employee, existingRecord.classification);

    // Build old values for audit
    const oldValues = {
      punch_1: existingRecord.punch_1,
      punch_2: existingRecord.punch_2,
      punch_3: existingRecord.punch_3,
      punch_4: existingRecord.punch_4,
    };

    const edit = queries.buildManualEdit(reason, editedBy || 'RH', existingRecord);

    // Update the record
    const updated = await queries.updateDailyRecordPunches(
      recordId,
      merged.punch_1,
      merged.punch_2,
      merged.punch_3,
      merged.punch_4,
      calcResult?.totalWorkedMinutes ?? null,
      calcResult?.differenceMinutes ?? null,
      calcResult?.classification ?? null,
      edit
    );

    if (!updated) {
      res.status(404).json({ error: 'Record not found' });
      return;
    }

    // Log the manual edit with details
    await queries.logAudit('MANUAL_PUNCH_EDIT', 'daily_record', recordId,
      JSON.stringify({
        editedBy: edit.editedBy,
        reason: edit.note || 'Correção manual',
        date: existingRecord.date,
        employeeId: existingRecord.employee_id,
        oldValues,
        newValues: merged,
      })
    );

    res.json({
      success: true,
      message: 'Registro atualizado com sucesso',
      record: {
        id: recordId,
        ...merged,
        total_worked_minutes: calcResult?.totalWorkedMinutes ?? null,
        difference_minutes: calcResult?.differenceMinutes ?? null,
        classification: calcResult?.classification ?? null,
        edit_note: edit.note,
        edit_note_by: edit.noteBy,
        edited_by: edit.editedBy,
        edited_at: edit.editedAt,
      },
    });
  } catch (error) {
    console.error('[admin] Error editing record:', error);
    res.status(500).json({ error: 'Failed to edit record' });
  }
});

/** POST /api/admin/test-slack - Test Slack bot connection */
router.post('/test-slack', async (req: Request, res: Response) => {
  try {
    const app = getSlackApp();
    if (!app) {
      res.status(400).json({
        success: false,
        error: 'Slack não configurado. Verifique SLACK_BOT_TOKEN, SLACK_APP_TOKEN e SLACK_SIGNING_SECRET no .env'
      });
      return;
    }

    const { type = 'employee' } = req.body;
    const today = new Date().toISOString().split('T')[0];

    if (type === 'employee') {
      // Send test employee alert
      await sendEmployeeAlert(
        null, // will use SLACK_TEST_USER_ID
        'Colaborador Teste',
        today,
        450, // 7h30 worked
        -30, // 30min late
        'late',
        99999 // fake record ID
      );
      res.json({
        success: true,
        message: 'Alerta de teste (atraso) enviado! Verifique seu Slack.'
      });
    } else if (type === 'manager') {
      // Send test manager summary
      await sendManagerDailySummary(
        null, // will use SLACK_TEST_USER_ID
        'Gestor Teste',
        today,
        [
          { employee_name: 'Maria Silva', classification: 'late', difference_minutes: -25, justification_reason: 'Trânsito' },
          { employee_name: 'João Santos', classification: 'overtime', difference_minutes: 45, justification_reason: null },
          { employee_name: 'Ana Costa', classification: 'late', difference_minutes: -15, justification_reason: 'Atestado médico' },
        ]
      );
      res.json({
        success: true,
        message: 'Resumo de gestor de teste enviado! Verifique seu Slack.'
      });
    } else {
      res.status(400).json({ error: 'type must be "employee" or "manager"' });
    }
  } catch (error) {
    console.error('[admin] Error testing Slack:', error);
    res.status(500).json({ error: 'Falha ao enviar teste: ' + (error as Error).message });
  }
});

/** POST /api/admin/run-daily-check - Run the end-of-day check manually */
router.post('/run-daily-check', async (req: Request, res: Response) => {
  try {
    const { checkPreviousDayRecords, sendDailyManagerAlerts } = await import('../jobs/manager-daily-alert');
    const { date } = req.body;

    if (date) {
      // Run for specific date (not implemented yet, just run for yesterday)
      console.log(`[admin] Running daily check for: ${date}`);
    }

    await sendDailyManagerAlerts();

    res.json({
      success: true,
      message: 'Verificacao de fim de dia executada! Registros do dia anterior foram processados.'
    });
  } catch (error) {
    console.error('[admin] Error running daily check:', error);
    res.status(500).json({ error: 'Falha ao executar verificacao: ' + (error as Error).message });
  }
});

/** POST /api/admin/test-reminder - Test punch reminder */
router.post('/test-reminder', async (req: Request, res: Response) => {
  try {
    const { sendPunchReminder } = await import('../slack/bot');
    const app = getSlackApp();
    if (!app) {
      res.status(400).json({
        success: false,
        error: 'Slack nao configurado.'
      });
      return;
    }

    const { type = 'entry' } = req.body;

    if (type === 'entry') {
      await sendPunchReminder(null, 'Colaborador Teste', 'entry', 10);
      res.json({
        success: true,
        message: 'Lembrete de entrada enviado! Verifique seu Slack.'
      });
    } else if (type === 'lunch_return') {
      await sendPunchReminder(null, 'Colaborador Teste', 'lunch_return', 10);
      res.json({
        success: true,
        message: 'Lembrete de retorno do almoco enviado! Verifique seu Slack.'
      });
    } else if (type === 'exit') {
      await sendPunchReminder(null, 'Colaborador Teste', 'exit', 10);
      res.json({
        success: true,
        message: 'Lembrete de saida enviado! Verifique seu Slack.'
      });
    } else {
      res.status(400).json({ error: 'type must be "entry", "lunch_return", or "exit"' });
    }
  } catch (error) {
    console.error('[admin] Error testing reminder:', error);
    res.status(500).json({ error: 'Falha ao enviar teste: ' + (error as Error).message });
  }
});

/** POST /api/admin/recalculate-saturdays - Recalculate all Saturday records with wrong hours */
router.post('/recalculate-saturdays', async (req: Request, res: Response) => {
  try {
    const { startDate, endDate } = req.body;

    if (!startDate || !endDate) {
      res.status(400).json({ error: 'startDate e endDate são obrigatórios (YYYY-MM-DD)' });
      return;
    }

    console.log(`[admin] Recalculating Saturday records from ${startDate} to ${endDate}`);

    // Get all records in the date range
    const allRecords = await queries.getAllRecordsRange(startDate, endDate);
    const records = Array.isArray(allRecords) ? allRecords : allRecords.data;

    // Employee map for the per-employee Saturday schedule (saturday_minutes, legacy name list)
    const allEmployees = await queries.getAllEmployees();
    const employeeById = new Map(allEmployees.map(e => [e.id, e]));

    // Filter only Saturdays with suspicious values (overtime > 60min on Saturday is suspicious)
    const saturdayRecords = records.filter((r: any) => {
      const date = new Date(r.date + 'T12:00:00Z');
      const isSaturday = date.getUTCDay() === 6;
      // Consider records with difference > 60 or < -60 as potentially wrong
      const suspicious = r.difference_minutes !== null && Math.abs(r.difference_minutes) > 60;
      return isSaturday && suspicious;
    });

    console.log(`[admin] Found ${saturdayRecords.length} suspicious Saturday records`);

    let fixed = 0;
    const results: any[] = [];

    for (const record of saturdayRecords) {
      // Skip if no punches
      if (!record.punch_1 && !record.punch_2) continue;

      // Recalculate using correct Saturday logic
      const punchSet = {
        punch1: record.punch_1 || null,
        punch2: record.punch_2 || null,
        punch3: record.punch_3 || null,
        punch4: record.punch_4 || null,
      };

      // Same rules as the sync (folga, atestado, vacation); a gestor's decision is never recalculated
      if (!['normal', 'late', 'overtime'].includes(record.classification ?? '')) continue;
      const employee = employeeById.get(record.employee_id) ?? { id: record.employee_id };
      const calcResult = await recalculateDay(punchSet, record.date, employee);

      if (calcResult.totalWorkedMinutes !== null) {
        const oldDiff = record.difference_minutes;
        const newDiff = calcResult.differenceMinutes;

        // Only update if values actually changed
        if (oldDiff !== newDiff) {
          await queries.updateDailyRecordPunches(
            record.id,
            record.punch_1 || null,
            record.punch_2 || null,
            record.punch_3 || null,
            record.punch_4 || null,
            calcResult.totalWorkedMinutes,
            calcResult.differenceMinutes,
            calcResult.classification
          );

          results.push({
            id: record.id,
            date: record.date,
            employee_name: record.employee_name,
            oldDifference: oldDiff,
            newDifference: newDiff,
            oldClassification: record.classification,
            newClassification: calcResult.classification,
          });

          fixed++;
        }
      }
    }

    await queries.logAudit('SATURDAY_RECALCULATION', 'system', undefined,
      `Recalculated ${fixed} Saturday records from ${startDate} to ${endDate}`);

    console.log(`[admin] Fixed ${fixed} Saturday records`);

    res.json({
      success: true,
      message: `Recalculados ${fixed} registros de sábado`,
      totalChecked: saturdayRecords.length,
      totalFixed: fixed,
      details: results,
    });
  } catch (error) {
    console.error('[admin] Error recalculating Saturdays:', error);
    res.status(500).json({ error: 'Falha ao recalcular: ' + (error as Error).message });
  }
});

/** POST /api/admin/debug-manager-summary - Debug why manager summary isn't being sent */
router.post('/debug-manager-summary', async (req: Request, res: Response) => {
  try {
    const { date } = req.body;
    const targetDate = date || (() => {
      const yesterday = new Date();
      yesterday.setDate(yesterday.getDate() - 1);
      return yesterday.toISOString().split('T')[0];
    })();

    console.log(`[debug] Checking manager summary for date: ${targetDate}`);

    // Get all records for the date
    const records = await queries.attachJustifications(await queries.getDailyRecordsByDate(targetDate));
    console.log(`[debug] Found ${records.length} records`);

    if (records.length === 0) {
      res.json({
        date: targetDate,
        totalRecords: 0,
        message: 'Nenhum registro encontrado para esta data',
        debug: { records: [] }
      });
      return;
    }

    // Group by leader + alert recipient (alert_cover_leader_id can send part of a team elsewhere)
    const byLeader = new Map<string, {
      leaderId: number;
      leaderName: string;
      leaderSlackId: string | null;
      records: typeof records;
    }>();

    for (const record of records) {
      const leaderId = (record as any).leader_id;
      console.log(`[debug] Record ${record.id}: employee=${(record as any).employee_name}, leader_id=${leaderId}, classification=${record.classification}, diff=${record.difference_minutes}`);

      if (!leaderId) {
        console.log(`[debug] Skipping record ${record.id} - no leader_id`);
        continue;
      }

      const key = `${leaderId}|${(record as any).leader_slack_id}`;
      if (!byLeader.has(key)) {
        byLeader.set(key, {
          leaderId,
          leaderName: (record as any).leader_name || 'Sem Nome',
          leaderSlackId: (record as any).leader_slack_id,
          records: [],
        });
      }
      byLeader.get(key)!.records.push(record);
    }

    // Check what would be sent to each leader
    const leaderSummaries: any[] = [];

    for (const { leaderId, ...data } of byLeader.values()) {
      const alertRecords = data.records.filter(
        r => r.classification !== 'normal' && Math.abs(r.difference_minutes || 0) >= 11
      );

      leaderSummaries.push({
        leaderId,
        leaderName: data.leaderName,
        leaderSlackId: data.leaderSlackId,
        totalRecords: data.records.length,
        alertRecords: alertRecords.length,
        wouldSendSummary: alertRecords.length > 0,
        records: data.records.map(r => ({
          employee: (r as any).employee_name,
          classification: r.classification,
          difference_minutes: r.difference_minutes,
          passesFilter: r.classification !== 'normal' && Math.abs(r.difference_minutes || 0) >= 11,
        })),
      });
    }

    const wouldSend = leaderSummaries.filter(l => l.wouldSendSummary);

    res.json({
      date: targetDate,
      totalRecords: records.length,
      leadersWithRecords: byLeader.size,
      leadersWhoWouldReceiveSummary: wouldSend.length,
      message: wouldSend.length > 0
        ? `${wouldSend.length} gestor(es) receberiam resumo`
        : 'Nenhum gestor receberia resumo (sem registros com alertas >= 11 min)',
      leaderSummaries,
    });
  } catch (error) {
    console.error('[admin] Error debugging manager summary:', error);
    res.status(500).json({ error: 'Falha ao debugar: ' + (error as Error).message });
  }
});

/** POST /api/admin/send-manager-summary - Force send manager summary for a specific date */
router.post('/send-manager-summary', async (req: Request, res: Response) => {
  try {
    const { date } = req.body;
    if (!date) {
      res.status(400).json({ error: 'date é obrigatório (YYYY-MM-DD)' });
      return;
    }

    console.log(`[admin] Force sending manager summary for: ${date}`);

    const records = await queries.attachJustifications(await queries.getDailyRecordsByDate(date));

    if (records.length === 0) {
      res.json({ success: false, message: 'Nenhum registro encontrado para esta data' });
      return;
    }

    // Group by leader + alert recipient (alert_cover_leader_id can send part of a team elsewhere)
    const byLeader = new Map<string, {
      leaderId: number;
      leaderName: string;
      leaderSlackId: string | null;
      records: typeof records;
    }>();

    for (const record of records) {
      const leaderId = (record as any).leader_id;
      if (!leaderId) continue;

      const key = `${leaderId}|${(record as any).leader_slack_id}`;
      if (!byLeader.has(key)) {
        byLeader.set(key, {
          leaderId,
          leaderName: (record as any).leader_name || 'Sem Nome',
          leaderSlackId: (record as any).leader_slack_id,
          records: [],
        });
      }
      byLeader.get(key)!.records.push(record);
    }

    let sent = 0;
    const results: any[] = [];

    for (const { leaderId, ...data } of byLeader.values()) {
      try {
        await sendManagerDailySummary(
          data.leaderSlackId,
          data.leaderName,
          date,
          data.records.map(r => ({
            employee_name: (r as any).employee_name || 'Desconhecido',
            classification: r.classification || 'normal',
            difference_minutes: r.difference_minutes || 0,
            justification_reason: (r as any).justification_reason,
          }))
        );
        sent++;
        results.push({ leaderId, leaderName: data.leaderName, status: 'sent' });
      } catch (err) {
        results.push({ leaderId, leaderName: data.leaderName, status: 'error', error: String(err) });
      }
    }

    res.json({
      success: true,
      date,
      totalLeaders: byLeader.size,
      summariesSent: sent,
      results,
    });
  } catch (error) {
    console.error('[admin] Error sending manager summary:', error);
    res.status(500).json({ error: 'Falha ao enviar: ' + (error as Error).message });
  }
});

export default router;
