// Registra desempenho, ocorrências e movimentações da aplicação.
const { performance, monitorEventLoopDelay } = require("node:perf_hooks");

// Faixas de tempo e limite de atenção para identificar respostas lentas.
const buckets = [50, 100, 250, 500, 1000];
const fields = ["requests", "successful", "technical_errors", "rejected", "slow", "duration_ms", "max_ms", "b50", "b100", "b250", "b500", "b1000", "b_over"];
const empty = () => Object.fromEntries(fields.map(field => [field, 0]));
const nowMinute = () => new Date(Math.floor(Date.now() / 60000) * 60000).toISOString();
const slowLimit = 500;

async function insertEvents(db, events) {
  if (!events.length) return;
  await db.query(`INSERT INTO operation_events (occurred_at,actor,operation,demand_id,kind,status,duration_ms,reason,state_revision,note_id,demand_revision)
    SELECT occurred_at,actor,operation,demand_id,kind,status,duration_ms,reason,state_revision,note_id,demand_revision
      FROM jsonb_to_recordset($1::jsonb) AS e(occurred_at timestamptz,actor text,operation text,demand_id integer,kind text,status integer,duration_ms integer,reason text,state_revision integer,note_id bigint,demand_revision integer)`,
  [JSON.stringify(events)]);
}

function merge(target, source) {
  for (const field of fields) target[field] = field === "max_ms" ? Math.max(target[field], source[field]) : target[field] + source[field];
}

function summary(data) {
  const result = empty();
  for (const row of data) merge(result, Object.fromEntries(fields.map(field => [field, Number(row[field] || 0)])));
  const limit = Math.ceil(result.requests * 0.95);
  let count = 0, p95 = null;
  for (const [index, field] of ["b50", "b100", "b250", "b500", "b1000", "b_over"].entries()) {
    count += result[field];
    if (limit && count >= limit) { p95 = buckets[index] || result.max_ms; break; }
  }
  return { requests: result.requests, successful: result.successful, technicalErrors: result.technical_errors,
    rejected: result.rejected, slow: result.slow, p95, maxMs: result.requests ? result.max_ms : null };
}

class Monitor {
  // Prepara a coleta de indicadores em intervalos de 10 segundos.
  constructor(pool) {
    this.pool = pool;
    this.minutes = new Map();
    this.events = [];
    this.dropped = 0;
    this.loop = monitorEventLoopDelay({ resolution: 20 });
    this.loop.enable();
    this.timer = setInterval(() => this.flush().catch(() => {}), 10000);
    this.timer.unref();
  }

  track(res, context) {
    const started = performance.now();
    res.once("finish", () => {
      try {
        const ms = Math.min(2147483647, Math.round(performance.now() - started));
        const status = res.statusCode;
        // A manutenção concluída é registrada à parte dos tempos de atendimento dos funcionários.
        if (context.operation === "maintenance" && status < 400) return;
        const minute = nowMinute();
        if (!this.minutes.has(minute)) this.minutes.set(minute, empty());
        const aggregate = this.minutes.get(minute);
        aggregate.requests++;
        if (status >= 200 && status < 400) aggregate.successful++;
        if (status >= 500) aggregate.technical_errors++;
        if (status >= 400 && status < 500) aggregate.rejected++;
        if (ms >= slowLimit) aggregate.slow++;
        aggregate.duration_ms += ms;
        aggregate.max_ms = Math.max(aggregate.max_ms, ms);
        const index = buckets.findIndex(value => ms <= value);
        aggregate[index < 0 ? "b_over" : "b" + buckets[index]]++;
        const actionFailure = context.operation && status >= 400 && status < 500;
        const kind = status >= 500 ? "technical" : status === 401 || status === 403 ? "denied" :
          actionFailure ? (status === 409 && !context.duplicate ? "conflict" : "validation") : ms >= slowLimit ? "slow" : null;
        if (kind) {
          if (this.events.length >= 2000) { this.events.shift(); this.dropped++; }
          this.events.push({ occurred_at: new Date().toISOString(), actor: context.actor, operation: context.operation || context.path,
            demand_id: context.demandId, kind, status, duration_ms: ms, reason: context.reason || null });
        }
        while (this.minutes.size > 180) { this.minutes.delete(this.minutes.keys().next().value); this.dropped++; }
      } catch (error) { console.error("Falha ao registrar métrica", error.name); }
    });
  }

  // Envia os registros acumulados ao banco em grupos para reduzir o esforço das gravações.
  async flush() {
    if (this.flushing) return this.flushing;
    if (!this.minutes.size && !this.events.length) return;
    const minutes = this.minutes, events = this.events;
    this.minutes = new Map(); this.events = [];
    this.flushing = this.persist(minutes, events).catch(error => {
      for (const [minute, data] of minutes) {
        if (!this.minutes.has(minute)) this.minutes.set(minute, empty());
        merge(this.minutes.get(minute), data);
      }
      this.events = [...events, ...this.events];
      if (this.events.length > 2000) { this.dropped += this.events.length - 2000; this.events = this.events.slice(-2000); }
      while (this.minutes.size > 180) { this.minutes.delete(this.minutes.keys().next().value); this.dropped++; }
      console.error("Monitoramento: gravação temporariamente indisponível", error.code || error.name);
      throw error;
    }).finally(() => { this.flushing = null; });
    return this.flushing;
  }

  // Armazena as métricas agregadas e as ocorrências sem interromper a rotina de trabalho.
  async persist(minutes, events) {
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      if (minutes.size) {
        const updates = fields.map(field => field === "max_ms" ? `max_ms=greatest(monitor_minutes.max_ms,EXCLUDED.max_ms)` : `${field}=monitor_minutes.${field}+EXCLUDED.${field}`).join(",");
        await db.query(`INSERT INTO monitor_minutes (minute,${fields.join(",")})
          SELECT minute,${fields.join(",")} FROM jsonb_to_recordset($1::jsonb) AS m(minute timestamptz,${fields.map(field => field + " bigint").join(",")})
          ON CONFLICT (minute) DO UPDATE SET ${updates}`, [JSON.stringify([...minutes].map(([minute, values]) => ({ minute, ...values })))]);
      }
      await insertEvents(db, events);
      await db.query("COMMIT");
    } catch (error) { await db.query("ROLLBACK").catch(() => {}); throw error; }
    finally { db.release(); }
  }

  async report({ hours, actor, kind, page, databaseAvailable = true }) {
    const health = { database: "online", uptimeSeconds: Math.round(process.uptime()), rssMb: Math.round(process.memoryUsage().rss / 1048576),
      eventLoopP95: Math.round(this.loop.percentile(95) / 1e6), dropped: this.dropped };
    const unavailable = () => ({ health: { ...health, database: "offline" }, metrics: summary([...this.minutes.values()]),
      events: [], total: 0, page: 0, hours, slowLimit });
    if (!databaseAvailable) return unavailable();
    await this.flush().catch(() => {});
    try {
      const threshold = new Date(Date.now() - hours * 3600000).toISOString();
      const [metrics, count] = await Promise.all([
        this.pool.query("SELECT * FROM monitor_minutes WHERE minute >= $1", [threshold]),
        this.pool.query(`SELECT count(*)::integer AS total FROM operation_events WHERE occurred_at >= $1::timestamptz AND ($2::text IS NULL OR actor=$2) AND ($3::text IS NULL OR kind=$3)`, [threshold, actor, kind])
      ]);
      const total = count.rows[0].total;
      const currentPage = Math.min(page, Math.max(0, Math.ceil(total / 50) - 1));
      const { rows } = await this.pool.query(`SELECT occurred_at,actor,operation,demand_id,kind,status,duration_ms,reason FROM operation_events
        WHERE occurred_at >= $1::timestamptz AND ($2::text IS NULL OR actor=$2) AND ($3::text IS NULL OR kind=$3)
        ORDER BY occurred_at DESC,id DESC LIMIT 50 OFFSET $4`, [threshold, actor, kind, currentPage * 50]);
      return { health, metrics: summary(metrics.rows), events: rows, total, page: currentPage, hours, slowLimit };
    } catch (error) {
      return unavailable();
    }
  }

  async close() {
    clearInterval(this.timer);
    this.loop.disable();
    await this.flush().catch(() => {});
  }
}

module.exports = { Monitor, insertEvents };
