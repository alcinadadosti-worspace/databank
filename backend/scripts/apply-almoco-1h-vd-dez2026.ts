/**
 * Recalcula os dias já fechados das pessoas com almoço de 1h (times do João Antonio, do Erick Café,
 * da Ana Clara e da Keliany, e os líderes), que têm jornada de 9h (540) desde 14/12/2026. O 14/12 foi calculado com
 * 8h24 (504) pelo código anterior. Só mexe em dia calculado (Normal / Atraso / Hora extra);
 * folga, férias, atestado e decisão do gestor ficam como estão. Não manda nada para ninguém:
 * só regrava total, diferença e classificação do registro, sem marcar edição manual.
 *
 * Rodar com o código que já tem LUNCH_1H_* em constants.ts:
 *   SLACK_BOT_TOKEN= npx tsx scripts/apply-almoco-1h-vd-dez2026.ts                         # teste: mostra o que mudaria
 *   SLACK_BOT_TOKEN= npx tsx scripts/apply-almoco-1h-vd-dez2026.ts --apply                 # grava
 *   ... --dates=2026-12-14,2026-12-15                                                     # outros dias (padrão: 14/12)
 */
import 'dotenv/config';
import * as queries from '../src/models/queries';
import { getDb, COLLECTIONS } from '../src/models/database';
import { hasOneHourLunch } from '../src/config/constants';
import { recalculateDay } from '../src/services/day-recalc';

const APPLY = process.argv.includes('--apply');
const DATES = (process.argv.find(a => a.startsWith('--dates='))?.slice('--dates='.length) ?? '2026-12-14').split(',');
const COMPUTED = new Set(['normal', 'late', 'overtime']);
const LABEL: Record<string, string> = { normal: 'Normal', late: 'Atraso', overtime: 'Hora extra' };

const toMin = (t: string | null) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : null);
const fmtDiff = (d: number | null) => (d == null ? '-' : `${d > 0 ? '+' : ''}${d}`);
const fmtClass = (c: string | null) => (c == null ? '-' : LABEL[c] ?? c);

async function main() {
  if (process.env.SLACK_BOT_TOKEN) throw new Error('Rode com SLACK_BOT_TOKEN= vazio — recusado');
  for (const d of DATES) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d < '2026-12-14') throw new Error(`Data inválida para esta regra: ${d}`);
  }
  console.log(APPLY ? '*** GRAVANDO no Firestore (sem notificações) ***' : '*** TESTE — nada é gravado (use --apply para gravar) ***');

  const employees = await queries.getAllEmployees();
  let toChange = 0, changed = 0;

  for (const date of DATES) {
    const people = employees.filter(e => hasOneHourLunch(e, date)).sort((a, b) => a.leader_id - b.leader_id || a.name.localeCompare(b.name));
    const records = await queries.getDailyRecordsByDate(date);
    const byEmp = new Map(records.map(r => [r.employee_id, r]));
    console.log(`\n=== ${date}: ${people.length} pessoas com almoço de 1h ===`);

    const pendingChanges: { recordId: number; line: string }[] = [];
    for (const e of people) {
      const who = `${e.id} ${e.name} (líder ${e.leader_id})`;
      const r = byEmp.get(e.id);
      if (!r) { console.log(`  ${who}: sem registro${e.no_punch_required ? ' (não bate ponto)' : ''}`); continue; }

      const punches = [r.punch_1, r.punch_2, r.punch_3, r.punch_4].map(p => p ?? '--').join(' ');
      const p2 = toMin(r.punch_2), p3 = toMin(r.punch_3);
      const lunch = p2 != null && p3 != null ? `almoço ${p3 - p2} min` : 'almoço -';
      const before = `${r.total_worked_minutes ?? '-'} min, ${fmtDiff(r.difference_minutes)}, ${fmtClass(r.classification)}`;

      const old = r.classification ?? null;
      if (old && !COMPUTED.has(old)) { console.log(`  ${who}: ${punches} | ${lunch} | fica (${fmtClass(old)})`); continue; }

      const calc = await recalculateDay({ punch1: r.punch_1, punch2: r.punch_2, punch3: r.punch_3, punch4: r.punch_4 }, date, e);
      if (!calc.classification || !COMPUTED.has(calc.classification)) {
        console.log(`  ${who}: ${punches} | ${lunch} | fica (${before}; recálculo dá ${fmtClass(calc.classification)})`);
        continue;
      }
      const after = `${calc.totalWorkedMinutes ?? '-'} min, ${fmtDiff(calc.differenceMinutes)}, ${fmtClass(calc.classification)}`;
      const same = calc.classification === old
        && calc.totalWorkedMinutes === (r.total_worked_minutes ?? null)
        && calc.differenceMinutes === (r.difference_minutes ?? null);
      if (same) { console.log(`  ${who}: ${punches} | ${lunch} | igual (${before})`); continue; }

      const line = `  ${who}: ${punches} | ${lunch} | ${before}  →  ${after}${r.alert_sent ? ' | alerta já enviado' : ''}`;
      console.log(line);
      pendingChanges.push({ recordId: r.id, line });
      toChange++;
      if (APPLY) {
        await queries.updateDailyRecordPunches(
          r.id, r.punch_1, r.punch_2, r.punch_3, r.punch_4,
          calc.totalWorkedMinutes, calc.differenceMinutes, calc.classification
        );
        changed++;
      }
    }

    // Justificativas já mandadas para esses registros (pelo alerta de atraso / hora extra)
    const ids = pendingChanges.map(c => c.recordId);
    for (let i = 0; i < ids.length; i += 30) {
      const snap = await getDb().collection(COLLECTIONS.JUSTIFICATIONS).where('daily_record_id', 'in', ids.slice(i, i + 30)).get();
      for (const doc of snap.docs) {
        const j = doc.data();
        console.log(`  justificativa ${j.id} do registro ${j.daily_record_id}: ${j.type} / ${j.reason} — ${j.status}`);
      }
    }
  }

  console.log(`\n${APPLY ? `Gravados: ${changed}` : `Mudariam: ${toChange}`} registro(s).`);
  process.exit(0);
}

main().catch(e => { console.error(e); process.exit(1); });
