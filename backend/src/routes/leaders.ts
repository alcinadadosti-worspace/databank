import { Router, Request, Response } from 'express';
import bcrypt from 'bcrypt';
import * as queries from '../models/queries';
import { syncPunches } from '../jobs/sync-punches';
import { env } from '../config/env';
import { generateToken, requireAuth, type AuthenticatedRequest } from '../middleware/auth';
import { loginLimiter } from '../middleware/rate-limit';

const router = Router();

// Fallback password hash for development (hash of '198738')
// In production, use ADMIN_PASSWORD_HASH env var
const DEV_PASSWORD_HASH = '$2b$10$8K1p/wKQKRRqXk8XgXr5/.XKNz.6vqPZjvr.Bp0F5xX8qDvX8XYXK';

// Manager email authentication mapping
// TODO: Move to database for better maintainability
// rafaela@cpalcina.com removed in Nov/2026 (dismissed; her team went to Michaell)
// jontahenrique@gmail.com removed in Nov/2026 (Jonathan left; Erick and Jordelle took his teams)
const MANAGER_EMAILS: Record<string, string> = {
  'marianessousa02@gmail.com': 'Mariane Santos Sousa',
  'kemillyrafaelly05@hotmail.com': 'Kemilly Rafaelly Souza Silva',
  'alberto@cpalcina.com': 'Alberto Luiz Marinho Batista',
  'romulo@cpalcina.com': 'Romulo Jose Santos Lisboa',
  'tacianep@outlook.com': 'Maria Taciane Pereira Barbosa',
  'leidiane@cpalcina.com': 'Leidiane Souza',
  'erick.cafe@gmail.com': 'Erick Café Santos Júnior',
  'joao_tavares_17@hotmail.com': 'Joao Antonio Tavares Santos',
  'carloscontato148@gmail.com': 'Carlos Eduardo Silva De Oliveira',
  'claramatoschagas@gmail.com': 'Ana Clara de Matos Chagas',
  'vendadiretacpalcina@gmail.com': 'Gessica Aparecida Dos Santos',
  'superboticario12234@gmail.com': 'Jordelle Meygre Costa De Oliveira',
  'michael@cpalcina.com': 'Michaell Jean Nunes De Carvalho',
  'tomas.cpalcina@gmail.com': 'Tomás Azevedo Santos',
  'suzana@cpalcina.com': 'Suzana Martins Tavares',
  'cordeirokeliany@gmail.com': 'Keliany Cordeiro Da Silva',
};

/** POST /api/leaders/auth - Authenticate manager by email */
router.post('/auth', loginLimiter, async (req: Request, res: Response) => {
  try {
    const { email } = req.body;

    if (!email || typeof email !== 'string') {
      res.status(400).json({ error: 'Email é obrigatório' });
      return;
    }

    const normalizedEmail = email.toLowerCase().trim();
    const managerName = MANAGER_EMAILS[normalizedEmail];

    if (!managerName) {
      res.status(401).json({ error: 'Email não autorizado' });
      return;
    }

    // Find the leader by name
    const allLeaders = await queries.getAllLeaders();
    const leader = allLeaders.find(l =>
      l.name.toLowerCase() === managerName.toLowerCase() ||
      l.name_normalized?.toLowerCase() === managerName.toLowerCase()
    );

    if (!leader) {
      res.status(404).json({ error: 'Gestor não encontrado no sistema' });
      return;
    }

    // Generate JWT token
    const token = generateToken({
      id: leader.id,
      name: leader.name,
      role: 'manager',
      email: normalizedEmail,
    });

    res.json({
      success: true,
      token,
      leader: {
        id: leader.id,
        name: leader.name,
        email: normalizedEmail,
      }
    });
  } catch (error) {
    console.error('[leaders] Error authenticating manager:', error);
    res.status(500).json({ error: 'Erro ao autenticar' });
  }
});

/** POST /api/leaders/auth-admin - Authenticate admin by master password */
router.post('/auth-admin', loginLimiter, async (req: Request, res: Response) => {
  try {
    const { password } = req.body;

    if (!password || typeof password !== 'string') {
      res.status(400).json({ error: 'Senha é obrigatória' });
      return;
    }

    // Use env var hash or fallback to dev hash
    const passwordHash = env.ADMIN_PASSWORD_HASH || DEV_PASSWORD_HASH;

    // Compare password with bcrypt
    const isValid = await bcrypt.compare(password, passwordHash);

    if (!isValid) {
      res.status(401).json({ error: 'Senha incorreta' });
      return;
    }

    // Generate JWT token
    const token = generateToken({
      id: 0,
      name: 'Administrador RH',
      role: 'admin',
    });

    res.json({
      success: true,
      token,
      admin: {
        name: 'Administrador RH',
        authenticated: true,
      }
    });
  } catch (error) {
    console.error('[leaders] Error authenticating admin:', error);
    res.status(500).json({ error: 'Erro ao autenticar' });
  }
});

/** GET /api/leaders/verify - Verify current token and return role/identity */
router.get('/verify', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  // If we reach here, requireAuth already validated the token
  res.json({ valid: true, user: req.user });
});

/** GET /api/leaders?sector=... - List leaders, optionally filtered by sector */
router.get('/', async (req: Request, res: Response) => {
  try {
    const sector = req.query.sector as string | undefined;
    const allLeaders = await queries.getAllLeaders();
    // Hide leaders that are just employees (Ravy 16) or no longer on the platform (Rafaela 14, Jonathan 4)
    const visibleLeaders = allLeaders.filter(l => !queries.HIDDEN_LEADER_IDS.includes(l.id));
    const leaders = sector
      ? visibleLeaders.filter(l => l.sector === sector)
      : visibleLeaders;
    const sectors = [...new Set(visibleLeaders.map(l => l.sector).filter(Boolean))].sort() as string[];
    res.json({ leaders, sectors });
  } catch (error) {
    console.error('[leaders] Error fetching leaders:', error);
    res.status(500).json({ error: 'Failed to fetch leaders' });
  }
});

/** GET /api/leaders/:id - Get single leader with their employees */
router.get('/:id', async (req: Request, res: Response) => {
  try {
    const id = parseInt(req.params.id as string, 10);
    if (isNaN(id)) {
      res.status(400).json({ error: 'Invalid leader ID' });
      return;
    }
    const leader = await queries.getLeaderById(id);
    if (!leader) {
      res.status(404).json({ error: 'Leader not found' });
      return;
    }
    const employees = await queries.getEmployeesByLeaderId(id);
    res.json({ leader, employees });
  } catch (error) {
    console.error('[leaders] Error fetching leader:', error);
    res.status(500).json({ error: 'Failed to fetch leader' });
  }
});

// In-memory sync status tracking for manager syncs
interface ManagerSyncStatus {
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
}

const managerSyncJobs = new Map<string, ManagerSyncStatus>();

/** POST /api/leaders/:id/sync - Sync punches for a leader's team (no notifications) */
router.post('/:id/sync', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const leaderId = parseInt(req.params.id as string, 10);
    if (isNaN(leaderId)) {
      res.status(400).json({ error: 'Invalid leader ID' });
      return;
    }
    if (req.user!.role !== 'admin' && req.user!.id !== leaderId) {
      res.status(403).json({ error: 'Acesso negado. Você só pode sincronizar a sua equipe' });
      return;
    }

    // Only this gestor's team (direct reports + secondary approvals) — this used to
    // re-sync every employee in the company
    const team = await queries.getEmployeesByLeaderId(leaderId);
    const teamIds = new Set(team.map(e => e.id));
    if (teamIds.size === 0) {
      res.status(400).json({ error: 'Nenhum colaborador na sua equipe' });
      return;
    }

    const { startDate, endDate } = req.body;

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
    const jobId = `manager_sync_${leaderId}_${Date.now()}`;

    // Create initial status
    const status: ManagerSyncStatus = {
      id: jobId,
      status: 'running',
      startDate,
      endDate,
      totalDays: diffDays,
      synced: 0,
      errors: 0,
      startedAt: new Date().toISOString(),
    };
    managerSyncJobs.set(jobId, status);

    console.log(`[leaders] Manager sync started for leader ${leaderId}: ${startDate} to ${endDate} (${diffDays} days) - Job ${jobId}`);

    // Return immediately with job ID
    res.json({
      success: true,
      message: 'Sync started in background (no notifications)',
      jobId,
      totalDays: diffDays,
    });

    // Run sync in background (after response is sent) - NO NOTIFICATIONS
    setImmediate(async () => {
      const current = new Date(start);

      while (current <= end) {
        const dateStr = current.toISOString().split('T')[0];
        status.currentDate = dateStr;

        try {
          await syncPunches(dateStr, { skipNotifications: true, employeeIds: teamIds });
          status.synced++;
          console.log(`[leaders] Manager sync: ${dateStr} (${status.synced}/${diffDays})`);
        } catch (err) {
          status.errors++;
          console.error(`[leaders] Manager sync error ${dateStr}:`, err);
        }

        current.setDate(current.getDate() + 1);
      }

      // Any failed day (e.g. Sólides API down) must show as an error, not "concluída"
      status.status = status.errors > 0 ? 'error' : 'completed';
      status.completedAt = new Date().toISOString();

      await queries.logAudit('MANAGER_SYNC', 'leader', leaderId,
        `Synced range ${startDate} to ${endDate}: ${status.synced} days synced, ${status.errors} errors`);

      console.log(`[leaders] Manager sync completed: ${status.synced} days synced, ${status.errors} errors`);

      // Clean up old jobs after 1 hour
      setTimeout(() => managerSyncJobs.delete(jobId), 60 * 60 * 1000);
    });
  } catch (error) {
    console.error('[leaders] Error starting manager sync:', error);
    res.status(500).json({ error: 'Failed to start sync' });
  }
});

/** GET /api/leaders/sync-status/:jobId - Get status of a manager sync job */
router.get('/sync-status/:jobId', (req: Request, res: Response) => {
  const jobId = req.params.jobId as string;
  const status = managerSyncJobs.get(jobId);

  if (!status) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }

  res.json(status);
});

export default router;
