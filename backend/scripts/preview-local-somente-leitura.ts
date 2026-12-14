// PRÉVIA LOCAL SOMENTE LEITURA — para ver as telas novas antes do deploy.
// O .env local aponta para a produção (Firestore, Slack, Sólides), então este servidor:
//   - NÃO usa src/index.ts: sem agendador (sync/lembretes/checagens), sem sync ao iniciar
//     e sem o bot do Slack (Socket Mode dividiria os cliques dos gestores com o Render);
//   - zera os tokens do Slack antes de carregar qualquer módulo;
//   - recusa toda gravação (POST/PUT/DELETE), menos os dois logins, que só geram o token;
//   - recusa abrir arquivo de atestado (esse GET grava "visualizado" na auditoria).
// Feriados municipais: no banco ainda valem pelas listas de nomes; depois do deploy o
// apply-feriados-cidades-dez2026.ts troca por cidades. A prévia já mostra como vai ficar:
// ao LER feriados e colaboradores, aplica as mesmas listas, só na memória (gravar nessas
// coleções dá erro). Para ver o banco como está hoje: --sem-cidades
// Uso: npx tsx scripts/preview-local-somente-leitura.ts  (porta 3001; frontend: npm run dev)
import 'dotenv/config';
import { HOLIDAY_CITIES, PEOPLE_CITY } from './feriados-cidades-dez2026-data';

process.env.SLACK_BOT_TOKEN = '';
process.env.SLACK_APP_TOKEN = '';
process.env.SLACK_SIGNING_SECRET = '';

const PORT = 3001;
const FRONTEND = 'http://localhost:3000';
const LOGIN_PATHS = new Set(['/api/leaders/auth', '/api/leaders/auth-admin']);
const SIMULATE_CITIES = !process.argv.includes('--sem-cidades');

// ─── Simulação das cidades (só na memória) ─────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Data = Record<string, any> | undefined;
type Transform = (docId: string, data: Data) => Data;

const QUERY_METHODS = new Set(['where', 'orderBy', 'limit', 'limitToLast', 'offset', 'select', 'startAt', 'startAfter', 'endAt', 'endBefore']);
const WRITE_METHODS = new Set(['set', 'update', 'delete', 'create', 'add']);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function fakeDoc(doc: any, t: Transform) {
  const data = doc.exists === false ? undefined : t(doc.id, doc.data());
  return {
    id: doc.id, ref: doc.ref, exists: doc.exists !== false,
    createTime: doc.createTime, updateTime: doc.updateTime, readTime: doc.readTime,
    data: () => data,
    get: (field: string) => data?.[field],
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function fakeSnapshot(snap: any, t: Transform) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const docs = snap.docs.map((d: any) => fakeDoc(d, t));
  return {
    docs, empty: snap.empty, size: snap.size, readTime: snap.readTime, query: snap.query,
    forEach: (cb: (d: ReturnType<typeof fakeDoc>) => void) => docs.forEach(cb),
  };
}

/** Coleção/consulta/documento que transforma o que lê e recusa gravar */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function wrapRef(target: any, t: Transform, name: string): any {
  return new Proxy(target, {
    get(obj, prop) {
      if (prop === 'get') {
        return async (...args: unknown[]) => {
          const res = await obj.get(...args);
          return Array.isArray(res?.docs) ? fakeSnapshot(res, t) : fakeDoc(res, t);
        };
      }
      if (prop === 'doc') return (...args: unknown[]) => wrapRef(obj.doc(...args), t, name);
      if (typeof prop === 'string' && QUERY_METHODS.has(prop)) {
        return (...args: unknown[]) => wrapRef(obj[prop](...args), t, name);
      }
      if (typeof prop === 'string' && WRITE_METHODS.has(prop)) {
        return () => { throw new Error(`Prévia local: gravação em ${name} bloqueada`); };
      }
      const value = obj[prop];
      return typeof value === 'function' ? value.bind(obj) : value;
    },
  });
}

/** Feriados municipais por cidade e cidade das pessoas, como ficam depois do script de dados */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function simulateCities(db: any, collections: { HOLIDAYS: string; EMPLOYEES: string }) {
  const transforms: Record<string, Transform> = {
    [collections.HOLIDAYS]: (docId, data) => {
      const cities = HOLIDAY_CITIES[Number(data?.id ?? docId)];
      return cities ? { ...data, cities, employee_ids: [] } : data;
    },
    [collections.EMPLOYEES]: (docId, data) => {
      const city = PEOPLE_CITY[Number(data?.id ?? docId)];
      return city ? { ...data, city } : data;
    },
  };
  const original = db.collection.bind(db);
  db.collection = (name: string) => {
    const ref = original(name);
    return transforms[name] ? wrapRef(ref, transforms[name], name) : ref;
  };
}

async function main() {
  // Importados só agora, depois de zerar o Slack (config/env lê o ambiente ao carregar)
  const { default: express } = await import('express');
  const { default: cors } = await import('cors');
  const { getDb, COLLECTIONS } = await import('../src/models/database');
  const { authAdmin } = await import('../src/middleware/auth');
  const routes = {
    auth: (await import('../src/routes/auth')).default,
    employees: (await import('../src/routes/employees')).default,
    leaders: (await import('../src/routes/leaders')).default,
    records: (await import('../src/routes/records')).default,
    justifications: (await import('../src/routes/justifications')).default,
    punchAdjustments: (await import('../src/routes/punch-adjustments')).default,
    admin: (await import('../src/routes/admin')).default,
    holidays: (await import('../src/routes/holidays')).default,
    reports: (await import('../src/routes/reports')).default,
    vacations: (await import('../src/routes/vacations')).default,
    vacationSchedules: (await import('../src/routes/vacation-schedules')).default,
    folgas: (await import('../src/routes/folgas')).default,
    medicalCertificates: (await import('../src/routes/medical-certificates')).default,
  };

  const db = getDb();
  if (SIMULATE_CITIES) simulateCities(db, COLLECTIONS);
  const app = express();
  app.use(cors({ origin: FRONTEND, credentials: true }));
  app.use(express.json());

  // Trava de somente leitura
  app.use((req, res, next) => {
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    const readThatWrites = /^\/api\/medical-certificates\/[^/]+\/file/.test(req.path);
    const isLogin = req.method === 'POST' && LOGIN_PATHS.has(req.path);
    if ((isRead && !readThatWrites) || isLogin) {
      next();
      return;
    }
    console.log(`[prévia] BLOQUEADO ${req.method} ${req.originalUrl}`);
    res.status(403).json({ error: 'Prévia local (somente leitura): nada é gravado aqui' });
  });

  app.use('/api/auth', routes.auth);
  app.use('/api/employees', routes.employees);
  app.use('/api/leaders', routes.leaders);
  app.use('/api/records', routes.records);
  app.use('/api/justifications', routes.justifications);
  app.use('/api/punch-adjustments', routes.punchAdjustments);
  app.use('/api/admin', authAdmin, routes.admin);
  app.use('/api/holidays', routes.holidays);
  app.use('/api/reports', routes.reports);
  app.use('/api/vacations', routes.vacations);
  app.use('/api/vacation-schedules', routes.vacationSchedules);
  app.use('/api/folgas', routes.folgas);
  app.use('/api/medical-certificates', routes.medicalCertificates);
  app.get('/api/health', (_req, res) => { res.json({ status: 'ok', preview: 'somente leitura' }); });

  app.listen(PORT, () => {
    console.log(`[prévia] API local SOMENTE LEITURA em http://localhost:${PORT} (sem agendador, sem Slack)`);
    console.log(SIMULATE_CITIES
      ? '[prévia] Feriados municipais por CIDADE: simulados como ficam depois do script de dados (nada é gravado)'
      : '[prévia] Feriados municipais pelas listas de nomes do banco (como está hoje)');
  });
}

main().catch(err => {
  console.error('[prévia] falhou ao iniciar:', err);
  process.exit(1);
});
