const { readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const { createHash } = require("node:crypto");
const { Pool } = require("pg");

const directory = join(__dirname, "migrations");
const migrations = readdirSync(directory).filter(name => /^\d{3}_[a-z_]+\.sql$/.test(name)).sort().map(name => {
  const sql = readFileSync(join(directory, name), "utf8");
  return { version: Number(name.slice(0, 3)), name, sql, checksum: createHash("sha256").update(sql).digest("hex") };
});

function identifier(value) {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(value)) throw new Error("Identificador PostgreSQL inválido.");
  return '"' + value + '"';
}

async function assertMigrations(db) {
  let applied;
  try { applied = (await db.query("SELECT version, name, checksum FROM schema_migrations ORDER BY version")).rows; }
  catch (error) {
    if (error.code === "42P01") throw new Error("Banco sem migrações. Execute npm run db:migrate com uma conta de migração.");
    throw error;
  }
  if (applied.length !== migrations.length || migrations.some((migration, index) =>
    Number(applied[index].version) !== migration.version || applied[index].name !== migration.name || applied[index].checksum !== migration.checksum)) {
    throw new Error("Versão ou checksum das migrações divergente. Execute a migração antes de iniciar a aplicação.");
  }
}

async function configureRuntimeRole(db, schema, role) {
  if (!role) return;
  const target = identifier(schema);
  const runtime = identifier(role);
  const { rows: [identity] } = await db.query("SELECT current_user AS owner, current_database() AS db, current_setting('server_version_num')::int AS version");
  if (identity.owner === role) throw new Error("A conta de migração deve ser diferente da conta da aplicação.");
  const owner = identifier(identity.owner);
  await db.query(`ALTER SCHEMA ${target} OWNER TO ${owner}`);
  const tables = await db.query("SELECT tablename FROM pg_tables WHERE schemaname=$1", [schema]);
  for (const { tablename } of tables.rows) {
    await db.query(`ALTER TABLE ${target}.${identifier(tablename)} OWNER TO ${owner}`);
  }
  await db.query(`REVOKE CREATE ON DATABASE ${identifier(identity.db)} FROM ${runtime}`);
  await db.query(`REVOKE CREATE ON SCHEMA ${target} FROM ${runtime}`);
  await db.query(`GRANT USAGE ON SCHEMA ${target} TO ${runtime}`);
  await db.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${target} FROM ${runtime}`);
  await db.query(`GRANT SELECT ON ALL TABLES IN SCHEMA ${target} TO ${runtime}`);
  await db.query(`GRANT INSERT, UPDATE ON employees,companies,demands,app_state,monitor_minutes TO ${runtime}`);
  await db.query(`GRANT INSERT ON operation_events,demand_notes TO ${runtime}`);
  await db.query(`GRANT INSERT (demand_id,event_type,ordinal,occurred_on,responsible_id,actor_id,previous_due,next_due,recorded_at,follow_up,note,metadata)
    ON demand_movements TO ${runtime}`);
  await db.query(`GRANT SELECT, USAGE ON ALL SEQUENCES IN SCHEMA ${target} TO ${runtime}`);
  // O primeiro carregamento pode importar IDs históricos e posicionar a sequência.
  await db.query(`GRANT UPDATE ON SEQUENCE demands_id_seq TO ${runtime}`);
  if (identity.version >= 170000) {
    await db.query(`GRANT MAINTAIN ON demands,companies,employees,app_state,operation_events,monitor_minutes,demand_notes,demand_movements TO ${runtime}`);
  }
}

async function migrateSchema(pool, schema, { runtimeRole } = {}) {
  const target = identifier(schema);
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["engenharia-schema:" + schema]);
    await db.query(`CREATE SCHEMA IF NOT EXISTS ${target}`);
    await db.query(`SET LOCAL search_path TO ${target}, public`);
    // A extensão é compartilhada por todos os schemas do banco.
    if (!(await db.query("SELECT 1 FROM pg_extension WHERE extname='pg_trgm'")).rowCount) {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('engenharia-extension:pg_trgm'))");
      await db.query("CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public");
    }
    await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version integer PRIMARY KEY, name text NOT NULL, checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now())`);
    const { rows } = await db.query("SELECT version,name,checksum FROM schema_migrations ORDER BY version");
    for (const [index, row] of rows.entries()) {
      const migration = migrations[index];
      if (!migration || migration.version !== row.version || migration.name !== row.name || migration.checksum !== row.checksum) {
        throw new Error("Histórico de migrações divergente. Confira a versão aplicada antes de prosseguir.");
      }
    }
    const applied = [];
    for (const migration of migrations.slice(rows.length)) {
      await db.query(migration.sql);
      await db.query("INSERT INTO schema_migrations(version,name,checksum) VALUES($1,$2,$3)", [migration.version, migration.name, migration.checksum]);
      applied.push(migration.name);
    }
    await assertMigrations(db);
    await configureRuntimeRole(db, schema, runtimeRole);
    await db.query("COMMIT");
    return applied;
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { db.release(); }
}

module.exports = { migrateSchema, assertMigrations };

if (require.main === module) {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000, statement_timeout: 0 });
  migrateSchema(pool, process.env.PGSCHEMA || "engineering", { runtimeRole: process.env.PG_RUNTIME_ROLE })
    .then(applied => console.log(applied.length ? "Migrações aplicadas: " + applied.join(", ") : "Banco atualizado."))
    .catch(error => { console.error("Migração interrompida:", error.code || "", error.message); process.exitCode = 1; })
    .finally(() => pool.end());
}
