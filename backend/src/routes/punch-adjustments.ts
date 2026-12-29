import { notificationsPaused } from '../services/notification-switch';
import { Router, Request, Response } from 'express';
import * as queries from '../models/queries';
import {
  validateBody,
  punchAdjustmentApprovalSchema,
  punchAdjustmentRejectionSchema
} from '../middleware/validation';
import { sendReinforcePunchAdjustmentAlert, sendPunchAdjustmentReviewNotification } from '../slack/bot';
import { recalculateEditedDay } from '../services/day-recalc';
import { mergeEditedPunches, punchOrderError, type DayPunches } from '../services/punch-edit';
import { timeSchema } from '../middleware/validation';

const router = Router();

/**
 * The day's punches after an approval. The page sends the 4 fields plus the ones it had loaded, so an
 * emptied field is really cleared; without original_punches (older page) an empty field keeps the stored one.
 */
function correctedPunches(current: Partial<DayPunches> | null | undefined, body: any): DayPunches {
  const sent = {
    punch_1: body.corrected_punch_1 || null, punch_2: body.corrected_punch_2 || null,
    punch_3: body.corrected_punch_3 || null, punch_4: body.corrected_punch_4 || null,
  };
  if (body.original_punches) return mergeEditedPunches(current, sent, body.original_punches);
  return {
    punch_1: sent.punch_1 ?? current?.punch_1 ?? null, punch_2: sent.punch_2 ?? current?.punch_2 ?? null,
    punch_3: sent.punch_3 ?? current?.punch_3 ?? null, punch_4: sent.punch_4 ?? current?.punch_4 ?? null,
  };
}

/** GET /api/punch-adjustments/reviewed - Get all reviewed punch adjustments (for admin) */
router.get('/reviewed', async (req: Request, res: Response) => {
  try {
    const adjustments = await queries.getReviewedPunchAdjustments();
    res.json({ adjustments });
  } catch (error) {
    console.error('[punch-adjustments] Error fetching reviewed:', error);
    res.status(500).json({ error: 'Failed to fetch reviewed punch adjustments' });
  }
});

/** GET /api/punch-adjustments/leader/:leaderId/pending - Get pending punch adjustments for a leader */
router.get('/leader/:leaderId/pending', async (req: Request, res: Response) => {
  try {
    const leaderId = parseInt(req.params.leaderId as string, 10);

    if (isNaN(leaderId)) {
      res.status(400).json({ error: 'Invalid leader ID' });
      return;
    }

    const adjustments = await queries.getPendingPunchAdjustments(leaderId);
    res.json({ adjustments });
  } catch (error) {
    console.error('[punch-adjustments] Error fetching pending:', error);
    res.status(500).json({ error: 'Failed to fetch pending punch adjustments' });
  }
});

/** POST /api/punch-adjustments/:id/approve - Approve a punch adjustment with corrected times */
router.post('/:id/approve', validateBody(punchAdjustmentApprovalSchema), async (req: Request, res: Response) => {
  try {
    const adjustmentId = parseInt(req.params.id as string, 10);
    const { reviewedBy, comment, corrected_punch_1, corrected_punch_2, corrected_punch_3, corrected_punch_4 } = req.body;

    if (isNaN(adjustmentId)) {
      res.status(400).json({ error: 'Invalid adjustment ID' });
      return;
    }

    // Get the adjustment to find the daily record
    const adjustment = await queries.getPunchAdjustmentById(adjustmentId);
    if (!adjustment) {
      res.status(404).json({ error: 'Punch adjustment not found' });
      return;
    }

    // Apply the corrected times to the daily record first: if this fails, the
    // adjustment is still pending and the gestor can simply approve again
    const record = await queries.getDailyRecordById(adjustment.daily_record_id);
    const employee = await queries.getEmployeeById(adjustment.employee_id);
    const newPunches = correctedPunches(record, req.body);
    const orderError = punchOrderError(newPunches, record);
    if (orderError) {
      res.status(400).json({ error: orderError });
      return;
    }
    if (record) {
      const result = await recalculateEditedDay(
        { punch1: newPunches.punch_1, punch2: newPunches.punch_2, punch3: newPunches.punch_3, punch4: newPunches.punch_4 },
        record.date,
        employee ?? { id: adjustment.employee_id },
        record.classification
      );
      // Approving takes the day off the gestor's lists: it can't leave punches missing
      if (result.classification === 'ajuste') {
        const missing = queries.computeMissingPunchesForRecord({ date: record.date, ...newPunches }, employee ?? { name: '' });
        res.status(400).json({ error: `Ainda falta: ${missing.join(', ')}. Preencha para aprovar.` });
        return;
      }
      // ✎ in RH's Registros: why the punches differ from Sólides
      const note = `Pedido do colaborador: ${adjustment.reason}${comment ? ` · Gestor: ${comment}` : ''}`;
      await queries.updateDailyRecordPunches(
        record.id,
        newPunches.punch_1, newPunches.punch_2, newPunches.punch_3, newPunches.punch_4,
        result.totalWorkedMinutes,
        result.differenceMinutes,
        result.classification,
        queries.buildManualEdit(note, reviewedBy || 'gestor', record)
      );
    }

    // Then record the decision on the adjustment itself
    await queries.approvePunchAdjustment(
      adjustmentId,
      reviewedBy || 'manager',
      {
        punch_1: corrected_punch_1 || null,
        punch_2: corrected_punch_2 || null,
        punch_3: corrected_punch_3 || null,
        punch_4: corrected_punch_4 || null,
      },
      comment || ''
    );

    await queries.logAudit('PUNCH_ADJUSTMENT_APPROVED', 'punch_adjustment', adjustmentId,
      `Approved by ${reviewedBy || 'manager'}: ${comment || 'No comment'}`);

    if (employee && record) {
      await sendPunchAdjustmentReviewNotification(
        employee.slack_id, employee.name, record.date, 'approved', reviewedBy || 'Gestor', comment || null, newPunches
      );
    }

    res.json({ success: true, message: 'Ajuste de ponto aprovado' });
  } catch (error) {
    console.error('[punch-adjustments] Error approving:', error);
    res.status(500).json({ error: 'Failed to approve punch adjustment' });
  }
});

/** POST /api/punch-adjustments/:id/reject - Reject a punch adjustment */
router.post('/:id/reject', validateBody(punchAdjustmentRejectionSchema), async (req: Request, res: Response) => {
  try {
    const adjustmentId = parseInt(req.params.id as string, 10);
    const { reviewedBy, comment } = req.body;

    if (isNaN(adjustmentId)) {
      res.status(400).json({ error: 'Invalid adjustment ID' });
      return;
    }

    // Validation is now handled by Zod middleware

    const adjustment = await queries.getPunchAdjustmentById(adjustmentId);
    if (!adjustment) {
      res.status(404).json({ error: 'Punch adjustment not found' });
      return;
    }

    await queries.rejectPunchAdjustment(adjustmentId, reviewedBy || 'manager', comment);

    await queries.logAudit('PUNCH_ADJUSTMENT_REJECTED', 'punch_adjustment', adjustmentId,
      `Rejected by ${reviewedBy || 'manager'}: ${comment}`);

    const [employee, record] = await Promise.all([
      queries.getEmployeeById(adjustment.employee_id),
      queries.getDailyRecordById(adjustment.daily_record_id),
    ]);
    if (employee && record) {
      await sendPunchAdjustmentReviewNotification(
        employee.slack_id, employee.name, record.date, 'rejected', reviewedBy || 'Gestor', comment || null
      );
    }

    res.json({ success: true, message: 'Ajuste de ponto rejeitado' });
  } catch (error) {
    console.error('[punch-adjustments] Error rejecting:', error);
    res.status(500).json({ error: 'Failed to reject punch adjustment' });
  }
});

/** GET /api/punch-adjustments/leader/:leaderId/unadjusted
 *  Daily records with classification='ajuste' that have no associated punch_adjustment.
 */
router.get('/leader/:leaderId/unadjusted', async (req: Request, res: Response) => {
  try {
    const leaderId = parseInt(req.params.leaderId as string, 10);
    if (isNaN(leaderId)) {
      res.status(400).json({ error: 'Invalid leader ID' });
      return;
    }
    const days = req.query.days ? parseInt(req.query.days as string, 10) : 30;
    const records = await queries.getRecordsWithoutAdjustmentByLeader(leaderId, isNaN(days) ? 30 : days);
    res.json({ records });
  } catch (error) {
    console.error('[punch-adjustments] Error fetching unadjusted:', error);
    res.status(500).json({ error: 'Failed to fetch records without adjustment' });
  }
});

/** POST /api/punch-adjustments/reinforce-alert
 *  Sends a Slack reminder for each daily_record_id where the employee has not yet
 *  submitted an ajuste. Re-validates each id on the server (defense in depth) — if a
 *  record already has a punch_adjustment, that id is skipped silently and is not counted.
 */
router.post('/reinforce-alert', async (req: Request, res: Response) => {
  try {
    if (await notificationsPaused()) {
      res.status(409).json({ error: 'As notificações do Slack estão desativadas no momento' });
      return;
    }
    const { recordIds } = req.body as { recordIds: number[] };
    if (!Array.isArray(recordIds) || recordIds.length === 0) {
      res.status(400).json({ error: 'recordIds array is required' });
      return;
    }

    let sent = 0;
    const skipped: { recordId: number; reason: string }[] = [];

    for (const recordId of recordIds) {
      const gate = await queries.isRecordEligibleForAdjustmentAction(recordId);
      if (!gate.eligible || !gate.record) {
        skipped.push({ recordId, reason: gate.reason ?? 'ineligible' });
        continue;
      }
      const employee = await queries.getEmployeeById(gate.record.employee_id);
      if (!employee || !employee.slack_id) {
        skipped.push({ recordId, reason: 'no_slack_id' });
        continue;
      }
      // Same rule as the gestor's list (a Saturday has 2 punches, not 4)
      const missing = queries.computeMissingPunchesForRecord(gate.record, employee);

      await sendReinforcePunchAdjustmentAlert(
        { id: employee.id, name: employee.name, slack_id: employee.slack_id },
        gate.record,
        gate.record.date,
        missing
      );
      await queries.logAudit('REINFORCE_ADJUSTMENT_ALERT_SENT', 'daily_record', recordId,
        `Reinforce ajuste alert sent to ${employee.name}`);
      sent++;
    }

    res.json({ success: true, sent, skipped: skipped.length });
  } catch (error) {
    console.error('[punch-adjustments] Error sending reinforce-alert:', error);
    res.status(500).json({ error: 'Failed to send reinforce alerts' });
  }
});

/** POST /api/punch-adjustments/record/:recordId/force-review
 *  Manager approves/rejects an ajuste without employee submission. Creates a
 *  punch_adjustment with status='approved'|'rejected'. If approve, applies corrected
 *  punches to daily_record and recalculates hours.
 */
router.post('/record/:recordId/force-review', async (req: Request, res: Response) => {
  try {
    const recordId = parseInt(req.params.recordId as string, 10);
    const {
      action,
      reviewedBy,
      comment,
      employeeId,
      corrected_punch_1,
      corrected_punch_2,
      corrected_punch_3,
      corrected_punch_4,
    } = req.body as {
      action: 'approve' | 'reject';
      reviewedBy: string;
      comment: string;
      employeeId: number;
      corrected_punch_1?: string | null;
      corrected_punch_2?: string | null;
      corrected_punch_3?: string | null;
      corrected_punch_4?: string | null;
    };

    if (isNaN(recordId) || !action || !comment?.trim() || !employeeId) {
      res.status(400).json({ error: 'Missing required fields' });
      return;
    }
    if (action !== 'approve' && action !== 'reject') {
      res.status(400).json({ error: 'action must be "approve" or "reject"' });
      return;
    }

    const gate = await queries.isRecordEligibleForAdjustmentAction(recordId);
    if (!gate.eligible || !gate.record) {
      res.status(409).json({ error: 'Registro não está elegível para ajuste manual', reason: gate.reason });
      return;
    }

    // If approve, validate at least one corrected punch
    if (action === 'approve') {
      const hasAny = corrected_punch_1 || corrected_punch_2 || corrected_punch_3 || corrected_punch_4;
      if (!hasAny) {
        res.status(400).json({ error: 'Informe pelo menos um horário corrigido para aprovar' });
        return;
      }
      if (![corrected_punch_1, corrected_punch_2, corrected_punch_3, corrected_punch_4].every(p => !p || timeSchema.safeParse(p).success)) {
        res.status(400).json({ error: 'Horário inválido. Use HH:MM' });
        return;
      }
    }
    const newPunches = correctedPunches(gate.record, req.body);
    const orderError = action === 'approve' ? punchOrderError(newPunches, gate.record) : null;
    if (orderError) {
      res.status(400).json({ error: orderError });
      return;
    }

    const employee = await queries.getEmployeeById(gate.record.employee_id);
    // Same rule as the gestor's list (a Saturday has 2 punches, not 4)
    const missing = queries.computeMissingPunchesForRecord(gate.record, employee ?? { name: '' });

    // Punches first, decision after: if this fails, the day is still on the list to try again
    if (action === 'approve') {
      const result = await recalculateEditedDay(
        { punch1: newPunches.punch_1, punch2: newPunches.punch_2, punch3: newPunches.punch_3, punch4: newPunches.punch_4 },
        gate.record.date,
        employee ?? { id: gate.record.employee_id },
        gate.record.classification
      );
      // Approving takes the day off the gestor's lists: it can't leave punches missing
      if (result.classification === 'ajuste') {
        const stillMissing = queries.computeMissingPunchesForRecord({ date: gate.record.date, ...newPunches }, employee ?? { name: '' });
        res.status(400).json({ error: `Ainda falta: ${stillMissing.join(', ')}. Preencha para aprovar.` });
        return;
      }

      await queries.updateDailyRecordPunches(
        gate.record.id,
        newPunches.punch_1, newPunches.punch_2, newPunches.punch_3, newPunches.punch_4,
        result.totalWorkedMinutes,
        result.differenceMinutes,
        result.classification,
        queries.buildManualEdit(`Revisado pelo gestor sem pedido do colaborador: ${comment}`, reviewedBy || 'gestor', gate.record)
      );
    }

    const { adjustmentId } = await queries.forcePunchAdjustment({
      recordId,
      employeeId,
      action,
      reviewedBy: reviewedBy || 'manager',
      comment,
      missingPunches: missing,
      correctedTimes: action === 'approve' ? {
        punch_1: corrected_punch_1 ?? null,
        punch_2: corrected_punch_2 ?? null,
        punch_3: corrected_punch_3 ?? null,
        punch_4: corrected_punch_4 ?? null,
      } : undefined,
    });

    await queries.logAudit(
      action === 'approve' ? 'PUNCH_ADJUSTMENT_FORCE_APPROVED' : 'PUNCH_ADJUSTMENT_FORCE_REJECTED',
      'daily_record',
      recordId,
      `${action} by ${reviewedBy || 'manager'} without employee submission: ${comment}`
    );

    // The employee never asked for this review: only tell them when their punches changed
    if (employee && action === 'approve') {
      await sendPunchAdjustmentReviewNotification(
        employee.slack_id, employee.name, gate.record.date,
        'approved', reviewedBy || 'Gestor', comment, newPunches, { requestedByEmployee: false }
      );
    }

    res.json({ success: true, adjustmentId });
  } catch (error) {
    console.error('[punch-adjustments] Error force-reviewing:', error);
    res.status(500).json({ error: 'Failed to force review record' });
  }
});

/** DELETE /api/punch-adjustments/:id - Delete a punch adjustment */
router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const adjustmentId = parseInt(req.params.id as string, 10);

    if (isNaN(adjustmentId)) {
      res.status(400).json({ error: 'Invalid adjustment ID' });
      return;
    }

    const deleted = await queries.deletePunchAdjustment(adjustmentId);
    if (!deleted) {
      res.status(404).json({ error: 'Punch adjustment not found' });
      return;
    }

    await queries.logAudit('PUNCH_ADJUSTMENT_DELETED', 'punch_adjustment', adjustmentId, 'Deleted');

    res.json({ success: true, message: 'Ajuste de ponto removido' });
  } catch (error) {
    console.error('[punch-adjustments] Error deleting:', error);
    res.status(500).json({ error: 'Failed to delete punch adjustment' });
  }
});

export default router;
