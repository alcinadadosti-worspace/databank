/**
 * Escala 5x2 informada pelo usuário em 16/12/2026. Quatro partes, todas sem mandar mensagem:
 *   1. folgas: cria as que faltam (domingo não precisa; dia já trabalhado vira conflito e não é criado)
 *   2. escala: grava employees.escala_5x2 ('sabado' | 'semana') por semana
 *      (28/12: 02 e 03/01 todos folgam → 'sabado' para todos, menos quem folga de 28 a 31)
 *   3. feriado: cria o feriado da empresa de 02/01/2027 (folga de todos; dispensa folga individual)
 *   4. recalculo: 14–16/12, só quem melhora (hora extra indevida que diminui ou some); ninguém
 *      passa a Atraso por dia anterior ao aviso da escala
 *
 *   SLACK_BOT_TOKEN= npx tsx scripts/apply-escala-5x2-dez2026.ts                        # teste, nada é gravado
 *   SLACK_BOT_TOKEN= npx tsx scripts/apply-escala-5x2-dez2026.ts --apply=folgas,escala,feriado  # grava essas partes
 *   ... --apply=recalculo                                                              # só com o deploy no ar
 */
import 'dotenv/config';
import * as queries from '../src/models/queries';
import { getDb, COLLECTIONS } from '../src/models/database';
import { isSaturday, todayInSaoPaulo, weekMonday, WEEK_SCALE_START, isLojaSustentavelEmployee, isNoLunchEmployee, type WeekScale } from '../src/config/constants';
import { calculateDailyHours } from '../src/services/hours-calculator';

const APPLY = new Set((process.argv.find(a => a.startsWith('--apply='))?.slice(8) ?? '').split(',').filter(Boolean));

// [id, trecho do nome (conferência), dias de folga: D = dezembro/2026, 'J2' = 02/01/2027]. Domingos omitidos.
const ESCALA: [number, string, (number | 'J2')[]][] = [
  // Loja Palmeira (14–19/12)
  [114, 'bruna', [14]], [96, 'cicília', [15]], [54, 'yasmin', [17]], [115, 'edlane', [19]],
  // Gestores (14–27/12)
  [1, 'joao antonio', [18, 21]], [49, 'taciane', [19, 23]], [129, 'keliany', [17, 22]], [47, 'kemilly', [16, 23]],
  [48, 'mariane', [17, 21]], [45, 'ana clara', [14, 23]], [16, 'gessica', [16, 22]], [34, 'jordelle', [18, 21]],
  [46, 'erick', [15, 22]],
  // Supervisoras Palmeira (14–27/12) — Edna (35) de férias
  [78, 'bruna', [18, 22]], [36, 'danielle', [15, 23]], [38, 'luan', [14, 21]], [100, 'marília', [16, 23]], [53, 'valesca', [15, 24]],
  // Marketing (14/12–03/01)
  [75, 'lianda', [19, 26, 'J2']], [73, 'ravy', [19, 26, 'J2']], [122, 'sabrina', [17, 26, 'J2']], [40, 'joão ricardo', [19, 26, 'J2']],
  // Loja Coruripe (14–31/12)
  [63, 'ana paula', [14, 23, 29]], [112, 'evellyn', [16, 21, 31]], [113, 'caroline', [17, 22, 30]], [124, 'rayanne', [15, 22, 28]],
  // Supervisoras VD Penedo (14–27/12)
  [33, 'rodrigo', [16, 24]], [79, 'karine', [17, 23]], [25, 'giselle', [14, 23]], [21, 'nathalia', [14, 23]],
  [22, 'sabrina', [16, 21]], [20, 'natali', [18, 22]], [81, 'luciene', [16, 21]], [19, 'kauanne', [17, 23]],
  [82, 'ana luiza', [15, 22]], [23, 'leticia', [15, 23]], [18, 'laís', [14, 24]], [24, 'emanoelle', [17, 24]],
  // Salão de vendas Penedo (14/12–03/01)
  [94, 'thamires', [14, 22, 'J2']], [117, 'auda', [15, 21, 'J2']], [118, 'tayna', [16, 23, 'J2']],
  [69, 'juliene', [18, 22, 'J2']], [68, 'josimara', [15, 23, 'J2']],
  // Salão de vendas Palmeira (14–31/12)
  [99, 'lays', [16, 21, 31]], [134, 'brenda', [17, 21]], [135, 'chésia', [14, 21]], [136, 'myrella', [15, 21]],
  // Loja Teotônio Vilela e Loja São Sebastião (14–20/12)
  [51, 'eliene', [15]], [120, 'jayane', [16]], [50, 'camille', [17]], [106, 'shayane', [18]],
  [60, 'maryanna', [16]], [137, 'tamara', [17]], [107, 'nayara', [18]],
  // Dados e TI: todo sábado e domingo
  [83, 'carlos eduardo', [19, 26, 'J2']], [13, 'hugo', [19, 26, 'J2']],
];

const toDate = (d: number | 'J2') => (d === 'J2' ? '2027-01-02' : `2026-12-${String(d).padStart(2, '0')}`);
const br = (d: string) => d.slice(8) + '/' + d.slice(5, 7);
const COMPUTED = new Set(['normal', 'late', 'overtime']);
const fmt = (c: string | null | undefined, d: number | null | undefined) => `${c ?? '-'} ${d != null && d > 0 ? '+' : ''}${d ?? ''}`;

async function main() {
  if (process.env.SLACK_BOT_TOKEN) throw new Error('Rode com SLACK_BOT_TOKEN= vazio — recusado');
  console.log(APPLY.size ? `*** GRAVANDO: ${[...APPLY].join(', ')} ***` : '*** TESTE — nada é gravado ***');
  const today = todayInSaoPaulo();
  const db = getDb();
  const byId = new Map((await queries.getAllEmployees()).map(e => [e.id, e]));
  const folgas = (await db.collection(COLLECTIONS.FOLGAS).where('date', '>=', '2026-12-14').get()).docs.map(d => d.data() as queries.Folga);
  const ferias = (await db.collection(COLLECTIONS.VACATIONS).where('end_date', '>=', '2026-12-14').get()).docs.map(d => d.data());
  console.log('Férias em vigor/futuras até 03/01:', ferias.filter(v => v.start_date <= '2027-01-03').map(v => `${v.employee_id} ${byId.get(v.employee_id)?.name ?? '?'} ${br(v.start_date)}–${br(v.end_date)}`).join('; '));
  const days = ['2026-12-14', '2026-12-15', '2026-12-16'].filter(d => d < WEEK_SCALE_START && d <= today);
  const recs = new Map<string, queries.DailyRecord>();
  const leaves = new Map<string, Map<number, queries.MedicalLeaveCoverage>>();
  for (const d of days) {
    for (const r of await queries.getDailyRecordsByDate(d)) recs.set(`${r.employee_id}|${d}`, r);
    leaves.set(d, await queries.getMedicalLeaveCoverage(d));
  }

  // Dias de 17/12 até hoje: só para não lançar folga em dia já trabalhado
  for (let d = WEEK_SCALE_START; d <= today && d <= '2027-01-02'; d = new Date(Date.parse(d + 'T12:00:00Z') + 86_400_000).toISOString().slice(0, 10)) {
    for (const r of await queries.getDailyRecordsByDate(d)) recs.set(`${r.employee_id}|${d}`, r);
  }

  const create: { id: number; date: string }[] = [];
  const scales = new Map<number, Record<string, WeekScale>>();
  console.log('\n=== FOLGAS ===');
  for (const [id, name, list] of ESCALA) {
    const e = byId.get(id);
    if (!e || !e.name.toLowerCase().includes(name)) throw new Error(`Cadastro ${id} não confere com "${name}": ${e?.name}`);
    const dates = list.map(toDate);
    const folgaDates = dates.filter(d => d !== '2027-01-02'); // 02/01 é feriado da empresa
    const notes: string[] = [];
    const scale: Record<string, WeekScale> = {};
    for (const date of dates) scale[weekMonday(date)] = isSaturday(date) ? 'sabado' : 'semana';
    for (const date of folgaDates) {
      const has = folgas.find(f => f.employee_id === id && f.date === date);
      const r = recs.get(`${id}|${date}`);
      if (has) notes.push(`${br(date)} já existe${has.type === 'partial' ? ' (PARCIAL)' : ''}`);
      else if (ferias.some(v => v.employee_id === id && v.start_date <= date && v.end_date >= date)) notes.push(`${br(date)} em férias`);
      else if (r?.punch_1) notes.push(`${br(date)} CONFLITO: bateu ponto`);
      else { create.push({ id, date }); notes.push(`${br(date)} criar`); }
    }
    const weeks = new Set(dates.map(weekMonday));
    for (const f of folgas.filter(f => f.employee_id === id && !dates.includes(f.date) && weeks.has(weekMonday(f.date)))) {
      notes.push(`FORA DA LISTA: folga ${f.type} já lançada em ${br(f.date)} (${f.notes ?? ''})`);
    }
    scales.set(id, scale);
    console.log(`  ${id} ${e.name}: ${notes.join(', ')} | ${Object.entries(scale).map(([w, s]) => `${br(w)}=${s}`).join(' ')}`);
  }
  // Semana de 28/12: todos folgam 02 e 03/01
  const W3 = '2026-12-28';
  const extra: string[] = [];
  for (const e of byId.values()) {
    if (scales.get(e.id)?.[W3] || e.no_punch_required || e.is_apprentice || e.schedule_overrides
      || isLojaSustentavelEmployee(e) || isNoLunchEmployee(e)) continue;
    scales.set(e.id, { ...scales.get(e.id), [W3]: 'sabado' });
    extra.push(e.name);
  }
  console.log(`Semana de 28/12 com almoço de 1h36 (folga 02 e 03/01), além da lista: ${extra.length} — ${extra.join(', ')}`);
  const hol = await db.collection(COLLECTIONS.HOLIDAYS).where('date', '==', '2027-01-02').get();
  console.log(`Feriado da empresa 02/01/2027: ${hol.empty ? 'criar' : 'já existe'}`);
  if (APPLY.has('feriado') && hol.empty) await queries.insertHoliday('2027-01-02', 'Folga coletiva (escala 5x2)', 'company', false);
  console.log(`Folgas a criar: ${create.length}`);
  if (APPLY.has('folgas')) {
    for (const { id, date } of create) {
      await queries.insertFolga(id, byId.get(id)!.leader_id, date, 'integral', isSaturday(date) ? 4 : 8, 'Escala 5x2');
    }
    console.log(`Folgas criadas: ${create.length}`);
  }
  if (APPLY.has('escala')) {
    for (const [id, scale] of scales) {
      await db.collection(COLLECTIONS.EMPLOYEES).doc(String(id)).update({ escala_5x2: { ...byId.get(id)!.escala_5x2, ...scale } });
    }
    console.log(`Escalas gravadas: ${scales.size} pessoas`);
  }
  if (APPLY.has('folgas') || APPLY.has('escala')) await queries.logAudit('ESCALA_5X2_APPLIED', 'system', undefined, `Escala de dez/2026: ${[...APPLY].join(', ')}`);

  console.log('\n=== RECÁLCULO dos dias fechados ===');
  let n = 0;
  for (const [id] of ESCALA) {
    const e = byId.get(id)!;
    const expectedMinutes = scales.get(id)!['2026-12-14'] === 'semana' ? 540 : 504;
    if (e.no_punch_required) continue;
    for (const date of days) {
      const r = recs.get(`${id}|${date}`);
      if (!r?.classification || !COMPUTED.has(r.classification)) continue;
      const f = folgas.find(x => x.employee_id === id && x.date === date);
      const minutesOff = (f?.type === 'partial' ? f.hours_off * 60 : 0) + (leaves.get(date)!.get(id)?.hoursOff ?? 0) * 60;
      const c = calculateDailyHours({ punch1: r.punch_1, punch2: r.punch_2, punch3: r.punch_3, punch4: r.punch_4 }, { date, employee: e, expectedMinutes, minutesOff });
      if (!c || (c.classification === r.classification && c.differenceMinutes === r.difference_minutes)) continue;
      if (r.classification !== 'overtime' || c.classification === 'late' || c.differenceMinutes >= r.difference_minutes!) {
        console.log(`  (fica como está) ${br(date)} ${e.name}: ${fmt(r.classification, r.difference_minutes)}; seria ${fmt(c.classification, c.differenceMinutes)}`);
        continue;
      }
      n++;
      console.log(`  ${br(date)} ${e.name}: ${fmt(r.classification, r.difference_minutes)} → ${fmt(c.classification, c.differenceMinutes)}${r.alert_sent ? ' | alerta já enviado' : ''}`);
      if (APPLY.has('recalculo')) {
        await queries.updateDailyRecordPunches(r.id, r.punch_1, r.punch_2, r.punch_3, r.punch_4, c.totalWorkedMinutes, c.differenceMinutes, c.classification);
      }
    }
  }
  console.log(`${APPLY.has('recalculo') ? 'Regravados' : 'Mudariam'}: ${n}`);
}
main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
