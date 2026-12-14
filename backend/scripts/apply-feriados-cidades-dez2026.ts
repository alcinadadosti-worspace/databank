import 'dotenv/config';
import { existsSync, writeFileSync } from 'fs';
import { getDb } from '../src/models/database';
import {
  cityOptionsFor, employeeCity, getsMunicipalHolidays, resolveUnitName, setEmployeeCity, logAudit,
  type Employee, type Holiday,
} from '../src/models/queries';
import { isCity } from '../src/config/constants';
// Listas de cidades (as mesmas que a prévia local simula)
import { HOLIDAY_CITIES, NEW_HOLIDAYS, PEOPLE_CITY } from './feriados-cidades-dez2026-data';

// Escala 5x2 / feriados municipais por cidade (dez/2026).
// Sem --apply: só mostra o plano e quem ganha/perde cada feriado municipal (nada é gravado).
// Com --apply, nesta ordem:
//   1) cidade das pessoas de equipes com duas cidades / sem unidade (cadastro, no Firestore);
//   2) feriados pela API de produção — passa pela validação, grava a auditoria e limpa o
//      cache do servidor (gravando direto no Firestore o servidor seguiria com as listas antigas).
// Só grava com o código novo no ar: no código antigo, um municipal sem lista vira feriado de TODOS.

const API = 'https://databank-07t8.onrender.com';
const APPLY = process.argv.includes('--apply');
const BACKUP = '../feriados_cidades_backup_2026-12-11.json';

async function api<T = any>(path: string, init?: { method: string; body: unknown }): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method: init?.method ?? 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: init ? JSON.stringify(init.body) : undefined,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${init?.method ?? 'GET'} ${path} → ${res.status} ${JSON.stringify(body)}`);
  return body as T;
}

const ddmm = (date: string) => date.slice(5).split('-').reverse().join('/');

async function main() {
  const db = getDb();

  // 0) O código novo está no ar? (a rota do calendário só existe nele)
  let deployed = false;
  try {
    const cal = await api('/api/folgas/calendar/12?from=2026-12-01&to=2026-12-31');
    deployed = !!cal && typeof cal === 'object' && 'rules' in cal && 'team' in cal;
  } catch { deployed = false; }
  console.log(`Código novo em produção: ${deployed ? 'SIM' : 'NÃO'}\n`);

  const [holSnap, empSnap] = await Promise.all([db.collection('holidays').get(), db.collection('employees').get()]);
  const holidays = holSnap.docs.map(d => d.data() as Holiday);
  const employees = empSnap.docs.map(d => d.data() as Employee);
  const byId = new Map(employees.map(e => [e.id, e]));
  const docIdOk = new Map(empSnap.docs.map(d => [Number(d.data().id), d.id === String(d.data().id)]));
  const problems: string[] = [];

  // 1) Cidades das pessoas
  console.log('=== 1) Cidade no cadastro ===');
  for (const [idStr, city] of Object.entries(PEOPLE_CITY)) {
    const e = byId.get(Number(idStr));
    if (!e) { problems.push(`pessoa ${idStr} não existe`); continue; }
    if (!docIdOk.get(e.id)) problems.push(`${e.name}: id do documento ≠ ${e.id}`);
    const options = cityOptionsFor(e);
    if (!isCity(city) || (options.length > 0 && !(options as readonly string[]).includes(city))) {
      problems.push(`${e.name}: ${city} não é cidade de ${resolveUnitName(e)}`);
    }
    const state = e.city === city ? '= já está' : `${e.city ?? '(nenhuma)'} →`;
    console.log(`  ${e.id} ${e.name} — ${resolveUnitName(e) ?? 'sem unidade'}: ${state} ${city}`);
  }

  // 2) Feriados
  console.log('\n=== 2) Feriados ===');
  for (const n of NEW_HOLIDAYS) {
    const same = holidays.filter(h => h.date === n.date || (h.recurring && h.date.slice(5) === n.date.slice(5)));
    console.log(`  NOVO ${ddmm(n.date)}/${n.date.slice(0, 4)} ${n.name} (${n.type}, todos)${same.length ? ` — JÁ EXISTE: ${same.map(h => `#${h.id} ${h.name}`).join(', ')}` : ''}`);
  }
  const cityAfter = (e: Employee) => employeeCity({ ...e, city: PEOPLE_CITY[e.id] ?? e.city });
  for (const [idStr, cities] of Object.entries(HOLIDAY_CITIES)) {
    const h = holidays.find(x => x.id === Number(idStr));
    if (!h) { problems.push(`feriado #${idStr} não existe`); continue; }
    if (h.type !== 'municipal') problems.push(`feriado #${idStr} não é municipal`);
    if (!cities.every(isCity)) problems.push(`feriado #${idStr}: cidade inválida`);
    const list = new Set<number>(h.employee_ids ?? []);
    const covered = new Set(employees
      .filter(e => getsMunicipalHolidays(e) && cities.includes(cityAfter(e) ?? ''))
      .map(e => e.id));
    const label = (id: number) => `${byId.get(id)!.name} (${resolveUnitName(byId.get(id)!) ?? 'sem unidade'})`;
    const loses = [...list].filter(id => byId.has(id) && !covered.has(id));
    const gains = [...covered].filter(id => !list.has(id));
    console.log(`\n  #${h.id} ${ddmm(h.date)} ${h.name} → ${cities.join(', ')}`);
    console.log(`    hoje: lista de ${list.size} (${[...list].filter(id => !byId.has(id)).length} já removidos) · depois: ${covered.size} pela cidade`);
    if (loses.length) console.log(`    deixa de ter (${loses.length}): ${loses.map(label).join('; ')}`);
    if (gains.length) console.log(`    passa a ter (${gains.length}): ${gains.map(label).join('; ')}`);
  }

  if (problems.length) {
    console.error(`\nPROBLEMAS (nada gravado):\n  ${problems.join('\n  ')}`);
    process.exit(1);
  }
  if (!APPLY) {
    console.log('\nSIMULAÇÃO: nada foi gravado. Para gravar: --apply (só com o código novo no ar)');
    process.exit(0);
  }
  if (!deployed) {
    console.error('\nABORTADO: o código novo ainda não está em produção.');
    process.exit(1);
  }
  if (existsSync(BACKUP)) {
    console.error(`\nABORTADO: ${BACKUP} já existe (já rodou?). Confira antes de rodar de novo.`);
    process.exit(1);
  }
  writeFileSync(BACKUP, JSON.stringify({
    holidays,
    people: Object.keys(PEOPLE_CITY).map(id => ({ id: Number(id), city: byId.get(Number(id))?.city ?? null })),
  }, null, 2));
  console.log(`\nBackup: ${BACKUP}`);

  for (const [idStr, city] of Object.entries(PEOPLE_CITY)) {
    const e = byId.get(Number(idStr))!;
    if (e.city === city) continue;
    await setEmployeeCity(e.id, city as Parameters<typeof setEmployeeCity>[1]);
    await logAudit('EMPLOYEE_CITY_UPDATED', 'employee', e.id,
      `${e.name}: cidade ${e.city ?? '(nenhuma)'} → ${city} (feriados por cidade, dez/2026)`);
    console.log(`  cidade gravada: ${e.name} → ${city}`);
  }
  for (const n of NEW_HOLIDAYS) {
    const same = holidays.some(h => h.date === n.date || (h.recurring && h.date.slice(5) === n.date.slice(5)));
    if (same) { console.log(`  já existia: ${n.name}`); continue; }
    const r = await api<{ id: number }>('/api/holidays', { method: 'POST', body: n });
    console.log(`  feriado criado: #${r.id} ${n.name}`);
  }
  for (const [idStr, cities] of Object.entries(HOLIDAY_CITIES)) {
    const h = holidays.find(x => x.id === Number(idStr))!;
    await api(`/api/holidays/${h.id}`, {
      method: 'PUT',
      body: { date: h.date, name: h.name, type: 'municipal', recurring: h.recurring, cities },
    });
    console.log(`  feriado #${h.id} ${h.name} → ${cities.join(', ')}`);
  }

  // Conferência pela API
  const after = await api<{ holidays: Holiday[] }>('/api/holidays');
  for (const [idStr, cities] of Object.entries(HOLIDAY_CITIES)) {
    const h = after.holidays.find(x => x.id === Number(idStr));
    const ok = h && JSON.stringify(h.cities) === JSON.stringify(cities) && !(h.employee_ids?.length);
    console.log(`  conferido #${idStr}: ${ok ? 'OK' : 'DIVERGENTE'}`);
  }
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
