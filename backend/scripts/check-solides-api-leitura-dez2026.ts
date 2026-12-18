/**
 * Só leitura: testa quais consultas (GET) da API da Sólides/Tangerino o token aceita.
 * Nunca envia POST/PUT/DELETE. Mostra só status e formato, sem dados pessoais.
 * Fora de propósito: GETs que disparam ação (ex.: /electronic-watch/integration/rhid/afd/sync, /test/launch).
 */
import 'dotenv/config';
import { getDb } from '../src/models/database';

const EMP = 'https://employer.tangerino.com.br', PUN = 'https://apis.tangerino.com.br/punch';
const ms = (d: string) => String(Date.parse(d + 'T03:00:00Z'));

async function get(label: string, base: string, path: string, params: Record<string, string> = {}, show?: (j: any) => unknown, headers: Record<string, string> = {}) {
  const url = new URL(base + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const r = await fetch(url, { method: 'GET', headers: { Authorization: process.env.SOLIDES_API_TOKEN!, Accept: 'application/json', ...headers } });
  const text = await r.text();
  let j: any = null; try { j = JSON.parse(text); } catch { /* not json */ }
  const list = Array.isArray(j) ? j : Array.isArray(j?.content) ? j.content : null;
  const first = list ? list[0] : j;
  const shape = first && typeof first === 'object' ? Object.keys(first).slice(0, 30).join(',') : text.slice(0, 160).replace(/\s+/g, ' ');
  console.log(`\n[${r.status}] ${label}  ${path}${list ? ` | itens ${list.length}${j?.totalElements != null ? ' de ' + j.totalElements : ''}` : ''}`);
  console.log('   campos:', r.ok ? shape : text.slice(0, 220).replace(/\s+/g, ' '));
  if (r.ok && show) { try { console.log('   ', JSON.stringify(show(j)).slice(0, 1500)); } catch (e) { console.log('   (erro ao resumir)', String(e)); } }
}

async function main() {
  const me = (await getDb().collection('employees').doc('83').get()).data()!; // cadastro do próprio usuário (Dados/TI)
  const id = String(me.solides_employee_id);
  const names = (l: any[]) => l.map(x => x.description ?? x.name).slice(0, 40);
  const L = (j: any) => (Array.isArray(j) ? j : j?.content ?? []);

  await get('Teste do token', EMP, '/test', {}, j => j);
  await get('Motivos de ajuste (v2)', EMP, '/v2/adjustments/reasons', {}, j => names(L(j)));
  await get('Motivos de ajuste', EMP, '/adjustment-reason/find-all', { size: '100' }, j => names(L(j)));
  await get('Justificativas de edição manual', PUN, '/manual-editing-justification-punch/', { size: '100' }, j => L(j).map((x: any) => `${x.id}:${x.description}${x.attachmentRequired ? ' (anexo)' : ''}${x.observationRequired ? ' (obs)' : ''}`));
  await get('Ajustes/afastamentos (todos)', EMP, '/adjustment/find-all', { size: '5', lastUpdate: ms('2026-12-01') }, j => L(j).map((x: any) => ({ motivo: x.adjustmentReason?.description, inicio: x.startDate, fim: x.endDate, status: x.status ?? x.adjustmentStatus })));
  await get('Ajustes de 1 colaborador (v2)', EMP, `/v2/adjustments/employees/${id}`, { startDate: ms('2026-01-01'), endDate: ms('2026-12-31') }, j => L(j).length);
  await get('Escalas de trabalho', EMP, '/work-schedule', { size: '100' }, j => names(L(j)));
  await get('Calendário de feriados', EMP, '/holiday-calendar/', { year: '2026' }, j => (Array.isArray(j) ? j : [j]).map((c: any) => ({ nome: c.name, feriados: c.holidays?.length })));
  await get('Gestores', EMP, '/manager/find-all', { size: '100' }, j => L(j).length);
  await get('Regras de ponto', EMP, '/punch-rule', {}, j => names(L(j)));
  await get('Locais de trabalho', EMP, '/workplace/find-all', { size: '100' }, j => names(L(j)));
  await get('Cadastro de 1 colaborador', EMP, '/employee/find', { tangerinoId: id }, j => Object.keys(j).length + ' campos');
  await get('Resumo de pontos', PUN, '/summary', { employeeId: id, startDateInMillis: ms('2026-12-14'), endDateInMillis: ms('2026-12-18'), size: '5' });
  await get('Jornada calculada', PUN, '/workData', { employeeId: id, startDateInMillis: ms('2026-12-14'), endDateInMillis: ms('2026-12-18') });
  await get('Atividade diária', PUN, '/daily-activity', { employeeId: id, startDate: ms('2026-12-14'), endDate: ms('2026-12-18'), punchList: 'true', adjustmentList: 'true' });
  await get('Fechamento', PUN, '/closure', { date: ms('2026-11-30') });
  for (const actorType of ['EMPLOYER', 'MANAGER']) {
    await get(`CORREÇÃO DE PONTO — o que pode ser feito (${actorType})`, PUN, `/v2/punch-corrections/employees/${id}/punches`,
      { actorName: 'Databank', actorType, startDate: '2026-12-14', endDate: '2026-12-17' },
      j => ({ fechamento: j.closingDate, dias: j.totalDays, exemplo: j.days?.slice(0, 2).map((d: any) => ({ date: d.date, pairs: d.pairs?.map((p: any) => ({ in: p.in, out: p.out, status: p.status, inAction: p.inAction, outAction: p.outAction })) })) }));
  }
}
main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
