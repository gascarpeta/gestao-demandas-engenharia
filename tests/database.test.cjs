const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { Pool } = require("pg");
const { PostgresRepository } = require("../src/database/repository.cjs");
const { migrateSchema } = require("../src/database/migrate.cjs");
const { seed } = require("../src/backend/seed.cjs");

function temporaryRepository(t, options = {}) {
  const schema = "test_" + randomUUID().replace(/-/g, "");
  const repository = new PostgresRepository({ schema, ...options });
  t.after(async () => {
    await repository.close();
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    try { await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); }
    finally { await pool.end(); }
  });
  return repository;
}

test("o PostgreSQL impõe a integridade referencial, os domínios, as datas e a unicidade de demandas abertas", async t => {
  const repository = temporaryRepository(t, { autoMigrate: true });
  const initial = await repository.initialize();
  const db = repository.pool;
  const invalid = async (sql, code) => assert.rejects(db.query(sql), error => code === error.code);
  await invalid("UPDATE demands SET status='banana' WHERE id=1", "23514");
  await invalid("UPDATE demands SET priority='urgente' WHERE id=1", "23514");
  await invalid("UPDATE demands SET level='N9' WHERE id=1", "23514");
  await invalid("UPDATE demands SET responsible_id=999999 WHERE id=1", "23503");
  await invalid("UPDATE demands SET level='N3' WHERE id=1", "23503");
  await invalid("UPDATE demands SET cnpj='99999999999999' WHERE id=1", "23503");
  await invalid("UPDATE demands SET due='ontem' WHERE id=1", "22007");
  await invalid("UPDATE companies SET name='' WHERE cnpj=(SELECT cnpj FROM demands WHERE id=1)", "23514");
  await invalid("UPDATE demands SET cnpj=NULL WHERE id=1", "23502");
  await invalid("UPDATE demands SET search_text='forjado' WHERE id=1", "428C9");
  await invalid("UPDATE demands SET extra=extra||'{\"done\":\"ontem\"}'::jsonb WHERE id=1", "23514");
  await invalid(`INSERT INTO demands (cnpj,service,level,priority,status,due,responsible_id,opened_by_id)
    SELECT cnpj,'  Demanda 1  ',level,priority,status,due,responsible_id,opened_by_id FROM demands WHERE id=1`, "23505");
  await invalid("UPDATE demand_notes SET body='alterada' WHERE demand_id=1", "55000");
  await invalid("DELETE FROM demand_notes WHERE demand_id=1", "55000");
  await invalid("UPDATE demands SET extra=extra||'{\"completions\":[]}'::jsonb WHERE id=1", "23514");
  await invalid("INSERT INTO demand_movements(demand_id,event_type,ordinal,occurred_on) VALUES(1,'banana',1,current_date)", "23514");
  await invalid("INSERT INTO demand_movements(demand_id,event_type,ordinal,occurred_on,responsible_id) VALUES(1,'completion',1,current_date,999999)", "23503");
  await invalid("INSERT INTO demand_movements(demand_id,event_type,ordinal,occurred_on) VALUES(1,'reschedule',1,current_date)", "23514");
  await db.query("INSERT INTO demand_movements(demand_id,event_type,ordinal,occurred_on,responsible_id) SELECT id,'completion',1,current_date,responsible_id FROM demands WHERE id=1");
  await invalid("UPDATE demand_movements SET occurred_on=current_date-1 WHERE demand_id=1", "55000");
  await invalid("DELETE FROM demand_movements WHERE demand_id=1", "55000");
  const inserted = await db.query(`INSERT INTO demand_notes (demand_id,ordinal,author_id,kind,occurred_at,body)
    SELECT 1,2,responsible_id,'note',now(),'Anotação SQL de teste' FROM demands WHERE id=1 RETURNING id`);
  assert.equal(inserted.rowCount, 1);
  const after = await repository.snapshot();
  assert.ok(after.revision > initial.revision);
  assert.equal(after.state.demands.find(d => d.id === 1).notas.at(-1).text, "Anotação SQL de teste");
  const beforeRename = await db.query("SELECT responsible_id FROM demands WHERE id=1");
  await db.query("UPDATE employees SET name='Funcionário renomeado' WHERE id=$1", [beforeRename.rows[0].responsible_id]);
  assert.equal((await repository.snapshot()).state.demands.find(d => d.id === 1).resp, "Funcionário renomeado");
  assert.deepEqual((await db.query("SELECT responsible_id FROM demands WHERE id=1")).rows, beforeRename.rows);
  // Uma sessão administrativa pode usar nomes qualificados sem mudar seu search_path.
  const direct = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const table = repository.schema + ".demands";
    const validClosed = await direct.query(`INSERT INTO ${table}(cnpj,service,level,priority,status,due,responsible_id,opened_by_id)
      SELECT cnpj,service,level,priority,'Concluída',due,responsible_id,opened_by_id FROM ${table} WHERE id=1 RETURNING id`);
    assert.ok(validClosed.rows[0].id > 2000);
    assert.ok((await repository.snapshot()).state.demands.some(d => d.id === validClosed.rows[0].id));
  } finally { await direct.end(); }
  const oldRevision = (await repository.demandDetail(1, null)).data.revision;
  const company = (await repository.snapshot()).state.clients.find(c => c.cnpj === initial.state.demands.find(d => d.id === 1).cnpj);
  await db.query("UPDATE companies SET name='CONEXÃO ÁGIL' WHERE cnpj=(SELECT cnpj FROM demands WHERE id=1)");
  assert.equal((await repository.demandDetail(1, null)).data.razao, "CONEXÃO ÁGIL");
  assert.equal((await repository.demandDetail(1, null)).data.revision, oldRevision + 1);
  assert.equal((await repository.snapshot()).state.clients.find(c => c.cnpj === company.cnpj).revision, company.revision + 1);
  await db.query("UPDATE demands SET link='https://example.invalid/externo' WHERE id=1");
  assert.equal((await repository.demandDetail(1, null)).data.revision, oldRevision + 2);
  const portal = await repository.portal({ query: "conexao agil", page: 0 });
  assert.ok(portal.rows.some(record => record.id === 1 && record.razao === "CONEXÃO ÁGIL"));
  assert.equal((await db.query("SELECT search_normalize('ÇÃÉÚÑ') AS result")).rows[0].result, "caeun");
});

async function createLegacy(repository, duplicate = false) {
  const db = await repository.pool.connect();
  const state = seed();
  const first = structuredClone(state.demands[0]);
  first.notas.push("Anotação histórica original");
  first.completions = [{ date: "2026-11-17", resp: first.resp, by: first.resp },
    { date: "2026-11-18", resp: "Funcionário histórico", by: "Coordenador anterior" }];
  first.reschedules = [{ from: "2026-11-17", to: "2026-11-25", by: first.resp, on: "2026-11-17",
    at: "2026-11-17T13:00:00.000Z", resp: first.resp, kind: "follow-up" }];
  first.razao += " (grafia legada)";
  const second = structuredClone(duplicate ? first : state.demands[1]);
  second.id = 2;
  try {
    await db.query("BEGIN");
    await db.query(`CREATE SCHEMA "${repository.schema}"`);
    if (!(await db.query("SELECT 1 FROM pg_extension WHERE extname='pg_trgm'")).rowCount) {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('engenharia-extension:pg_trgm'))");
      await db.query("CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public");
    }
    await db.query(readFileSync(join(__dirname, "../src/database/migrations/001_initial.sql"), "utf8"));
    for (const [position, [name, employee]] of Object.entries(state.staff).entries()) {
      await db.query("INSERT INTO employees(name,position,data) VALUES($1,$2,$3)", [name, position, JSON.stringify(employee)]);
    }
    await db.query("INSERT INTO companies(cnpj,data) VALUES($1,$2)", [state.clients[0].cnpj, JSON.stringify(state.clients[0])]);
    for (const [position, demand] of [first, second].entries()) {
      await db.query("INSERT INTO demands(id,position,data,search_text,cnpj_search) VALUES($1,$2,$3,'', '')",
        [demand.id, position, JSON.stringify(demand)]);
    }
    await db.query("INSERT INTO app_state(id,revision,next_id,catalog) VALUES(1,7,3000,$1)", [JSON.stringify(state.catalog)]);
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK"); throw error;
  } finally { db.release(); }
  return { first, second };
}

test("migração versionada preserva dados existentes e pode ser executada novamente sem alterar a base", async t => {
  const repository = temporaryRepository(t);
  const legacy = await createLegacy(repository);
  const applied = await migrateSchema(repository.pool, repository.schema);
  assert.deepEqual(applied, ["001_initial.sql", "002_relational.sql", "003_metadata_checks.sql", "004_qualified_integrity.sql", "005_note_revisions.sql", "006_company_registry.sql", "007_demand_movements.sql", "008_company_name_revision.sql", "009_company_revision.sql"]);
  const restored = await repository.initialize();
  assert.equal(restored.revision, 7);
  assert.equal(restored.state.nextId, 3000);
  assert.equal(restored.state.demands.length, 2);
  assert.equal(restored.state.clients.length, 1);
  const record = restored.state.demands.find(d => d.id === legacy.first.id);
  assert.equal(record.cnpj, legacy.first.cnpj);
  assert.equal(record.resp, legacy.first.resp);
  assert.equal(record.ag, legacy.first.ag);
  assert.deepEqual(record.notas, legacy.first.notas);
  assert.deepEqual(record.completions, legacy.first.completions);
  assert.deepEqual(record.reschedules, legacy.first.reschedules);
  assert.equal(record.company_name_at_migration, legacy.first.razao);
  assert.notEqual(record.razao, legacy.first.razao);
  assert.equal((await repository.pool.query("SELECT count(*)::int AS count FROM companies")).rows[0].count, 2);
  assert.deepEqual(await migrateSchema(repository.pool, repository.schema), []);
  assert.deepEqual(await repository.readFresh(), restored);
});

test("uma migração inválida é revertida sem arquivar ou eliminar duplicatas legadas", async t => {
  const repository = temporaryRepository(t);
  await createLegacy(repository, true);
  await assert.rejects(migrateSchema(repository.pool, repository.schema), error => error.code === "23505");
  assert.equal((await repository.pool.query("SELECT count(*)::int AS count FROM demands")).rows[0].count, 2);
  assert.equal((await repository.pool.query("SELECT count(*)::int AS count FROM demands WHERE data->>'st'='Em andamento'")).rows[0].count, 2);
  await assert.rejects(repository.initialize(), /Banco sem migrações/);
});

test("anotações com revisão explícita concorrem por demanda, sem sobrescrever históricos", async t => {
  const repository = temporaryRepository(t, { autoMigrate: true });
  await repository.initialize();
  const replica = new PostgresRepository({ schema: repository.schema });
  await replica.initialize();
  t.after(() => replica.close());
  const countFullLoads = repo => {
    let count = 0;
    const load = repo.load.bind(repo);
    repo.load = (...args) => { count++; return load(...args); };
    return () => count;
  };
  const localLoads = countFullLoads(repository);
  const replicaLoads = countFullLoads(replica);
  const [first, second] = (await repository.snapshot()).state.demands;
  const save = (demand, text) => repository.addNote({ id: demand.id, actor: demand.resp, note: text, expectedRevision: demand.revision });
  const independent = await Promise.all([save(first, "Anotação A"), save(second, "Anotação B")]);
  assert.equal(new Set(independent.map(result => result.revision)).size, 2);
  const current = (await repository.snapshot()).state.demands.find(d => d.id === first.id);
  const sameTask = await Promise.allSettled([save(current, "Concorrente 1"), save(current, "Concorrente 2")]);
  assert.equal(sameTask.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(sameTask.find(result => result.status === "rejected").reason.name, "DemandRevisionConflict");
  const after = await repository.snapshot();
  assert.equal(after.state.demands.find(d => d.id === first.id).notas.length, first.notas.length + 2);
  assert.equal(after.state.demands.find(d => d.id === second.id).notas.at(-1).text, "Anotação B");
  assert.deepEqual(await replica.snapshot(), after);
  assert.equal(localLoads(), 0);
  assert.equal(replicaLoads(), 0);
  await repository.pool.query("UPDATE demands SET priority='Baixa' WHERE id=$1", [first.id]);
  assert.equal((await replica.snapshot()).state.demands.find(d => d.id === first.id).pri, "Baixa");
  assert.equal(replicaLoads(), 1);
});
