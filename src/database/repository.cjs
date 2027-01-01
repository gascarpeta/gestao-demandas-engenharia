const { Pool } = require("pg");
const { isDeepStrictEqual } = require("node:util");
const { seed } = require("../backend/seed.cjs");
const { insertEvents } = require("./monitor.cjs");
const { migrateSchema, assertMigrations } = require("./migrate.cjs");
const { DemandRevisionConflict, checkRecordRevision } = require("../domain/model.js");

const normalize = value => String(value ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
const json = value => JSON.stringify(value);
const summary = d => ({ id: d.id, serv: d.serv, razao: d.razao, cnpj: d.cnpj, nivel: d.nivel, resp: d.resp, pri: d.pri, ag: d.ag, st: d.st });
const extra = (value, fields) => Object.fromEntries(Object.entries(value).filter(([key]) => !fields.includes(key)));
const noteJson = `CASE WHEN n.legacy_text THEN to_jsonb(n.body) ELSE n.extra||jsonb_strip_nulls(jsonb_build_object(
  'author',coalesce(a.name,n.author_label),'kind',n.kind,'at',to_char(n.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'text',n.body)) END`;
const movementJson = `m.metadata || jsonb_strip_nulls(CASE WHEN m.event_type='completion' THEN
  jsonb_build_object('date',m.occurred_on::text,'resp',coalesce(mr.name,m.responsible_label,''),'by',coalesce(ma.name,m.actor_label))
  ELSE jsonb_build_object('on',m.occurred_on::text,'resp',coalesce(mr.name,m.responsible_label),'by',coalesce(ma.name,m.actor_label),
    'from',coalesce(m.previous_due::text,''),'to',m.next_due::text,
    'at',to_char(m.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'kind',CASE WHEN m.follow_up THEN 'follow-up' END,'note',m.note) END)`;
const movementProjection = `SELECT m.demand_id,
  jsonb_agg(${movementJson} ORDER BY m.ordinal) FILTER (WHERE m.event_type='completion') AS completions,
  jsonb_agg(${movementJson} ORDER BY m.ordinal) FILTER (WHERE m.event_type='reschedule') AS reschedules
  FROM demand_movements m LEFT JOIN employees mr ON mr.id=m.responsible_id LEFT JOIN employees ma ON ma.id=m.actor_id`;
const demandJson = `d.extra||jsonb_strip_nulls(jsonb_build_object('id',d.id,'razao',c.name,'cnpj',company_display(d.cnpj),
  'serv',d.service,'nivel',d.level,'pri',d.priority,'st',d.status,'ag',coalesce(d.due::text,''),'done',d.completed_on::text,
  'resp',coalesce(r.name,''),'n1',o.name,'link',d.link,'revision',d.revision,'notas',coalesce(n.history,'[]'::jsonb),
  'completions',movements.completions,'reschedules',movements.reschedules))`;

// A lista e o detalhe usam a mesma política, sem depender do dia exibido na agenda.
const demandVisibility = `actor AS MATERIALIZED (SELECT id,level FROM employees WHERE name=$2),
  visible AS (
    SELECT d.id FROM demands d WHERE $2::text IS NULL OR EXISTS (SELECT 1 FROM actor WHERE level='C')
    UNION
    SELECT d.id FROM demands d CROSS JOIN actor u
      WHERE d.opened_by_id=u.id OR d.responsible_id=u.id OR d.level=u.level
    UNION
    SELECT d.id FROM actor u CROSS JOIN companies c JOIN demands d ON d.cnpj=c.cnpj
      WHERE u.level='N1' AND c.has_prospect
    UNION
    SELECT d.id FROM actor u JOIN employees e ON e.level=u.level
      JOIN demand_movements m ON m.responsible_id=e.id AND m.event_type='completion'
      JOIN demands d ON d.id=m.demand_id
    UNION
    SELECT d.id FROM (
      SELECT DISTINCT related.cnpj FROM actor u JOIN demands related ON related.responsible_id=u.id
      WHERE u.level IN ('N2','N3') AND related.status='Em andamento'
    ) tracked JOIN demands d ON d.cnpj=tracked.cnpj WHERE d.status='Em andamento'
  )`;

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}

function changed(before, after, key) {
  if (before === after) return [];
  const previous = new Map(before.map(item => [item[key], item]));
  return after.filter(item => previous.get(item[key]) !== item);
}

async function upsertEmployees(db, staff) {
  const records = Object.entries(staff).map(([name, data]) => ({
    name, level: data.level, category: data.category, shift: data.shift, extra: extra(data, ["level", "category", "shift"])
  }));
  if (!records.length) return;
  await db.query(`INSERT INTO employees (name,level,category,shift,extra)
    SELECT name,level,category,shift,extra FROM jsonb_to_recordset($1::jsonb)
      AS r(name text,level text,category text,shift text,extra jsonb)
    ON CONFLICT (name) DO UPDATE SET level=EXCLUDED.level,category=EXCLUDED.category,shift=EXCLUDED.shift,extra=EXCLUDED.extra`,
    [json(records)]);
}

async function upsertCompanies(db, records) {
  if (!records.length) return;
  const rows = records.map(c => ({ cnpj: c.cnpj, name: c.razao, owner: c.n1, next: c.prox || "", last: c.feita || "",
    extra: extra(c, ["cnpj", "razao", "n1", "prox", "feita", "revision"]) }));
  await validateEmployees(db, rows.map(row => ({ name: row.owner, level: "N1" })));
  await db.query(`INSERT INTO companies (cnpj,name,has_prospect,prospect_owner_id,next_prospect,last_prospect,extra)
    SELECT company_key(r.cnpj),r.name,true,e.id,nullif(r.next,'')::date,nullif(r.last,'')::date,r.extra
    FROM jsonb_to_recordset($1::jsonb) AS r(cnpj text,name text,owner text,next text,last text,extra jsonb)
    JOIN employees e ON e.name=r.owner
    ON CONFLICT (cnpj) DO UPDATE SET name=EXCLUDED.name,has_prospect=true,prospect_owner_id=EXCLUDED.prospect_owner_id,
      next_prospect=EXCLUDED.next_prospect,last_prospect=EXCLUDED.last_prospect,extra=EXCLUDED.extra`, [json(rows)]);
}

async function validateEmployees(db, references) {
  const names = [...new Set(references.map(reference => reference.name))];
  const { rows } = await db.query("SELECT name,level FROM employees WHERE name=ANY($1::text[])", [names]);
  const levels = new Map(rows.map(employee => [employee.name, employee.level]));
  for (const { name, level } of references) {
    if (!levels.has(name)) throw new Error("Funcionário não cadastrado: " + (name || "(vazio)") + ".");
    if (level && levels.get(name) !== level) throw new Error("Funcionário " + name + " não pertence ao nível " + level + ".");
  }
}

const companyKey = value => value.toUpperCase().replace(/[./-]/g, "");

function demandRow(d) {
  return { id: d.id, cnpj: d.cnpj, name: d.razao, service: d.serv, level: d.nivel, priority: d.pri,
    status: d.st, due: d.ag || "", done: d.done || "", responsible: d.resp || "", opened_by: d.n1,
    opened_at: d.notas?.find(note => note?.kind === "opened" && note.at)?.at || "",
    link: d.link || "", revision: d.revision || 0,
    extra: extra(d, ["id", "cnpj", "razao", "serv", "nivel", "pri", "st", "ag", "done", "resp", "n1", "notas", "link", "revision", "completions", "reschedules"]) };
}

async function appendMovements(db, records, before) {
  const old = new Map(before.map(demand => [demand.id, demand]));
  const rows = [];
  for (const demand of records) {
    for (const [field, type] of [["completions", "completion"], ["reschedules", "reschedule"]]) {
      const previous = old.get(demand.id)?.[field] || [];
      const events = demand[field] || [];
      if (events.length < previous.length || previous.some((event, index) => !isDeepStrictEqual(event, events[index]))) {
        throw new Error("O histórico de movimentações não pode ser alterado ou removido.");
      }
      for (let index = previous.length; index < events.length; index++) {
        const event = events[index];
        rows.push({ demand_id: demand.id, event_type: type, ordinal: index + 1, occurred_on: event.date || event.on,
          responsible: event.resp || null, actor: event.by || null, previous_due: event.from || null,
          next_due: event.to || null, recorded_at: event.at || null, follow_up: event.kind === "follow-up", note: event.note || null,
          metadata: extra(event, ["date", "on", "resp", "by", "from", "to", "at", "kind", "note"]) });
      }
    }
  }
  if (!rows.length) return;
  await validateEmployees(db, rows.flatMap(row => [row.responsible, row.actor].filter(Boolean).map(name => ({ name }))));
  await db.query(`INSERT INTO demand_movements
    (demand_id,event_type,ordinal,occurred_on,responsible_id,actor_id,previous_due,next_due,recorded_at,follow_up,note,metadata)
    SELECT m.demand_id,m.event_type,m.ordinal,m.occurred_on,r.id,a.id,m.previous_due,m.next_due,m.recorded_at,m.follow_up,m.note,m.metadata
    FROM jsonb_to_recordset($1::jsonb) AS m(demand_id integer,event_type text,ordinal integer,occurred_on date,responsible text,
      actor text,previous_due date,next_due date,recorded_at timestamptz,follow_up boolean,note text,metadata jsonb)
    LEFT JOIN employees r ON r.name=m.responsible LEFT JOIN employees a ON a.name=m.actor`, [json(rows)]);
}

async function appendNotes(db, records, before) {
  const old = new Map(before.map(d => [d.id, d.notas || []]));
  const inserts = [];
  for (const demand of records) {
    const previous = old.get(demand.id) || [];
    const notes = demand.notas || [];
    if (notes.length < previous.length || previous.some((note, index) => !isDeepStrictEqual(note, notes[index]))) {
      throw new Error("O histórico de anotações não pode ser alterado ou removido.");
    }
    for (let index = previous.length; index < notes.length; index++) {
      const note = notes[index];
      const legacy = typeof note === "string";
      inserts.push({ demand_id: demand.id, ordinal: index + 1, author: legacy ? null : note.author,
        kind: legacy ? null : note.kind, at: legacy ? null : note.at, body: legacy ? note : note.text, legacy,
        extra: legacy ? {} : extra(note, ["author", "kind", "at", "text"]) });
    }
  }
  if (!inserts.length) return;
  await db.query(`INSERT INTO demand_notes (demand_id,ordinal,author_id,author_label,kind,occurred_at,body,legacy_text,extra)
    SELECT r.demand_id,r.ordinal,e.id,CASE WHEN e.id IS NULL THEN r.author END,r.kind,nullif(r.at,'')::timestamptz,r.body,r.legacy,r.extra
    FROM jsonb_to_recordset($1::jsonb) AS r(demand_id integer,ordinal integer,author text,kind text,at text,body text,legacy boolean,extra jsonb)
    LEFT JOIN employees e ON e.name=r.author ORDER BY r.demand_id,r.ordinal`, [json(inserts)]);
}

async function upsertDemands(db, records, before = []) {
  if (!records.length) return;
  const rows = records.map(demandRow);
  await validateEmployees(db, rows.flatMap(row => [
    { name: row.opened_by }, ...(row.responsible ? [{ name: row.responsible, level: row.level }] : [])
  ]));
  // Uma demanda pode ser aberta para uma empresa que ainda não participa da prospecção.
  await db.query(`INSERT INTO companies (cnpj,name)
    SELECT DISTINCT ON (company_key(cnpj)) company_key(cnpj),name FROM jsonb_to_recordset($1::jsonb) AS r(cnpj text,name text,id integer)
    ORDER BY company_key(cnpj),id DESC ON CONFLICT (cnpj) DO NOTHING`, [json(rows)]);
  const previous = new Map(before.map(demand => [demand.id, demand]));
  const renamed = new Map();
  for (const row of rows) {
    const old = previous.get(row.id);
    if (old && companyKey(old.cnpj) === companyKey(row.cnpj) && old.razao !== row.name) {
      renamed.set(companyKey(row.cnpj), row.name);
    }
  }
  for (const [cnpj, name] of renamed) {
    await db.query("UPDATE companies SET name=$2 WHERE cnpj=$1 AND name<>$2", [cnpj, name]);
  }
  // Libera a chave única ao concluir uma tarefa antes de reabrir outra do mesmo serviço.
  for (const group of [rows.filter(d => d.status !== "Em andamento"), rows.filter(d => d.status === "Em andamento")]) {
    if (!group.length) continue;
    await db.query(`INSERT INTO demands (id,cnpj,service,level,priority,status,due,completed_on,
        responsible_id,opened_by_id,opened_at,link,revision,extra)
      SELECT r.id,company_key(r.cnpj),r.service,r.level,r.priority,r.status,nullif(r.due,'')::date,nullif(r.done,'')::date,
        e.id,o.id,
        nullif(r.opened_at,'')::timestamptz,r.link,r.revision,r.extra
      FROM jsonb_to_recordset($1::jsonb) AS r(id integer,cnpj text,name text,service text,level text,priority text,status text,
        due text,done text,responsible text,opened_by text,opened_at text,link text,revision integer,extra jsonb)
      LEFT JOIN employees e ON e.name=r.responsible JOIN employees o ON o.name=r.opened_by
      ON CONFLICT (id) DO UPDATE SET cnpj=EXCLUDED.cnpj,service=EXCLUDED.service,
        level=EXCLUDED.level,priority=EXCLUDED.priority,status=EXCLUDED.status,due=EXCLUDED.due,completed_on=EXCLUDED.completed_on,
        responsible_id=EXCLUDED.responsible_id,opened_by_id=EXCLUDED.opened_by_id,opened_at=EXCLUDED.opened_at,
        link=EXCLUDED.link,revision=EXCLUDED.revision,extra=EXCLUDED.extra`, [json(group)]);
  }
  await appendNotes(db, records, before);
  await appendMovements(db, records, before);
}

class PostgresRepository {
  constructor({ schema = process.env.PGSCHEMA || "engineering", initialState = seed, initialRevision = 0,
    requireEmpty = false, connectionString = process.env.DATABASE_URL, autoMigrate = false, readOnly = false, poolSize = 10 } = {}) {
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema)) throw new Error("Schema PostgreSQL inválido.");
    this.schema = schema;
    this.initialState = initialState;
    this.initialRevision = initialRevision;
    this.requireEmpty = requireEmpty;
    this.autoMigrate = autoMigrate;
    this.readOnly = readOnly;
    this.pool = new Pool({ connectionString, options: `-c search_path=${schema},public`, max: poolSize,
      connectionTimeoutMillis: 5000, statement_timeout: 15000, application_name: "engenharia-demandas" });
    this.pool.on("error", error => console.error("Conexão PostgreSQL interrompida", error.code || error.name));
  }

  async initialize() {
    if (this.readOnly) {
      await assertMigrations(this.pool);
      return this.snapshot();
    }
    if (this.autoMigrate) await migrateSchema(this.pool, this.schema);
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["engenharia-schema:" + this.schema]);
      await assertMigrations(db);
      const result = await db.query("SELECT revision FROM app_state WHERE id=1");
      if (result.rowCount && this.requireEmpty) throw new Error("O destino já contém dados. Use um schema novo para a migração.");
      if (!result.rowCount) {
        await db.query("SELECT set_config('engineering.managed_write','on',true)");
        const state = await this.initialState();
        await upsertEmployees(db, state.staff);
        await upsertCompanies(db, state.clients);
        await upsertDemands(db, state.demands);
        const maximum = state.demands.reduce((max, d) => Math.max(max, d.id), Math.max(state.nextId - 1, 0));
        await db.query("SELECT setval(pg_get_serial_sequence('demands','id'),$1,$2)", [Math.max(1, maximum), maximum > 0]);
        await db.query("INSERT INTO app_state (id,revision,catalog,last_distribution) VALUES (1,$1,$2,$3)",
          [this.initialRevision, state.catalog, state.lastDistribution ?? null]);
      }
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally { db.release(); }
    return this.snapshot();
  }

  async load(db, meta) {
    const staff = await db.query(`SELECT name,extra||jsonb_build_object('level',level,'category',category,'shift',shift) AS data FROM employees ORDER BY id`);
    const companies = await db.query(`SELECT c.extra||jsonb_build_object('razao',c.name,'cnpj',company_display(c.cnpj),'n1',e.name,
      'prox',coalesce(c.next_prospect::text,''),'feita',coalesce(c.last_prospect::text,''),'revision',c.revision) AS data
      FROM companies c JOIN employees e ON e.id=c.prospect_owner_id WHERE c.has_prospect ORDER BY c.cnpj`);
    const demands = await db.query(`WITH notes AS (
      SELECT n.demand_id,jsonb_agg(${noteJson}
      ORDER BY n.ordinal) AS history FROM demand_notes n LEFT JOIN employees a ON a.id=n.author_id GROUP BY n.demand_id
      ), movements AS (${movementProjection} GROUP BY m.demand_id)
      SELECT ${demandJson} AS data
      FROM demands d JOIN companies c ON c.cnpj=d.cnpj LEFT JOIN employees r ON r.id=d.responsible_id JOIN employees o ON o.id=d.opened_by_id
      LEFT JOIN notes n ON n.demand_id=d.id LEFT JOIN movements ON movements.demand_id=d.id
      ORDER BY d.opened_at DESC NULLS LAST,d.id`);
    const { rows: [sequence] } = await db.query("SELECT last_value::integer,is_called FROM demands_id_seq");
    return { revision: meta.revision, state: { nextId: sequence.last_value + Number(sequence.is_called), catalog: meta.catalog,
      ...(meta.last_distribution ? { lastDistribution: meta.last_distribution } : {}),
      staff: Object.fromEntries(staff.rows.map(row => [row.name, row.data])), clients: companies.rows.map(row => row.data),
      demands: demands.rows.map(row => row.data) } };
  }

  remember(value) {
    freeze(value.state);
    if (!this.cache || this.cache.revision <= value.revision) this.cache = value;
    return this.cache;
  }

  applyNoteChanges(base, revision, changes) {
    if (!base || changes.length !== revision - base.revision) return null;
    const demands = base.state.demands.slice();
    const positions = new Map(demands.map((demand, index) => [demand.id, index]));
    for (const [index, change] of changes.entries()) {
      const position = positions.get(change.demand_id);
      const demand = demands[position];
      if (change.state_revision !== base.revision + index + 1 || !demand ||
          change.demand_revision !== demand.revision + 1 || change.ordinal !== demand.notas.length + 1) return null;
      demands[position] = { ...demand, revision: change.demand_revision, notas: [...demand.notas, change.note] };
    }
    return { revision, state: { ...base.state, demands } };
  }

  async loadCurrent(db, meta) {
    const base = this.cache;
    if (base?.revision === meta.revision) return base;
    if (base && meta.revision > base.revision && meta.revision - base.revision <= 500) {
      const { rows } = await db.query(`SELECT event.state_revision,event.demand_revision,n.demand_id,n.ordinal,
        ${noteJson} AS note FROM operation_events event JOIN demand_notes n ON n.id=event.note_id
        LEFT JOIN employees a ON a.id=n.author_id
        WHERE event.state_revision>$1 AND event.state_revision<=$2 ORDER BY event.state_revision`, [base.revision, meta.revision]);
      const updated = this.applyNoteChanges(base, meta.revision, rows);
      if (updated) return updated;
    }
    return this.load(db, meta);
  }

  async snapshot() {
    if (this.cache?.revision === await this.revision()) return this.cache;
    if (this.loading) return this.loading;
    this.loading = this.readFresh().finally(() => { this.loading = null; });
    return this.loading;
  }

  async revision() {
    return (await this.pool.query("SELECT revision FROM app_state WHERE id=1")).rows[0].revision;
  }

  async profileLevel(name) {
    return (await this.pool.query("SELECT level FROM employees WHERE name=$1", [name])).rows[0]?.level;
  }

  async visibleDemandIds(principal, revision) {
    const { rows: [result] } = await this.pool.query(`WITH ${demandVisibility} SELECT revision,
      CASE WHEN revision=$1 THEN ARRAY(SELECT id FROM visible) END AS ids
      FROM app_state WHERE id=1`, [revision, principal ?? null]);
    return result.ids;
  }

  async demandDetail(id, principal) {
    if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647) return null;
    // O portal continua listando metadados. As anotações e o link exigem autorização no banco.
    const { rows } = await this.pool.query(`WITH ${demandVisibility},
      selected AS (SELECT d.*, EXISTS (SELECT 1 FROM visible WHERE id=d.id) AS allowed
        FROM demands d WHERE d.id=$1)
      SELECT d.allowed,CASE WHEN d.allowed THEN ${demandJson} END AS data
      FROM selected d JOIN companies c ON c.cnpj=d.cnpj LEFT JOIN employees r ON r.id=d.responsible_id JOIN employees o ON o.id=d.opened_by_id
      LEFT JOIN LATERAL (SELECT jsonb_agg(${noteJson} ORDER BY n.ordinal) AS history
        FROM demand_notes n LEFT JOIN employees a ON a.id=n.author_id WHERE d.allowed AND n.demand_id=d.id) n ON true
      LEFT JOIN LATERAL (${movementProjection} WHERE d.allowed AND m.demand_id=d.id GROUP BY m.demand_id) movements ON true`,
      [id, principal ?? null]);
    return rows[0] || null;
  }

  async readFresh() {
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const { rows: [meta] } = await db.query("SELECT * FROM app_state WHERE id=1");
      const result = await this.loadCurrent(db, meta);
      await db.query("COMMIT");
      return this.remember(result);
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally { db.release(); }
  }

  async mutate(apply, { allocateDemandId = false } = {}) {
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["engenharia-write:" + this.schema]);
      await db.query("SELECT set_config('engineering.managed_write','on',true)");
      const { rows: [locked] } = await db.query("SELECT revision FROM app_state WHERE id=1 FOR UPDATE");
      let base = this.cache?.revision === locked.revision ? this.cache :
        this.remember(await this.loadCurrent(db, (await db.query("SELECT * FROM app_state WHERE id=1")).rows[0]));
      if (allocateDemandId) {
        const { rows: [allocated] } = await db.query("SELECT nextval(pg_get_serial_sequence('demands','id'))::integer AS id");
        base = { ...base, state: freeze({ ...base.state, nextId: allocated.id }) };
      }
      const { result, state, audit } = apply(base);
      if (!state) {
        await db.query("COMMIT");
        return { result, revision: base.revision };
      }
      if (state.staff !== base.state.staff) await upsertEmployees(db, state.staff);
      const companies = changed(base.state.clients, state.clients, "cnpj");
      const demands = changed(base.state.demands, state.demands, "id");
      await upsertCompanies(db, companies);
      await upsertDemands(db, demands, base.state.demands);
      let committedState = state;
      const keys = [...new Set([...companies, ...demands].map(record => companyKey(record.cnpj)))];
      if (keys.length) {
        const { rows } = await db.query(`SELECT c.cnpj,c.name,c.revision AS company_revision,d.id,d.revision FROM companies c
          LEFT JOIN demands d ON d.cnpj=c.cnpj WHERE c.cnpj=ANY($1::text[])`, [keys]);
        const names = new Map(rows.map(company => [company.cnpj, company.name]));
        const companyRevisions = new Map(rows.map(company => [company.cnpj, company.company_revision]));
        const revisions = new Map(rows.filter(row => row.id !== null).map(row => [row.id, row.revision]));
        const canonical = (record, isDemand = false) => {
          const name = names.get(companyKey(record.cnpj));
          const revision = isDemand ? revisions.get(record.id) : companyRevisions.get(companyKey(record.cnpj));
          if ((!name || name === record.razao) && (revision === undefined || revision === record.revision)) return record;
          return { ...record, ...(name ? { razao: name } : {}), ...(revision !== undefined ? { revision } : {}) };
        };
        committedState = { ...state, clients: state.clients.map(record => canonical(record)), demands: state.demands.map(record => canonical(record, true)) };
      }
      const revision = base.revision + 1;
      await db.query("UPDATE app_state SET revision=$1,last_distribution=$2 WHERE id=1",
        [revision, state.lastDistribution ?? null]);
      if (audit) await insertEvents(db, [audit]);
      await db.query("COMMIT");
      this.remember({ revision, state: committedState });
      return { result, revision };
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally { db.release(); }
  }

  // Anotações com revisão explícita bloqueiam somente a demanda; o contador global é atualizado no final.
  async addNote({ id, actor, note, expectedRevision }) {
    const body = typeof note === "string" ? note.trim() : "";
    if (!body || body.length > 3000) throw new Error(body ? "A anotação deve ter até 3.000 caracteres." : "Escreva uma anotação.");
    if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647) throw new Error("Demanda inválida.");
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      // Operações de distribuição/edição em lote usam a trava exclusiva equivalente.
      await db.query("SELECT pg_advisory_xact_lock_shared(hashtext($1))", ["engenharia-write:" + this.schema]);
      await db.query("SELECT set_config('engineering.managed_write','on',true)");
      const { rows: [demand] } = await db.query(`SELECT d.revision,d.status,a.id AS actor_id,
        (a.level='C' OR (a.level IN ('N1','N2','N3') AND a.level=d.level AND d.responsible_id IS NOT NULL)) AS allowed
        FROM demands d JOIN employees a ON a.name=$2 WHERE d.id=$1 FOR UPDATE OF d`, [id, actor]);
      if (!demand?.allowed) throw new Error("Este perfil não pode executar essa ação.");
      if (expectedRevision === undefined) throw new Error("Informe uma revisão válida.");
      checkRecordRevision(demand, expectedRevision, "A demanda foi atualizada. Reabra o cartão para conferir a versão atual.");
      if (demand.status === "Arquivada") throw new DemandRevisionConflict("A demanda já está arquivada.");
      const { rows: [ordinal] } = await db.query("SELECT coalesce(max(ordinal),0)+1 AS value FROM demand_notes WHERE demand_id=$1", [id]);
      const { rows: [inserted] } = await db.query(`INSERT INTO demand_notes(demand_id,ordinal,author_id,kind,occurred_at,body)
        VALUES($1,$2,$3,'note',clock_timestamp(),$4) RETURNING id,occurred_at`, [id, ordinal.value, demand.actor_id, body]);
      await db.query("UPDATE demands SET revision=revision+1 WHERE id=$1", [id]);
      const { rows: [state] } = await db.query("UPDATE app_state SET revision=revision+1 WHERE id=1 RETURNING revision");
      await insertEvents(db, [{ occurred_at: new Date().toISOString(), actor, operation: "work:note", demand_id: id,
        kind: "operation", status: 200, duration_ms: null, reason: null, state_revision: state.revision,
        note_id: inserted.id, demand_revision: demand.revision + 1 }]);
      await db.query("COMMIT");
      const updated = this.applyNoteChanges(this.cache, state.revision, [{
        state_revision: state.revision, demand_id: id, demand_revision: demand.revision + 1, ordinal: ordinal.value,
        note: { at: inserted.occurred_at.toISOString(), kind: "note", text: body, author: actor }
      }]);
      if (updated) this.remember(updated);
      return { revision: state.revision };
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally { db.release(); }
  }

  async portal({ status, priority, before, from, owner, query, cnpj, page, exactId }) {
    const clauses = [], params = [];
    const parameter = value => { params.push(value); return `$${params.length}`; };
    if (status) clauses.push(`d.status=${parameter(status)}`);
    if (priority) clauses.push(`d.priority=${parameter(priority)}`);
    if (before) clauses.push(`d.due IS NOT NULL AND d.due<${parameter(before)}::date`);
    if (from) clauses.push(`(d.due IS NULL OR d.due>=${parameter(from)}::date)`);
    if (owner) clauses.push(`e.name=${parameter(owner)}`);
    if (exactId !== undefined) {
      if (!Number.isSafeInteger(exactId) || exactId < 1 || exactId > 2147483647) return { total: 0, page: 0, rows: [] };
      clauses.push(`d.id=${parameter(exactId)}`);
    }
    const pattern = value => "%" + value.replace(/[\\%_]/g, "\\$&") + "%";
    if (query) {
      const value = parameter(pattern(query));
      const matching = [`d.search_text LIKE ${value}`, `d.cnpj IN (SELECT cnpj FROM companies WHERE search_normalize(name) LIKE ${value})`,
        `d.responsible_id IN (SELECT id FROM employees WHERE search_normalize(name) LIKE ${value})`];
      if (cnpj) matching.push(`lower(d.cnpj) LIKE ${parameter(pattern(cnpj))}`);
      clauses.push(`(${matching.join(" OR ")})`);
    }
    const where = clauses.length ? "WHERE " + clauses.join(" AND ") : "";
    const requestedPage = parameter(Math.min(Math.max(0, page), 2147483647));
    const { rows } = await this.pool.query(`WITH count_rows AS (SELECT count(*)::integer AS total FROM demands d
      LEFT JOIN employees e ON e.id=d.responsible_id ${where}),
      selected_page AS (SELECT total,greatest(0,least((total-1)/50,${requestedPage}::integer)) AS page FROM count_rows)
      SELECT selected_page.total,selected_page.page,coalesce((SELECT jsonb_agg(record ORDER BY id DESC) FROM
        (SELECT d.id,jsonb_build_object('id',d.id,'serv',d.service,'razao',c.name,'cnpj',company_display(d.cnpj),
        'nivel',d.level,'resp',coalesce(e.name,''),'pri',d.priority,'ag',coalesce(d.due::text,''),'st',d.status) AS record
        FROM demands d JOIN companies c ON c.cnpj=d.cnpj LEFT JOIN employees e ON e.id=d.responsible_id ${where} ORDER BY d.id DESC LIMIT 50 OFFSET selected_page.page*50) selection),'[]'::jsonb) AS records
      FROM selected_page`, params);
    return { total: rows[0].total, page: rows[0].page, rows: rows[0].records.map(summary) };
  }

  close() { return this.pool.end(); }
}

module.exports = { PostgresRepository, normalize, summary };
