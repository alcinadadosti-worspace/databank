const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

// Token storage keys
const ADMIN_TOKEN_KEY = 'databank_admin_token';
const MANAGER_TOKEN_KEY = 'databank_manager_token';

// Get stored token
export function getAuthToken(type: 'admin' | 'manager'): string | null {
  if (typeof window === 'undefined') return null;
  const key = type === 'admin' ? ADMIN_TOKEN_KEY : MANAGER_TOKEN_KEY;
  return localStorage.getItem(key);
}

// Store token
export function setAuthToken(type: 'admin' | 'manager', token: string): void {
  if (typeof window === 'undefined') return;
  const key = type === 'admin' ? ADMIN_TOKEN_KEY : MANAGER_TOKEN_KEY;
  localStorage.setItem(key, token);
}

// Remove token
export function removeAuthToken(type: 'admin' | 'manager'): void {
  if (typeof window === 'undefined') return;
  const key = type === 'admin' ? ADMIN_TOKEN_KEY : MANAGER_TOKEN_KEY;
  localStorage.removeItem(key);
}

function handleExpiredSession(type: 'admin' | 'manager'): void {
  if (typeof window === 'undefined' || !getAuthToken(type)) return;
  removeAuthToken(type);
  window.location.reload();
}

async function apiFetch<T>(endpoint: string, options?: RequestInit & { authType?: 'admin' | 'manager' }): Promise<T> {
  const { authType, ...fetchOptions } = options || {};

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(fetchOptions.headers as Record<string, string> || {}),
  };

  // Add auth token if available
  if (authType) {
    const token = getAuthToken(authType);
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
  }

  const res = await fetch(`${API_BASE}${endpoint}`, {
    ...fetchOptions,
    headers,
  });

  // Session expired (JWT lasts 8h): drop the token and reload so the login form shows,
  // instead of every screen failing with "Token invalido ou expirado"
  if (res.status === 401 && authType) {
    handleExpiredSession(authType);
  }

  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: 'Request failed' }));
    // Validation errors carry the actual reason in details ("Dados invalidos" alone says nothing)
    const reason = Array.isArray(error.details) ? error.details[0]?.message : undefined;
    throw new Error(reason || error.error || `HTTP ${res.status}`);
  }

  return res.json();
}

// ─── Pagination Types ──────────────────────────────────────────

export interface PaginationParams {
  limit?: number;
  offset?: number;
}

export interface PaginationInfo {
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

// ─── Auth ──────────────────────────────────────────────────────

export async function identifyUser(slackId: string) {
  return apiFetch<{ user: User }>('/api/auth/identify', {
    method: 'POST',
    body: JSON.stringify({ slack_id: slackId }),
  });
}

// ─── Employees ─────────────────────────────────────────────────

export async function getEmployees() {
  return apiFetch<{ employees: Employee[] }>('/api/employees');
}

export async function getEmployeesByLeader(leaderId: number) {
  return apiFetch<{ employees: Employee[] }>(`/api/employees/leader/${leaderId}`);
}

// ─── Cadastro pelo painel do RH (Sólides e Slack só leitura) ───

export interface SolidesPerson {
  solides_id: string;
  name: string;
  admission_date: string | null;
  records_punch: boolean;
  registered_as: { id: number; name: string } | null;
  /** Someone else (linked to another Sólides ID) has exactly this name */
  homonym_of: { id: number; name: string } | null;
}

export interface ImportLeader {
  id: number;
  name: string;
  sector: string | null;
  units: { required: boolean; options: string[] };
  /** cards = several stores; own = their own card; channel = no card of their own */
  kind: 'cards' | 'own' | 'channel';
  own_card: string | null;
  default_secondary_approver_id: number | null;
  /** The whole team's alerts are covered by someone else (vacation, leave) */
  alert_cover_name?: string | null;
  /** Dismissed/merged gestor: only listed as someone's current gestor/substitute, never to pick anew */
  hidden?: boolean;
}

export interface SlackSuggestion {
  slack_id: string;
  name: string;
  display_name: string;
  match: 'email' | 'nome' | 'parcial';
  in_use_by: { id: number; name: string } | null;
}

export type ImportJourney = 'padrao' | 'aprendiz' | 'loja_sustentavel' | 'sem_almoco';
export type ImportSaturday = 'ate_12' | 'ate_14' | 'nao_trabalha';

export interface ImportEmployeePayload {
  solides_employee_id: string;
  leader_id: number;
  unit_name: string | null;
  secondary_approver_id: number | null;
  slack_id: string | null;
  journey: ImportJourney;
  saturday: ImportSaturday;
  no_punch_required: boolean;
  confirm_homonym: boolean;
}

export interface EmployeeRemovalInfo {
  employee: { id: number; name: string; leader_id: number; solides_employee_id: string | null };
  summary: {
    daily_records: number;
    folgas: number;
    vacation_schedules: number;
    pending_justifications: number;
    pending_adjustments: number;
    also_leader: { id: number; name: string } | null;
  };
  solides: { status: 'ativo' | 'demitido' | 'nao_encontrado' | 'sem_id' | 'indisponivel'; name: string | null };
}

export interface PendenciaEmployee {
  id: number;
  name: string;
  leader_name: string;
  solides_id: string | null;
}

export interface SolidesPendencias {
  nao_cadastrados: { solides_id: string; name: string; admission_date: string | null; records_punch: boolean }[];
  demitidos_no_databank: PendenciaEmployee[];
  divergencia_ponto: PendenciaEmployee[];
  sem_vinculo: (PendenciaEmployee & { motivo: 'sem_id' | 'nao_encontrado' | 'id_antigo'; solides_atual: string | null })[];
  sem_unidade: PendenciaEmployee[];
}

export async function getSolidesRoster() {
  return apiFetch<{
    people: SolidesPerson[];
    leaders: ImportLeader[];
    /** Journey/Saturday most people of each card already have */
    card_defaults: Record<string, { journey: ImportJourney; saturday: ImportSaturday }>;
  }>('/api/admin/solides/roster', { authType: 'admin' });
}

export async function getSlackSuggestions(solidesId: string) {
  return apiFetch<{ suggestions: SlackSuggestion[]; warning?: string }>(
    `/api/admin/solides/${encodeURIComponent(solidesId)}/slack-suggestions`, { authType: 'admin' });
}

export async function importEmployeeFromSolides(payload: ImportEmployeePayload) {
  return apiFetch<{ employee: Employee }>('/api/admin/employees/import', {
    method: 'POST',
    body: JSON.stringify(payload),
    authType: 'admin',
  });
}

export async function getEmployeeRemovalInfo(employeeId: number) {
  return apiFetch<EmployeeRemovalInfo>(`/api/admin/employee/${employeeId}/removal-summary`, { authType: 'admin' });
}

/** confirmActive: the RH confirmed removing someone Sólides still has as active */
export async function removeEmployee(employeeId: number, confirmActive = false) {
  return apiFetch<{ success: boolean; message: string; vacation_schedules_removed: number }>(
    `/api/admin/employee/${employeeId}${confirmActive ? '?confirmar_ativo=1' : ''}`, { method: 'DELETE', authType: 'admin' });
}

export async function getSolidesPendencias() {
  return apiFetch<SolidesPendencias>('/api/admin/solides/pendencias', { authType: 'admin' });
}

// ─── Trocar gestor / loja (RH) ─────────────────────────────────

export interface TransferOptions {
  employee: {
    id: number;
    name: string;
    /** null in some old script-made registrations */
    leader_id: number | null;
    leader_name: string | null;
    unit_name: string | null;
    /** Card in Unidades today */
    card: string | null;
    secondary_approver_id: number | null;
    no_punch_required: boolean;
    journey: ImportJourney;
    saturday: ImportSaturday;
    /** This person's alerts go to someone other than the gestor (detour set for the team) */
    alert_cover_leader_id: number | null;
    alert_cover_name: string | null;
  };
  pending: { adjustments: number; justifications: number };
  leaders: ImportLeader[];
  card_defaults: Record<string, { journey: ImportJourney; saturday: ImportSaturday }>;
}

export interface TransferEmployeePayload {
  leader_id: number;
  unit_name: string | null;
  secondary_approver_id: number | null;
  saturday: ImportSaturday;
  /** What the form was built from: the server refuses if the registration changed since */
  from: {
    leader_id: number | null;
    secondary_approver_id: number | null;
    unit_name: string | null;
    saturday: ImportSaturday;
    alert_cover_leader_id: number | null;
  };
}

export async function getTransferOptions(employeeId: number) {
  return apiFetch<TransferOptions>(`/api/admin/employee/${employeeId}/transfer-options`, { authType: 'admin' });
}

// ─── Cidade de cada pessoa (feriados municipais) ──────────────

export interface EmployeeCityRow {
  id: number;
  name: string;
  unit_name: string | null;
  leader_name: string | null;
  options: string[];
  city: string | null;
}

/** Pessoas de equipes com duas cidades (Supervisoras de base, Dados TI, Inteligência Comercial) ou sem unidade */
export async function getEmployeeCities() {
  return apiFetch<{ people: EmployeeCityRow[] }>('/api/admin/employee-cities', { authType: 'admin' });
}

export async function setEmployeeCity(employeeId: number, city: string | null) {
  return apiFetch<{ success: boolean; city: string | null }>(`/api/admin/employee/${employeeId}/city`, {
    method: 'PUT',
    body: JSON.stringify({ city }),
    authType: 'admin',
  });
}

export async function transferEmployee(employeeId: number, payload: TransferEmployeePayload) {
  return apiFetch<{ success: boolean; message: string }>(`/api/admin/employee/${employeeId}/transfer`, {
    method: 'POST',
    body: JSON.stringify(payload),
    authType: 'admin',
  });
}

// ─── Leaders ───────────────────────────────────────────────────

export async function getLeaders(sector?: string) {
  const params = sector ? `?sector=${encodeURIComponent(sector)}` : '';
  return apiFetch<{ leaders: Leader[]; sectors: string[] }>(`/api/leaders${params}`);
}

export async function getLeaderWithEmployees(leaderId: number) {
  return apiFetch<{ leader: Leader; employees: Employee[] }>(`/api/leaders/${leaderId}`);
}

export interface ManagerAuth {
  id: number;
  name: string;
  email: string;
  isAdmin?: boolean;
}

export async function authenticateManager(email: string) {
  const result = await apiFetch<{ success: boolean; token: string; leader: ManagerAuth }>('/api/leaders/auth', {
    method: 'POST',
    body: JSON.stringify({ email }),
  });

  // Store token if successful
  if (result.success && result.token) {
    setAuthToken('manager', result.token);
  }

  return result;
}

export async function authenticateAdmin(password: string) {
  const result = await apiFetch<{ success: boolean; token: string; admin: { name: string; authenticated: boolean } }>('/api/leaders/auth-admin', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });

  // Store token if successful
  if (result.success && result.token) {
    setAuthToken('admin', result.token);
  }

  return result;
}

export async function verifyAdminToken(): Promise<boolean> {
  try {
    await apiFetch<{ valid: boolean }>('/api/leaders/verify', { authType: 'admin' });
    return true;
  } catch {
    return false;
  }
}

export async function verifyManagerToken(): Promise<boolean> {
  try {
    await apiFetch<{ valid: boolean }>('/api/leaders/verify', { authType: 'manager' });
    return true;
  } catch {
    return false;
  }
}

// ─── Records ───────────────────────────────────────────────────

export async function getRecordsByDate(date: string) {
  return apiFetch<{ records: DailyRecord[] }>(`/api/records?date=${date}`);
}

export async function getEmployeeRecords(employeeId: number, start: string, end: string) {
  return apiFetch<{ records: DailyRecord[] }>(`/api/records/employee/${employeeId}?start=${start}&end=${end}`);
}

export async function getLeaderRecords(
  leaderId: number,
  start: string,
  end: string,
  pagination?: PaginationParams
) {
  let url = `/api/records/leader/${leaderId}?start=${start}&end=${end}`;
  if (pagination?.limit !== undefined && pagination?.offset !== undefined) {
    url += `&limit=${pagination.limit}&offset=${pagination.offset}`;
  }
  return apiFetch<{ records: DailyRecord[]; pagination?: PaginationInfo }>(url);
}

export async function getAllRecords(
  start: string,
  end: string,
  pagination?: PaginationParams
) {
  let url = `/api/records/all?start=${start}&end=${end}`;
  if (pagination?.limit !== undefined && pagination?.offset !== undefined) {
    url += `&limit=${pagination.limit}&offset=${pagination.offset}`;
  }
  return apiFetch<{ records: DailyRecord[]; pagination?: PaginationInfo }>(url);
}

// ─── Justifications ────────────────────────────────────────────

export async function getEmployeeJustifications(employeeId: number) {
  return apiFetch<{ justifications: Justification[] }>(`/api/justifications/employee/${employeeId}`);
}

export async function getPendingJustifications(
  leaderId: number,
  pagination?: PaginationParams
) {
  let url = `/api/justifications/leader/${leaderId}/pending`;
  if (pagination?.limit !== undefined && pagination?.offset !== undefined) {
    url += `?limit=${pagination.limit}&offset=${pagination.offset}`;
  }
  return apiFetch<{ justifications: JustificationFull[]; pagination?: PaginationInfo }>(url);
}

export async function approveJustification(justificationId: number, reviewedBy: string, comment: string) {
  return apiFetch<{ success: boolean; message: string }>(`/api/justifications/${justificationId}/approve`, {
    method: 'POST',
    body: JSON.stringify({ reviewedBy, comment }),
  });
}

export async function rejectJustification(justificationId: number, reviewedBy: string, comment: string) {
  return apiFetch<{ success: boolean; message: string }>(`/api/justifications/${justificationId}/reject`, {
    method: 'POST',
    body: JSON.stringify({ reviewedBy, comment }),
  });
}

export async function getReviewedJustifications(pagination?: PaginationParams) {
  let url = '/api/justifications/reviewed';
  if (pagination?.limit !== undefined && pagination?.offset !== undefined) {
    url += `?limit=${pagination.limit}&offset=${pagination.offset}`;
  }
  return apiFetch<{ justifications: JustificationFull[]; pagination?: PaginationInfo }>(url);
}

export async function deleteJustification(justificationId: number) {
  return apiFetch<{ success: boolean; message: string }>(`/api/justifications/${justificationId}`, {
    method: 'DELETE',
  });
}

export async function deleteMultipleJustifications(ids: number[]) {
  return apiFetch<{ success: boolean; deleted: number; message: string }>('/api/justifications/bulk-delete', {
    method: 'POST',
    body: JSON.stringify({ ids }),
  });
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
  // Punch data
  punch_1?: string | null;
  punch_2?: string | null;
  punch_3?: string | null;
  punch_4?: string | null;
  difference_minutes?: number | null;
  classification?: string | null;
}

export async function submitJustification(data: {
  daily_record_id: number;
  employee_id: number;
  type: 'late' | 'overtime';
  reason: string;
  custom_note?: string;
}) {
  return apiFetch<{ id: number }>('/api/justifications', {
    method: 'POST',
    body: JSON.stringify(data),
  });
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

export async function getUnjustifiedRecords(leaderId: number, days = 30) {
  return apiFetch<{ records: UnjustifiedRecord[] }>(
    `/api/justifications/leader/${leaderId}/unjustified?days=${days}`,
    { authType: 'manager' }
  );
}

export async function forceReviewRecord(
  recordId: number,
  action: 'approve' | 'reject',
  reviewedBy: string,
  comment: string,
  employeeId: number,
  type: 'late' | 'overtime'
) {
  return apiFetch<{ success: boolean }>(
    `/api/justifications/record/${recordId}/force-review`,
    {
      method: 'POST',
      authType: 'manager',
      body: JSON.stringify({ action, reviewedBy, comment, employeeId, type }),
    }
  );
}

export async function reinforceAlert(recordIds: number[]) {
  return apiFetch<{ success: boolean; sent: number }>(
    '/api/justifications/reinforce-alert',
    {
      method: 'POST',
      authType: 'manager',
      body: JSON.stringify({ recordIds }),
    }
  );
}

// ─── Medical Certificates (atestados) ──────────────────────────

// Health data: every call carries the RH or gestor login token. The backend
// only lists/serves a gestor's own team; RH sees all. A gestor launches atestados
// for the team and deletes only the ones they launched; the rest only the RH deletes.

export interface MedicalCertificate {
  id: string;
  employee_id: number;
  employee_name: string;
  leader_name: string | null;
  date: string;
  daily_record_id: number | null;
  justification_id: number | null;
  /** 'rh' = attached to an atestado registered in the panel (by the RH or the gestor) */
  flow: 'late' | 'full_day' | 'adjustment' | 'test' | 'rh';
  filename: string;
  mimetype: string;
  size: number;
  uploaded_at: string;
  /** 'manager' = attached by the gestor, on Slack (e.g. a photo received on WhatsApp) or in the panel */
  uploaded_by: 'employee' | 'manager' | 'rh';
  is_test: boolean;
}

/** Atestado registered in the Atestados tab (RH or gestor): whole days, or hours on one day */
export interface MedicalLeave {
  id: string;
  employee_id: number;
  employee_name: string;
  leader_id: number | null;
  leader_name: string | null;
  kind: 'days' | 'hours';
  start_date: string;
  end_date: string;
  days: number | null;
  hours: number | null;
  notes: string | null;
  created_at: string;
  created_by: string;
  created_by_role: 'rh' | 'manager';
  /** RH: always; gestor: only the ones they launched */
  can_delete: boolean;
  certificates: MedicalCertificate[];
}

export async function getMedicalLeaves(start: string, end: string, authType: 'admin' | 'manager') {
  return apiFetch<{ leaves: MedicalLeave[] }>(
    `/api/medical-certificates/leaves?start=${start}&end=${end}`,
    { authType }
  );
}

// Multipart (optional files), so no JSON Content-Type: the browser sets the boundary
export async function createMedicalLeave(form: FormData, authType: 'admin' | 'manager') {
  const token = getAuthToken(authType);
  const res = await fetch(`${API_BASE}/api/medical-certificates/leaves`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (res.status === 401) handleExpiredSession(authType);
  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: 'Request failed' }));
    throw new Error(error.error || `HTTP ${res.status}`);
  }
  return res.json() as Promise<{ success: boolean }>;
}

export async function deleteMedicalLeave(id: string, authType: 'admin' | 'manager') {
  return apiFetch<{ success: boolean }>(`/api/medical-certificates/leaves/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    authType,
  });
}

export async function getMedicalCertificates(start: string, end: string, authType: 'admin' | 'manager') {
  return apiFetch<{ certificates: MedicalCertificate[] }>(
    `/api/medical-certificates?start=${start}&end=${end}`,
    { authType }
  );
}

// The file needs the Authorization header, so it can't be a plain <a href>
export async function fetchMedicalCertificateFile(id: string, authType: 'admin' | 'manager'): Promise<Blob> {
  const token = getAuthToken(authType);
  const res = await fetch(`${API_BASE}/api/medical-certificates/${encodeURIComponent(id)}/file`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (res.status === 401) handleExpiredSession(authType);
  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: 'Request failed' }));
    throw new Error(error.error || `HTTP ${res.status}`);
  }
  return res.blob();
}

export async function deleteMedicalCertificate(id: string) {
  return apiFetch<{ success: boolean }>(`/api/medical-certificates/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    authType: 'admin',
  });
}

// ─── Admin ─────────────────────────────────────────────────────

// All /api/admin routes require the RH login token (authType: 'admin')

export async function getDashboardStats() {
  return apiFetch<DashboardStats>('/api/admin/dashboard', { authType: 'admin' });
}

export async function getAuditLogs(limit = 100, offset = 0) {
  return apiFetch<{ logs: AuditLog[] }>(`/api/admin/audit-logs?limit=${limit}&offset=${offset}`, { authType: 'admin' });
}

// The CSV needs the Authorization header, so it can't be a plain <a href> download
export async function downloadExportCsv(start: string, end: string) {
  const token = getAuthToken('admin');
  const res = await fetch(`${API_BASE}/api/admin/export?start=${start}&end=${end}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (res.status === 401) handleExpiredSession('admin');
  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: 'Request failed' }));
    throw new Error(error.error || `HTTP ${res.status}`);
  }
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = `banco-horas-${start}-${end}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

export async function resyncPunches(date: string) {
  return apiFetch<{ success: boolean; message: string }>('/api/admin/resync', {
    method: 'POST',
    authType: 'admin',
    body: JSON.stringify({ date }),
  });
}

export async function testSlackMessage(type: 'employee' | 'manager') {
  return apiFetch<{ success: boolean; message: string }>('/api/admin/test-slack', {
    method: 'POST',
    authType: 'admin',
    body: JSON.stringify({ type }),
  });
}

export async function testPunchReminder(type: 'entry' | 'lunch_return' | 'exit') {
  return apiFetch<{ success: boolean; message: string }>('/api/admin/test-reminder', {
    method: 'POST',
    authType: 'admin',
    body: JSON.stringify({ type }),
  });
}

export interface SyncStartResult {
  success: boolean;
  message: string;
  jobId: string;
  totalDays: number;
}

export interface SyncStatus {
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

export async function syncPunchesRange(startDate: string, endDate: string) {
  return apiFetch<SyncStartResult>('/api/admin/sync-range', {
    method: 'POST',
    authType: 'admin',
    body: JSON.stringify({ startDate, endDate, skipNotifications: true }),
  });
}

export async function getSyncStatus(jobId: string) {
  return apiFetch<SyncStatus>(`/api/admin/sync-status/${jobId}`, { authType: 'admin' });
}

// ─── Manager Sync ───────────────────────────────────────────────

export async function syncManagerPunches(leaderId: number, startDate: string, endDate: string) {
  return apiFetch<SyncStartResult>(`/api/leaders/${leaderId}/sync`, {
    method: 'POST',
    authType: 'manager',
    body: JSON.stringify({ startDate, endDate }),
  });
}

export async function getManagerSyncStatus(jobId: string) {
  return apiFetch<SyncStatus>(`/api/leaders/sync-status/${jobId}`);
}

// ─── Units ────────────────────────────────────────────────────

export async function getUnitRecords(date: string) {
  return apiFetch<{ units: UnitData[]; date: string; is_holiday: boolean }>(`/api/records/units?date=${date}`);
}

// ─── Record Editing ───────────────────────────────────────────

/** The punches the page had loaded: the server applies only what the person changed */
export interface OriginalPunches {
  punch_1: string | null;
  punch_2: string | null;
  punch_3: string | null;
  punch_4: string | null;
}

export interface EditRecordData {
  original_punches: OriginalPunches;
  punch_1: string | null;
  punch_2: string | null;
  punch_3: string | null;
  punch_4: string | null;
  editedBy?: string;
  reason?: string;
}

export interface EditRecordResult {
  success: boolean;
  message: string;
  record: {
    id: number;
    punch_1: string | null;
    punch_2: string | null;
    punch_3: string | null;
    punch_4: string | null;
    total_worked_minutes: number | null;
    difference_minutes: number | null;
    classification: string | null;
    edit_note?: string | null;
    edit_note_by?: string | null;
    edited_by?: string | null;
    edited_at?: string | null;
  };
}

export async function editRecord(recordId: number, data: EditRecordData) {
  return apiFetch<EditRecordResult>(`/api/admin/record/${recordId}`, {
    method: 'PUT',
    authType: 'admin',
    body: JSON.stringify(data),
  });
}

export async function editLeaderRecord(leaderId: number, recordId: number, data: EditRecordData) {
  return apiFetch<EditRecordResult>(`/api/records/leader/${leaderId}/record/${recordId}`, {
    method: 'PUT',
    authType: 'manager',
    body: JSON.stringify(data),
  });
}

// Creates the daily record when the employee has none for that day (e.g. forgot to punch)
export async function fixLeaderDayRecord(leaderId: number, employeeId: number, date: string, data: EditRecordData) {
  return apiFetch<EditRecordResult>(`/api/records/leader/${leaderId}/employee/${employeeId}/day/${date}`, {
    method: 'PUT',
    authType: 'manager',
    body: JSON.stringify(data),
  });
}

// ─── Types ─────────────────────────────────────────────────────

export interface User {
  id: number;
  slack_id: string;
  name: string;
  role: 'employee' | 'manager' | 'admin';
  employee_id: number | null;
  leader_id: number | null;
}

export interface Employee {
  id: number;
  name: string;
  slack_id: string | null;
  leader_id: number;
  secondary_approver_id: number | null;
  leader_name?: string;
  leader_slack_id?: string | null;
  sector?: string | null;
}

export interface Leader {
  id: number;
  name: string;
  name_normalized: string;
  slack_id: string | null;
  sector: string | null;
  parent_leader_id: number | null;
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
  classification: 'normal' | 'late' | 'overtime' | 'ajuste' | 'ferias' | 'folga' | 'falta' | 'aparelho_danificado' | 'atestado_medico' | 'outros' | 'sem_registro' | null;
  manager_note?: string | null;
  // Latest manual edit (gestor/RH): reason typed in the modal (null = none given)
  edit_note?: string | null;
  edit_note_by?: string | null;
  edited_by?: string | null;
  edited_at?: string | null;
  employee_name?: string;
  employee_slack_id?: string | null;
  leader_name?: string;
  leader_id?: number;
  justification_reason?: string | null;
  justification_type?: string | null;
  justification_status?: 'pending' | 'approved' | 'rejected' | null;
}

export interface Justification {
  id: number;
  daily_record_id: number;
  employee_id: number;
  type: string;
  reason: string;
  custom_note: string | null;
  submitted_at: string;
  date: string;
}

export interface DashboardStats {
  total_employees: number;
  total_leaders: number;
  today_records: number;
  today_alerts: number;
  pending_justifications: number;
}

export interface AuditLog {
  id: number;
  action: string;
  entity_type: string;
  entity_id: number | null;
  details: string | null;
  created_at: string;
}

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
  absence_decision?: string | null; // gestor's Slack decision (falta, atestado_medico…) for a day without punches
}

export interface UnitData {
  leader_id: number;
  unit_name: string;
  leader_name: string;
  employees: UnitEmployee[];
  present_count: number;
  total_count: number;
}

// ─── Holidays ─────────────────────────────────────────────────

export interface Holiday {
  id: number;
  date: string;
  name: string;
  type: 'national' | 'state' | 'municipal' | 'company';
  recurring: boolean;
  employee_ids?: number[]; // municipal, modelo antigo (lista de nomes)
  cities?: string[];       // municipal desde dez/2026: vale para quem trabalha nessas cidades
  created_at: string;
}

/** Cidades das unidades (feriados municipais) — igual a CITIES no backend */
export const CITIES = ['Penedo', 'Palmeira dos Índios', 'Coruripe', 'São Sebastião', 'Teotônio Vilela'] as const;

export async function getHolidays() {
  return apiFetch<{ holidays: Holiday[] }>('/api/holidays');
}

export async function getHolidaysForYear(year: number) {
  return apiFetch<{ holidays: Holiday[]; year: number }>(`/api/holidays/year/${year}`);
}

export async function checkHoliday(date: string) {
  return apiFetch<{ isHoliday: boolean; holiday: Holiday | null }>(`/api/holidays/check/${date}`);
}

export async function createHoliday(data: {
  date: string;
  name: string;
  type: Holiday['type'];
  recurring: boolean;
  employee_ids?: number[];
  cities?: string[];
}) {
  return apiFetch<{ success: boolean; id: number; message: string }>('/api/holidays', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateHoliday(id: number, data: {
  date: string;
  name: string;
  type: Holiday['type'];
  recurring: boolean;
  employee_ids?: number[];
  cities?: string[];
}) {
  return apiFetch<{ success: boolean; message: string }>(`/api/holidays/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deleteHoliday(id: number) {
  return apiFetch<{ success: boolean; message: string }>(`/api/holidays/${id}`, {
    method: 'DELETE',
  });
}

// ─── Punch Adjustments ─────────────────────────────────────────

export interface PunchAdjustmentFull {
  id: number;
  daily_record_id: number;
  employee_id: number;
  type: 'missing_punch' | 'late_start' | 'late_punch';
  missing_punches: string[];
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  corrected_punch_1?: string | null;
  corrected_punch_2?: string | null;
  corrected_punch_3?: string | null;
  corrected_punch_4?: string | null;
  reviewed_by?: string;
  reviewed_at?: string;
  manager_comment?: string;
  submitted_at: string;
  // Joined fields
  employee_name: string;
  date: string;
  current_punch_1: string | null;
  current_punch_2: string | null;
  current_punch_3: string | null;
  current_punch_4: string | null;
}

export async function getPendingPunchAdjustments(leaderId: number) {
  return apiFetch<{ adjustments: PunchAdjustmentFull[] }>(`/api/punch-adjustments/leader/${leaderId}/pending`);
}

export async function approvePunchAdjustment(
  adjustmentId: number,
  reviewedBy: string,
  comment: string,
  correctedTimes: {
    corrected_punch_1?: string | null;
    corrected_punch_2?: string | null;
    corrected_punch_3?: string | null;
    corrected_punch_4?: string | null;
    original_punches: OriginalPunches;
  }
) {
  return apiFetch<{ success: boolean; message: string }>(`/api/punch-adjustments/${adjustmentId}/approve`, {
    method: 'POST',
    body: JSON.stringify({ reviewedBy, comment, ...correctedTimes }),
  });
}

export async function rejectPunchAdjustment(adjustmentId: number, reviewedBy: string, comment: string) {
  return apiFetch<{ success: boolean; message: string }>(`/api/punch-adjustments/${adjustmentId}/reject`, {
    method: 'POST',
    body: JSON.stringify({ reviewedBy, comment }),
  });
}

export async function deletePunchAdjustment(adjustmentId: number) {
  return apiFetch<{ success: boolean; message: string }>(`/api/punch-adjustments/${adjustmentId}`, {
    method: 'DELETE',
  });
}

export async function getReviewedPunchAdjustments() {
  return apiFetch<{ adjustments: PunchAdjustmentFull[] }>('/api/punch-adjustments/reviewed');
}

// ─── Records without Punch Adjustment ──────────────────────────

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

export async function getRecordsWithoutAdjustment(leaderId: number, days = 30) {
  return apiFetch<{ records: RecordWithoutAdjustment[] }>(
    `/api/punch-adjustments/leader/${leaderId}/unadjusted?days=${days}`
  );
}

export async function reinforcePunchAdjustmentAlert(recordIds: number[]) {
  return apiFetch<{ success: boolean; sent: number; skipped: number }>(
    '/api/punch-adjustments/reinforce-alert',
    {
      method: 'POST',
      body: JSON.stringify({ recordIds }),
    }
  );
}

export async function forceReviewPunchAdjustment(
  recordId: number,
  action: 'approve' | 'reject',
  reviewedBy: string,
  comment: string,
  employeeId: number,
  correctedTimes?: {
    corrected_punch_1?: string | null;
    corrected_punch_2?: string | null;
    corrected_punch_3?: string | null;
    corrected_punch_4?: string | null;
    original_punches: OriginalPunches;
  }
) {
  return apiFetch<{ success: boolean; adjustmentId: number }>(
    `/api/punch-adjustments/record/${recordId}/force-review`,
    {
      method: 'POST',
      body: JSON.stringify({ action, reviewedBy, comment, employeeId, ...(correctedTimes ?? {}) }),
    }
  );
}

export async function getNoPunchDecisions(start: string, end: string) {
  return apiFetch<{ records: DailyRecord[] }>(`/api/records/no-punch-decisions?start=${start}&end=${end}`);
}

// ─── Reports ─────────────────────────────────────────────────────

export interface Report {
  id: number;
  title: string;
  description?: string;
  filename: string;
  fileUrl: string;
  fileSize: number;
  weekStart?: string;
  weekEnd?: string;
  uploadedAt: string;
  uploadedBy?: string;
}

export async function getReports() {
  return apiFetch<{ reports: Report[] }>('/api/reports');
}

export async function uploadReport(formData: FormData) {
  const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
  const res = await fetch(`${API_BASE}/api/reports`, {
    method: 'POST',
    body: formData, // Don't set Content-Type header - browser will set it with boundary
  });

  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: 'Upload failed' }));
    throw new Error(error.error || `HTTP ${res.status}`);
  }

  return res.json() as Promise<{ success: boolean; report: Report }>;
}

export async function deleteReport(reportId: number) {
  return apiFetch<{ success: boolean; message: string }>(`/api/reports/${reportId}`, {
    method: 'DELETE',
  });
}

// ─── Vacations ─────────────────────────────────────────────────────

export interface Vacation {
  id: number;
  employee_id: number;
  start_date: string;
  end_date: string;
  days: number;
  notes?: string | null;
  created_at: string;
  created_by?: string | null;
  employee_name?: string;
  leader_name?: string;
}

export async function getVacations() {
  return apiFetch<{ vacations: Vacation[] }>('/api/vacations');
}

export async function getActiveVacations(date?: string) {
  const params = date ? `?date=${date}` : '';
  return apiFetch<{ vacations: Vacation[] }>(`/api/vacations/active${params}`);
}

export async function checkEmployeeVacation(employeeId: number, date?: string) {
  const params = date ? `?date=${date}` : '';
  return apiFetch<{ employeeId: number; isOnVacation: boolean; date: string }>(
    `/api/vacations/check/${employeeId}${params}`
  );
}

export async function getEmployeeVacations(employeeId: number) {
  return apiFetch<{ vacations: Vacation[] }>(`/api/vacations/employee/${employeeId}`);
}

export async function createVacation(data: {
  employee_id: number;
  start_date: string;
  end_date: string;
  days: number;
  notes?: string;
}) {
  return apiFetch<{ success: boolean; id: number; message: string }>('/api/vacations', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateVacation(id: number, data: {
  start_date: string;
  end_date: string;
  days: number;
  notes?: string;
}) {
  return apiFetch<{ success: boolean; message: string }>(`/api/vacations/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deleteVacation(id: number) {
  return apiFetch<{ success: boolean; message: string }>(`/api/vacations/${id}`, {
    method: 'DELETE',
  });
}

// ─── Vacation Schedules (Vencimentos de Férias) ────────────────────────────

export interface VacationSchedule {
  id: number;
  employee_id: number;
  period_1_date: string;
  period_2_date: string | null;
  days_entitled?: number | null;
  days_taken?: number | null;
  days_remaining?: number | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  employee_name?: string;
  leader_name?: string;
}

export async function getVacationSchedules() {
  return apiFetch<{ schedules: VacationSchedule[] }>('/api/vacation-schedules');
}

export async function createVacationSchedule(data: {
  employee_id: number;
  period_1_date: string;
  period_2_date?: string | null;
  days_entitled?: number | null;
  days_taken?: number | null;
  days_remaining?: number | null;
  notes?: string;
}) {
  return apiFetch<{ success: boolean; id: number; message: string }>('/api/vacation-schedules', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateVacationSchedule(id: number, data: {
  period_1_date: string;
  period_2_date?: string | null;
  days_entitled?: number | null;
  days_taken?: number | null;
  days_remaining?: number | null;
  notes?: string;
}) {
  return apiFetch<{ success: boolean; message: string }>(`/api/vacation-schedules/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deleteVacationSchedule(id: number) {
  return apiFetch<{ success: boolean; message: string }>(`/api/vacation-schedules/${id}`, {
    method: 'DELETE',
  });
}

// ─── Folgas Agendadas ──────────────────────────────────────────

export interface Folga {
  id: number;
  employee_id: number;
  leader_id: number;
  date: string;
  type: 'integral' | 'partial';
  hours_off: number;
  notes: string | null;
  is_compensation?: boolean; // folga de compensação de horas
  created_at: string;
  created_by: string | null;
  employee_name?: string;
  leader_name?: string;
}

export async function getFolgas() {
  return apiFetch<{ folgas: Folga[] }>('/api/folgas');
}

export async function getFolgasByLeader(leaderId: number) {
  return apiFetch<{ folgas: Folga[] }>(`/api/folgas/leader/${leaderId}`);
}

export async function createFolga(data: {
  employee_id: number;
  leader_id: number;
  date: string;
  type: 'integral' | 'partial';
  hours_off?: number;
  notes?: string;
  is_compensation?: boolean;
}) {
  return apiFetch<{ success: boolean; id: number; message: string }>('/api/folgas', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateFolga(id: number, data: {
  date: string;
  type: 'integral' | 'partial';
  hours_off?: number;
  notes?: string;
  is_compensation?: boolean;
}) {
  return apiFetch<{ success: boolean; message: string }>(`/api/folgas/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deleteFolga(id: number) {
  return apiFetch<{ success: boolean; message: string }>(`/api/folgas/${id}`, {
    method: 'DELETE',
  });
}

export async function createFolgaRange(data: {
  employee_id: number;
  leader_id: number;
  start_date: string;
  end_date: string;
  type: 'integral' | 'partial';
  hours_off?: number;
  notes?: string;
  is_compensation?: boolean;
}) {
  return apiFetch<{ success: boolean; created: number; skipped: number; skipped_dates: { date: string; reason: string }[]; message: string }>('/api/folgas/range', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

// ─── Calendário de folgas do gestor (escala 5x2) ──────────────

export interface CalendarHoliday {
  date: string;
  name: string;
  type: Holiday['type'];
  /** Municipal: cidades da equipe que ele cobre */
  cities?: string[];
  /** Municipal no modelo antigo (lista de nomes): quem da equipe está na lista */
  employee_ids?: number[];
}

/** blocked = todos trabalham · compensation_only = só compensação · collective = folga coletiva (conta como 1 das 2) */
export type FolgaDayRule = 'compensation_only' | 'blocked' | 'collective';

export interface FolgaCalendar {
  from: string;
  to: string;
  cities: string[];
  holidays: CalendarHoliday[];
  notes: Record<string, string>;
  rules: Record<string, FolgaDayRule>;
  vacations: { employee_id: number; employee_name: string; start_date: string; end_date: string }[];
  /** Equipe: cidade e dias da semana que o cadastro já dá de folga (0 = domingo) */
  team: {
    id: number; name: string; city: string | null; off_weekdays: number[]; admission_date: string | null;
    /** false = a unidade abre no feriado municipal (Loja Sustentável) */
    municipal_holidays: boolean;
  }[];
}

export async function getFolgaCalendar(leaderId: number, from: string, to: string) {
  return apiFetch<FolgaCalendar>(`/api/folgas/calendar/${leaderId}?from=${from}&to=${to}`);
}
