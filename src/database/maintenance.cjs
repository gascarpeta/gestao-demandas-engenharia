// Manutenção leve do PostgreSQL acionada pelo coordenador.
const { performance } = require("node:perf_hooks");
const { insertEvents } = require("./monitor.cjs");

// Tabelas do sistema que podem ser verificadas e intervalo entre as manutenções.
const tables = ["demands", "companies", "employees", "app_state", "operation_events", "monitor_minutes", "demand_notes", "demand_movements"];
const cooldownMs = 5 * 60 * 1000;

class MaintenanceError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

// Mede o tempo de uma consulta simples de teste ao banco.
async function probe(db) {
  const started = performance.now();
  await db.query("SELECT 1");
  return Math.round(performance.now() - started);
}

// Atualiza as informações usadas pelo banco para escolher consultas eficientes.
async function refreshStatistics(db, schema, table) {
  const target = `"${schema}"."${table}"`;
  try {
    await db.query("BEGIN");
    await db.query("SET LOCAL lock_timeout = '250ms'");
    await db.query("SET LOCAL statement_timeout = '1500ms'");
    // Evita esperar por outra manutenção. As consultas e gravações da equipe podem continuar.
    await db.query(`LOCK TABLE ${target} IN SHARE UPDATE EXCLUSIVE MODE NOWAIT`);
    await db.query(`ANALYZE (SKIP_LOCKED) ${target}`);
    await db.query("COMMIT");
    return "updated";
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    if (["55P03", "57014", "42501"].includes(error.code)) return "deferred";
    throw error;
  }
}

// Verifica a carga, evita manutenção simultânea e confere o que precisa ser atualizado.
async function maintain(repository, actor) {
  if (repository.pool.waitingCount > 0 || repository.pool.totalCount - repository.pool.idleCount >= 9) {
    throw new MaintenanceError("Há conexões ocupadas. Aguarde a redução da carga e tente novamente.", 409);
  }
  const db = await repository.pool.connect();
  const started = performance.now();
  const lockKey = "engenharia-maintenance:" + repository.schema;
  let locked = false, releaseError;
  try {
    const lock = await db.query("SELECT pg_try_advisory_lock(hashtext($1)) AS acquired", [lockKey]);
    locked = lock.rows[0].acquired;
    if (!locked) throw new MaintenanceError("Já existe uma manutenção em andamento.", 409);
    const latest = await db.query(`SELECT occurred_at FROM operation_events
      WHERE operation='maintenance' AND kind='operation' ORDER BY occurred_at DESC LIMIT 1`);
    if (latest.rowCount && Date.now() - new Date(latest.rows[0].occurred_at).getTime() < cooldownMs) {
      throw new MaintenanceError("Uma manutenção foi executada há menos de 5 minutos. Aguarde antes de repetir.", 429);
    }
    const beforeMs = await probe(db);
    const autovacuum = (await db.query("SHOW autovacuum")).rows[0].autovacuum === "on";
    const version = Number((await db.query("SHOW server_version_num")).rows[0].server_version_num);
    const privilege = version >= 170000 ? "has_table_privilege(s.relid, 'MAINTAIN')" :
      "(pg_has_role(c.relowner, 'USAGE') OR pg_has_role((SELECT datdba FROM pg_database WHERE datname=current_database()), 'USAGE'))";
    const { rows } = await db.query(`SELECT s.relname, s.n_live_tup, s.n_dead_tup, s.n_mod_since_analyze, s.last_analyze, s.last_autoanalyze,
      ${privilege} AS can_maintain FROM pg_stat_user_tables s JOIN pg_class c ON c.oid=s.relid
      WHERE s.schemaname=$1 AND s.relname=ANY($2::text[])`, [repository.schema, tables]);
    const stats = new Map(rows.map(row => [row.relname, row]));
    const checked = [];
    for (const table of tables) {
      const row = stats.get(table);
      if (!row) { checked.push({ table, status: "deferred" }); continue; }
      const live = Number(row.n_live_tup), changes = Number(row.n_mod_since_analyze);
      const stale = (!row.last_analyze && !row.last_autoanalyze && (live > 0 || changes > 0)) || changes >= Math.max(50, Math.ceil(live * .1));
      let status = "current";
      if (stale) status = !row.can_maintain || performance.now() - started >= 6000 ? "deferred" : await refreshStatistics(db, repository.schema, table);
      checked.push({ table, status, live, changes, dead: Number(row.n_dead_tup) });
    }
    const afterMs = await probe(db);
    const updated = checked.filter(row => row.status === "updated").length;
    const deferred = checked.filter(row => row.status === "deferred").length;
    const durationMs = Math.round(performance.now() - started);
    const reason = `${updated} tabela(s) com estatísticas atualizadas; ${deferred} adiada(s). Conexão: ${beforeMs} ms → ${afterMs} ms.`;
    await insertEvents(db, [{ occurred_at: new Date().toISOString(), actor, operation: "maintenance", demand_id: null,
      kind: "operation", status: 200, duration_ms: durationMs, reason }]);
    return { checked, updated, deferred, beforeMs, afterMs, durationMs, autovacuum };
  } finally {
    if (locked) {
      try { await db.query("SELECT pg_advisory_unlock(hashtext($1))", [lockKey]); }
      catch (error) { releaseError = error; }
    }
    db.release(releaseError);
  }
}

module.exports = { maintain, MaintenanceError };
