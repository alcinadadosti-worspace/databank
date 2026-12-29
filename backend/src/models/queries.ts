import { getDb, COLLECTIONS, getNextId } from './database';
import { FieldValue } from 'firebase-admin/firestore';
import { missingShortDayPunches } from '../services/short-day';

// Helper: convert Firestore doc to plain object with id
function docToObj<T>(doc: FirebaseFirestore.DocumentSnapshot): T | undefined {
  if (!doc.exists) return undefined;
  return { ...doc.data(), _docId: doc.id } as unknown as T;
}

function docsToArray<T>(snapshot: FirebaseFirestore.QuerySnapshot): T[] {
  return snapshot.docs.map(doc => ({ ...doc.data(), _docId: doc.id }) as unknown as T);
}

// ─── Cache System with TTL ────────────────────────────────────
interface CacheEntry<T> {
  data: T;
  expiry: number;
}

const cache = new Map<string, CacheEntry<any>>();

// Cache TTLs in milliseconds
const CACHE_TTL = {
  LEADERS: 30 * 60 * 1000,      // 30 minutes - rarely changes; API writes invalidate immediately
  EMPLOYEES: 30 * 60 * 1000,    // 30 minutes - rarely changes; API writes invalidate immediately.
                                // Direct Firestore edits (scripts) take up to this long to show.
  HOLIDAYS: 30 * 60 * 1000,     // 30 minutes - API writes invalidate immediately
  RECORDS: 2 * 60 * 1000,       // 2 minutes - changes more often
  JUSTIFICATIONS: 2 * 60 * 1000, // 2 minutes
  UNITS: 1 * 60 * 1000,         // 1 minute - for presence data (today)
  UNITS_PAST: 10 * 60 * 1000,   // 10 minutes - past days only change via manual edits (which invalidate)
};

function getCached<T>(key: string): T | null {
  const entry = cache.get(key);
  if (entry && Date.now() < entry.expiry) {
    return entry.data as T;
  }
  cache.delete(key);
  return null;
}

function setCache<T>(key: string, data: T, ttl: number): T {
  cache.set(key, { data, expiry: Date.now() + ttl });
  return data;
}

function invalidateCache(pattern?: string) {
  if (!pattern) {
    cache.clear();
    return;
  }
  for (const key of cache.keys()) {
    if (key.includes(pattern)) {
      cache.delete(key);
    }
  }
}

// Legacy cache variables for compatibility
let leadersCache: Leader[] | null = null;
let leadersCacheExpiry = 0;
let employeesCache: EmployeeWithLeader[] | null = null;

function invalidateCaches() {
  leadersCache = null;
  employeesCache = null;
  invalidateCache(); // Clear all cache (includes 'all_employees' TTL entry)
}

// ─── Leaders ───────────────────────────────────────────────────

/**
 * Leaders kept only for history, never offered as a gestor: 16 is just an employee (Ravy);
 * 14 is Rafaela Alves Mendes, dismissed in Nov/2026 — her RH team went to Michaell (13);
 * 4 is Jonathan Henrique, out of the platform in Nov/2026 — Erick (7) took his supervisoras
 * and Jordelle (20) the Salão de vendas Palmeira.
 */
export const HIDDEN_LEADER_IDS: readonly number[] = [4, 14, 16];

export async function getAllLeaders(): Promise<Leader[]> {
  if (leadersCache && Date.now() < leadersCacheExpiry) return leadersCache;
  const snap = await getDb().collection(COLLECTIONS.LEADERS).orderBy('name').get();
  leadersCache = docsToArray<Leader>(snap);
  leadersCacheExpiry = Date.now() + CACHE_TTL.LEADERS;
  return leadersCache;
}

export async function getLeaderById(id: number): Promise<Leader | undefined> {
  const leaders = await getAllLeaders();
  return leaders.find(l => l.id === id);
}

export async function getLeaderBySlackId(slackId: string): Promise<Leader | undefined> {
  const leaders = await getAllLeaders();
  return leaders.find(l => l.slack_id === slackId);
}

export async function getLeaderByName(name: string): Promise<Leader | undefined> {
  const leaders = await getAllLeaders();
  return leaders.find(l => l.name_normalized === name.toLowerCase());
}

export async function insertLeader(name: string, nameNormalized: string, slackId: string | null) {
  const id = await getNextId(COLLECTIONS.LEADERS);
  const data = {
    id,
    name,
    name_normalized: nameNormalized,
    slack_id: slackId,
    created_at: new Date().toISOString(),
  };
  await getDb().collection(COLLECTIONS.LEADERS).doc(String(id)).set(data);
  invalidateCaches();
  return { lastInsertRowid: id };
}

// ─── Employees ─────────────────────────────────────────────────

export async function getAllEmployees(): Promise<EmployeeWithLeader[]> {
  const cached = getCached<EmployeeWithLeader[]>('all_employees');
  if (cached) return cached;

  const leaders = await getAllLeaders();
  const leaderMap = new Map(leaders.map(l => [l.id, l]));

  const snap = await getDb().collection(COLLECTIONS.EMPLOYEES).orderBy('name').get();
  const employees = docsToArray<Employee>(snap);

  const result = employees.map(e => {
    const leader = leaderMap.get(e.leader_id);
    // If the leader has a cover_leader_id set (e.g. on vacation), route alerts
    // to the covering leader's slack_id. An employee-level alert_cover_leader_id
    // wins over it, so part of a team can alert someone else. Everything else
    // (leader_id, leader_name, sector, web access) stays unchanged.
    let leaderSlackId = leader?.slack_id ?? null;
    const coverId = e.alert_cover_leader_id ?? leader?.cover_leader_id;
    if (coverId) {
      const cover = leaderMap.get(coverId);
      if (cover?.slack_id) leaderSlackId = cover.slack_id;
    }
    return {
      ...e,
      leader_name: leader?.name ?? '',
      leader_slack_id: leaderSlackId,
      sector: leader?.sector ?? null,
    };
  });

  employeesCache = result; // keep legacy variable in sync
  return setCache('all_employees', result, CACHE_TTL.EMPLOYEES);
}

export async function getEmployeesByLeaderId(leaderId: number): Promise<EmployeeWithLeader[]> {
  const all = await getAllEmployees();
  return all.filter(e => e.leader_id === leaderId || e.secondary_approver_id === leaderId);
}

export async function getEmployeeBySlackId(slackId: string): Promise<Employee | undefined> {
  const all = await getAllEmployees();
  return all.find(e => e.slack_id === slackId);
}

export async function getEmployeeById(id: number): Promise<Employee | undefined> {
  const all = await getAllEmployees();
  return all.find(e => e.id === id);
}

export async function insertEmployee(
  name: string,
  slackId: string | null,
  leaderId: number,
  secondaryApproverId: number | null
) {
  const id = await getNextId(COLLECTIONS.EMPLOYEES);
  const data = {
    id,
    name,
    slack_id: slackId,
    leader_id: leaderId,
    secondary_approver_id: secondaryApproverId,
    solides_employee_id: null,
    created_at: new Date().toISOString(),
  };
  await getDb().collection(COLLECTIONS.EMPLOYEES).doc(String(id)).set(data);
  invalidateCaches();
  return { lastInsertRowid: id };
}

export async function insertEmployeeFull(
  name: string,
  slackId: string | null,
  leaderId: number,
  solidesId: string | null
) {
  const id = await getNextId(COLLECTIONS.EMPLOYEES);
  const data = {
    id,
    name,
    slack_id: slackId,
    leader_id: leaderId,
    secondary_approver_id: null,
    solides_employee_id: solidesId,
    is_apprentice: false,
    expected_daily_minutes: 528,
    no_punch_required: false,
    works_saturday: true,
    created_at: new Date().toISOString(),
  };
  await getDb().collection(COLLECTIONS.EMPLOYEES).doc(String(id)).set(data);
  invalidateCaches();
  return { lastInsertRowid: id };
}

export async function updateEmployeeSolidesId(employeeId: number, solidesId: string) {
  await getDb().collection(COLLECTIONS.EMPLOYEES).doc(String(employeeId)).update({
    solides_employee_id: solidesId,
  });
  invalidateCaches();
}

export async function setApprentice(employeeId: number, isApprentice: boolean, expectedMinutes: number) {
  await getDb().collection(COLLECTIONS.EMPLOYEES).doc(String(employeeId)).update({
    is_apprentice: isApprentice,
    expected_daily_minutes: expectedMinutes,
  });
  invalidateCaches();
}

export async function setNoPunchRequired(employeeId: number, noPunchRequired: boolean) {
  await getDb().collection(COLLECTIONS.EMPLOYEES).doc(String(employeeId)).update({
    no_punch_required: noPunchRequired,
  });
  invalidateCaches();
}

/** City for the municipal holidays (cards with two cities); null clears it */
export async function setEmployeeCity(employeeId: number, city: City | null) {
  await getDb().collection(COLLECTIONS.EMPLOYEES).doc(String(employeeId)).update({ city });
  invalidateCaches();
}

export async function setWorksSaturday(employeeId: number, worksSaturday: boolean) {
  await getDb().collection(COLLECTIONS.EMPLOYEES).doc(String(employeeId)).update({
    works_saturday: worksSaturday,
  });
  invalidateCaches();
}

export async function setExemptionDays(employeeId: number, exemptionDays: number[], reason: string) {
  await getDb().collection(COLLECTIONS.EMPLOYEES).doc(String(employeeId)).update({
    exemption_days: exemptionDays,
    exemption_reason: reason,
  });
  invalidateCaches();
}

export async function deleteEmployee(employeeId: number) {
  await getDb().collection(COLLECTIONS.EMPLOYEES).doc(String(employeeId)).delete();
  invalidateCaches();
}

/** Fields the RH panel fills when importing someone from Sólides */
export interface PanelEmployeeInput {
  name: string;
  slack_id: string | null;
  leader_id: number;
  secondary_approver_id: number | null;
  solides_employee_id: string;
  is_apprentice: boolean;
  expected_daily_minutes: number;
  no_punch_required: boolean;
  works_saturday: boolean;
  saturday_minutes: number;
  schedule_type: ScheduleType;
  unit_name: string | null;
  admission_date: string | null;
}

/** Thrown when the person (Sólides ID) or the Slack account is already registered */
export class EmployeeConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmployeeConflictError';
  }
}

/**
 * Creates an employee imported through the RH panel. The id counter alone can't be
 * trusted (scripts created ids by hand without bumping it), so the new id is above
 * both the counter and the highest existing id, and the doc is checked to be free —
 * all in one transaction, together with the duplicate checks.
 */
export async function insertEmployeeFromPanel(input: PanelEmployeeInput): Promise<Employee> {
  const db = getDb();
  const employeesRef = db.collection(COLLECTIONS.EMPLOYEES);
  const counterRef = db.collection(COLLECTIONS.COUNTERS).doc(COLLECTIONS.EMPLOYEES);

  const created = await db.runTransaction(async (tx) => {
    const [counterDoc, top, sameSolides, sameSlack] = await Promise.all([
      tx.get(counterRef),
      tx.get(employeesRef.orderBy('id', 'desc').limit(1)),
      tx.get(employeesRef.where('solides_employee_id', '==', input.solides_employee_id).limit(1)),
      input.slack_id ? tx.get(employeesRef.where('slack_id', '==', input.slack_id).limit(1)) : Promise.resolve(null),
    ]);
    if (!sameSolides.empty) {
      const other = sameSolides.docs[0].data();
      throw new EmployeeConflictError(`Essa pessoa já está cadastrada no Databank (${other.name}, id ${other.id})`);
    }
    if (sameSlack && !sameSlack.empty) {
      const other = sameSlack.docs[0].data();
      throw new EmployeeConflictError(`Esse Slack já é de ${other.name} (id ${other.id})`);
    }

    const counterValue = counterDoc.exists ? Number(counterDoc.data()!.value) || 0 : 0;
    const topId = top.empty ? 0 : Number(top.docs[0].data().id) || 0;
    let nextId = Math.max(counterValue, topId) + 1;
    // Skip ids that are taken or still hold someone's history: a removed employee's
    // daily_records stay, and reusing the id would hand that history to the new person
    let free = false;
    for (let attempt = 0; attempt < 50 && !free; attempt++) {
      const [doc, history] = await Promise.all([
        tx.get(employeesRef.doc(String(nextId))),
        tx.get(db.collection(COLLECTIONS.DAILY_RECORDS).where('employee_id', '==', nextId).limit(1)),
      ]);
      if (!doc.exists && history.empty) free = true;
      else nextId++;
    }
    if (!free) throw new Error(`No free employee id found after ${nextId}`);

    const data: Employee = {
      id: nextId,
      ...input,
      created_via: 'painel_rh',
      created_at: new Date().toISOString(),
    };
    tx.set(employeesRef.doc(String(nextId)), data);
    tx.set(counterRef, { value: nextId });
    return data;
  });

  invalidateCaches();
  return created;
}

/** What removing an employee touches — shown to the RH before confirming */
export interface EmployeeRemovalSummary {
  daily_records: number;
  folgas: number;
  vacation_schedules: number;
  pending_justifications: number;
  pending_adjustments: number;
  /** The same Slack account is also a gestor (leaders): that access stays */
  also_leader: { id: number; name: string } | null;
}

export async function getEmployeeRemovalSummary(employee: Employee): Promise<EmployeeRemovalSummary> {
  const db = getDb();
  const byEmployee = (collection: string) => db.collection(collection).where('employee_id', '==', employee.id);
  const [records, folgas, schedules, justifications, adjustments, leaders] = await Promise.all([
    byEmployee(COLLECTIONS.DAILY_RECORDS).count().get(),
    byEmployee(COLLECTIONS.FOLGAS).count().get(),
    byEmployee(COLLECTIONS.VACATION_SCHEDULES).count().get(),
    byEmployee(COLLECTIONS.JUSTIFICATIONS).get(),
    byEmployee(COLLECTIONS.PUNCH_ADJUSTMENTS).where('status', '==', 'pending').count().get(),
    getAllLeaders(),
  ]);
  const leader = employee.slack_id ? leaders.find(l => l.slack_id === employee.slack_id) : undefined;
  return {
    daily_records: records.data().count,
    folgas: folgas.data().count,
    vacation_schedules: schedules.data().count,
    pending_justifications: justifications.docs.filter(d => !d.data().status || d.data().status === 'pending').length,
    pending_adjustments: adjustments.data().count,
    also_leader: leader ? { id: leader.id, name: leader.name } : null,
  };
}

/**
 * Removes a dismissed employee: the registration and the vacation due dates
 * (vacation_schedules). The history — daily_records, folgas, justificativas,
 * ajustes, férias, atestados — stays, as with every dismissal done by script.
 */
export async function removeEmployeeKeepingHistory(employeeId: number): Promise<{ vacation_schedules_removed: number }> {
  const db = getDb();
  const schedules = await db.collection(COLLECTIONS.VACATION_SCHEDULES).where('employee_id', '==', employeeId).get();
  const batch = db.batch();
  schedules.docs.forEach(d => batch.delete(d.ref));
  batch.delete(db.collection(COLLECTIONS.EMPLOYEES).doc(String(employeeId)));
  await batch.commit();
  invalidateCaches();
  return { vacation_schedules_removed: schedules.size };
}

export async function updateEmployeeNameAndSolidesId(
  employeeId: number,
  name: string,
  solidesId: string | null
) {
  const data: Record<string, any> = { name };
  if (solidesId !== null) {
    data.solides_employee_id = solidesId;
  }
  await getDb().collection(COLLECTIONS.EMPLOYEES).doc(String(employeeId)).update(data);
  invalidateCaches();
}

export async function updateLeaderName(leaderId: number, name: string, nameNormalized: string) {
  await getDb().collection(COLLECTIONS.LEADERS).doc(String(leaderId)).update({
    name,
    name_normalized: nameNormalized,
  });
  invalidateCaches();
}

export async function updateLeaderSlackId(leaderId: number, slackId: string) {
  await getDb().collection(COLLECTIONS.LEADERS).doc(String(leaderId)).update({
    slack_id: slackId,
  });
  invalidateCaches();
}

export async function updateLeaderSector(leaderId: number, sector: string, parentLeaderId: number | null) {
  await getDb().collection(COLLECTIONS.LEADERS).doc(String(leaderId)).update({
    sector,
    parent_leader_id: parentLeaderId,
  });
  invalidateCaches();
}

export async function updateEmployeeLeader(employeeId: number, leaderId: number) {
  await getDb().collection(COLLECTIONS.EMPLOYEES).doc(String(employeeId)).update({
    leader_id: leaderId,
  });
  invalidateCaches();
}

/** The registration straight from Firestore — the 30-min cache may predate a script's change */
export async function getEmployeeFresh(employeeId: number): Promise<Employee | undefined> {
  const doc = await getDb().collection(COLLECTIONS.EMPLOYEES).doc(String(employeeId)).get();
  return doc.exists ? (doc.data() as Employee) : undefined;
}

/** Thrown when the registration changed between opening the form and saving it */
export class EmployeeChangedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmployeeChangedError';
  }
}

/** Everything the "Trocar gestor" change is computed from */
const TRANSFER_GUARD_FIELDS = [
  'leader_id', 'secondary_approver_id', 'unit_name', 'alert_cover_leader_id',
  'works_saturday', 'saturday_minutes', 'schedule_type', 'is_apprentice', 'no_punch_required',
] as const;

/**
 * Applies the RH panel's "Trocar gestor" change, only if none of the fields it was
 * computed from changed since `expected` was read (one transaction).
 */
export async function transferEmployee(
  employeeId: number,
  expected: Employee,
  update: Record<string, unknown>,
): Promise<void> {
  const ref = getDb().collection(COLLECTIONS.EMPLOYEES).doc(String(employeeId));
  await getDb().runTransaction(async (tx) => {
    const doc = await tx.get(ref);
    if (!doc.exists) throw new EmployeeChangedError('Colaborador não encontrado');
    const now = doc.data() as Employee;
    if (TRANSFER_GUARD_FIELDS.some(f => (now[f] ?? null) !== (expected[f] ?? null))) {
      throw new EmployeeChangedError('O cadastro dessa pessoa mudou enquanto a tela estava aberta. Feche e abra de novo.');
    }
    tx.update(ref, update);
  });
  invalidateCaches();
}

export async function updateEmployeeSlackId(employeeId: number, slackId: string) {
  await getDb().collection(COLLECTIONS.EMPLOYEES).doc(String(employeeId)).update({
    slack_id: slackId,
  });
  invalidateCaches();
}

export async function updateEmployeeFull(
  employeeId: number,
  data: { name?: string; leader_id?: number; slack_id?: string; solides_employee_id?: string }
) {
  const updateData: Record<string, any> = {};
  if (data.name !== undefined) updateData.name = data.name;
  if (data.leader_id !== undefined) updateData.leader_id = data.leader_id;
  if (data.slack_id !== undefined) updateData.slack_id = data.slack_id;
  if (data.solides_employee_id !== undefined) updateData.solides_employee_id = data.solides_employee_id;

  if (Object.keys(updateData).length > 0) {
    await getDb().collection(COLLECTIONS.EMPLOYEES).doc(String(employeeId)).update(updateData);
    invalidateCaches();
  }
}

export async function getLeadersBySector(sector: string): Promise<Leader[]> {
  const all = await getAllLeaders();
  return all.filter(l => l.sector === sector);
}

export async function getEmployeesBySector(sector: string): Promise<EmployeeWithLeader[]> {
  const leaders = await getLeadersBySector(sector);
  const leaderIds = new Set(leaders.map(l => l.id));
  const all = await getAllEmployees();
  return all.filter(e => leaderIds.has(e.leader_id));
}

// ─── Daily Records ─────────────────────────────────────────────

// Composite key for daily_records: "employeeId_date"
function dailyRecordDocId(employeeId: number, date: string): string {
  return `${employeeId}_${date}`;
}

export async function getDailyRecord(employeeId: number, date: string): Promise<DailyRecord | undefined> {
  const docId = dailyRecordDocId(employeeId, date);
  const doc = await getDb().collection(COLLECTIONS.DAILY_RECORDS).doc(docId).get();
  return docToObj<DailyRecord>(doc);
}

export async function getDailyRecordById(recordId: number): Promise<DailyRecord | undefined> {
  const snap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
    .where('id', '==', recordId).limit(1).get();
  if (snap.empty) return undefined;
  return snap.docs[0].data() as DailyRecord;
}

/** Who manually edited a record and why — stored on the record so RH sees it in Registros. */
export interface ManualEditInfo {
  note: string | null;
  noteBy: string | null; // who wrote the note (kept when a later edit re-saves it unchanged)
  editedBy: string;
  editedAt: string;
}

/**
 * Builds the edit info for a manual edit. The edit modal pre-fills the previous
 * reason, so re-saving it unchanged must keep crediting whoever originally wrote it.
 */
export function buildManualEdit(
  reason: unknown,
  editedBy: string,
  existing?: Pick<DailyRecord, 'edit_note' | 'edit_note_by' | 'edited_by'> | null
): ManualEditInfo {
  const trimmed = typeof reason === 'string' ? reason.trim() : '';
  const note = trimmed ? trimmed.slice(0, 500) : null;
  const unchanged = note !== null && note === (existing?.edit_note ?? null);
  return {
    note,
    noteBy: note === null ? null : unchanged ? (existing?.edit_note_by ?? existing?.edited_by ?? editedBy) : editedBy,
    editedBy,
    editedAt: new Date().toISOString(),
  };
}

function manualEditFields(edit?: ManualEditInfo) {
  if (!edit) return {};
  return { edit_note: edit.note, edit_note_by: edit.noteBy, edited_by: edit.editedBy, edited_at: edit.editedAt };
}

export async function updateDailyRecordPunches(
  recordId: number,
  punch1: string | null,
  punch2: string | null,
  punch3: string | null,
  punch4: string | null,
  totalWorkedMinutes: number | null,
  differenceMinutes: number | null,
  classification: string | null,
  edit?: ManualEditInfo
) {
  const snap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
    .where('id', '==', recordId).limit(1).get();
  if (snap.empty) return false;

  // Track which punch fields were changed by this manual edit so the Sólides
  // sync never overwrites them again (see syncPunches).
  const prev = snap.docs[0].data() || {};
  const manualPunches = new Set<string>(Array.isArray(prev.manual_punches) ? prev.manual_punches : []);
  if ((punch1 ?? null) !== (prev.punch_1 ?? null)) manualPunches.add('punch_1');
  if ((punch2 ?? null) !== (prev.punch_2 ?? null)) manualPunches.add('punch_2');
  if ((punch3 ?? null) !== (prev.punch_3 ?? null)) manualPunches.add('punch_3');
  if ((punch4 ?? null) !== (prev.punch_4 ?? null)) manualPunches.add('punch_4');

  await snap.docs[0].ref.update({
    punch_1: punch1,
    punch_2: punch2,
    punch_3: punch3,
    punch_4: punch4,
    total_worked_minutes: totalWorkedMinutes,
    difference_minutes: differenceMinutes,
    classification,
    manual_punches: Array.from(manualPunches),
    ...manualEditFields(edit),
    updated_at: new Date().toISOString(),
  });
  invalidateCache('records_');
  return true;
}

/**
 * Create or overwrite a daily record from a manual edit (admin/manager).
 * Unlike upsertDailyRecord (sync), punches are REPLACED as given — and every
 * field set/changed manually is flagged in manual_punches so the Sólides sync
 * never overwrites it. Returns the record id.
 */
export async function upsertManualDailyRecord(
  employeeId: number,
  date: string,
  punch1: string | null,
  punch2: string | null,
  punch3: string | null,
  punch4: string | null,
  totalWorkedMinutes: number | null,
  differenceMinutes: number | null,
  classification: string | null,
  edit?: ManualEditInfo
): Promise<number> {
  const docId = dailyRecordDocId(employeeId, date);
  const ref = getDb().collection(COLLECTIONS.DAILY_RECORDS).doc(docId);
  const existing = await ref.get();
  const now = new Date().toISOString();

  if (existing.exists) {
    const prev = existing.data() || {};
    const manualPunches = new Set<string>(Array.isArray(prev.manual_punches) ? prev.manual_punches : []);
    if ((punch1 ?? null) !== (prev.punch_1 ?? null)) manualPunches.add('punch_1');
    if ((punch2 ?? null) !== (prev.punch_2 ?? null)) manualPunches.add('punch_2');
    if ((punch3 ?? null) !== (prev.punch_3 ?? null)) manualPunches.add('punch_3');
    if ((punch4 ?? null) !== (prev.punch_4 ?? null)) manualPunches.add('punch_4');

    await ref.update({
      punch_1: punch1,
      punch_2: punch2,
      punch_3: punch3,
      punch_4: punch4,
      total_worked_minutes: totalWorkedMinutes,
      difference_minutes: differenceMinutes,
      classification,
      manual_punches: Array.from(manualPunches),
      ...manualEditFields(edit),
      updated_at: now,
    });
    invalidateCache('records_');
    return prev.id as number;
  }

  const id = await getNextId(COLLECTIONS.DAILY_RECORDS);
  const manualPunches: string[] = [];
  if (punch1) manualPunches.push('punch_1');
  if (punch2) manualPunches.push('punch_2');
  if (punch3) manualPunches.push('punch_3');
  if (punch4) manualPunches.push('punch_4');

  await ref.set({
    id,
    employee_id: employeeId,
    date,
    punch_1: punch1,
    punch_2: punch2,
    punch_3: punch3,
    punch_4: punch4,
    total_worked_minutes: totalWorkedMinutes,
    difference_minutes: differenceMinutes,
    classification,
    manual_punches: manualPunches,
    ...manualEditFields(edit),
    alert_sent: 0,
    manager_alert_sent: 0,
    created_at: now,
    updated_at: now,
  });
  invalidateCache('records_');
  return id;
}

export async function getDailyRecordsByDate(date: string): Promise<DailyRecordFull[]> {
  const snap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
    .where('date', '==', date).get();
  const records = docsToArray<DailyRecord>(snap);

  const employees = await getAllEmployees();
  const empMap = new Map(employees.map(e => [e.id, e]));

  return records.map(r => {
    const emp = empMap.get(r.employee_id);
    return {
      ...r,
      employee_name: emp?.name ?? '',
      employee_slack_id: emp?.slack_id ?? null,
      leader_name: emp?.leader_name ?? '',
      leader_slack_id: emp?.leader_slack_id ?? null,
      leader_id: emp?.leader_id ?? 0,
      no_punch_required: emp?.no_punch_required ?? false,
    };
  }).sort((a, b) => a.employee_name.localeCompare(b.employee_name));
}

/**
 * An employee's records in [startDate, endDate], filtered in memory: equality on
 * employee_id only, so it needs no composite index (unlike the range query below).
 */
export async function getEmployeeRecordsInRange(
  employeeId: number, startDate: string, endDate: string
): Promise<DailyRecord[]> {
  const snap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
    .where('employee_id', '==', employeeId).get();
  return docsToArray<DailyRecord>(snap)
    .filter(r => r.date >= startDate && r.date <= endDate)
    .sort((a, b) => a.date.localeCompare(b.date));
}

export async function getDailyRecordsByEmployeeRange(
  employeeId: number, startDate: string, endDate: string
): Promise<DailyRecordWithJustification[]> {
  const snap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
    .where('employee_id', '==', employeeId)
    .where('date', '>=', startDate)
    .where('date', '<=', endDate)
    .orderBy('date', 'desc')
    .get();
  const records = docsToArray<DailyRecord>(snap);

  // Get justifications for these records
  const justSnap = await getDb().collection(COLLECTIONS.JUSTIFICATIONS)
    .where('employee_id', '==', employeeId).get();
  const justMap = new Map<number, { reason: string; type: string; status: string | null }>();
  for (const doc of justSnap.docs) {
    const j = doc.data();
    justMap.set(j.daily_record_id, { reason: justificationDisplayText(j as { reason: string; custom_note?: string | null }), type: j.type, status: j.status || null });
  }

  return records.map(r => ({
    ...r,
    justification_reason: justMap.get(r.id)?.reason ?? null,
    justification_type: justMap.get(r.id)?.type ?? null,
    justification_status: justMap.get(r.id)?.status ?? null,
  }));
}

export interface PaginatedResult<T> {
  data: T[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export async function getDailyRecordsByLeaderRange(
  leaderId: number, startDate: string, endDate: string,
  options?: { limit?: number; offset?: number }
): Promise<DailyRecordFull[] | PaginatedResult<DailyRecordFull>> {
  const { limit, offset } = options || {};
  const isPaginated = limit !== undefined && offset !== undefined;

  const cacheKey = `leader_records_${leaderId}_${startDate}_${endDate}`;
  const cached = getCached<DailyRecordFull[]>(cacheKey);

  // If we have cached data and pagination is requested, slice it
  if (cached) {
    if (isPaginated) {
      const sliced = cached.slice(offset, offset + limit);
      return {
        data: sliced,
        total: cached.length,
        limit,
        offset,
        hasMore: offset + limit < cached.length,
      };
    }
    return cached;
  }

  const employees = await getEmployeesByLeaderId(leaderId);
  const empIds = employees.map(e => e.id);
  if (empIds.length === 0) {
    if (isPaginated) {
      return { data: [], total: 0, limit, offset, hasMore: false };
    }
    return [];
  }

  // Query by date range only, then filter by employee IDs in memory
  // (avoids Firestore composite index requirement for 'in' + range)
  const empIdSet = new Set(empIds);
  const snap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
    .where('date', '>=', startDate)
    .where('date', '<=', endDate)
    .get();
  const allRecords = docsToArray<DailyRecord>(snap).filter(r => empIdSet.has(r.employee_id));

  // Get justifications
  const recordIds = allRecords.map(r => r.id);
  const justMap = await getJustificationsMap(recordIds);

  const empMap = new Map(employees.map(e => [e.id, e]));

  const result = allRecords
    .map(r => {
      const emp = empMap.get(r.employee_id);
      return {
        ...r,
        employee_name: emp?.name ?? '',
        employee_slack_id: emp?.slack_id ?? null,
        leader_name: emp?.leader_name ?? '',
        leader_slack_id: emp?.leader_slack_id ?? null,
        leader_id: emp?.leader_id ?? 0,
        justification_reason: justMap.get(r.id)?.reason ?? null,
        justification_type: justMap.get(r.id)?.type ?? null,
        justification_status: justMap.get(r.id)?.status ?? null,
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date) || a.employee_name.localeCompare(b.employee_name));

  // Cache the full result
  setCache(cacheKey, result, CACHE_TTL.RECORDS);

  // Return paginated or full result
  if (isPaginated) {
    const sliced = result.slice(offset, offset + limit);
    return {
      data: sliced,
      total: result.length,
      limit,
      offset,
      hasMore: offset + limit < result.length,
    };
  }
  return result;
}

export async function getAllRecordsRange(
  startDate: string, endDate: string,
  options?: { limit?: number; offset?: number }
): Promise<DailyRecordFull[] | PaginatedResult<DailyRecordFull>> {
  const { limit, offset } = options || {};
  const isPaginated = limit !== undefined && offset !== undefined;

  const cacheKey = `records_${startDate}_${endDate}`;
  const cached = getCached<DailyRecordFull[]>(cacheKey);

  if (cached) {
    if (isPaginated) {
      const sliced = cached.slice(offset, offset + limit);
      return {
        data: sliced,
        total: cached.length,
        limit,
        offset,
        hasMore: offset + limit < cached.length,
      };
    }
    return cached;
  }

  const snap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
    .where('date', '>=', startDate)
    .where('date', '<=', endDate)
    .orderBy('date', 'desc')
    .get();
  const records = docsToArray<DailyRecord>(snap);

  const employees = await getAllEmployees();
  const empMap = new Map(employees.map(e => [e.id, e]));

  const recordIds = records.map(r => r.id);
  const justMap = await getJustificationsMap(recordIds);

  const result = records.map(r => {
    const emp = empMap.get(r.employee_id);
    return {
      ...r,
      employee_name: emp?.name ?? '',
      employee_slack_id: emp?.slack_id ?? null,
      leader_name: emp?.leader_name ?? '',
      leader_slack_id: emp?.leader_slack_id ?? null,
      leader_id: emp?.leader_id ?? 0,
      justification_reason: justMap.get(r.id)?.reason ?? null,
      justification_type: justMap.get(r.id)?.type ?? null,
      justification_status: justMap.get(r.id)?.status ?? null,
    };
  }).sort((a, b) => b.date.localeCompare(a.date) || a.employee_name.localeCompare(b.employee_name));

  // Cache the full result
  setCache(cacheKey, result, CACHE_TTL.RECORDS);

  if (isPaginated) {
    const sliced = result.slice(offset, offset + limit);
    return {
      data: sliced,
      total: result.length,
      limit,
      offset,
      hasMore: offset + limit < result.length,
    };
  }
  return result;
}

export async function getNoRecordDecisionsRange(
  startDate: string, endDate: string
): Promise<DailyRecordFull[]> {
  // Cached per range; record writes invalidate via the 'records' pattern.
  const cacheKey = `records_nopunch_${startDate}_${endDate}`;
  const cached = getCached<DailyRecordFull[]>(cacheKey);
  if (cached) return cached;

  const snap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
    .where('date', '>=', startDate)
    .where('date', '<=', endDate)
    .orderBy('date', 'desc')
    .get();
  const records = docsToArray<DailyRecord>(snap)
    .filter(r => r.classification && (ABSENCE_CLASSIFICATIONS as readonly string[]).includes(r.classification));

  const employees = await getAllEmployees();
  const empMap = new Map(employees.map(e => [e.id, e]));

  const result = records.map(r => {
    const emp = empMap.get(r.employee_id);
    return {
      ...r,
      employee_name: emp?.name ?? '',
      employee_slack_id: emp?.slack_id ?? null,
      leader_name: emp?.leader_name ?? '',
      leader_slack_id: emp?.leader_slack_id ?? null,
      leader_id: emp?.leader_id ?? 0,
    };
  }).sort((a, b) => b.date.localeCompare(a.date) || a.employee_name.localeCompare(b.employee_name));
  return setCache(cacheKey, result, CACHE_TTL.RECORDS);
}

export async function upsertDailyRecord(
  employeeId: number,
  date: string,
  punch1: string | null,
  punch2: string | null,
  punch3: string | null,
  punch4: string | null,
  totalWorkedMinutes: number | null,
  differenceMinutes: number | null,
  classification: string | null
) {
  const docId = dailyRecordDocId(employeeId, date);
  const ref = getDb().collection(COLLECTIONS.DAILY_RECORDS).doc(docId);
  const existing = await ref.get();
  const now = new Date().toISOString();

  if (existing.exists) {
    const prev = existing.data() || {};
    // A punch corrected by hand after the sync had read this record: the correction stays, and the
    // hours computed without it are dropped (the next sync recalculates with it).
    const manual = new Set<string>(Array.isArray(prev.manual_punches) ? prev.manual_punches : []);
    const incoming: Record<string, string | null> = { punch_1: punch1, punch_2: punch2, punch_3: punch3, punch_4: punch4 };
    const punches: Record<string, string | null> = {};
    for (const [field, value] of Object.entries(incoming)) {
      const stored = prev[field] ?? null;
      if (manual.has(field) && value !== stored) {
        totalWorkedMinutes = differenceMinutes = classification = null;
        punches[field] = stored;
      } else {
        punches[field] = value ?? stored;
      }
    }
    // Never overwrite an existing value with null — keeps the last known good value
    // if Sólides returns incomplete data on a subsequent sync.
    await ref.update({
      ...punches,
      total_worked_minutes: totalWorkedMinutes ?? prev.total_worked_minutes ?? null,
      difference_minutes: differenceMinutes ?? prev.difference_minutes ?? null,
      classification: classification ?? prev.classification ?? null,
      updated_at: now,
    });
  } else {
    const id = await getNextId(COLLECTIONS.DAILY_RECORDS);
    await ref.set({
      id,
      employee_id: employeeId,
      date,
      punch_1: punch1, punch_2: punch2, punch_3: punch3, punch_4: punch4,
      total_worked_minutes: totalWorkedMinutes,
      difference_minutes: differenceMinutes,
      classification,
      alert_sent: 0,
      manager_alert_sent: 0,
      created_at: now,
      updated_at: now,
    });
  }
  // Invalidate records cache for this date
  invalidateCache('records');
}

export async function markAlertSent(recordId: number) {
  // Find the doc by numeric id
  const snap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
    .where('id', '==', recordId).limit(1).get();
  if (!snap.empty) {
    await snap.docs[0].ref.update({ alert_sent: 1 });
  }
}

export async function markManagerAlertSent(date: string) {
  const snap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
    .where('date', '==', date).get();
  const batch = getDb().batch();
  for (const doc of snap.docs) {
    batch.update(doc.ref, { manager_alert_sent: 1 });
  }
  await batch.commit();
}

export async function getUnalertedRecords(date: string): Promise<DailyRecordFull[]> {
  const snap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
    .where('date', '==', date)
    .where('alert_sent', '==', 0)
    .get();
  const records = docsToArray<DailyRecord>(snap);

  // Filter in-memory for classification and threshold
  const filtered = records.filter(
    r => (r.classification === 'late' || r.classification === 'overtime')
      && Math.abs(r.difference_minutes ?? 0) >= 11
  );

  const employees = await getAllEmployees();
  const empMap = new Map(employees.map(e => [e.id, e]));

  return filtered.map(r => {
    const emp = empMap.get(r.employee_id);
    return {
      ...r,
      employee_name: emp?.name ?? '',
      employee_slack_id: emp?.slack_id ?? null,
      leader_name: emp?.leader_name ?? '',
      leader_slack_id: emp?.leader_slack_id ?? null,
      leader_id: emp?.leader_id ?? 0,
    };
  });
}

// ─── Justifications ────────────────────────────────────────────

export async function insertJustification(
  dailyRecordId: number,
  employeeId: number,
  type: 'late' | 'overtime' | 'sem_registro',
  reason: string,
  customNote?: string
): Promise<number> {
  const id = await getNextId(COLLECTIONS.JUSTIFICATIONS);
  await getDb().collection(COLLECTIONS.JUSTIFICATIONS).doc(String(id)).set({
    id,
    daily_record_id: dailyRecordId,
    employee_id: employeeId,
    type,
    reason,
    custom_note: customNote || null,
    submitted_at: new Date().toISOString(),
  });
  // Invalidate justifications and records cache
  invalidateCache('justifications');
  invalidateCache('records');
  return id;
}

export async function updateJustificationStatus(
  justificationId: number,
  status: 'approved' | 'rejected',
  reviewedBy: string,
  managerComment?: string
) {
  const snap = await getDb().collection(COLLECTIONS.JUSTIFICATIONS)
    .where('id', '==', justificationId).limit(1).get();
  if (!snap.empty) {
    await snap.docs[0].ref.update({
      status,
      reviewed_by: reviewedBy,
      reviewed_at: new Date().toISOString(),
      manager_comment: managerComment || null,
    });
    // Invalidate justifications and records cache
    invalidateCache('justifications');
    invalidateCache('records');
  }
}

interface JustificationData {
  id: number;
  daily_record_id: number;
  employee_id: number;
  type: 'late' | 'overtime';
  reason: string;
  custom_note: string | null;
  submitted_at: string;
  status?: 'pending' | 'approved' | 'rejected';
  reviewed_by?: string;
  reviewed_at?: string;
  manager_comment?: string;
}

export async function deleteJustificationByRecordId(dailyRecordId: number) {
  const snap = await getDb().collection(COLLECTIONS.JUSTIFICATIONS)
    .where('daily_record_id', '==', dailyRecordId).get();
  if (snap.empty) return false;
  for (const doc of snap.docs) {
    await doc.ref.delete();
  }
  return true;
}

export async function deleteJustification(justificationId: number) {
  const snap = await getDb().collection(COLLECTIONS.JUSTIFICATIONS)
    .where('id', '==', justificationId).limit(1).get();
  if (snap.empty) return false;
  await snap.docs[0].ref.delete();
  // Invalidate cache
  invalidateCache('justifications');
  invalidateCache('records');
  return true;
}

export async function deleteMultipleJustifications(justificationIds: number[]) {
  if (justificationIds.length === 0) return 0;

  let deleted = 0;
  // OPTIMIZATION: Use batch API for deletes (up to 500 operations per batch)
  for (const chunk of chunkArray(justificationIds, 30)) {
    const snap = await getDb().collection(COLLECTIONS.JUSTIFICATIONS)
      .where('id', 'in', chunk).get();

    if (snap.docs.length > 0) {
      const batch = getDb().batch();
      for (const doc of snap.docs) {
        batch.delete(doc.ref);
        deleted++;
      }
      await batch.commit();
    }
  }
  // Invalidate cache
  invalidateCache('justifications');
  invalidateCache('records');
  return deleted;
}

export async function getPendingJustificationsByLeader(
  leaderId: number,
  options?: { limit?: number; offset?: number }
): Promise<JustificationFull[] | PaginatedResult<JustificationFull>> {
  const { limit, offset } = options || {};
  const isPaginated = limit !== undefined && offset !== undefined;

  const employees = await getEmployeesByLeaderId(leaderId);
  const empIds = employees.map(e => e.id);
  if (empIds.length === 0) {
    if (isPaginated) {
      return { data: [], total: 0, limit, offset, hasMore: false };
    }
    return [];
  }

  const empMap = new Map(employees.map(e => [e.id, e]));

  // OPTIMIZATION: Query justifications by employee IDs in batches instead of full scan
  const allJustifications: any[] = [];
  for (const chunk of chunkArray(empIds, 10)) {
    const snap = await getDb().collection(COLLECTIONS.JUSTIFICATIONS)
      .where('employee_id', 'in', chunk)
      .get();
    allJustifications.push(...docsToArray<any>(snap));
  }

  // Filter for pending (no status or status = 'pending')
  const pending = allJustifications.filter(j => !j.status || j.status === 'pending');

  // Get daily_record data (date + punch times + difference)
  const recordIds = [...new Set(pending.map(j => j.daily_record_id))];
  const recordMap = new Map<number, { date: string; punch_1: string | null; punch_2: string | null; punch_3: string | null; punch_4: string | null; difference_minutes: number | null; classification: string | null }>();

  for (const chunk of chunkArray(recordIds, 30)) {
    const rSnap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
      .where('id', 'in', chunk).get();
    for (const doc of rSnap.docs) {
      const data = doc.data();
      recordMap.set(data.id, {
        date: data.date,
        punch_1: data.punch_1 ?? null,
        punch_2: data.punch_2 ?? null,
        punch_3: data.punch_3 ?? null,
        punch_4: data.punch_4 ?? null,
        difference_minutes: data.difference_minutes ?? null,
        classification: data.classification ?? null,
      });
    }
  }

  const result = pending.map(j => {
    const emp = empMap.get(j.employee_id);
    const record = recordMap.get(j.daily_record_id);
    return {
      ...j,
      date: record?.date ?? '',
      employee_name: emp?.name ?? '',
      status: j.status || 'pending',
      punch_1: record?.punch_1 ?? null,
      punch_2: record?.punch_2 ?? null,
      punch_3: record?.punch_3 ?? null,
      punch_4: record?.punch_4 ?? null,
      difference_minutes: record?.difference_minutes ?? null,
      classification: record?.classification ?? null,
    };
  }).sort((a: any, b: any) => b.date.localeCompare(a.date));

  if (isPaginated) {
    const sliced = result.slice(offset, offset + limit);
    return {
      data: sliced,
      total: result.length,
      limit,
      offset,
      hasMore: offset + limit < result.length,
    };
  }
  return result;
}

export interface JustificationFull {
  id: number;
  daily_record_id: number;
  employee_id: number;
  type: string;
  reason: string;
  custom_note: string | null;
  submitted_at: string;
  date: string;
  employee_name: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewed_by?: string;
  reviewed_at?: string;
  manager_comment?: string | null;
  leader_id?: number;
  leader_name?: string;
  unit_name?: string;
}

export async function getJustificationsByEmployee(employeeId: number): Promise<JustificationWithDate[]> {
  const snap = await getDb().collection(COLLECTIONS.JUSTIFICATIONS)
    .where('employee_id', '==', employeeId).get();
  const justifications = docsToArray<any>(snap);

  // Get daily_record dates
  const recordIds = [...new Set(justifications.map(j => j.daily_record_id))];
  const dateMap = new Map<number, string>();

  for (const chunk of chunkArray(recordIds, 30)) {
    const rSnap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
      .where('id', 'in', chunk).get();
    for (const doc of rSnap.docs) {
      const data = doc.data();
      dateMap.set(data.id, data.date);
    }
  }

  return justifications
    .map(j => ({
      ...j,
      date: dateMap.get(j.daily_record_id) ?? '',
    }))
    .sort((a: any, b: any) => b.date.localeCompare(a.date));
}

export async function getJustificationByRecordId(dailyRecordId: number) {
  const snap = await getDb().collection(COLLECTIONS.JUSTIFICATIONS)
    .where('daily_record_id', '==', dailyRecordId).limit(1).get();
  return snap.empty ? null : snap.docs[0].data();
}

export interface UnjustifiedRecord {
  daily_record_id: number;
  employee_id: number;
  employee_name: string;
  date: string;
  type: 'late' | 'overtime';
  punch_1: string | null;
  punch_2: string | null;
  punch_3: string | null;
  punch_4: string | null;
  difference_minutes: number;
  total_worked_minutes: number | null;
}

export async function getUnjustifiedRecordsByLeader(
  leaderId: number,
  days: number = 30
): Promise<UnjustifiedRecord[]> {
  // Employees who don't punch are never alerted, so they can't owe a justification
  const employees = (await getEmployeesByLeaderId(leaderId)).filter(e => !e.no_punch_required);
  if (employees.length === 0) return [];

  const empIds = employees.map(e => e.id);
  const empMap = new Map(employees.map(e => [e.id, e]));

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  const cutoffStr = cutoff.toISOString().slice(0, 10);

  const allRecords: any[] = [];
  for (const chunk of chunkArray(empIds, 10)) {
    const snap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
      .where('employee_id', 'in', chunk)
      .get();
    allRecords.push(...docsToArray<any>(snap).filter(
      r => r.classification === 'late' || r.classification === 'overtime'
    ));
  }

  const filtered = allRecords.filter(r =>
    r.date >= cutoffStr &&
    Math.abs(r.difference_minutes ?? 0) >= 11
  );

  if (filtered.length === 0) return [];

  const allJustifs: any[] = [];
  for (const chunk of chunkArray(empIds, 10)) {
    const snap = await getDb().collection(COLLECTIONS.JUSTIFICATIONS)
      .where('employee_id', 'in', chunk).get();
    allJustifs.push(...docsToArray<any>(snap));
  }
  const justifiedRecordIds = new Set(allJustifs.map(j => j.daily_record_id));

  return filtered
    .filter(r => !justifiedRecordIds.has(r.id))
    .map(r => ({
      daily_record_id: r.id,
      employee_id: r.employee_id,
      employee_name: empMap.get(r.employee_id)?.name ?? '',
      date: r.date,
      type: r.classification as 'late' | 'overtime',
      punch_1: r.punch_1 ?? null,
      punch_2: r.punch_2 ?? null,
      punch_3: r.punch_3 ?? null,
      punch_4: r.punch_4 ?? null,
      difference_minutes: r.difference_minutes ?? 0,
      total_worked_minutes: r.total_worked_minutes ?? null,
    }))
    .sort((a, b) => b.date.localeCompare(a.date));
}

// Unit name mapping for admin panel
const UNIT_NAMES_MAP: Record<number, string> = {
  2: 'Logistica',
  3: 'VD Penedo',
  // 4: Jonathan left in Nov/2026 (hidden leader)
  5: 'Dados TI',
  7: 'Supervisoras VD Palmeira',      // Erick Café - Jonathan's old team since Nov/2026
  9: 'Supervisoras VD Penedo',        // Ana Clara - Erick's old team since Nov/2026
  10: 'Loja Sao Sebastiao',           // Kemilly
  11: 'Loja Coruripe',                // Maria Taciane
  12: 'Loja Penedo',                  // Mariane (came from Maria Taciane in Oct/2026)
  13: 'Financeiro/Administrativo',
  14: 'Gente e Cultura',
  15: 'Marketing',
  17: 'Financeiro/Administrativo',    // Tomás - sub-líder do Financeiro
  18: 'Loja Palmeira dos Indios',     // Keliany (também Loja Sustentável Palmeira)
  19: 'Salão de vendas Penedo',       // Gessica - Ana Clara's old team since Nov/2026
  20: 'Salão de vendas Palmeira dos Indios', // Jordelle - came out of Jonathan's team in Nov/2026
};

export async function getReviewedJustifications(
  options?: { limit?: number; offset?: number }
): Promise<JustificationFull[] | PaginatedResult<JustificationFull>> {
  const { limit, offset } = options || {};
  const isPaginated = limit !== undefined && offset !== undefined;

  // Cache the joined list — the admin screen fetches this on every open and the
  // collection grows forever. Key matches the 'records' and 'justifications'
  // invalidation patterns, so reviews and punch edits refresh it immediately.
  const cachedFull = getCached<JustificationFull[]>('records_justifications_reviewed_full');
  if (cachedFull) {
    if (isPaginated) {
      return {
        data: cachedFull.slice(offset, offset + limit),
        total: cachedFull.length,
        limit,
        offset,
        hasMore: offset + limit < cachedFull.length,
      };
    }
    return cachedFull;
  }

  const employees = await getAllEmployees();
  const empMap = new Map(employees.map(e => [e.id, e]));

  // OPTIMIZATION: Query only reviewed justifications instead of full scan
  // Firestore 'in' query for status field
  const [approvedSnap, rejectedSnap] = await Promise.all([
    getDb().collection(COLLECTIONS.JUSTIFICATIONS).where('status', '==', 'approved').get(),
    getDb().collection(COLLECTIONS.JUSTIFICATIONS).where('status', '==', 'rejected').get(),
  ]);

  const reviewed = [
    ...docsToArray<any>(approvedSnap),
    ...docsToArray<any>(rejectedSnap),
  ];

  // Get daily_record data (date + punches)
  const recordIds = [...new Set(reviewed.map(j => j.daily_record_id))];
  const recordMap = new Map<number, {
    date: string;
    punch_1: string | null;
    punch_2: string | null;
    punch_3: string | null;
    punch_4: string | null;
    difference_minutes: number | null;
    classification: string | null;
  }>();

  for (const chunk of chunkArray(recordIds, 30)) {
    const rSnap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
      .where('id', 'in', chunk).get();
    for (const doc of rSnap.docs) {
      const data = doc.data();
      recordMap.set(data.id, {
        date: data.date,
        punch_1: data.punch_1 || null,
        punch_2: data.punch_2 || null,
        punch_3: data.punch_3 || null,
        punch_4: data.punch_4 || null,
        difference_minutes: data.difference_minutes ?? null,
        classification: data.classification || null,
      });
    }
  }

  const result = reviewed.map(j => {
    const emp = empMap.get(j.employee_id);
    const record = recordMap.get(j.daily_record_id);
    return {
      ...j,
      date: record?.date ?? '',
      punch_1: record?.punch_1 ?? null,
      punch_2: record?.punch_2 ?? null,
      punch_3: record?.punch_3 ?? null,
      punch_4: record?.punch_4 ?? null,
      difference_minutes: record?.difference_minutes ?? null,
      classification: record?.classification ?? null,
      employee_name: emp?.name ?? '',
      leader_id: emp?.leader_id ?? 0,
      leader_name: emp?.leader_name ?? '',
      unit_name: UNIT_NAMES_MAP[emp?.leader_id ?? 0] ?? 'Outro',
    };
  }).sort((a: any, b: any) => b.reviewed_at?.localeCompare(a.reviewed_at ?? '') ?? 0);

  setCache('records_justifications_reviewed_full', result, CACHE_TTL.JUSTIFICATIONS);

  if (isPaginated) {
    const sliced = result.slice(offset, offset + limit);
    return {
      data: sliced,
      total: result.length,
      limit,
      offset,
      hasMore: offset + limit < result.length,
    };
  }
  return result;
}

// ─── Audit Log ─────────────────────────────────────────────────

export async function logAudit(action: string, entityType: string, entityId?: number, details?: string) {
  await getDb().collection(COLLECTIONS.AUDIT_LOG).add({
    action,
    entity_type: entityType,
    entity_id: entityId || null,
    details: details || null,
    created_at: new Date().toISOString(),
  });
}

export async function getAuditLogs(limit = 100, offset = 0) {
  const snap = await getDb().collection(COLLECTIONS.AUDIT_LOG)
    .orderBy('created_at', 'desc')
    .limit(limit + offset)
    .get();
  const all = docsToArray<AuditLog>(snap);
  return all.slice(offset, offset + limit);
}

// ─── Users ─────────────────────────────────────────────────────

export async function getUserBySlackId(slackId: string): Promise<User | undefined> {
  const snap = await getDb().collection(COLLECTIONS.USERS)
    .where('slack_id', '==', slackId).limit(1).get();
  if (snap.empty) return undefined;
  return { ...snap.docs[0].data(), _docId: snap.docs[0].id } as unknown as User;
}

export async function upsertUser(slackId: string, name: string, role: string, employeeId?: number, leaderId?: number) {
  const existing = await getUserBySlackId(slackId);
  if (existing) {
    const docId = (existing as any)._docId;
    await getDb().collection(COLLECTIONS.USERS).doc(docId).update({
      name, role,
      employee_id: employeeId || null,
      leader_id: leaderId || null,
    });
  } else {
    const id = await getNextId(COLLECTIONS.USERS);
    await getDb().collection(COLLECTIONS.USERS).doc(String(id)).set({
      id,
      slack_id: slackId,
      name,
      role,
      employee_id: employeeId || null,
      leader_id: leaderId || null,
      created_at: new Date().toISOString(),
    });
  }
}

// ─── Dashboard Stats ──────────────────────────────────────────

export async function getDashboardStats() {
  const today = new Date().toISOString().split('T')[0];

  const [employees, leaders, todaySnap, justSnap] = await Promise.all([
    getAllEmployees(),
    getAllLeaders(),
    getDb().collection(COLLECTIONS.DAILY_RECORDS).where('date', '==', today).get(),
    getDb().collection(COLLECTIONS.JUSTIFICATIONS).get(),
  ]);

  const todayRecords = docsToArray<DailyRecord>(todaySnap);
  const todayAlerts = todayRecords.filter(
    r => (r.classification === 'late' || r.classification === 'overtime')
      && Math.abs(r.difference_minutes ?? 0) >= 11
  );

  const justifiedRecordIds = new Set(justSnap.docs.map(d => d.data().daily_record_id));

  // Count all records with alerts but no justification
  const allRecordsSnap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
    .where('classification', 'in', ['late', 'overtime']).get();
  const pendingJustifications = allRecordsSnap.docs.filter(doc => {
    const data = doc.data();
    return Math.abs(data.difference_minutes ?? 0) >= 11
      && !justifiedRecordIds.has(data.id);
  }).length;

  return {
    total_employees: employees.length,
    total_leaders: leaders.length,
    today_records: todayRecords.length,
    today_alerts: todayAlerts.length,
    pending_justifications: pendingJustifications,
  };
}

// ─── Unit Records (Funcionamento de Unidade) ─────────────────

const UNIT_NAMES: Record<number, string> = {
  // 1: 'Canal VD' - removed, leaders moved to their respective VD units
  2: 'Logistica Penedo',
  3: 'Supervisoras de base',          // Joao Antonio - VD team
  // 4: 'VD Palmeira dos Indios' - Jonathan left in Nov/2026: the supervisoras went to
  //    Erick (7) and the Salão de vendas Palmeira to Jordelle (20)
  5: 'Dados TI',
  // 6: 'Canal Loja' - removed, leaders moved to their respective stores
  // Nov/2026 VD swap: each leader keeps their id and takes over the next team
  7: 'Supervisoras VD Palmeira',      // Erick Café - Jonathan's old team (was 'Supervisoras Penedo')
  9: 'Supervisoras VD Penedo',        // Ana Clara - Erick's old team (was 'Salão de vendas Penedo')
  // 10, 11, 18: Kemilly (São Sebastião + Teotônio), Maria Taciane (Coruripe) and Keliany
  //   have virtual units (handled separately)
  12: 'Loja Penedo',                  // Mariane (came from Maria Taciane in Oct/2026)
  13: 'Financeiro/Administrativo',    // Michaell — Tomás here; the RH team in 'Gente e Cultura' (UNIT_OPTIONS_BY_LEADER)
  // 14: 'Gente e Cultura' - Rafaela dismissed in Nov/2026, the card belongs to Michaell (13) now
  15: 'Marketing',
  17: 'Financeiro/Administrativo',    // Tomás — the Financeiro team
  19: 'Salão de vendas Penedo',       // Gessica - Ana Clara's old team since Nov/2026
  20: 'Salão de vendas Palmeira dos Indios', // Jordelle - came out of Jonathan's team in Nov/2026
};

// Employees that belong to Logistica Palmeira dos Indios (split from leader_id=2)
const LOGISTICA_PALMEIRA_EMPLOYEES = [
  'Hugo Castro Lopes',
  'João Victor Santos da Silva',
  'Pedro Lucas Rocha da Fonseca',
  'Robéria Gilo Da Silva',
  'Samuel Monteiro da Silva',
].map(n => n.toLowerCase());

// Loja Teotonio Vilela (virtual unit): Maria Taciane's until Dec/2026, Kemilly's (10) since then
const LOJA_TEOTONIO_VILELA_EMPLOYEES = [
  'camille kauane da silva nunes',
  'eliene da silva santos',
  'maria tatiane basto cardoso',
  'shayane ferreira',
  'jayane da silva dias',
];

// Maria Taciane's original employees from Loja Coruripe (including herself as manager)
const LOJA_CORURIPE_EMPLOYEES = [
  'maria taciane pereira barbosa',
  'ana paula amaral santos ismerim',
  'bruna rayane oliveira dos santos',
  'evellyn vitória nunes santos',
  'caroline leite dos santos',
  'rayanne maria dos santos moca',
];

// Keliany's employees for Loja Palmeira dos Indios (transferred from Leidiane, then from Kemilly in Oct/2026)
const LOJA_PALMEIRA_EMPLOYEES = [
  'yasmin abilia ferro da silva',
  'maria cicília brito veiga',
  'bruna soares siqueira',
  'edlane silva de lima',
];

// Kemilly's original employees for Loja Sao Sebastiao (including herself as manager)
const LOJA_SAO_SEBASTIAO_EMPLOYEES = [
  'kemilly rafaelly souza silva',
  'gabrielle vitoria dos santos',
  'maryanna francielly trajano da silva',
  'nayara soares kimura',
];

// Keliany's employees for Loja Sustentável Palmeira (rotation: 1 per day, 09:00-21:00/20:00 Sun)
const LOJA_SUSTENTAVEL_PALMEIRA_EMPLOYEES = [
  'eduarda pereira costa silva',
  'luciene tayná félix da silva',
];

// Store leaders from Canal Loja (leader_id=6) that should appear in their own units
// Maps employee name (lowercase) → target leader_id (their unit)
const STORE_LEADER_MAPPING: Record<string, number> = {
  'maria taciane pereira barbosa': 11,      // → Loja Coruripe
  'kemilly rafaelly souza silva': 10,       // → Loja Sao Sebastiao
  'ana clara de matos chagas': 9,           // → Supervisoras VD Penedo
  'erick café santos júnior': 7,            // → Supervisoras VD Palmeira
  'erick cafe santos junior': 7,            // → Supervisoras VD Palmeira (without accent)
  'mariane santos sousa': 12,               // → Loja Penedo
  // Leidiane Souza excluded - Alta Liderança
};

// VD leaders from Canal VD (leader_id=1) that should appear in their own VD units
const VD_LEADER_MAPPING: Record<string, number> = {
  'joao antonio tavares santos': 3,              // → VD Penedo
  'joão antonio tavares santos': 3,              // → VD Penedo (with accent)
  // Jonathan Henrique (4) left in Nov/2026
  'ana clara de matos chagas': 9,                // → Supervisoras VD Penedo
  'erick café santos júnior': 7,                 // → Supervisoras VD Palmeira
  'erick cafe santos junior': 7,                 // → Supervisoras VD Palmeira (without accent)
  'gessica aparecida dos santos': 19,            // → Salão de vendas Penedo
  'jordelle meygre costa de oliveira': 20,       // → Salão de vendas Palmeira dos Indios
};

/**
 * Gestores with more than one card in Unidades (or whose card needs a list to
 * appear at all): their people say which card through `unit_name`. The name lists
 * above are the LEGACY fallback for people without the field. Everyone in them got
 * `unit_name` in the Nov/2026 migration, so editing those lists changes nothing for
 * them — set `unit_name` (and `leader_id`) instead. Don't add names to those lists.
 * A `unit_name` only counts while it belongs to the person's current gestor
 * (explicitUnitNameFor), so a transfer by `leader_id` alone still works.
 */
export const UNIT_OPTIONS_BY_LEADER: Record<number, string[]> = {
  2: ['Logistica Penedo', 'Logistica Palmeira dos Indios'],
  // Dec/2026: Teotônio went from Maria Taciane (11) to Kemilly (10), who no longer covers Taciane
  10: ['Loja Sao Sebastiao', 'Loja Teotonio Vilela'],
  11: ['Loja Coruripe'],
  // Michaell: Tomás (no unit_name → Financeiro/Administrativo) and the RH team (unit_name 'Gente e Cultura')
  13: ['Financeiro/Administrativo', 'Gente e Cultura'],
  18: ['Loja Palmeira dos Indios', 'Loja Sustentável Palmeira'],
};

/**
 * Every card a `unit_name` can point to → the leader that owns the card. Names used by
 * two leaders (Financeiro/Administrativo: 13 and 17) are left out, they'd be ambiguous.
 */
export const UNIT_CARD_LEADER: ReadonlyMap<string, number> = (() => {
  const owners = new Map<string, Set<number>>();
  const add = (name: string, leaderId: number) => {
    if (!owners.has(name)) owners.set(name, new Set());
    owners.get(name)!.add(leaderId);
  };
  for (const [leaderId, name] of Object.entries(UNIT_NAMES)) add(name, Number(leaderId));
  for (const [leaderId, names] of Object.entries(UNIT_OPTIONS_BY_LEADER)) names.forEach(n => add(n, Number(leaderId)));
  const result = new Map<string, number>();
  for (const [name, ids] of owners) if (ids.size === 1) result.set(name, [...ids][0]);
  return result;
})();

/** The Marketing sub-leader's people show in the Marketing (15) card */
const MERGED_INTO_LEADER: Record<number, number> = { 16: 15 };

/**
 * Which card the RH must choose when importing someone for this gestor:
 * required for gestores with several cards (and for the channel heads 1 and 6,
 * who have no card of their own — the person would be invisible otherwise).
 */
export function unitChoicesForLeader(leaderId: number): { required: boolean; options: string[] } {
  const multi = UNIT_OPTIONS_BY_LEADER[leaderId];
  if (multi) return { required: true, options: [...multi] };
  if (UNIT_NAMES[leaderId] || MERGED_INTO_LEADER[leaderId]) return { required: false, options: [] };
  return { required: true, options: [...UNIT_CARD_LEADER.keys()].sort((a, b) => a.localeCompare(b)) };
}

/**
 * The card the legacy name-based rules put someone in (null = no card: they'd only
 * show if they don't punch, in "Sem Ponto"). Mirrors getUnitRecords' legacy routing;
 * used by the data migration and the RH pendências.
 */
export function legacyUnitNameFor(emp: { name: string; leader_id: number | null }): string | null {
  const name = (emp.name ?? '').toLowerCase();
  let leaderId = emp.leader_id;
  if (leaderId === null || leaderId === undefined) return null;
  if (leaderId === 6) leaderId = STORE_LEADER_MAPPING[name] ?? null;
  else if (leaderId === 1) leaderId = VD_LEADER_MAPPING[name] ?? null;
  if (leaderId === null) return null;
  leaderId = MERGED_INTO_LEADER[leaderId] ?? leaderId;
  switch (leaderId) {
    case 2:
      return LOGISTICA_PALMEIRA_EMPLOYEES.includes(name) ? 'Logistica Palmeira dos Indios' : 'Logistica Penedo';
    case 10:
      if (LOJA_SAO_SEBASTIAO_EMPLOYEES.includes(name)) return 'Loja Sao Sebastiao';
      return LOJA_TEOTONIO_VILELA_EMPLOYEES.includes(name) ? 'Loja Teotonio Vilela' : null;
    case 11:
      return LOJA_CORURIPE_EMPLOYEES.includes(name) ? 'Loja Coruripe' : null;
    case 18:
      if (LOJA_PALMEIRA_EMPLOYEES.includes(name)) return 'Loja Palmeira dos Indios';
      return LOJA_SUSTENTAVEL_PALMEIRA_EMPLOYEES.includes(name) ? 'Loja Sustentável Palmeira' : null;
    default:
      return UNIT_NAMES[leaderId] ?? null;
  }
}

/**
 * The registration's `unit_name`, only while it belongs to the person's current gestor:
 * one of the gestor's own cards, or — for the channel heads 1 and 6, who have no card —
 * any card. Moving someone by changing just `leader_id` (the usual procedure) makes a
 * stale `unit_name` stop counting, so they follow the new gestor instead of staying in
 * the old card where nobody can adjust them.
 * A store leader stays in the card of the store they run (STORE_LEADER_MAPPING) whoever their
 * own gestor is: Mariane runs Loja Penedo and answers to Taciane (11) since Dec/2026.
 */
export function explicitUnitNameFor(emp: { name?: string | null; leader_id: number | null; unit_name?: string | null }): string | null {
  const unitName = emp.unit_name;
  if (!unitName || emp.leader_id === null || emp.leader_id === undefined) return null;
  const cardLeader = UNIT_CARD_LEADER.get(unitName);
  if (cardLeader === undefined) return null;
  if (STORE_LEADER_MAPPING[(emp.name ?? '').toLowerCase()] === cardLeader) return unitName;
  if (cardLeader === (MERGED_INTO_LEADER[emp.leader_id] ?? emp.leader_id)) return unitName;
  return unitChoicesForLeader(emp.leader_id).options.includes(unitName) ? unitName : null;
}

/** A valid `unit_name` from the registration; otherwise the legacy rules */
export function resolveUnitName(emp: { name: string; leader_id: number | null; unit_name?: string | null }): string | null {
  return explicitUnitNameFor(emp) ?? legacyUnitNameFor(emp);
}

/** Cities of the person's card (UNIT_CITIES): one, two (the RH picks theirs) or none (no card) */
export function cityOptionsFor(emp: { name: string; leader_id: number | null; unit_name?: string | null }): readonly City[] {
  const unit = resolveUnitName(emp);
  return unit ? UNIT_CITIES[unit] ?? [] : [];
}

/**
 * City where the person works, for the municipal holidays: the registration's
 * `city` (cards with two cities — only while it is one of the card's cities, so a
 * transfer doesn't carry the old city along) or the card's only city.
 * null = no municipal holiday for them.
 */
export function employeeCity(emp: { name: string; leader_id: number | null; unit_name?: string | null; city?: string | null }): City | null {
  const options = cityOptionsFor(emp);
  if (isCity(emp.city) && (options.length === 0 || options.includes(emp.city))) return emp.city;
  return options.length === 1 ? options[0] : null;
}

/** Whether their city's municipal holidays are a day off for the person (the Loja Sustentável opens) */
export function getsMunicipalHolidays(emp: { name: string; leader_id: number | null; unit_name?: string | null }): boolean {
  const unit = resolveUnitName(emp);
  return !unit || !UNITS_OPEN_ON_MUNICIPAL_HOLIDAYS.has(unit);
}

// Custom sort order: Loja first, then VD/Salão, then others alphabetically
const UNIT_SORT_ORDER: Record<string, number> = {
  'Loja Coruripe': 1,
  'Loja Digital': 2,
  'Loja Palmeira dos Indios': 3,
  'Loja Penedo': 4,
  'Loja Sao Sebastiao': 5,
  'Loja Sustentável Palmeira': 6,
  'Loja Teotonio Vilela': 7,
  'Salão de vendas Palmeira dos Indios': 8,
  'Salão de vendas Penedo': 9,
  'Supervisoras de base': 10,
  'Supervisoras VD Palmeira': 11,
  'Supervisoras VD Penedo': 12,
  // All other units will get a high number and sort alphabetically
};

export interface UnitEmployee {
  id: number;
  name: string;
  punch_1: string | null;
  punch_2: string | null;
  punch_3: string | null;
  punch_4: string | null;
  present: boolean;
  is_apprentice: boolean;
  is_intern?: boolean;
  no_punch_required: boolean;
  is_on_vacation: boolean;
  is_on_folga: boolean;
  folga_type: 'integral' | 'partial' | null;
  /** Whole-day atestado lançado pelo RH */
  is_on_atestado: boolean;
  /** Day off for a holiday: one for everyone, or a municipal one listing this employee */
  is_on_holiday: boolean;
  is_exempt_today: boolean;
  /** Gestor's Slack decision for a day without punches (falta, atestado_medico…), if any */
  absence_decision: string | null;
}

export interface UnitData {
  leader_id: number;
  unit_name: string;
  leader_name: string;
  employees: UnitEmployee[];
  present_count: number;
  total_count: number;
}

const SLACK_ABSENCE_DECISIONS = new Set(['folga', 'falta', 'aparelho_danificado', 'atestado_medico', 'outros']);

export async function getUnitRecords(date: string): Promise<UnitData[]> {
  // Unit views are hit repeatedly (dashboards, absence range view) — cache per
  // date. Record/vacation/folga/holiday writes invalidate via the 'records_units' pattern.
  const unitsCacheKey = `records_units_${date}`;
  const cachedUnits = getCached<UnitData[]>(unitsCacheKey);
  if (cachedUnits) return cachedUnits;

  const employees = await getAllEmployees();
  const leaders = await getAllLeaders();

  // Get all daily records for the date
  const snap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
    .where('date', '==', date).get();
  const records = docsToArray<DailyRecord>(snap);
  const recordMap = new Map(records.map(r => [r.employee_id, r]));

  const onVacation = await getEmployeesOnVacation(date);
  const onFolga = await getEmployeesOnFolga(date);
  const onLeave = await getMedicalLeaveCoverage(date);
  const holidays = await getHolidayCoverage(date);

  // Loja Sustentável rotation: determine who worked yesterday to mark the other as
  // exempt today. Only the rotation employees matter — fetch their docs directly
  // instead of scanning the whole previous day.
  const yesterdayObj = new Date(date + 'T12:00:00Z');
  yesterdayObj.setUTCDate(yesterdayObj.getUTCDate() - 1);
  const yesterdayStr = yesterdayObj.toISOString().split('T')[0];
  const lojaSustentavelWorkedYesterday = new Set<number>();
  const rotationEmps = employees.filter(e => isLojaSustentavelEmployee(e));
  for (const emp of rotationEmps) {
    const rec = await getDailyRecord(emp.id, yesterdayStr);
    if (rec?.punch_1) lojaSustentavelWorkedYesterday.add(emp.id);
  }

  // Separate employees who don't punch from regular employees
  const noPunchEmployees: EmployeeWithLeader[] = [];
  const regularEmployees: EmployeeWithLeader[] = [];

  for (const emp of employees) {
    // show_in_team_unit: não bate ponto, mas aparece no cartão do próprio time (com o selo "Sem ponto")
    if (emp.no_punch_required === true && emp.show_in_team_unit !== true) {
      noPunchEmployees.push(emp);
    } else {
      regularEmployees.push(emp);
    }
  }

  // People whose card comes from their registration (unit_name) skip the legacy
  // name-based routing below; they're placed in that card at the end
  const explicitUnitEmployees: { emp: EmployeeWithLeader; unitName: string }[] = [];
  const legacyRoutedEmployees: EmployeeWithLeader[] = [];
  for (const emp of regularEmployees) {
    const unitName = explicitUnitNameFor(emp);
    if (unitName) explicitUnitEmployees.push({ emp, unitName });
    else legacyRoutedEmployees.push(emp);
  }

  // Group regular employees by leader
  const leaderMap = new Map(leaders.map(l => [l.id, l]));
  const grouped = new Map<number, EmployeeWithLeader[]>();

  for (const emp of legacyRoutedEmployees) {
    const leaderId = emp.leader_id;
    if (!grouped.has(leaderId)) grouped.set(leaderId, []);
    grouped.get(leaderId)!.push(emp);
  }

  // Merge Marketing sub-leader (16) into leader (15), dedup by slack_id
  // Prefer the record that has punch data in recordMap
  const marketing16 = grouped.get(16);
  if (marketing16) {
    const marketing15 = grouped.get(15) || [];
    const merged = [...marketing15, ...marketing16];
    const best = new Map<string, EmployeeWithLeader>();
    for (const e of merged) {
      const key = e.slack_id || `id_${e.id}`;
      const existing = best.get(key);
      if (!existing) {
        best.set(key, e);
      } else {
        // Prefer the one that has a daily record
        const existingHasRecord = recordMap.has(existing.id);
        const newHasRecord = recordMap.has(e.id);
        if (!existingHasRecord && newHasRecord) {
          best.set(key, e);
        }
      }
    }
    grouped.set(15, [...best.values()]);
    grouped.delete(16);
  }

  // Financeiro stays as two units: Tomás (17) leads the team and Michaell (13) only
  // Tomás. Merging 17 into 13 left Tomás with "Nenhuma unidade" / empty Ausências and
  // showed Michaell a team he can't adjust.

  // Move store leaders from Canal Loja (leader_id=6) to their respective stores
  const canalLoja = grouped.get(6) || [];
  for (const emp of canalLoja) {
    const targetLeaderId = STORE_LEADER_MAPPING[emp.name.toLowerCase()];
    if (targetLeaderId) {
      // Add this employee to their store's unit
      if (!grouped.has(targetLeaderId)) grouped.set(targetLeaderId, []);
      grouped.get(targetLeaderId)!.push(emp);
    }
    // If not in mapping (e.g., Leidiane), they're simply excluded
  }
  grouped.delete(6); // Remove Canal Loja entirely

  // Move VD leaders from Canal VD (leader_id=1) to their respective VD units
  const canalVD = grouped.get(1) || [];
  for (const emp of canalVD) {
    const targetLeaderId = VD_LEADER_MAPPING[emp.name.toLowerCase()];
    if (targetLeaderId) {
      // Add this employee to their VD unit
      if (!grouped.has(targetLeaderId)) grouped.set(targetLeaderId, []);
      grouped.get(targetLeaderId)!.push(emp);
    }
    // If not in mapping (e.g., Romulo), they're simply excluded
  }
  grouped.delete(1); // Remove Canal VD entirely

  // Split Logistica (leader_id=2) into Penedo and Palmeira dos Indios
  const logisticaAll = grouped.get(2) || [];
  const logisticaPalmeira: EmployeeWithLeader[] = [];
  const logisticaPenedo: EmployeeWithLeader[] = [];

  for (const emp of logisticaAll) {
    if (LOGISTICA_PALMEIRA_EMPLOYEES.includes(emp.name.toLowerCase())) {
      logisticaPalmeira.push(emp);
    } else {
      logisticaPenedo.push(emp);
    }
  }

  // Update grouped map with split Logistica
  if (logisticaPenedo.length > 0) {
    grouped.set(2, logisticaPenedo);
  } else {
    grouped.delete(2);
  }

  const units: UnitData[] = [];

  // Helper to create UnitEmployee from EmployeeWithLeader
  const dateDow = new Date(date + 'T12:00:00Z').getUTCDay();
  function toUnitEmployee(emp: EmployeeWithLeader): UnitEmployee {
    const record = recordMap.get(emp.id);
    const noPunchRequired = emp.no_punch_required === true;
    const isApprentice = emp.is_apprentice === true;
    const isIntern = emp.is_intern === true;
    const isOnVacation = onVacation.has(emp.id);
    const folgaRecord = onFolga.get(emp.id);
    const isOnFolga = !!folgaRecord;
    const folgaType = folgaRecord?.type ?? null;
    const isRotationExempt = isLojaSustentavelEmployee(emp) && lojaSustentavelWorkedYesterday.has(emp.id);
    // Employees with works_saturday=false (e.g. apprentices) are off on Saturdays —
    // never list them as absent nor offer "Lançar Ponto" for a day they don't work.
    const isSaturdayOff = dateDow === 6 && emp.works_saturday === false;
    // Imported by the RH before their first day: not absent yet
    const isBeforeStart = isBeforeAdmission(emp, date);
    const isExemptToday = !!(emp.exemption_days && emp.exemption_days.includes(dateDow)) || isRotationExempt || isSaturdayOff || isBeforeStart;
    const isOnAtestado = !!onLeave.get(emp.id)?.fullDay;
    // Without this, people listed on a municipal holiday showed up in the gestor's
    // Ausências with "Lançar Ponto" for a day they were off
    const isOnHoliday = isOffForHoliday(holidays, emp.id);
    const present = noPunchRequired || isOnVacation || (folgaType === 'integral') || isOnAtestado || isOnHoliday || isExemptToday || !!(record?.punch_1);
    // Without this, a day the gestor already decided in Slack still showed as a
    // plain "Sem registro" absence
    const absenceDecision = !record?.punch_1 && record?.classification && SLACK_ABSENCE_DECISIONS.has(record.classification)
      ? record.classification
      : null;
    return {
      id: emp.id,
      name: emp.name,
      punch_1: record?.punch_1 ?? null,
      punch_2: record?.punch_2 ?? null,
      punch_3: record?.punch_3 ?? null,
      punch_4: record?.punch_4 ?? null,
      present,
      is_apprentice: isApprentice,
      is_intern: isIntern,
      no_punch_required: noPunchRequired,
      is_on_vacation: isOnVacation,
      is_on_folga: isOnFolga,
      folga_type: folgaType,
      is_on_atestado: isOnAtestado,
      is_on_holiday: isOnHoliday,
      is_exempt_today: isExemptToday,
      absence_decision: absenceDecision,
    };
  }

  // Process regular units
  for (const [leaderId, emps] of grouped) {
    const unitName = UNIT_NAMES[leaderId];
    if (!unitName) continue; // skip leaders without unit mapping

    const leader = leaderMap.get(leaderId);
    const unitEmployees = emps.map(toUnitEmployee);

    // Sort: present first, then absent; alphabetical within each group
    unitEmployees.sort((a, b) => {
      if (a.present !== b.present) return a.present ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    units.push({
      leader_id: leaderId,
      unit_name: unitName,
      leader_name: leader?.name ?? '',
      employees: unitEmployees,
      present_count: unitEmployees.filter(e => e.present).length,
      total_count: unitEmployees.length,
    });
  }

  // Add Logistica Palmeira dos Indios as separate unit (same leader as Penedo)
  if (logisticaPalmeira.length > 0) {
    const leader = leaderMap.get(2);
    const unitEmployees = logisticaPalmeira.map(toUnitEmployee);
    unitEmployees.sort((a, b) => {
      if (a.present !== b.present) return a.present ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    units.push({
      leader_id: 2,
      unit_name: 'Logistica Palmeira dos Indios',
      leader_name: leader?.name ?? '',
      employees: unitEmployees,
      present_count: unitEmployees.filter(e => e.present).length,
      total_count: unitEmployees.length,
    });
  }

  // Kemilly's employees → Loja Sao Sebastiao and, since Dec/2026, Loja Teotonio Vilela
  // (Palmeira dos Indios and Sustentável went to Keliany in Oct/2026)
  const kemillyLeader = leaderMap.get(10); // Kemilly ID
  const kemillyEmps = grouped.get(10) || [];

  // Split Keliany's employees into virtual units (Loja Palmeira dos Indios and Loja Sustentável Palmeira)
  const kelianyLeader = leaderMap.get(18); // Keliany ID
  const kelianyEmps = grouped.get(18) || [];

  // Loja Palmeira dos Indios (Keliany's employees - transferred from Kemilly)
  const lojaPalmeiraEmps = kelianyEmps.filter(emp =>
    LOJA_PALMEIRA_EMPLOYEES.includes(emp.name.toLowerCase())
  );
  if (lojaPalmeiraEmps.length > 0) {
    const unitEmployees = lojaPalmeiraEmps.map(toUnitEmployee);
    unitEmployees.sort((a, b) => {
      if (a.present !== b.present) return a.present ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    units.push({
      leader_id: 18,
      unit_name: 'Loja Palmeira dos Indios',
      leader_name: kelianyLeader?.name ?? 'Keliany Cordeiro Da Silva',
      employees: unitEmployees,
      present_count: unitEmployees.filter(e => e.present).length,
      total_count: unitEmployees.length,
    });
  }

  // Loja Sao Sebastiao (Kemilly's original employees)
  const lojaSaoSebEmps = kemillyEmps.filter(emp =>
    LOJA_SAO_SEBASTIAO_EMPLOYEES.includes(emp.name.toLowerCase())
  );
  if (lojaSaoSebEmps.length > 0) {
    const unitEmployees = lojaSaoSebEmps.map(toUnitEmployee);
    unitEmployees.sort((a, b) => {
      if (a.present !== b.present) return a.present ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    units.push({
      leader_id: 10,
      unit_name: 'Loja Sao Sebastiao',
      leader_name: kemillyLeader?.name ?? 'Kemilly Rafaelly Souza Silva',
      employees: unitEmployees,
      present_count: unitEmployees.filter(e => e.present).length,
      total_count: unitEmployees.length,
    });
  }

  // Loja Sustentável Palmeira (Keliany's employees - transferred from Kemilly)
  const lojaSustentavelEmps = kelianyEmps.filter(emp =>
    LOJA_SUSTENTAVEL_PALMEIRA_EMPLOYEES.includes(emp.name.toLowerCase())
  );
  if (lojaSustentavelEmps.length > 0) {
    const unitEmployees = lojaSustentavelEmps.map(toUnitEmployee);
    unitEmployees.sort((a, b) => {
      if (a.present !== b.present) return a.present ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    units.push({
      leader_id: 18,
      unit_name: 'Loja Sustentável Palmeira',
      leader_name: kelianyLeader?.name ?? 'Keliany Cordeiro Da Silva',
      employees: unitEmployees,
      present_count: unitEmployees.filter(e => e.present).length,
      total_count: unitEmployees.length,
    });
  }

  // Loja Teotonio Vilela (Kemilly's since Dec/2026; came from Maria Taciane, before that Erick)
  const lojaTeotoniEmps = kemillyEmps.filter(emp =>
    LOJA_TEOTONIO_VILELA_EMPLOYEES.includes(emp.name.toLowerCase())
  );
  if (lojaTeotoniEmps.length > 0) {
    const unitEmployees = lojaTeotoniEmps.map(toUnitEmployee);
    unitEmployees.sort((a, b) => {
      if (a.present !== b.present) return a.present ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    units.push({
      leader_id: 10,
      unit_name: 'Loja Teotonio Vilela',
      leader_name: kemillyLeader?.name ?? 'Kemilly Rafaelly Souza Silva',
      employees: unitEmployees,
      present_count: unitEmployees.filter(e => e.present).length,
      total_count: unitEmployees.length,
    });
  }

  // Maria Taciane's employees → Loja Coruripe. Loja Penedo moved to Mariane (leader_id=12)
  // in Oct/2026 and Loja Teotonio Vilela to Kemilly (leader_id=10) in Dec/2026.
  const mariaTacianeLeader = leaderMap.get(11); // Maria Taciane ID
  const mariaTacianeEmps = grouped.get(11) || [];

  // Loja Coruripe (Maria Taciane's original employees)
  const lojaCoruriEmps = mariaTacianeEmps.filter(emp =>
    LOJA_CORURIPE_EMPLOYEES.includes(emp.name.toLowerCase())
  );
  if (lojaCoruriEmps.length > 0) {
    const unitEmployees = lojaCoruriEmps.map(toUnitEmployee);
    unitEmployees.sort((a, b) => {
      if (a.present !== b.present) return a.present ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    units.push({
      leader_id: 11,
      unit_name: 'Loja Coruripe',
      leader_name: mariaTacianeLeader?.name ?? 'Maria Taciane Pereira Barbosa',
      employees: unitEmployees,
      present_count: unitEmployees.filter(e => e.present).length,
      total_count: unitEmployees.length,
    });
  }

  // Cards chosen in the registration (unit_name): RH panel imports and the Nov/2026 migration
  const touchedCards = new Set<UnitData>();
  for (const { emp, unitName } of explicitUnitEmployees) {
    const cardLeaderId = UNIT_CARD_LEADER.get(unitName)!;
    let unit = units.find(u => u.unit_name === unitName && u.leader_id === cardLeaderId);
    if (!unit) {
      unit = {
        leader_id: cardLeaderId,
        unit_name: unitName,
        leader_name: leaderMap.get(cardLeaderId)?.name ?? '',
        employees: [],
        present_count: 0,
        total_count: 0,
      };
      units.push(unit);
    }
    unit.employees.push(toUnitEmployee(emp));
    touchedCards.add(unit);
  }
  for (const unit of touchedCards) {
    unit.employees.sort((a, b) => {
      if (a.present !== b.present) return a.present ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    unit.present_count = unit.employees.filter(e => e.present).length;
    unit.total_count = unit.employees.length;
  }

  // Add "Sem Ponto" card for employees who don't use punch clock
  if (noPunchEmployees.length > 0) {
    const unitEmployees = noPunchEmployees.map(toUnitEmployee);
    unitEmployees.sort((a, b) => a.name.localeCompare(b.name));

    units.push({
      leader_id: 0, // special ID for this virtual unit
      unit_name: 'Sem Ponto',
      leader_name: '',
      employees: unitEmployees,
      present_count: unitEmployees.length, // always considered present
      total_count: unitEmployees.length,
    });
  }

  // Custom sort: Loja units first, then others alphabetically
  units.sort((a, b) => {
    const orderA = UNIT_SORT_ORDER[a.unit_name] ?? 100;
    const orderB = UNIT_SORT_ORDER[b.unit_name] ?? 100;
    if (orderA !== orderB) return orderA - orderB;
    return a.unit_name.localeCompare(b.unit_name);
  });

  const todayStr = new Date().toISOString().split('T')[0];
  return setCache(unitsCacheKey, units, date < todayStr ? CACHE_TTL.UNITS_PAST : CACHE_TTL.UNITS);
}

// ─── Helpers ──────────────────────────────────────────────────

/**
 * What a justification says, for tables/exports/Slack. "Outros" stores the
 * employee's own text in custom_note — showing only `reason` hid it ("Outros").
 */
export function justificationDisplayText(j: { reason: string; custom_note?: string | null }): string {
  return j.custom_note ? `${j.reason}: ${j.custom_note}` : j.reason;
}

/** Adds justification_reason/status to records (getDailyRecordsByDate doesn't join them). */
export async function attachJustifications<T extends { id: number }>(
  records: T[]
): Promise<(T & { justification_reason: string | null; justification_status: string | null })[]> {
  const map = await getJustificationsMap(records.map(r => r.id));
  return records.map(r => ({
    ...r,
    justification_reason: map.get(r.id)?.reason ?? null,
    justification_status: map.get(r.id)?.status ?? null,
  }));
}

export async function getJustificationsMap(recordIds: number[]): Promise<Map<number, { reason: string; type: string; status: string | null }>> {
  const map = new Map<number, { reason: string; type: string; status: string | null }>();
  if (recordIds.length === 0) return map;

  // Create a cache key based on sorted record IDs
  const sortedIds = [...recordIds].sort((a, b) => a - b);
  const cacheKey = `justifications_${sortedIds.slice(0, 10).join('_')}_${sortedIds.length}`;
  const cached = getCached<[number, { reason: string; type: string; status: string | null }][]>(cacheKey);
  if (cached) {
    for (const [id, data] of cached) {
      map.set(id, data);
    }
    return map;
  }

  for (const chunk of chunkArray(recordIds, 30)) {
    const snap = await getDb().collection(COLLECTIONS.JUSTIFICATIONS)
      .where('daily_record_id', 'in', chunk).get();
    for (const doc of snap.docs) {
      const data = doc.data();
      map.set(data.daily_record_id, { reason: justificationDisplayText(data as { reason: string; custom_note?: string | null }), type: data.type, status: data.status || null });
    }
  }

  // Cache the result
  setCache(cacheKey, Array.from(map.entries()), CACHE_TTL.JUSTIFICATIONS);
  return map;
}

function chunkArray<T>(arr: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}

// ─── Types ─────────────────────────────────────────────────────

export interface Leader {
  id: number;
  name: string;
  name_normalized: string;
  slack_id: string | null;
  sector: string | null;
  parent_leader_id: number | null;
  // When set, all Slack alerts for this leader's team are routed to the
  // covering leader's slack_id (e.g. vacation coverage). The leader_id,
  // team membership and web access remain unchanged.
  cover_leader_id?: number | null;
  created_at: string;
}

export interface Employee {
  id: number;
  name: string;
  slack_id: string | null;
  leader_id: number;
  secondary_approver_id: number | null;
  solides_employee_id: string | null;
  is_apprentice: boolean;
  is_intern?: boolean;
  expected_daily_minutes: number;
  no_punch_required: boolean;
  show_in_team_unit?: boolean; // Sem ponto, mas no cartão do time na aba Unidades (em vez de "Sem Ponto")
  works_saturday: boolean;
  exemption_days?: number[]; // Days of week exempt from punching: 0=Sun, 1=Mon, 2=Tue, 3=Wed, 4=Thu, 5=Fri, 6=Sat
  exemption_reason?: string; // Human-readable reason (e.g., "Curso às terças-feiras")
  schedule_overrides?: Record<string, number>; // Per-day expected minutes override: key = JS day-of-week ('0'=Sun...'6'=Sat)
  // When set, this employee's Slack alerts go to this leader's slack_id instead of
  // their own leader's (wins over the leader-wide cover_leader_id). leader_id,
  // team membership and approvals stay unchanged — only alert routing moves.
  alert_cover_leader_id?: number | null;
  // Registration fields set by the RH panel (import from Sólides) and by the Nov/2026
  // migration of the name lists. Missing = the legacy name lists still decide.
  unit_name?: string | null;           // Card in Unidades / gestor panel (see UNIT_OPTIONS_BY_LEADER)
  saturday_minutes?: number | null;    // 240 = Saturday until 12:00, 360 = until 14:00
  schedule_type?: ScheduleType | null; // 'padrao' | 'loja_sustentavel' | 'sem_almoco'
  // Escala 5x2 por semana: { segunda-feira YYYY-MM-DD: 'sabado' | 'semana' } (getWeekScale em constants.ts)
  escala_5x2?: Record<string, string> | null;
  // Domingos trabalhados: { 'YYYY-MM-DD': minutos }, 2 batidas (getSundayShiftMinutes em constants.ts)
  sunday_shifts?: Record<string, number> | null;
  admission_date?: string | null;      // YYYY-MM-DD from Sólides; earlier days aren't working days
  // City for the municipal holidays, set by the RH only for cards with two cities
  // (UNIT_CITIES); everyone else takes their card's city (employeeCity)
  city?: string | null;
  created_via?: string;                // 'painel_rh' when imported through the panel
  created_at: string;
}

export interface EmployeeWithLeader extends Employee {
  leader_name: string;
  leader_slack_id?: string | null;
  sector?: string | null;
}

export interface DailyRecord {
  id: number;
  employee_id: number;
  date: string;
  punch_1: string | null;
  punch_2: string | null;
  punch_3: string | null;
  punch_4: string | null;
  total_worked_minutes: number | null;
  difference_minutes: number | null;
  classification: string | null;
  manager_note?: string | null;
  manual_punches?: string[]; // Punch fields manually corrected (admin/manager edit); sync must not overwrite them
  edit_note?: string | null; // Reason typed in the latest manual edit (null = no reason given)
  edit_note_by?: string | null; // Who wrote edit_note (may differ from edited_by)
  edited_by?: string | null; // Who made the latest manual edit
  edited_at?: string | null;
  alert_sent: number;
  manager_alert_sent: number;
  created_at: string;
  updated_at: string;
}

export interface DailyRecordFull extends DailyRecord {
  employee_name: string;
  employee_slack_id: string | null;
  leader_name: string;
  leader_slack_id: string | null;
  leader_id: number;
  no_punch_required?: boolean;
  justification_reason?: string | null;
  justification_type?: string | null;
}

export interface DailyRecordWithJustification extends DailyRecord {
  justification_reason?: string | null;
  justification_type?: string | null;
}

export interface JustificationWithDate {
  id: number;
  daily_record_id: number;
  employee_id: number;
  type: string;
  reason: string;
  custom_note: string | null;
  submitted_at: string;
  date: string;
}

export interface AuditLog {
  id?: number;
  action: string;
  entity_type: string;
  entity_id: number | null;
  details: string | null;
  created_at: string;
}

export interface User {
  id: number;
  slack_id: string;
  name: string;
  role: string;
  employee_id: number | null;
  leader_id: number | null;
  created_at: string;
}

// ─── Holidays ─────────────────────────────────────────────────

export interface Holiday {
  id: number;
  date: string; // YYYY-MM-DD
  name: string;
  type: 'national' | 'state' | 'municipal' | 'company'; // tipo do feriado
  recurring: boolean; // se repete todo ano (ignora o ano na comparação)
  employee_ids?: number[]; // apenas 'municipal', modelo antigo: IDs dos colaboradores que tiram folga
  // apenas 'municipal' (desde dez/2026): vale para quem trabalha nessas cidades (employeeCity)
  cities?: string[];
  created_at: string;
}

/** A municipal holiday with a list or cities covers only some people; without either, everyone (legacy) */
export function isPartialHoliday(h: Holiday): boolean {
  return h.type === 'municipal' && ((h.employee_ids?.length ?? 0) > 0 || (h.cities?.length ?? 0) > 0);
}

let holidaysCache: Holiday[] | null = null;
let holidaysCacheExpiry = 0;

export async function getAllHolidays(): Promise<Holiday[]> {
  if (holidaysCache && Date.now() < holidaysCacheExpiry) return holidaysCache;
  const snap = await getDb().collection(COLLECTIONS.HOLIDAYS).orderBy('date', 'desc').get();
  holidaysCache = docsToArray<Holiday>(snap);
  holidaysCacheExpiry = Date.now() + CACHE_TTL.HOLIDAYS; // scripts write straight to Firestore
  return holidaysCache;
}

export async function getHolidayById(id: number): Promise<Holiday | undefined> {
  const holidays = await getAllHolidays();
  return holidays.find(h => h.id === id);
}

export async function insertHoliday(
  date: string,
  name: string,
  type: Holiday['type'],
  recurring: boolean,
  employee_ids?: number[],
  cities?: string[]
): Promise<{ id: number }> {
  const id = await getNextId(COLLECTIONS.HOLIDAYS);
  const data: Holiday = {
    id,
    date,
    name,
    type,
    recurring,
    created_at: new Date().toISOString(),
  };
  // Cities win over the old name list: whoever joins a store later is covered too
  if (type === 'municipal' && cities && cities.length > 0) {
    data.cities = cities;
  } else if (type === 'municipal' && employee_ids && employee_ids.length > 0) {
    data.employee_ids = employee_ids;
  }
  await getDb().collection(COLLECTIONS.HOLIDAYS).doc(String(id)).set(data);
  holidaysCache = null; // Invalidate cache
  invalidateCache('records_units'); // holidays affect unit presence views
  return { id };
}

export async function updateHoliday(
  id: number,
  date: string,
  name: string,
  type: Holiday['type'],
  recurring: boolean,
  employee_ids?: number[],
  cities?: string[]
): Promise<boolean> {
  const snap = await getDb().collection(COLLECTIONS.HOLIDAYS)
    .where('id', '==', id).limit(1).get();
  if (snap.empty) return false;

  const updateData: Partial<Holiday> = { date, name, type, recurring };
  if (type === 'municipal' && cities && cities.length > 0) {
    // Moving to cities drops the old name list
    updateData.cities = cities;
    updateData.employee_ids = [];
  } else if (type === 'municipal' && employee_ids && employee_ids.length > 0) {
    updateData.employee_ids = employee_ids;
    updateData.cities = [];
  } else {
    // Remove employee_ids/cities if type changed away from municipal
    updateData.employee_ids = [];
    updateData.cities = [];
  }

  await snap.docs[0].ref.update(updateData);
  holidaysCache = null; // Invalidate cache
  invalidateCache('records_units'); // holidays affect unit presence views
  return true;
}

export async function deleteHoliday(id: number): Promise<boolean> {
  const snap = await getDb().collection(COLLECTIONS.HOLIDAYS)
    .where('id', '==', id).limit(1).get();
  if (snap.empty) return false;

  await snap.docs[0].ref.delete();
  holidaysCache = null; // Invalidate cache
  invalidateCache('records_units'); // holidays affect unit presence views
  return true;
}

/**
 * Check if a given date is a holiday for everyone.
 * Municipal holidays with cities (or an old-style employee_ids list) are partial
 * (per-employee) and are NOT considered a full-day holiday — they are checked
 * individually (getHolidayCoverage / isWorkingDayForEmployee) instead.
 * For recurring holidays, only compares month and day.
 */
export async function isHoliday(date: string): Promise<boolean> {
  const holidays = await getAllHolidays();
  const [year, month, day] = date.split('-');

  return holidays.some(h => {
    // Partial municipal holiday (list or cities) — only affects specific employees, not everyone
    if (isPartialHoliday(h)) return false;

    if (h.recurring) {
      // For recurring holidays, only compare month and day
      const [, hMonth, hDay] = h.date.split('-');
      return hMonth === month && hDay === day;
    }
    return h.date === date;
  });
}

/** Every holiday registered in the panel for a date (recurring ones match month and day). */
async function getHolidaysOnDate(date: string): Promise<Holiday[]> {
  const holidays = await getAllHolidays();
  const [, month, day] = date.split('-');

  return holidays.filter(h => {
    if (h.recurring) {
      const [, hMonth, hDay] = h.date.split('-');
      return hMonth === month && hDay === day;
    }
    return h.date === date;
  });
}

/**
 * Get holiday info for a specific date (if exists).
 */
export async function getHolidayForDate(date: string): Promise<Holiday | undefined> {
  return (await getHolidaysOnDate(date))[0];
}

/** Who a date's holidays give the day off to */
export interface HolidayCoverage {
  /** National/state/company holiday (static list or panel), or a municipal one without a list or cities */
  everyone: boolean;
  /** Employees covered by the date's municipal holidays (their city, or listed on an old-style one) */
  employeeIds: Set<number>;
}

/**
 * Holiday coverage for a date, across every holiday registered for it — a municipal
 * holiday covers whoever works in its cities (or, old style, the people listed on it),
 * and two cities can share a date.
 */
export async function getHolidayCoverage(date: string): Promise<HolidayCoverage> {
  const coverage: HolidayCoverage = { everyone: isStaticHoliday(date), employeeIds: new Set() };
  const cities = new Set<string>();
  for (const h of await getHolidaysOnDate(date)) {
    if (!isPartialHoliday(h)) {
      coverage.everyone = true;
      continue;
    }
    for (const id of h.employee_ids ?? []) coverage.employeeIds.add(id);
    for (const city of h.cities ?? []) cities.add(city);
  }
  // A city's holiday also covers whoever joined a store there after it was registered
  if (cities.size > 0) {
    for (const emp of await getAllEmployees()) {
      const city = employeeCity(emp);
      if (city && cities.has(city) && getsMunicipalHolidays(emp)) coverage.employeeIds.add(emp.id);
    }
  }
  return coverage;
}

export function isOffForHoliday(coverage: HolidayCoverage, employeeId: number): boolean {
  return coverage.everyone || coverage.employeeIds.has(employeeId);
}

/**
 * Get all holidays for a given year (including recurring ones).
 */
export async function getHolidaysForYear(year: number): Promise<Holiday[]> {
  const holidays = await getAllHolidays();

  return holidays.filter(h => {
    if (h.recurring) return true; // Recurring holidays apply to all years
    return h.date.startsWith(String(year));
  }).map(h => {
    if (h.recurring) {
      // Adjust recurring holiday date to the requested year
      const [, month, day] = h.date.split('-');
      return { ...h, date: `${year}-${month}-${day}` };
    }
    return h;
  }).sort((a, b) => a.date.localeCompare(b.date));
}

// Import static holiday check
import { isHoliday as isStaticHoliday, isWorkingDay as isStaticWorkingDay, getSundayShiftMinutes, isLojaSustentavelEmployee, isNoLunchEmployee, isBeforeAdmission, ABSENCE_CLASSIFICATIONS, type ScheduleType, staticHolidayName, UNIT_CITIES, isCity, CALENDAR_NOTES, FOLGA_DAY_RULES, UNITS_OPEN_ON_MUNICIPAL_HOLIDAYS, type City, type FolgaDayRule } from '../config/constants';

/**
 * Check if a date is a holiday (combines static + database holidays)
 */
export async function isHolidayAsync(date: string): Promise<boolean> {
  // First check static holidays (faster)
  if (isStaticHoliday(date)) {
    return true;
  }
  // Then check database holidays
  return await isHoliday(date);
}

/**
 * Check if a date is a working day (not Sunday, not holiday)
 * Uses both static and database holidays
 */
export async function isWorkingDayAsync(dateStr: string): Promise<boolean> {
  const dateObj = new Date(dateStr + 'T12:00:00Z');
  const dayOfWeek = dateObj.getUTCDay(); // 0 = Sunday, 6 = Saturday

  // Sunday - not a working day
  if (dayOfWeek === 0) {
    return false;
  }

  // Check if it's a holiday (static + database)
  if (await isHolidayAsync(dateStr)) {
    return false;
  }

  return true;
}

/**
 * Check if a specific employee should work on a given day.
 * Considers: Sunday, holidays, and employee's works_saturday flag.
 */
export async function isWorkingDayForEmployee(dateStr: string, employee: Employee | EmployeeWithLeader): Promise<boolean> {
  const dateObj = new Date(dateStr + 'T12:00:00Z');
  const dayOfWeek = dateObj.getUTCDay(); // 0 = Sunday, 6 = Saturday

  // Imported by the RH before their first day (admission date from Sólides)
  if (isBeforeAdmission(employee, dateStr)) return false;

  // Sunday - Loja Sustentável employees work on Sundays (except holidays)
  if (dayOfWeek === 0) {
    if (isLojaSustentavelEmployee(employee) || getSundayShiftMinutes(employee, dateStr) !== null) {
      return !isOffForHoliday(await getHolidayCoverage(dateStr), employee.id);
    }
    return false;
  }

  // Check if the employee has a recurring exemption for this day of week (e.g., intern with Tuesday course)
  if (employee.exemption_days && employee.exemption_days.includes(dayOfWeek)) {
    return false;
  }

  // Saturday - check if employee works on Saturday
  if (dayOfWeek === 6) {
    // If works_saturday is undefined, default to true (most employees work Saturday)
    const worksSaturday = employee.works_saturday !== false;
    if (!worksSaturday) {
      return false;
    }
  }

  // Holidays (static + database); a municipal one with a list only covers who is listed
  return !isOffForHoliday(await getHolidayCoverage(dateStr), employee.id);
}

// ─── Punch Adjustments ────────────────────────────────────────

export interface PunchAdjustmentRequest {
  id: number;
  daily_record_id: number;
  employee_id: number;
  type: 'missing_punch' | 'late_start' | 'late_punch';
  missing_punches: string[]; // ['entrada', 'saída', 'intervalo', 'retorno']
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  corrected_punch_1?: string | null;
  corrected_punch_2?: string | null;
  corrected_punch_3?: string | null;
  corrected_punch_4?: string | null;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  manager_comment?: string | null;
  submitted_at: string;
  notification_sent?: boolean;
}

export interface PunchAdjustmentFull extends PunchAdjustmentRequest {
  employee_name: string;
  date: string;
  current_punch_1: string | null;
  current_punch_2: string | null;
  current_punch_3: string | null;
  current_punch_4: string | null;
}

export async function insertPunchAdjustmentRequest(data: {
  daily_record_id: number;
  employee_id: number;
  type: 'missing_punch' | 'late_start' | 'late_punch';
  missing_punches: string[];
  reason: string;
}): Promise<{ id: number }> {
  const id = await getNextId(COLLECTIONS.PUNCH_ADJUSTMENTS);
  const record: PunchAdjustmentRequest = {
    id,
    daily_record_id: data.daily_record_id,
    employee_id: data.employee_id,
    type: data.type,
    missing_punches: data.missing_punches,
    reason: data.reason,
    status: 'pending',
    submitted_at: new Date().toISOString(),
    notification_sent: false,
  };
  await getDb().collection(COLLECTIONS.PUNCH_ADJUSTMENTS).doc(String(id)).set(record);
  invalidateCache('punch_adjustments');
  return { id };
}

export async function getPendingPunchAdjustments(leaderId: number): Promise<PunchAdjustmentFull[]> {
  const employees = await getEmployeesByLeaderId(leaderId);
  const empIds = employees.map(e => e.id);
  if (empIds.length === 0) return [];

  const empMap = new Map(employees.map(e => [e.id, e]));

  // Get all pending adjustments for these employees
  const allAdjustments: PunchAdjustmentRequest[] = [];
  for (const chunk of chunkArray(empIds, 10)) {
    const snap = await getDb().collection(COLLECTIONS.PUNCH_ADJUSTMENTS)
      .where('employee_id', 'in', chunk)
      .where('status', '==', 'pending')
      .get();
    allAdjustments.push(...docsToArray<PunchAdjustmentRequest>(snap));
  }

  // Get daily records for these adjustments
  const recordIds = [...new Set(allAdjustments.map(a => a.daily_record_id))];
  const recordMap = new Map<number, DailyRecord>();
  for (const chunk of chunkArray(recordIds, 30)) {
    const snap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
      .where('id', 'in', chunk).get();
    for (const doc of snap.docs) {
      const data = doc.data() as DailyRecord;
      recordMap.set(data.id, data);
    }
  }

  return allAdjustments.map(a => {
    const emp = empMap.get(a.employee_id);
    const record = recordMap.get(a.daily_record_id);
    return {
      ...a,
      employee_name: emp?.name ?? '',
      date: record?.date ?? '',
      current_punch_1: record?.punch_1 ?? null,
      current_punch_2: record?.punch_2 ?? null,
      current_punch_3: record?.punch_3 ?? null,
      current_punch_4: record?.punch_4 ?? null,
    };
  }).sort((a, b) => b.submitted_at.localeCompare(a.submitted_at));
}

export async function approvePunchAdjustment(
  adjustmentId: number,
  reviewedBy: string,
  correctedTimes: {
    punch_1?: string | null;
    punch_2?: string | null;
    punch_3?: string | null;
    punch_4?: string | null;
  },
  managerComment?: string
): Promise<boolean> {
  const snap = await getDb().collection(COLLECTIONS.PUNCH_ADJUSTMENTS)
    .where('id', '==', adjustmentId).limit(1).get();
  if (snap.empty) return false;

  // Update the adjustment
  await snap.docs[0].ref.update({
    status: 'approved',
    reviewed_by: reviewedBy,
    reviewed_at: new Date().toISOString(),
    manager_comment: managerComment || null,
    corrected_punch_1: correctedTimes.punch_1 ?? null,
    corrected_punch_2: correctedTimes.punch_2 ?? null,
    corrected_punch_3: correctedTimes.punch_3 ?? null,
    corrected_punch_4: correctedTimes.punch_4 ?? null,
  });

  // The caller applies the corrected punches via updateDailyRecordPunches, which
  // flags them in manual_punches. Writing them here first made that comparison
  // see "no change", so nothing was flagged and a re-sync reverted the approval.

  invalidateCache('punch_adjustments');
  invalidateCache('records');
  return true;
}

export async function rejectPunchAdjustment(
  adjustmentId: number,
  reviewedBy: string,
  managerComment?: string
): Promise<boolean> {
  const snap = await getDb().collection(COLLECTIONS.PUNCH_ADJUSTMENTS)
    .where('id', '==', adjustmentId).limit(1).get();
  if (snap.empty) return false;

  await snap.docs[0].ref.update({
    status: 'rejected',
    reviewed_by: reviewedBy,
    reviewed_at: new Date().toISOString(),
    manager_comment: managerComment || null,
  });

  invalidateCache('punch_adjustments');
  return true;
}

export async function getPunchAdjustmentById(id: number): Promise<PunchAdjustmentRequest | undefined> {
  const snap = await getDb().collection(COLLECTIONS.PUNCH_ADJUSTMENTS)
    .where('id', '==', id).limit(1).get();
  if (snap.empty) return undefined;
  return snap.docs[0].data() as PunchAdjustmentRequest;
}

export async function updateRecordClassification(recordId: number, classification: string): Promise<boolean> {
  const snap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
    .where('id', '==', recordId).limit(1).get();
  if (snap.empty) return false;

  await snap.docs[0].ref.update({
    classification,
    updated_at: new Date().toISOString(),
  });

  invalidateCache('records');
  return true;
}

export async function updateRecordClassificationWithNote(recordId: number, classification: string, managerNote: string): Promise<boolean> {
  const snap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
    .where('id', '==', recordId).limit(1).get();
  if (snap.empty) return false;

  await snap.docs[0].ref.update({
    classification,
    manager_note: managerNote,
    updated_at: new Date().toISOString(),
  });

  invalidateCache('records');
  return true;
}

export async function markPunchAdjustmentNotificationSent(recordId: number): Promise<void> {
  const snap = await getDb().collection(COLLECTIONS.PUNCH_ADJUSTMENTS)
    .where('daily_record_id', '==', recordId).get();
  for (const doc of snap.docs) {
    await doc.ref.update({ notification_sent: true });
  }
}

export async function getPunchAdjustmentByRecordId(recordId: number): Promise<PunchAdjustmentRequest | undefined> {
  const snap = await getDb().collection(COLLECTIONS.PUNCH_ADJUSTMENTS)
    .where('daily_record_id', '==', recordId).limit(1).get();
  if (snap.empty) return undefined;
  return snap.docs[0].data() as PunchAdjustmentRequest;
}

/** True when a new request makes no sense: one is still pending, or one was approved and the day is settled. A rejected one can be asked again. */
export async function isAdjustmentAlreadyHandled(recordId: number): Promise<boolean> {
  const snap = await getDb().collection(COLLECTIONS.PUNCH_ADJUSTMENTS)
    .where('daily_record_id', '==', recordId).get();
  const statuses = docsToArray<PunchAdjustmentRequest>(snap).map(a => a.status);
  if (statuses.includes('pending')) return true;
  return statuses.includes('approved') && (await getDailyRecordById(recordId))?.classification !== 'ajuste';
}

export async function deletePunchAdjustment(adjustmentId: number): Promise<boolean> {
  const snap = await getDb().collection(COLLECTIONS.PUNCH_ADJUSTMENTS)
    .where('id', '==', adjustmentId).limit(1).get();
  if (snap.empty) return false;
  await snap.docs[0].ref.delete();
  return true;
}

// ─── Vacations ────────────────────────────────────────────────

export interface Vacation {
  id: number;
  employee_id: number;
  start_date: string; // YYYY-MM-DD
  end_date: string; // YYYY-MM-DD
  days: number; // número de dias de férias
  notes?: string | null;
  created_at: string;
  created_by?: string | null;
}

export interface VacationWithEmployee extends Vacation {
  employee_name: string;
  leader_name: string;
}

let vacationsCache: Vacation[] | null = null;

export async function getAllVacations(): Promise<VacationWithEmployee[]> {
  const snap = await getDb().collection(COLLECTIONS.VACATIONS).orderBy('start_date', 'desc').get();
  const vacations = docsToArray<Vacation>(snap);

  const employees = await getAllEmployees();
  const empMap = new Map(employees.map(e => [e.id, e]));

  return vacations.map(v => {
    const emp = empMap.get(v.employee_id);
    return {
      ...v,
      employee_name: emp?.name ?? '',
      leader_name: emp?.leader_name ?? '',
    };
  });
}

export async function getActiveVacations(date?: string): Promise<VacationWithEmployee[]> {
  const checkDate = date || new Date().toISOString().split('T')[0];

  // Get all vacations where checkDate is between start_date and end_date
  const snap = await getDb().collection(COLLECTIONS.VACATIONS)
    .where('start_date', '<=', checkDate)
    .get();

  const vacations = docsToArray<Vacation>(snap).filter(v => v.end_date >= checkDate);

  const employees = await getAllEmployees();
  const empMap = new Map(employees.map(e => [e.id, e]));

  return vacations.map(v => {
    const emp = empMap.get(v.employee_id);
    return {
      ...v,
      employee_name: emp?.name ?? '',
      leader_name: emp?.leader_name ?? '',
    };
  });
}

export async function getVacationsByEmployee(employeeId: number): Promise<Vacation[]> {
  const snap = await getDb().collection(COLLECTIONS.VACATIONS)
    .where('employee_id', '==', employeeId)
    .orderBy('start_date', 'desc')
    .get();
  return docsToArray<Vacation>(snap);
}

export async function isEmployeeOnVacation(employeeId: number, date?: string): Promise<boolean> {
  const checkDate = date || new Date().toISOString().split('T')[0];

  const snap = await getDb().collection(COLLECTIONS.VACATIONS)
    .where('employee_id', '==', employeeId)
    .get();

  const vacations = docsToArray<Vacation>(snap);
  return vacations.some(v => v.start_date <= checkDate && v.end_date >= checkDate);
}

export async function getEmployeesOnVacation(date?: string): Promise<Set<number>> {
  const checkDate = date || new Date().toISOString().split('T')[0];

  // Filter on end_date in the query: past vacations (the part of the collection
  // that grows forever) are excluded server-side instead of being read every call.
  const snap = await getDb().collection(COLLECTIONS.VACATIONS)
    .where('end_date', '>=', checkDate)
    .get();

  const vacations = docsToArray<Vacation>(snap).filter(v => v.start_date <= checkDate);
  return new Set(vacations.map(v => v.employee_id));
}

export async function insertVacation(
  employeeId: number,
  startDate: string,
  endDate: string,
  days: number,
  notes?: string,
  createdBy?: string
): Promise<{ id: number }> {
  const id = await getNextId(COLLECTIONS.VACATIONS);
  const data: Vacation = {
    id,
    employee_id: employeeId,
    start_date: startDate,
    end_date: endDate,
    days,
    notes: notes || null,
    created_at: new Date().toISOString(),
    created_by: createdBy || null,
  };
  await getDb().collection(COLLECTIONS.VACATIONS).doc(String(id)).set(data);
  vacationsCache = null;
  invalidateCache('records_units'); // vacations affect unit presence views
  return { id };
}

export async function updateVacation(
  id: number,
  startDate: string,
  endDate: string,
  days: number,
  notes?: string
): Promise<boolean> {
  const snap = await getDb().collection(COLLECTIONS.VACATIONS)
    .where('id', '==', id).limit(1).get();
  if (snap.empty) return false;

  await snap.docs[0].ref.update({
    start_date: startDate,
    end_date: endDate,
    days,
    notes: notes || null,
  });
  vacationsCache = null;
  invalidateCache('records_units'); // vacations affect unit presence views
  return true;
}

export async function deleteVacation(id: number): Promise<boolean> {
  const snap = await getDb().collection(COLLECTIONS.VACATIONS)
    .where('id', '==', id).limit(1).get();
  if (snap.empty) return false;

  await snap.docs[0].ref.delete();
  vacationsCache = null;
  invalidateCache('records_units'); // vacations affect unit presence views
  return true;
}

export async function getVacationById(id: number): Promise<Vacation | undefined> {
  const snap = await getDb().collection(COLLECTIONS.VACATIONS)
    .where('id', '==', id).limit(1).get();
  if (snap.empty) return undefined;
  return snap.docs[0].data() as Vacation;
}

export async function getReviewedPunchAdjustments(): Promise<PunchAdjustmentFull[]> {
  // Cache the joined list — the admin screen fetches this on every open and the
  // collection grows forever. Key matches the 'records' and 'punch_adjustments'
  // invalidation patterns, so reviews and punch edits refresh it immediately.
  const cached = getCached<PunchAdjustmentFull[]>('records_punch_adjustments_reviewed');
  if (cached) return cached;

  // Query approved and rejected separately to avoid needing composite index
  const [approvedSnap, rejectedSnap] = await Promise.all([
    getDb().collection(COLLECTIONS.PUNCH_ADJUSTMENTS).where('status', '==', 'approved').get(),
    getDb().collection(COLLECTIONS.PUNCH_ADJUSTMENTS).where('status', '==', 'rejected').get(),
  ]);

  const adjustments = [
    ...docsToArray<PunchAdjustmentRequest>(approvedSnap),
    ...docsToArray<PunchAdjustmentRequest>(rejectedSnap),
  ].sort((a, b) => {
    // Sort by reviewed_at descending
    const dateA = a.reviewed_at || '';
    const dateB = b.reviewed_at || '';
    return dateB.localeCompare(dateA);
  });

  // Get employee and record info
  const employees = await getAllEmployees();
  const empMap = new Map(employees.map(e => [e.id, e]));

  const recordIds = [...new Set(adjustments.map(a => a.daily_record_id))];
  const recordMap = new Map<number, DailyRecord>();
  // Batch with 'in' queries (same pattern as getReviewedJustifications) instead
  // of one query per record.
  for (const chunk of chunkArray(recordIds, 30)) {
    const rSnap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
      .where('id', 'in', chunk).get();
    for (const doc of rSnap.docs) {
      const record = doc.data() as DailyRecord;
      recordMap.set(record.id, record);
    }
  }

  const result = adjustments.map(a => {
    const emp = empMap.get(a.employee_id);
    const record = recordMap.get(a.daily_record_id);
    return {
      ...a,
      employee_name: emp?.name ?? '',
      date: record?.date ?? '',
      current_punch_1: record?.punch_1 ?? null,
      current_punch_2: record?.punch_2 ?? null,
      current_punch_3: record?.punch_3 ?? null,
      current_punch_4: record?.punch_4 ?? null,
      leader_name: emp?.leader_name ?? '',
      leader_id: emp?.leader_id ?? 0,
    };
  });
  return setCache('records_punch_adjustments_reviewed', result, CACHE_TTL.JUSTIFICATIONS);
}

// ─── Vacation Schedules (Vencimentos de Férias) ───────────────

export interface VacationSchedule {
  id: number;
  employee_id: number;
  period_1_date: string; // YYYY-MM-DD — data de vencimento do 1º período
  period_2_date: string | null; // YYYY-MM-DD — data de vencimento do 2º período (opcional)
  days_entitled?: number | null; // Dias Dir. — dias de férias a que tem direito
  days_taken?: number | null; // Dias Goz. — dias já gozados
  days_remaining?: number | null; // Dias Rest. — saldo de dias disponível
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface VacationScheduleDays {
  days_entitled?: number | null;
  days_taken?: number | null;
  days_remaining?: number | null;
}

export interface VacationScheduleWithEmployee extends VacationSchedule {
  employee_name: string;
  leader_name: string;
}

export async function getAllVacationSchedules(): Promise<VacationScheduleWithEmployee[]> {
  const snap = await getDb().collection(COLLECTIONS.VACATION_SCHEDULES).get();
  const schedules = docsToArray<VacationSchedule>(snap);

  const employees = await getAllEmployees();
  const empMap = new Map(employees.map(e => [e.id, e]));

  return schedules
    .map(s => {
      const emp = empMap.get(s.employee_id);
      return {
        ...s,
        employee_name: emp?.name ?? '',
        leader_name: emp?.leader_name ?? '',
      };
    })
    .sort((a, b) => a.employee_name.localeCompare(b.employee_name));
}

export async function getVacationScheduleByEmployee(employeeId: number): Promise<VacationSchedule | undefined> {
  const snap = await getDb().collection(COLLECTIONS.VACATION_SCHEDULES)
    .where('employee_id', '==', employeeId).limit(1).get();
  if (snap.empty) return undefined;
  return snap.docs[0].data() as VacationSchedule;
}

export async function insertVacationSchedule(
  employeeId: number,
  period1Date: string,
  period2Date: string | null,
  notes?: string,
  days?: VacationScheduleDays
): Promise<{ id: number }> {
  const id = await getNextId(COLLECTIONS.VACATION_SCHEDULES);
  const now = new Date().toISOString();
  const data: VacationSchedule = {
    id,
    employee_id: employeeId,
    period_1_date: period1Date,
    period_2_date: period2Date || null,
    days_entitled: days?.days_entitled ?? null,
    days_taken: days?.days_taken ?? null,
    days_remaining: days?.days_remaining ?? null,
    notes: notes || null,
    created_at: now,
    updated_at: now,
  };
  await getDb().collection(COLLECTIONS.VACATION_SCHEDULES).doc(String(id)).set(data);
  return { id };
}

export async function updateVacationSchedule(
  id: number,
  period1Date: string,
  period2Date: string | null,
  notes?: string,
  days?: VacationScheduleDays
): Promise<boolean> {
  const snap = await getDb().collection(COLLECTIONS.VACATION_SCHEDULES)
    .where('id', '==', id).limit(1).get();
  if (snap.empty) return false;
  const update: Record<string, unknown> = {
    period_1_date: period1Date,
    period_2_date: period2Date || null,
    notes: notes || null,
    updated_at: new Date().toISOString(),
  };
  // Só mexe nos campos de dias quando vierem no payload (mantém valores existentes)
  if (days) {
    if (days.days_entitled !== undefined) update.days_entitled = days.days_entitled;
    if (days.days_taken !== undefined) update.days_taken = days.days_taken;
    if (days.days_remaining !== undefined) update.days_remaining = days.days_remaining;
  }
  await snap.docs[0].ref.update(update);
  return true;
}

export async function deleteVacationSchedule(id: number): Promise<boolean> {
  const snap = await getDb().collection(COLLECTIONS.VACATION_SCHEDULES)
    .where('id', '==', id).limit(1).get();
  if (snap.empty) return false;
  await snap.docs[0].ref.delete();
  return true;
}

export async function getVacationScheduleById(id: number): Promise<VacationSchedule | undefined> {
  const snap = await getDb().collection(COLLECTIONS.VACATION_SCHEDULES)
    .where('id', '==', id).limit(1).get();
  if (snap.empty) return undefined;
  return snap.docs[0].data() as VacationSchedule;
}

// ─── Folgas Agendadas ──────────────────────────────────────────

export interface Folga {
  id: number;
  employee_id: number;
  leader_id: number;
  date: string; // YYYY-MM-DD
  type: 'integral' | 'partial';
  hours_off: number; // 8 for integral; 1–7 for weekday partial; 1–5 for Saturday partial (1–3 until 27/12/2026)
  notes: string | null;
  // Hour-bank compensation — the only kind some days accept (FOLGA_DAY_RULES); missing = false
  is_compensation?: boolean;
  created_at: string;
  created_by: string | null;
}

export interface FolgaWithEmployee extends Folga {
  employee_name: string;
  leader_name: string;
}

export async function getAllFolgas(): Promise<FolgaWithEmployee[]> {
  const snap = await getDb().collection(COLLECTIONS.FOLGAS).orderBy('date', 'desc').get();
  const folgas = docsToArray<Folga>(snap);

  const employees = await getAllEmployees();
  const empMap = new Map(employees.map(e => [e.id, e]));

  return folgas.map(f => {
    const emp = empMap.get(f.employee_id);
    return {
      ...f,
      employee_name: emp?.name ?? '',
      leader_name: emp?.leader_name ?? '',
    };
  });
}

export async function getFolgasByLeader(leaderId: number): Promise<FolgaWithEmployee[]> {
  // Same membership rule as the team listing (direct reports + secondary approvals).
  // The folga's own leader_id is whoever created it and goes stale when the
  // employee changes teams, so it can't be used to scope the manager's view.
  const employees = await getEmployeesByLeaderId(leaderId);
  const empMap = new Map(employees.map(e => [e.id, e]));

  const folgas: Folga[] = [];
  for (const chunk of chunkArray(employees.map(e => e.id), 10)) {
    const snap = await getDb().collection(COLLECTIONS.FOLGAS)
      .where('employee_id', 'in', chunk)
      .get();
    folgas.push(...docsToArray<Folga>(snap));
  }
  folgas.sort((a, b) => b.date.localeCompare(a.date));

  return folgas.map(f => {
    const emp = empMap.get(f.employee_id);
    return {
      ...f,
      employee_name: emp?.name ?? '',
      leader_name: emp?.leader_name ?? '',
    };
  });
}

export async function getFolgasByEmployee(employeeId: number): Promise<Folga[]> {
  const snap = await getDb().collection(COLLECTIONS.FOLGAS)
    .where('employee_id', '==', employeeId)
    .get();
  return docsToArray<Folga>(snap).sort((a, b) => b.date.localeCompare(a.date));
}

/** Returns a Map of employee_id → Folga for all employees with a folga on the given date. */
export async function getEmployeesOnFolga(date: string): Promise<Map<number, Folga>> {
  const checkDate = date || new Date().toISOString().split('T')[0];
  const snap = await getDb().collection(COLLECTIONS.FOLGAS)
    .where('date', '==', checkDate)
    .get();
  const folgas = docsToArray<Folga>(snap);
  return new Map(folgas.map(f => [f.employee_id, f]));
}

// ─── Medical leaves (atestados lançados no painel) ────────────

/**
 * An atestado the RH or the employee's gestor registers in the Atestados tab:
 * whole days off (any length — a medical leave can run for months) or hours on a
 * single day (e.g. a doctor's appointment). Whole days work like an integral folga (no alerts, the day is
 * classified "atestado_medico"); hours come off the day's expected minutes like
 * a partial folga. The scanned document, if any, is a regular medical_certificates
 * file listed in certificate_ids.
 */
export interface MedicalLeave {
  id: string;
  employee_id: number;
  kind: 'days' | 'hours';
  start_date: string; // YYYY-MM-DD
  end_date: string;   // last day covered; same as start_date for hours
  days: number | null;  // calendar days, counting the start date
  hours: number | null;
  notes: string | null;
  certificate_ids: string[];
  created_at: string;
  created_by: string;
  /** Missing on atestados launched before 2026-10-30, when only the RH launched them */
  created_by_role?: 'rh' | 'manager';
  /** The gestor's leader id (only they and the RH can delete it); null for the RH */
  created_by_leader_id?: number | null;
}

/** What the panel atestados cover on one day for one employee */
export interface MedicalLeaveCoverage {
  fullDay: boolean;
  /** Hours off from hour-based atestados (summed) */
  hoursOff: number;
}

export async function insertMedicalLeave(
  data: Omit<MedicalLeave, 'id' | 'certificate_ids' | 'created_at'>
): Promise<MedicalLeave> {
  const ref = getDb().collection(COLLECTIONS.MEDICAL_LEAVES).doc();
  const leave: MedicalLeave = { ...data, id: ref.id, certificate_ids: [], created_at: new Date().toISOString() };
  await ref.set(leave);
  invalidateCache('records_units'); // atestados affect unit presence views
  return leave;
}

export async function setMedicalLeaveCertificates(id: string, certificateIds: string[]): Promise<void> {
  await getDb().collection(COLLECTIONS.MEDICAL_LEAVES).doc(id).update({ certificate_ids: certificateIds });
}

export async function getMedicalLeave(id: string): Promise<MedicalLeave | null> {
  const doc = await getDb().collection(COLLECTIONS.MEDICAL_LEAVES).doc(id).get();
  return doc.exists ? (doc.data() as MedicalLeave) : null;
}

/** Atestados overlapping [start, end]; past ones are excluded server-side, like vacations. */
export async function getMedicalLeavesInRange(start: string, end: string): Promise<MedicalLeave[]> {
  const snap = await getDb().collection(COLLECTIONS.MEDICAL_LEAVES)
    .where('end_date', '>=', start)
    .get();
  return snap.docs
    .map(d => d.data() as MedicalLeave)
    .filter(l => l.start_date <= end)
    .sort((a, b) => b.start_date.localeCompare(a.start_date) || b.created_at.localeCompare(a.created_at));
}

export async function deleteMedicalLeave(id: string): Promise<void> {
  await getDb().collection(COLLECTIONS.MEDICAL_LEAVES).doc(id).delete();
  invalidateCache('records_units');
}

/** Returns a Map of employee_id → what the panel atestados cover on the given date. */
export async function getMedicalLeaveCoverage(date: string): Promise<Map<number, MedicalLeaveCoverage>> {
  const coverage = new Map<number, MedicalLeaveCoverage>();
  for (const leave of await getMedicalLeavesInRange(date, date)) {
    const c = coverage.get(leave.employee_id) ?? { fullDay: false, hoursOff: 0 };
    if (leave.kind === 'days') c.fullDay = true;
    else c.hoursOff += leave.hours ?? 0;
    coverage.set(leave.employee_id, c);
  }
  return coverage;
}

export async function insertFolga(
  employeeId: number,
  leaderId: number,
  date: string,
  type: 'integral' | 'partial',
  hoursOff: number,
  notes?: string,
  createdBy?: string,
  isCompensation?: boolean
): Promise<{ id: number }> {
  const id = await getNextId(COLLECTIONS.FOLGAS);
  const data: Folga = {
    id,
    employee_id: employeeId,
    leader_id: leaderId,
    date,
    type,
    hours_off: hoursOff,
    notes: notes || null,
    created_at: new Date().toISOString(),
    created_by: createdBy || null,
  };
  if (isCompensation) data.is_compensation = true;
  await getDb().collection(COLLECTIONS.FOLGAS).doc(String(id)).set(data);
  invalidateCache('records_units'); // folgas affect unit presence views
  return { id };
}

export async function updateFolga(
  id: number,
  date: string,
  type: 'integral' | 'partial',
  hoursOff: number,
  notes?: string,
  isCompensation?: boolean
): Promise<boolean> {
  const snap = await getDb().collection(COLLECTIONS.FOLGAS)
    .where('id', '==', id).limit(1).get();
  if (snap.empty) return false;

  await snap.docs[0].ref.update({
    date, type, hours_off: hoursOff, notes: notes || null,
    ...(typeof isCompensation === 'boolean' ? { is_compensation: isCompensation } : {}),
  });
  invalidateCache('records_units'); // folgas affect unit presence views
  return true;
}

export async function deleteFolga(id: number): Promise<boolean> {
  const snap = await getDb().collection(COLLECTIONS.FOLGAS)
    .where('id', '==', id).limit(1).get();
  if (snap.empty) return false;
  await snap.docs[0].ref.delete();
  invalidateCache('records_units'); // folgas affect unit presence views
  return true;
}

export async function getFolgaById(id: number): Promise<Folga | undefined> {
  const snap = await getDb().collection(COLLECTIONS.FOLGAS)
    .where('id', '==', id).limit(1).get();
  if (snap.empty) return undefined;
  return snap.docs[0].data() as Folga;
}

// ─── Calendário de folgas do gestor (escala 5x2) ──────────────

export interface CalendarHoliday {
  date: string;
  name: string;
  type: Holiday['type'];
  /** Municipal: which of the team's cities it covers */
  cities?: string[];
  /** Municipal, old style (list of names): who of the team is on the list */
  employee_ids?: number[];
}

export interface FolgaCalendar {
  from: string;
  to: string;
  /** Cities of the team, whose municipal holidays are shown */
  cities: string[];
  holidays: CalendarHoliday[];
  /** RH notes per date (5x2 schedule) */
  notes: Record<string, string>;
  /** Dates where scheduling a folga is restricted */
  rules: Record<string, FolgaDayRule>;
  vacations: { employee_id: number; employee_name: string; start_date: string; end_date: string }[];
  /**
   * The team, for the weekly count of days off: city (municipal holidays) and the
   * weekdays the registration already gives off (Sunday, Saturday off, exemptions)
   */
  team: {
    id: number; name: string; city: string | null; off_weekdays: number[]; admission_date: string | null;
    /** false = their unit opens on municipal holidays (Loja Sustentável) */
    municipal_holidays: boolean;
  }[];
}

/** Weekdays (0 = Sunday) that are never working days for the person — as isWorkingDayForEmployee */
function offWeekdaysFor(emp: Employee): number[] {
  const days = new Set<number>(emp.exemption_days ?? []);
  if (!isLojaSustentavelEmployee(emp)) days.add(0);
  if (emp.works_saturday === false) days.add(6);
  return [...days].sort((a, b) => a - b);
}

function eachDate(from: string, to: string): string[] {
  const dates: string[] = [];
  const cursor = new Date(from + 'T12:00:00Z');
  const last = new Date(to + 'T12:00:00Z');
  while (cursor <= last) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

/**
 * The gestor's folga calendar for [from, to]: holidays for everyone (static list +
 * panel), the municipal ones of the team's cities, the RH's 5x2 notes and rules, and
 * the team's vacations. The team's folgas come from getFolgasByLeader.
 */
export async function getFolgaCalendar(leaderId: number, from: string, to: string): Promise<FolgaCalendar> {
  const team = await getEmployeesByLeaderId(leaderId);
  const teamIds = new Set(team.map(e => e.id));
  const cities = new Set<string>();
  for (const emp of team) {
    // Someone in a two-city card whose city the RH hasn't set yet: both cities' holidays show
    const city = employeeCity(emp);
    for (const c of city ? [city] : cityOptionsFor(emp)) cities.add(c);
  }

  const holidays: CalendarHoliday[] = [];
  const seen = new Set<string>();
  const add = (h: CalendarHoliday) => {
    // One entry per date for holidays that cover everyone (the panel repeats some of the
    // static list); municipal holidays of different cities can share a date
    const key = h.type === 'municipal' ? `${h.date}|${h.name.trim().toLowerCase()}` : `${h.date}|todos`;
    if (seen.has(key)) return;
    seen.add(key);
    holidays.push(h);
  };

  const firstYear = Number(from.slice(0, 4));
  const lastYear = Number(to.slice(0, 4));
  for (const h of await getAllHolidays()) {
    const dates = h.recurring
      ? Array.from({ length: lastYear - firstYear + 1 }, (_, i) => `${firstYear + i}${h.date.slice(4)}`)
      : [h.date];
    for (const date of dates) {
      if (date < from || date > to) continue;
      if (!isPartialHoliday(h)) {
        add({ date, name: h.name, type: h.type });
      } else if (h.cities?.length) {
        const mine = h.cities.filter(c => cities.has(c));
        if (mine.length > 0) add({ date, name: h.name, type: 'municipal', cities: mine });
      } else if (h.employee_ids?.some(id => teamIds.has(id))) {
        add({ date, name: h.name, type: 'municipal', employee_ids: h.employee_ids.filter(id => teamIds.has(id)) });
      }
    }
  }
  // The panel's names win (added first); the static list fills in the rest
  for (const date of eachDate(from, to)) {
    const name = staticHolidayName(date);
    if (name) add({ date, name, type: 'national' });
  }
  holidays.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));

  const inRange = <T>(byDate: Readonly<Record<string, T>>): Record<string, T> =>
    Object.fromEntries(Object.entries(byDate).filter(([date]) => date >= from && date <= to));

  // Only vacations still running at `from` (the collection keeps every past one)
  const vacSnap = await getDb().collection(COLLECTIONS.VACATIONS).where('end_date', '>=', from).get();
  const names = new Map(team.map(e => [e.id, e.name]));
  const vacations = docsToArray<Vacation>(vacSnap)
    .filter(v => v.start_date <= to && teamIds.has(v.employee_id))
    .map(v => ({
      employee_id: v.employee_id,
      employee_name: names.get(v.employee_id) ?? '',
      start_date: v.start_date,
      end_date: v.end_date,
    }))
    .sort((a, b) => a.start_date.localeCompare(b.start_date));

  return {
    from,
    to,
    cities: [...cities].sort((a, b) => a.localeCompare(b)),
    holidays,
    notes: inRange(CALENDAR_NOTES),
    rules: inRange(FOLGA_DAY_RULES),
    vacations,
    team: team
      .map(e => ({
        id: e.id,
        name: e.name,
        city: employeeCity(e),
        off_weekdays: offWeekdaysFor(e),
        admission_date: e.admission_date ?? null,
        municipal_holidays: getsMunicipalHolidays(e),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

// ─── Records without Adjustment (Reforço de Ajuste) ────────────

export interface RecordWithoutAdjustment {
  daily_record_id: number;
  employee_id: number;
  employee_name: string;
  date: string;
  punch_1: string | null;
  punch_2: string | null;
  punch_3: string | null;
  punch_4: string | null;
  missing_punches: string[];
}

function isDateSaturday(dateStr: string): boolean {
  const d = new Date(dateStr + 'T12:00:00Z');
  return d.getUTCDay() === 6;
}

/** Which punches a day is missing, by the employee's schedule (2 on Saturday/apprentice/intern/Loja Sustentável). */
export function computeMissingPunchesForRecord(
  record: { punch_1?: string | null; punch_2?: string | null; punch_3?: string | null; punch_4?: string | null; date: string },
  employee: { name: string; is_apprentice?: boolean; is_intern?: boolean; saturday_minutes?: number | null; schedule_type?: string | null; sunday_shifts?: Record<string, number> | null }
): string[] {
  const isSat = isDateSaturday(record.date);
  const isTwoPunch = isSat || getSundayShiftMinutes(employee, record.date) !== null || !!employee.is_apprentice || !!employee.is_intern || isLojaSustentavelEmployee(employee) || isNoLunchEmployee(employee);
  if (isTwoPunch) return missingShortDayPunches(record.punch_1, record.punch_2, record.punch_3, record.punch_4);
  const missing: string[] = [];
  if (!record.punch_1) missing.push('Entrada');
  if (!record.punch_2) missing.push('Intervalo');
  if (!record.punch_3) missing.push('Retorno');
  if (!record.punch_4) missing.push('Saída');
  return missing;
}

export async function getRecordsWithoutAdjustmentByLeader(
  leaderId: number,
  days = 30
): Promise<RecordWithoutAdjustment[]> {
  const employees = await getEmployeesByLeaderId(leaderId);
  if (employees.length === 0) return [];

  const empIds = employees.map(e => e.id);
  const empMap = new Map(employees.map(e => [e.id, e]));

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  const cutoffStr = cutoff.toISOString().slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);

  // 1) Daily records with classification === 'ajuste' (primary filter — flips on approval)
  const ajusteRecords: DailyRecord[] = [];
  for (const chunk of chunkArray(empIds, 10)) {
    const snap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
      .where('employee_id', 'in', chunk)
      .get();
    ajusteRecords.push(...docsToArray<DailyRecord>(snap).filter(
      r => r.classification === 'ajuste' && r.date >= cutoffStr && r.date < today
    ));
  }
  if (ajusteRecords.length === 0) return [];

  // 2) Pull ALL punch_adjustments for these employees (ANY status) — defense in depth
  const allAdjustments: PunchAdjustmentRequest[] = [];
  for (const chunk of chunkArray(empIds, 10)) {
    const snap = await getDb().collection(COLLECTIONS.PUNCH_ADJUSTMENTS)
      .where('employee_id', 'in', chunk).get();
    allAdjustments.push(...docsToArray<PunchAdjustmentRequest>(snap));
  }

  // 3) Build TWO exclusion keys — protects against daily_record_id field corruption
  const excludedRecordIds = new Set<number>();
  for (const a of allAdjustments) {
    if (typeof a.daily_record_id === 'number') excludedRecordIds.add(a.daily_record_id);
  }
  // Map adjustment → date via daily_records, build secondary (employee_id|date) exclusion set
  const adjustedRecordIdSet = new Set<number>(
    allAdjustments.map(a => a.daily_record_id).filter(id => typeof id === 'number')
  );
  const excludedEmpDate = new Set<string>();
  if (adjustedRecordIdSet.size > 0) {
    const idsArr = [...adjustedRecordIdSet];
    for (const chunk of chunkArray(idsArr, 30)) {
      const snap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
        .where('id', 'in', chunk).get();
      for (const doc of snap.docs) {
        const r = doc.data() as DailyRecord;
        excludedEmpDate.add(`${r.employee_id}|${r.date}`);
      }
    }
  }

  // 4) Filter: exclude if record id OR (employee+date) is in any exclusion set
  const result: RecordWithoutAdjustment[] = ajusteRecords
    .filter(r => !excludedRecordIds.has(r.id) && !excludedEmpDate.has(`${r.employee_id}|${r.date}`))
    .map(r => {
      const emp = empMap.get(r.employee_id);
      return {
        daily_record_id: r.id,
        employee_id: r.employee_id,
        employee_name: emp?.name ?? '',
        date: r.date,
        punch_1: r.punch_1 ?? null,
        punch_2: r.punch_2 ?? null,
        punch_3: r.punch_3 ?? null,
        punch_4: r.punch_4 ?? null,
        missing_punches: emp ? computeMissingPunchesForRecord(r, emp) : [],
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date));

  return result;
}

/**
 * Check whether a given daily_record can still receive a "reinforce ajuste" alert
 * or be force-reviewed. Returns true only if classification is 'ajuste' AND no
 * punch_adjustment exists for that record id OR same employee+date. Defense-in-depth
 * gate used by routes to refuse stale frontend requests in production.
 */
export async function isRecordEligibleForAdjustmentAction(recordId: number): Promise<{
  eligible: boolean;
  record?: DailyRecord;
  reason?: string;
}> {
  const recordSnap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
    .where('id', '==', recordId).limit(1).get();
  if (recordSnap.empty) return { eligible: false, reason: 'record_not_found' };
  const record = recordSnap.docs[0].data() as DailyRecord;
  if (record.classification !== 'ajuste') {
    return { eligible: false, record, reason: 'classification_not_ajuste' };
  }
  // Check by daily_record_id
  const byId = await getDb().collection(COLLECTIONS.PUNCH_ADJUSTMENTS)
    .where('daily_record_id', '==', recordId).limit(1).get();
  if (!byId.empty) return { eligible: false, record, reason: 'adjustment_exists_by_id' };
  // Check by employee_id+date (secondary safety) — fetch employee adjustments and compare via daily_record
  const byEmp = await getDb().collection(COLLECTIONS.PUNCH_ADJUSTMENTS)
    .where('employee_id', '==', record.employee_id).get();
  if (!byEmp.empty) {
    const otherIds = byEmp.docs.map(d => (d.data() as PunchAdjustmentRequest).daily_record_id)
      .filter(id => typeof id === 'number' && id !== recordId);
    if (otherIds.length > 0) {
      for (const chunk of chunkArray(otherIds, 30)) {
        const drSnap = await getDb().collection(COLLECTIONS.DAILY_RECORDS)
          .where('id', 'in', chunk).get();
        for (const doc of drSnap.docs) {
          const r = doc.data() as DailyRecord;
          if (r.date === record.date && r.employee_id === record.employee_id) {
            return { eligible: false, record, reason: 'adjustment_exists_by_emp_date' };
          }
        }
      }
    }
  }
  return { eligible: true, record };
}

/**
 * Force-create a punch_adjustment without employee submission. Used by manager to
 * resolve a day where the employee never submitted an ajuste. If action='approve',
 * applies corrected punches to daily_record and recalculates hours; if 'reject',
 * just records the rejection (record stays as 'ajuste' but is excluded from the
 * "sem ajuste" list by the existing adjustment).
 */
export async function forcePunchAdjustment(opts: {
  recordId: number;
  employeeId: number;
  action: 'approve' | 'reject';
  reviewedBy: string;
  comment: string;
  missingPunches: string[];
  correctedTimes?: {
    punch_1?: string | null;
    punch_2?: string | null;
    punch_3?: string | null;
    punch_4?: string | null;
  };
}): Promise<{ adjustmentId: number }> {
  const adjId = await getNextId(COLLECTIONS.PUNCH_ADJUSTMENTS);
  const now = new Date().toISOString();
  const record: PunchAdjustmentRequest = {
    id: adjId,
    daily_record_id: opts.recordId,
    employee_id: opts.employeeId,
    type: 'missing_punch',
    missing_punches: opts.missingPunches,
    reason: 'Revisado pelo gestor sem solicitação do colaborador',
    status: opts.action === 'approve' ? 'approved' : 'rejected',
    corrected_punch_1: opts.correctedTimes?.punch_1 ?? null,
    corrected_punch_2: opts.correctedTimes?.punch_2 ?? null,
    corrected_punch_3: opts.correctedTimes?.punch_3 ?? null,
    corrected_punch_4: opts.correctedTimes?.punch_4 ?? null,
    reviewed_by: opts.reviewedBy,
    reviewed_at: now,
    manager_comment: opts.comment,
    submitted_at: now,
    notification_sent: true,
  };
  await getDb().collection(COLLECTIONS.PUNCH_ADJUSTMENTS).doc(String(adjId)).set(record);
  invalidateCache('punch_adjustments');
  invalidateCache('records');
  return { adjustmentId: adjId };
}
