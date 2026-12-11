import 'dotenv/config';
import * as XLSX from 'xlsx';
import path from 'path';
import { getDb } from '../src/models/database';

// SOMENTE LEITURA — os 5 nomes do lote de férias de dez/2026 que o sync não achou no app:
// estavam no lote de novembro? foram removidos do app (EMPLOYEE_DELETED)? existe alguém com nome parecido?
const NAMES = ['EDIVALDO DA CRUZ', 'YASMIM DA ROCHA BEZERRA BARBOSA', 'RAQUELE FRANGOSO DA SILVA', 'THALYS GOMES DOS SANTOS', 'JULIANA FRANCINE MARQUES DA SILVA'];
const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

function sheetNames(file: string): Map<string, any[]> {
  const wb = XLSX.readFile(path.resolve(__dirname, '..', '..', file));
  const rows: any[][] = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: null });
  return new Map(rows.slice(1).filter(r => r[0]).map(r => [norm(String(r[0])), r]));
}

async function main() {
  const nov = sheetNames('Programacao_de_Ferias_Consolidada3.xlsx');
  const dez = sheetNames('Programacao_de_Ferias_Consolidada4.xlsx');
  const db = getDb();
  const employees = (await db.collection('employees').get()).docs.map(d => d.data() as any);
  const deleted = (await db.collection('audit_log').where('action', '==', 'EMPLOYEE_DELETED').get()).docs.map(d => d.data() as any);

  for (const name of NAMES) {
    const n = norm(name);
    const first = n.split(' ')[0];
    const rowDez = dez.get(n);
    console.log(`\n== ${name}`);
    console.log(`   dez: ${rowDez ? `vencto ${rowDez[1]} | limite ${rowDez[2]} | dir/goz/rest ${rowDez[3]}/${rowDez[4]}/${rowDez[5]} | ${rowDez[6]}` : '—'}`);
    console.log(`   no lote de novembro: ${nov.has(n) ? 'sim' : 'não'}`);
    const similar = employees.filter(e => norm(e.name).split(' ')[0] === first);
    console.log(`   no app com o mesmo primeiro nome: ${similar.map(e => `${e.id} ${e.name}`).join('; ') || 'ninguém'}`);
    const del = deleted.filter(a => norm(String(a.details ?? '')).includes(first));
    for (const a of del) console.log(`   removido do app: ${a.created_at} | emp ${a.entity_id} | ${String(a.details).slice(0, 160)}`);
  }
  process.exit(0);
}

main().catch(e => { console.error(e); process.exit(1); });
