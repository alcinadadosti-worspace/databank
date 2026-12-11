import 'dotenv/config';
// SOMENTE LEITURA (só Sólides, sem Firestore): o relógio da Matriz (00014003750359373) perdeu batidas no
// descarregamento de 10/12? Procura buracos no NSR de 05/12 a 10/12 e mostra as 4 pessoas com 09/12 incompleto.
const TOKEN = process.env.SOLIDES_API_TOKEN!;
const DEVICE = '00014003750359373';
const brt = (ms: number) => new Date(ms - 3 * 3600e3).toISOString().slice(5, 16).replace('T', ' ');
async function day(date: string) {
  const [y, m, d] = date.split('-').map(Number);
  const start = Date.UTC(y, m - 1, d, 3, 0, 0), end = Date.UTC(y, m - 1, d, 23, 59, 59) + 3 * 3600e3;
  const out: any[] = [];
  for (const status of ['APPROVED', 'PENDING']) {
    let page = 0, total = 1;
    while (page < total) {
      const u = new URL('https://apis.tangerino.com.br/punch/');
      u.searchParams.set('startDate', String(start)); u.searchParams.set('endDate', String(end));
      u.searchParams.set('page', String(page)); u.searchParams.set('size', '500'); u.searchParams.set('status', status);
      const j: any = await (await fetch(u, { headers: { Authorization: TOKEN, Accept: 'application/json' } })).json();
      total = j.totalPages || 1; out.push(...(j.content || [])); page++;
    }
  }
  return out;
}
async function main() {
  const marks: { nsr: number; t: number; who: string; date: string }[] = [];
  const all: any[] = [];
  for (const date of ['2026-12-05', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10']) {
    const ps = await day(date);
    all.push(...ps);
    for (const p of ps) {
      if (String(p.devicedId) !== DEVICE) continue;
      if (p.dateIn && p.nsrIn != null) marks.push({ nsr: Number(p.nsrIn), t: p.dateIn, who: p.employeeName, date });
      if (p.dateOut && p.nsrOut != null) marks.push({ nsr: Number(p.nsrOut), t: p.dateOut, who: p.employeeName, date });
    }
  }
  const uniq = [...new Map(marks.map(m => [m.nsr, m])).values()].sort((a, b) => a.nsr - b.nsr);
  console.log(`Relógio ${DEVICE}: ${uniq.length} marcações com NSR, de ${uniq[0]?.nsr} (${brt(uniq[0]?.t)}) a ${uniq.at(-1)?.nsr} (${brt(uniq.at(-1)!.t)})`);
  let gaps = 0;
  for (let i = 1; i < uniq.length; i++) {
    const a = uniq[i - 1], b = uniq[i];
    if (b.nsr - a.nsr > 1) {
      gaps += b.nsr - a.nsr - 1;
      console.log(`  buraco: NSR ${a.nsr + 1}..${b.nsr - 1} (${b.nsr - a.nsr - 1}) entre ${brt(a.t)} ${a.who} e ${brt(b.t)} ${b.who}`);
    }
  }
  console.log(`Total de NSR faltando: ${gaps}`);
  const names = ['Ludmylla', 'Luciano Torres', 'Crislaine', 'Sabrina'];
  console.log('\nAs 4 com 09/12 incompleto (todos os pares de 07 a 10/12):');
  for (const n of names) {
    for (const p of all.filter(p => String(p.employeeName ?? '').includes(n) && p.date >= '2026-12-07').sort((a, b) => a.dateIn - b.dateIn))
      console.log(`  ${String(p.employeeName).slice(0, 28).padEnd(28)} ${p.date} in ${p.dateIn ? brt(p.dateIn) : '-'} (nsr ${p.nsrIn ?? '-'}) out ${p.dateOut ? brt(p.dateOut) : '-'} (nsr ${p.nsrOut ?? '-'}) ${p.devicedId ?? p.plataform} ${p.status}`);
  }
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
